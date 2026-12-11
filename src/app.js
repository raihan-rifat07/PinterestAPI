"use strict";

const path = require("path");
const { Readable } = require("stream");
const express = require("express");
const cors = require("cors");
const compression = require("compression");
const {
  searchPinterest,
  searchPinterestUnlimited,
  searchByBoard,
  searchByUser,
  getPinRelatedV2,
  getTrendingTopics,
  getPinDetail,
  getPinComments,
  getUserBoards,
  autocomplete,
  UA_MOBILE,
} = require("./pinterest");
const { buildCollage } = require("./collage");
const { createCache } = require("./cache");
const { buildRSS } = require("./rss");
const { createJob, updateJob, getJob, fireWebhook } = require("./webhook");
const { validateCallbackUrl } = require("./ssrf");
const { middleware: rateLimitMiddleware, isEnabled: rateLimitEnabled } = require("./ratelimit");
const { isEnabled: proxyEnabled, getProxyList } = require("./proxy");

const CREATOR = "raihan07";
const DEFAULT_PER_PAGE = 50;
const MAX_TARGET_CEILING = 50000;
const PINIMG_RE = /^https:\/\/i\.pinimg\.com\//;
const PINVID_RE = /^https:\/\/v1?\.pinimg\.com\//;

const app = express();
const cache = createCache();

// Behind Render's proxy: req.ip must be the real client IP (rate limiting
// and logging depend on it) and req.protocol must reflect the forwarded
// scheme (RSS site URLs). Without this every client shares one IP bucket.
app.set("trust proxy", 1);

app.set("json spaces", 2);
app.disable("x-powered-by");
// Phase 1 Security Pack: CORS allowlist — the app's own live origins +
// localhost for dev. The UI is same-origin (API_BASE = ""), so this does
// not affect it. No credentials: the API uses no cookies/auth.
const CORS_ALLOWLIST = new Set([
  "https://pinterestapiii.onrender.com",
  "https://raihan07-pinterestapi.vercel.app",
]);
const LOCALHOST_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use(cors({
  origin(origin, cb) {
    // No Origin header (same-origin fetch, curl, server-side) → allow.
    if (!origin) return cb(null, true);
    if (CORS_ALLOWLIST.has(origin) || LOCALHOST_RE.test(origin)) return cb(null, true);
    return cb(null, false);
  },
}));
app.use(compression({ level: 6, threshold: 1024 }));
app.use(rateLimitMiddleware());
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Referrer-Policy: no-referrer is stricter than the pack's
  // strict-origin-when-cross-origin — keep it (do not loosen).
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  // CSP: permissive enough to never break the UI. What the frontend
  // actually loads — verified by grepping public/:
  //   scripts: inline + self + cdn.jsdelivr.net (hls.js)
  //   styles:  inline + self + cdn.jsdelivr.net (bootstrap-icons CSS)
  //            + fonts.googleapis.com
  //   fonts:   self + data: + cdn.jsdelivr.net (bootstrap-icons woff2)
  //            + fonts.gstatic.com
  //   images:  self + data: + blob: (Lens uploads) + i.pinimg.com
  //            + s.pinimg.com (Pinterest default avatar image)
  //   media:   self + blob: + data: + v.pinimg.com + v1.pinimg.com (HLS/mp4) + i.pinimg.com
  //   connect: self + v.pinimg.com + v1.pinimg.com + i.pinimg.com (hls.js fetches segments)
  //   workers: self + blob: (hls.js transmux worker)
  // No iframes anywhere in the UI, no other external host is fetched.
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
      "font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://i.pinimg.com https://s.pinimg.com",
      "media-src 'self' blob: data: https://v.pinimg.com https://v1.pinimg.com https://i.pinimg.com",
      "connect-src 'self' https://v.pinimg.com https://v1.pinimg.com https://i.pinimg.com",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join("; ")
  );
  next();
});

let requestCount = 0;
let errorCount = 0;
const startTime = Date.now();
app.use((req, res, next) => {
  requestCount++;
  res.on("finish", () => { if (res.statusCode >= 500) errorCount++; });
  next();
});

// Query-string hardening: ?query[a]=b arrives as an object and used to be
// searched literally as "[object Object]"; drop non-string/non-array
// values so the route's own required-param check fires. Oversize search
// terms are rejected instead of being forwarded upstream.
app.use((req, res, next) => {
  for (const [k, v] of Object.entries(req.query)) {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) delete req.query[k];
    else if (Array.isArray(v)) req.query[k] = v.filter((x) => typeof x === "string");
  }
  const q = req.query.query;
  if (typeof q === "string" && q.length > 500) {
    return res.status(400).json({ status: false, creator: CREATOR, error: "The 'query' parameter must be at most 500 characters." });
  }
  next();
});

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function badRequest(res, message) {
  return res.status(400).json({ status: false, creator: CREATOR, error: message });
}
// ── Clean download filenames ─────────────────────────────────────────────
// Downloaded files must never be named after the raw pin id (`e1_…`):
// `pinterest-<query-slug>-<number>.<ext>`, falling back to a title slug,
// then to `pinterest-pin-<number>.<ext>`.
function slugifyName(value) {
  return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);
}
function cleanDownloadName({ query, title, number, ext }) {
  const slug = slugifyName(query) || slugifyName(title);
  const n = Number.isFinite(+number) && +number > 0 ? Math.trunc(+number) : 1;
  const safeExt = /^\.[a-z0-9]{2,5}$/i.test(ext || "") ? ext.toLowerCase() : ".jpg";
  return slug ? `pinterest-${slug}-${n}${safeExt}` : `pinterest-pin-${n}${safeExt}`;
}
function siteUrl(req) {
  return `${req.protocol}://${req.get("host")}${req.originalUrl}`;
}

const pendingRequests = new Map();
async function dedupedSearch(query, target, opts) {
  const key = query.trim().toLowerCase() + "::" + target + "::" + JSON.stringify(opts || {});
  if (pendingRequests.has(key)) return pendingRequests.get(key);
  const promise = opts?.unlimited
    ? searchPinterestUnlimited(query, target, opts)
    : searchPinterest(query, target);
  pendingRequests.set(key, promise);
  try {
    return await promise;
  } finally {
    pendingRequests.delete(key);
  }
}

async function resolveItems(res, query, target, opts) {
  let items;
  try {
    items = await dedupedSearch(query, target, opts);
  } catch (err) {
    console.error("Search error:", err);
    res.status(502).json({
      status: false,
      creator: CREATOR,
      error: "Pinterest service is temporarily unavailable. Please try again shortly.",
    });
    return null;
  }
  if (items.length === 0) {
    if (items.partial) {
      res.status(503).json({
        status: false,
        creator: CREATOR,
        query,
        partial: true,
        error: `Ran out of time searching "${query}" before finding anything. Please retry — the server may just need a moment.`,
      });
      return null;
    }
    res.status(404).json({
      status: false,
      creator: CREATOR,
      query,
      error: `No results found for "${query}". Please try a different search term.`,
    });
    return null;
  }
  return items;
}

const ALL_FIELDS = [
  "number", "id", "type", "thumb", "medium", "original", "width", "height",
  "duration", "formats", "download", "image", "title", "description", "link",
  "domain", "dominant_color", "saves", "comment_count", "reaction_count",
  "created_at", "pinner", "board", "is_shopping", "price", "currency",
  "video_formats",
];

function formatItem(item, index, query, start, fields) {
  const num = start + index + 1;
  const isVideo = item.type === "video";
  const full = {
    number: num,
    id: item.id,
    type: item.type || "image",
    thumb: item.thumb,
    medium: isVideo ? null : item.medium,
    original: item.original,
    width: item.width || null,
    height: item.height || null,
    duration: item.duration || null,
    formats: item.formats || null,
    video_formats: isVideo ? (item.video_formats || null) : null,
    ...(isVideo
      ? { download: `/api/pin/download/video?url=${encodeURIComponent(item.original)}` }
      : {
          image: `/api/pin/image?query=${encodeURIComponent(query)}&number=${num}`,
          download: `/api/pin/download?query=${encodeURIComponent(query)}&number=${num}`,
        }),
    title: item.title ?? null,
    description: item.description ?? null,
    link: item.link ?? null,
    domain: item.domain ?? null,
    dominant_color: item.dominant_color ?? null,
    saves: item.saves ?? null,
    comment_count: item.comment_count ?? null,
    reaction_count: item.reaction_count ?? null,
    created_at: item.created_at ?? null,
    pinner: item.pinner ?? null,
    board: item.board ?? null,
    is_shopping: item.is_shopping ?? false,
    price: item.price ?? null,
    currency: item.currency ?? null,
  };
  if (!fields || !fields.length) return full;
  const projected = {};
  for (const f of fields) if (f in full) projected[f] = full[f];
  return projected;
}

function parseFields(req) {
  const raw = req.query.fields;
  if (!raw) return null;
  if (raw === "all") return null;
  return String(raw).split(",").map(s => s.trim()).filter(f => ALL_FIELDS.includes(f));
}

app.use(express.static(path.join(__dirname, "..", "public")));

app.get(["/api", "/api/health"], (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    status: "healthy",
    version: "6.0.0",
    creator: CREATOR,
    message: "All systems operational",
    features: {
      unlimited_pagination: true,
      multi_locale_merge: true,
      proxy_rotation: proxyEnabled(),
      proxy_count: getProxyList().length,
      rate_limiting: rateLimitEnabled(),
      redis_cache: !!process.env.REDIS_URL,
      phash_dedup: false,
      rss_feeds: true,
      webhooks: true,
    },
    endpoints: {
      "/api/pin": true,
      "/api/pin/search": true,
      "/api/pin/search/stream": true,
      "/api/pin/board": true,
      "/api/pin/user": true,
      "/api/pin/trending": true,
      "/api/pin/related": true,
      "/api/pin/detail": true,
      "/api/pin/comments": true,
      "/api/board/list": true,
      "/api/pin/autocomplete": true,
      "/api/pin/batch": true,
      "/api/pin/stream": true,
      "/api/pin/stats": true,
      "/api/pin/rss": true,
      "/api/pin/job": true,
      "/api/pin/job/events": true,
      "/api/pin/export/csv": true,
      "/api/resolve": true,
      "/api/download": true,
      "/api/pin/download": true,
      "/api/pin/download/video": true,
      "/api/pin/bulk": true,
      "/api/pin/proxy": true,
      "/api/pin/collage": true,
      "/api/assistant/chat": true,
      "/metrics": true,
    },
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/pin", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const num = clampInt(req.query.num, 1, MAX_TARGET_CEILING, 200);
  const unlimited = req.query.unlimited === "true";
  const items = await resolveItems(res, query, num, { unlimited, locales: clampInt(req.query.locales, 1, 4, 1) });
  if (!items) return;
  const slice = items.slice(0, num);
  res.setHeader("Cache-Control", "public, max-age=600, s-maxage=3600");
  res.json({
    status: true, creator: CREATOR, query,
    total: items.length, count: slice.length,
    results: slice.map(i => i.original),
  });
});

app.get("/api/pin/search", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");

  const perPage = clampInt(req.query.per_page, 1, 500, DEFAULT_PER_PAGE);
  const pageHint = clampInt(req.query.page, 1, 1000, 1);
  const unlimited = req.query.unlimited === "true";
  const target = unlimited
    ? MAX_TARGET_CEILING
    : Math.max(500, perPage * pageHint);
  const locales = clampInt(req.query.locales, 1, 4, 1);

  const typeFilter = String(req.query.type || "").toLowerCase();
  const fields = parseFields(req);

  let items = await resolveItems(res, query, target, { unlimited, locales });
  if (!items) return;

  const wasPartial = !!items.partial;
  const elapsedMs = items.elapsedMs;

  if (typeFilter === "image") items = items.filter(i => i.type !== "video");
  else if (typeFilter === "video") items = items.filter(i => i.type === "video");

  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const page = clampInt(req.query.page, 1, totalPages, 1);
  const start = (page - 1) * perPage;
  const slice = items.slice(start, start + perPage);

  res.setHeader("Cache-Control", wasPartial ? "no-store" : "public, max-age=600, s-maxage=3600");
  res.json({
    status: true, creator: CREATOR, query,
    total: items.length, page, total_pages: totalPages,
    per_page: perPage, type_filter: typeFilter || "all",
    unlimited, locales_merged: locales,
    partial: wasPartial,
    elapsed_ms: elapsedMs,
    results: slice.map((item, i) => formatItem(item, i, query, start, fields)),
  });
});

// ── Progressive search stream (SSE) ────────────────────────────────────────
// Same unlimited walk as /api/pin/search, but results are emitted as they
// arrive (first batch after the first initial session lands) instead of
// making the client wait for the whole walk. Concurrent streams for the same
// query share one upstream walk; a late joiner first receives everything
// fetched so far. The walk aborts when every subscriber disconnects.
// Events: progress {pages,total,elapsed_ms}, batch {results,total},
// done {total,elapsed_ms}, error {error}.
const streamJobs = new Map();
const STREAM_TARGET_UNLIMITED = 500; // sensible cap: the UI shows ~50/page,
// the walk stops here (or at the 60s deadline) and the user can page deeper
// via the normal JSON endpoint, which reuses the walk's cache.
function sseWrite(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  if (typeof res.flush === "function") res.flush();
}
app.get("/api/pin/search/stream", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const perPage = clampInt(req.query.per_page, 1, 500, DEFAULT_PER_PAGE);
  const pageHint = clampInt(req.query.page, 1, 1000, 1);
  const unlimited = req.query.unlimited === "true";
  const typeFilter = String(req.query.type || "").toLowerCase();
  const fields = parseFields(req);
  const target = unlimited
    ? STREAM_TARGET_UNLIMITED
    : Math.max(500, perPage * pageHint);
  const key = `${query.toLowerCase()}::${unlimited ? "u" : "n"}::${typeFilter}::${target}::${(fields || []).join(",")}`;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const filterItems = (items) => {
    if (typeFilter === "image") return items.filter((i) => i.type !== "video");
    if (typeFilter === "video") return items.filter((i) => i.type === "video");
    return items;
  };
  // Per-subscriber state: how many job items this client already received.
  const sub = { res, sent: 0 };
  const sendProgress = (job) => sseWrite(res, "progress", {
    pages: job.pages, total: job.items.length, elapsed_ms: elapsed(),
  });
  const sendNewBatch = (job) => {
    const fresh = job.items.slice(sub.sent);
    sub.sent = job.items.length;
    if (!fresh.length) return;
    sseWrite(res, "batch", {
      results: fresh.map((item, i) => formatItem(item, i, query, sub.sent - fresh.length, fields)),
      total: job.items.length,
    });
  };
  const finishSub = (job, err) => {
    if (err) sseWrite(res, "error", { error: err.message || "stream failed" });
    else sseWrite(res, "done", { total: job.items.length, elapsed_ms: elapsed() });
    res.end();
  };

  let job = streamJobs.get(key);
  if (job) {
    // A new subscriber cancels any pending abort from an earlier disconnect.
    clearTimeout(job.graceTimer);
    if (job.done) {
      sendNewBatch(job);
      finishSub(job, job.error);
      return;
    }
    job.subs.add(sub);
    sendProgress(job);
    sendNewBatch(job);
  } else {
    job = {
      key, query, target, pages: 0, items: [], subs: new Set([sub]),
      done: false, error: null, abort: false, graceTimer: null,
    };
    streamJobs.set(key, job);
    // Start the walk in the background; this handler only relays events.
    searchPinterestUnlimited(query, target, {
      deadlineMs: 60000,
      maxPages: 40,
      abort: () => job.abort,
      onBatch: (b) => {
        if (b.items && b.items.length) {
          for (const it of filterItems(b.items)) job.items.push(it);
        }
        job.pages = b.pages;
        for (const s of [...job.subs]) {
          try {
            sseWrite(s.res, "progress", { pages: job.pages, total: job.items.length, elapsed_ms: elapsed() });
            const fresh = job.items.slice(s.sent);
            s.sent = job.items.length;
            if (fresh.length) {
              sseWrite(s.res, "batch", {
                results: fresh.map((item, i) => formatItem(item, i, query, s.sent - fresh.length, fields)),
                total: job.items.length,
              });
            }
          } catch { /* subscriber gone; cleanup on close */ }
        }
        if (b.done) {
          job.done = true;
          for (const s of [...job.subs]) {
            try { finishSubFor(s, job, null); } catch {}
          }
          job.subs.clear();
          streamJobs.delete(key);
        }
      },
    }).catch((err) => {
      job.done = true;
      job.error = err;
      for (const s of [...job.subs]) {
        try { finishSubFor(s, job, err); } catch {}
      }
      job.subs.clear();
      streamJobs.delete(key);
    });
  }

  function finishSubFor(s, j, err) {
    if (err) sseWrite(s.res, "error", { error: err.message || "stream failed" });
    else sseWrite(s.res, "done", { total: j.items.length, elapsed_ms: elapsed() });
    s.res.end();
  }

  const heartbeat = setInterval(() => {
    try { res.write(": ping\n\n"); if (typeof res.flush === "function") res.flush(); } catch {}
  }, 20000);
  req.on("close", () => {
    clearInterval(heartbeat);
    if (!job) return;
    job.subs.delete(sub);
    if (job.done || job.subs.size > 0) return;
    // No subscribers left: give a late joiner 10s, then abort the walk.
    clearTimeout(job.graceTimer);
    job.graceTimer = setTimeout(() => {
      if (job.subs.size === 0 && !job.done) job.abort = true;
    }, 10000);
  });
});

app.get("/api/pin/batch", async (req, res) => {
  let queries = req.query.q;
  if (!queries) return badRequest(res, "At least one 'q' parameter is required. e.g. ?q=cats&q=dogs");
  if (!Array.isArray(queries)) queries = [queries];
  queries = queries.filter((q) => typeof q === "string" && q.trim()).slice(0, 10);
  if (!queries.length) return badRequest(res, "At least one non-empty 'q' parameter is required. e.g. ?q=cats&q=dogs");

  const perQuery = clampInt(req.query.per_query, 1, 500, 50);
  const fields = parseFields(req);

  const results = await Promise.allSettled(
    queries.map(async q => {
      const items = await searchPinterest(String(q).trim(), perQuery);
      return {
        query: q,
        total: items.length,
        results: items.slice(0, perQuery).map((item, i) => formatItem(item, i, q, 0, fields)),
      };
    })
  );

  res.setHeader("Cache-Control", "public, max-age=600");
  res.json({
    status: true, creator: CREATOR,
    batch_size: queries.length,
    results: results.map((r, i) =>
      r.status === "fulfilled" ? r.value : { query: queries[i], error: r.reason?.message || "failed" }
    ),
  });
});

app.get("/api/pin/stream", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const num = clampInt(req.query.num, 1, MAX_TARGET_CEILING, 500);
  const fields = parseFields(req);

  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Transfer-Encoding", "chunked");

  try {
    const items = await dedupedSearch(query, num, { unlimited: req.query.unlimited === "true" });
    for (let i = 0; i < Math.min(items.length, num); i++) {
      res.write(JSON.stringify(formatItem(items[i], i, query, 0, fields)) + "\n");
    }
  } catch (err) {
    res.write(JSON.stringify({ status: false, error: err.message }) + "\n");
  }
  res.end();
});

app.get("/api/pin/board", async (req, res) => {
  const url = String(req.query.url || "").trim();
  if (!url) return badRequest(res, "The 'url' parameter is required. Example: https://www.pinterest.com/username/boardname/");
  const num = clampInt(req.query.num, 1, MAX_TARGET_CEILING, 200);
  const fields = parseFields(req);
  let items;
  try {
    items = await searchByBoard(url, num);
  } catch {
    return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch board. Check the URL and try again." });
  }
  if (!items.length) return res.status(404).json({ status: false, creator: CREATOR, error: "No pins found on this board." });
  res.setHeader("Cache-Control", "public, max-age=600");
  res.json({
    status: true, creator: CREATOR, board_url: url, total: items.length,
    results: items.slice(0, num).map((item, i) => formatItem(item, i, url, 0, fields)),
  });
});

app.get("/api/pin/user", async (req, res) => {
  const username = String(req.query.username || "").trim().replace(/^@/, "");
  if (!username) return badRequest(res, "The 'username' parameter is required.");
  const num = clampInt(req.query.num, 1, MAX_TARGET_CEILING, 200);
  const fields = parseFields(req);
  let items;
  try {
    items = await searchByUser(username, num);
  } catch {
    return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch user profile. Check the username and try again." });
  }
  if (!items.length) return res.status(404).json({ status: false, creator: CREATOR, error: `No pins found for user "${username}".` });
  res.setHeader("Cache-Control", "public, max-age=600");
  res.json({
    status: true, creator: CREATOR, username, total: items.length,
    results: items.slice(0, num).map((item, i) => formatItem(item, i, username, 0, fields)),
  });
});

app.get("/api/board/list", async (req, res) => {
  const username = String(req.query.user || req.query.username || "").trim().replace(/^@/, "");
  if (!username) return badRequest(res, "The 'user' parameter is required.");
  const num = clampInt(req.query.num, 1, 500, 100);

  const cacheKey = `boardlist::${username.toLowerCase()}`;
  const cached = await cache.get(cacheKey);
  if (cached) {
    res.setHeader("X-Cache", "HIT");
    return res.json(cached);
  }

  let boards;
  try {
    boards = await getUserBoards(username, num);
  } catch {
    return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch boards. Check the username and try again." });
  }
  if (!boards.length) return res.status(404).json({ status: false, creator: CREATOR, error: `No public boards found for "${username}".` });

  const payload = { status: true, creator: CREATOR, username, total: boards.length, boards };
  await cache.set(cacheKey, payload, 15 * 60_000);
  res.setHeader("Cache-Control", "public, max-age=900");
  res.json(payload);
});

app.get("/api/pin/trending", async (req, res) => {
  try {
    const { topics, source } = await getTrendingTopics();
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json({ status: true, creator: CREATOR, total: topics.length, source, topics });
  } catch {
    res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch trending topics." });
  }
});

app.get("/api/pin/autocomplete", async (req, res) => {
  const term = String(req.query.term || req.query.q || "").trim();
  if (!term) return badRequest(res, "The 'term' parameter is required.");
  let suggestions;
  try { suggestions = await autocomplete(term); }
  catch { return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch suggestions." }); }
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json({ status: true, creator: CREATOR, term, suggestions });
});

// ── Assistant chat (v7 Tier 1, item 10) ────────────────────────────────────
// POST /api/assistant/chat {message, history?, contextPins?} — a free LLM
// (Groq, preferring it when both keys are set, else Gemini) turns a
// natural-language request into 1-3 Pinterest search queries; all pins come
// from the existing scraper (dedupedSearch) — the model never invents pin
// data. No key in the environment → 503 with needsKey:true, never a
// fabricated answer. Plain HTTP API, no frontend coupling.
const ASSISTANT_NOTE = "Approximation — searches public pins; no Taste Graph, no personalisation.";
const ASSISTANT_SYSTEM_PROMPT = [
  "You are a Pinterest shopping and inspiration assistant.",
  "Turn the user's natural-language request into 1-3 short Pinterest search queries (2-5 words each).",
  "Reply with at most 2 short sentences of friendly guidance, plus the queries.",
  "Respond with JSON only, in exactly this shape: {\"reply\": \"<at most 2 short sentences>\", \"queries\": [\"<query 1>\", \"<query 2>\"]}.",
  "Never invent pins, products, prices, or links — you only suggest search queries.",
].join(" ");
const ASSISTANT_TIMEOUT_MS = 25000;

// Tiny per-IP guard for this route only (10 req/min); the global rate-limit
// middleware only runs when ENABLE_RATE_LIMIT=true.
const assistantHits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of assistantHits) {
    if (now - bucket.start > 120_000) assistantHits.delete(key);
  }
}, 120_000).unref?.();
function assistantRateLimit(req, res, next) {
  const key = req.ip || "anon";
  const now = Date.now();
  let bucket = assistantHits.get(key);
  if (!bucket || now - bucket.start > 60_000) {
    bucket = { start: now, count: 0 };
    assistantHits.set(key, bucket);
  }
  bucket.count++;
  if (bucket.count > 10) {
    return res.status(429).json({
      status: false, creator: CREATOR,
      error: "Assistant rate limit exceeded (10 requests/min). Please wait a moment and try again.",
    });
  }
  next();
}

async function fetchJsonWithTimeout(url, options, timeoutMs = ASSISTANT_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
    return { res, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function callGroq(messages) {
  // llama-3.1-8b-instant was shut down for free/dev tiers 2026-08-16;
  // Groq's recommended replacement is openai/gpt-oss-20b (same free tier).
  // GROQ_MODEL env overrides the default.
  const model = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
  const { res, json } = await fetchJsonWithTimeout(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.5,
        max_tokens: 300,
        response_format: { type: "json_object" },
      }),
    }
  );
  if (!res.ok) {
    throw new Error(`Groq API error (HTTP ${res.status})${json?.error?.message ? `: ${json.error.message}` : ""}`);
  }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("Groq returned an empty reply.");
  return content;
}

async function callGemini(system, messages) {
  const prompt = [
    system,
    ...messages
      .filter((m) => m.role !== "system")
      .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`),
  ].join("\n");
  // gemini-2.0-flash was shut down 2026-06-01 (HTTP 404 "no longer available").
  // Try gemini-3.5-flash first (verified working on the free tier), then
  // gemini-3.8-flash (Google's own named replacement in the 404 message).
  // GEMINI_MODEL env pins a single model instead of the fallback chain.
  // 3.x Flash models reason by default (slow — the 25s timeout kept firing),
  // so thinking is disabled for a fast chat reply; if a model rejects
  // thinkingBudget, the same model is retried without it. A timeout on one
  // model falls through to the next instead of killing the request.
  const models = process.env.GEMINI_MODEL
    ? [process.env.GEMINI_MODEL]
    : ["gemini-3.5-flash", "gemini-3.8-flash"];
  let lastErr = null;
  for (const model of models) {
    for (const thinking of [0, null]) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`;
      const generationConfig = { responseMimeType: "application/json", temperature: 0.5, maxOutputTokens: 300 };
      if (thinking !== null) generationConfig.thinkingConfig = { thinkingBudget: 0 };
      let res, json;
      try {
        ({ res, json } = await fetchJsonWithTimeout(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig,
          }),
        }));
      } catch (e) {
        if (e.name === "AbortError") { lastErr = e; break; }
        throw e;
      }
      if (res.ok) {
        const content = json?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || "")
          .join("");
        if (!content || !content.trim()) throw new Error("Gemini returned an empty reply.");
        return content;
      }
      lastErr = new Error(`Gemini API error (HTTP ${res.status})${json?.error?.message ? `: ${json.error.message}` : ""} [model ${model}]`);
      // 400 with thinkingBudget set → the model may not accept it; retry plain.
      if (res.status === 400 && thinking === 0) continue;
      // Only retry with the next model on errors that can be model-specific
      // (retired model 404, overload 429/503, upstream 5xx). Auth errors
      // (400/401/403) would fail identically on every model, so stop at once.
      if (![404, 429, 500, 502, 503].includes(res.status)) throw lastErr;
      break;
    }
  }
  throw lastErr || new Error("Gemini request failed.");
}

// Keyless fallback: Pollinations Classic API — free, no signup, no key.
// One text model (gpt-oss-20b), OpenAI-compatible endpoint. Free-lane
// limits are per IP: 1 request at a time, >=45s apart, 100 replies/day;
// beyond that HTTP 402. A server-side queue enforces the spacing, so a
// request waits its turn instead of failing on our side; the daily cap
// surfaces honestly as a 402 (it cannot be raised without a key, and
// proxy rotation to evade the per-IP limit would break their terms).
// POLLINATIONS_ENABLED=0 disables the fallback; POLLINATIONS_MODEL pins
// another model id from https://text.pollinations.ai/models.
const POLLINATIONS_URL = "https://text.pollinations.ai/openai/chat/completions";
const POLLINATIONS_MODEL = process.env.POLLINATIONS_MODEL || "gpt-oss-20b";
const POLLINATIONS_MIN_GAP_MS = 46000;
let pollinationsLastStart = 0;
let pollinationsChain = Promise.resolve();
let pollinationsWaiting = 0;
const POLLINATIONS_MAX_WAITING = 3;
function pollinationsSlot() {
  if (pollinationsWaiting >= POLLINATIONS_MAX_WAITING) {
    return Promise.reject(new Error("Pollinations free lane is busy (queue full). Please retry in a minute or set GROQ_API_KEY/GEMINI_API_KEY."));
  }
  pollinationsWaiting++;
  const run = pollinationsChain.then(async () => {
    const wait = pollinationsLastStart + POLLINATIONS_MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    pollinationsLastStart = Date.now();
  });
  // Keep the chain alive even if a caller fails.
  pollinationsChain = run.catch(() => {});
  return run.finally(() => { pollinationsWaiting--; });
}

async function callPollinations(messages) {
  if (process.env.POLLINATIONS_ENABLED === "0") throw new Error("Pollinations fallback is disabled.");
  await pollinationsSlot();
  const { res, json } = await fetchJsonWithTimeout(POLLINATIONS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Referer: "https://pinterestapiii.onrender.com",
    },
    body: JSON.stringify({
      model: POLLINATIONS_MODEL,
      messages,
      temperature: 0.5,
      max_tokens: 300,
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const detail = json?.error?.message || json?.error || "";
    throw new Error(`Pollinations API error (HTTP ${res.status})${detail ? `: ${detail}` : ""}`);
  }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("Pollinations returned an empty reply.");
  return content;
}

// The model may not return clean JSON — try a strict parse, then a JSON
// object extracted from the text, then quoted strings; last resort is the
// user's own message as the single query. Never invents queries.
function parseAssistantReply(rawText, fallbackMessage) {
  let reply = "";
  let queries = [];
  const tryParse = (s) => {
    try { return JSON.parse(s); } catch { return null; }
  };
  let parsed = tryParse(rawText.trim());
  if (!parsed) {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) parsed = tryParse(m[0]);
  }
  if (parsed && typeof parsed === "object") {
    if (typeof parsed.reply === "string") reply = parsed.reply.trim();
    const q = parsed.queries || parsed.search_queries || parsed.searchQueries;
    if (Array.isArray(q)) {
      queries = q.filter((s) => typeof s === "string").map((s) => s.trim()).filter(Boolean);
    }
  }
  if (!reply) {
    reply = rawText.replace(/\{[\s\S]*\}/, " ").replace(/\s+/g, " ").trim();
  }
  if (!queries.length) {
    queries = [...rawText.matchAll(/"([^"]{2,80})"/g)]
      .map((m) => m[1].trim())
      .filter((s) => !/^(reply|queries|search_queries)$/i.test(s))
      .slice(0, 3);
  }
  queries = [...new Set(
    queries
      .map((q) => q.replace(/^["']|["']$/g, "").trim())
      .filter((q) => q.length >= 2 && q.length <= 80)
  )].slice(0, 3);
  if (!queries.length) queries = [fallbackMessage];
  if (!reply) reply = `Here are some ideas for "${fallbackMessage}".`;
  return { reply: reply.slice(0, 400), queries };
}

app.post("/api/assistant/chat", express.json(), assistantRateLimit, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};

  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) {
    return res.status(400).json({ status: false, creator: CREATOR, error: "The 'message' field is required (non-empty string)." });
  }
  if (message.length > 500) {
    return res.status(400).json({ status: false, creator: CREATOR, error: "The 'message' field must be at most 500 characters." });
  }

  let history = [];
  if (body.history !== undefined) {
    if (!Array.isArray(body.history)) {
      return res.status(400).json({ status: false, creator: CREATOR, error: "The 'history' field must be an array of {role, content} turns (max 10)." });
    }
    history = body.history
      .filter((t) => t && typeof t.content === "string" && (t.role === "user" || t.role === "assistant"))
      .map((t) => ({ role: t.role, content: t.content.trim().slice(0, 500) }))
      .filter((t) => t.content)
      .slice(-10);
  }

  let contextPins = [];
  if (body.contextPins !== undefined) {
    if (!Array.isArray(body.contextPins)) {
      return res.status(400).json({ status: false, creator: CREATOR, error: "The 'contextPins' field must be an array of pin id strings." });
    }
    contextPins = body.contextPins.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()).slice(0, 5);
  }

  // Provider chain: keyed providers first (fast, reliable), keyless
  // Pollinations last (best-effort, no key needed). Each failure falls
  // through to the next provider; only when all fail is a 502 returned.
  const providers = [];
  if (process.env.GROQ_API_KEY) providers.push({ name: "groq", fn: () => callGroq(messages) });
  if (process.env.GEMINI_API_KEY) providers.push({ name: "gemini", fn: () => callGemini(system, messages) });
  if (process.env.POLLINATIONS_ENABLED !== "0") providers.push({ name: "pollinations", fn: () => callPollinations(messages) });
  if (providers.length === 0) {
    return res.status(503).json({
      status: false, creator: CREATOR,
      error: "AI chat needs a key — set GROQ_API_KEY (free) or GEMINI_API_KEY in the Render env",
      needsKey: true,
    });
  }

  const system = ASSISTANT_SYSTEM_PROMPT + (contextPins.length
    ? ` The user is currently looking at these Pinterest pins (ids: ${contextPins.join(", ")}); tailor the queries to them where relevant.`
    : "");
  const messages = [{ role: "system", content: system }, ...history, { role: "user", content: message }];

  let raw;
  let model = null; // name of the provider that answered (reported in the response)
  let lastErr = null;
  for (const p of providers) {
    try {
      raw = await p.fn();
      model = p.name;
      break;
    } catch (err) {
      console.error(`Assistant provider ${p.name} failed:`, err.message);
      lastErr = err;
    }
  }
  if (raw === undefined) {
    if (lastErr && lastErr.name === "AbortError") {
      return res.status(502).json({ status: false, creator: CREATOR, error: "AI request timed out after 25s. Please try again." });
    }
    return res.status(502).json({ status: false, creator: CREATOR, error: `AI provider error: ${lastErr ? lastErr.message : "all providers failed"}` });
  }

  const { reply, queries } = parseAssistantReply(raw, message);

  // Real scraper results only, 12 pins per query, deduped by pin id, max 24.
  // A failed query is skipped; the others still return.
  const seen = new Set();
  const results = [];
  const settled = await Promise.allSettled(queries.map((q) => dedupedSearch(q, 12)));
  settled.forEach((r, qi) => {
    if (r.status !== "fulfilled" || !Array.isArray(r.value)) return;
    const q = queries[qi];
    r.value.forEach((item, i) => {
      if (results.length >= 24 || !item || !item.id || seen.has(item.id)) return;
      seen.add(item.id);
      results.push(formatItem(item, i, q, 0, null));
    });
  });

  res.json({
    status: true, creator: CREATOR,
    reply, queries, results,
    model,
    note: ASSISTANT_NOTE,
  });
});

app.get("/api/pin/related", async (req, res) => {
  const pinId = String(req.query.id || "").trim();
  if (!pinId) return badRequest(res, "The 'id' parameter is required (Pinterest pin ID).");
  const num = clampInt(req.query.num, 1, 500, 50);
  const fields = parseFields(req);
  let items;
  try {
    items = await getPinRelatedV2(pinId, num);
  } catch {
    return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch related pins." });
  }
  res.setHeader("Cache-Control", "public, max-age=600");
  res.json({
    status: true, creator: CREATOR, pin_id: pinId, total: items.length,
    results: items.map((item, i) => formatItem(item, i, "related", 0, fields)),
  });
});

app.get("/api/pin/detail", async (req, res) => {
  const pinId = String(req.query.id || "").trim();
  if (!pinId) return badRequest(res, "The 'id' parameter is required (Pinterest pin ID).");

  const cacheKey = `detail::${pinId}`;
  const cached = await cache.get(cacheKey);
  if (cached) {
    res.setHeader("X-Cache", "HIT");
    return res.json(cached);
  }

  try {
    const detail = await getPinDetail(pinId);
    const payload = { status: true, creator: CREATOR, pin: detail };
    await cache.set(cacheKey, payload, 10 * 60_000);
    res.setHeader("Cache-Control", "public, max-age=600");
    res.json(payload);
  } catch (err) {
    res.status(404).json({ status: false, creator: CREATOR, error: err.message || "Pin not found." });
  }
});

app.get("/api/pin/comments", async (req, res) => {
  const pinId = String(req.query.id || "").trim();
  if (!pinId) return badRequest(res, "The 'id' parameter is required (Pinterest pin ID).");
  const num = clampInt(req.query.num, 1, 200, 30);
  let comments;
  try { comments = await getPinComments(pinId, num); }
  catch { return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to fetch comments." }); }
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json({
    status: true, creator: CREATOR, pin_id: pinId, total: comments.length, comments,
    note: comments.length === 0 ? "No comments found, or Pinterest's comment surface changed since this was last verified." : undefined,
  });
});

app.get("/api/pin/stats", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const num = clampInt(req.query.num, 1, 2000, 300);
  const items = await resolveItems(res, query, num);
  if (!items) return;

  const slice = items.slice(0, num);
  const videoCount = slice.filter(i => i.type === "video").length;
  const colorCounts = new Map();
  const domainCounts = new Map();
  for (const item of slice) {
    if (item.dominant_color) colorCounts.set(item.dominant_color, (colorCounts.get(item.dominant_color) || 0) + 1);
    if (item.domain) domainCounts.set(item.domain, (domainCounts.get(item.domain) || 0) + 1);
  }
  const topColors = [...colorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([color, count]) => ({ color, count }));
  const topDomains = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([domain, count]) => ({ domain, count }));
  const totalSaves = slice.reduce((sum, i) => sum + (i.saves || 0), 0);

  res.setHeader("Cache-Control", "public, max-age=600");
  res.json({
    status: true, creator: CREATOR, query,
    sample_size: slice.length,
    image_count: slice.length - videoCount,
    video_count: videoCount,
    video_ratio: +(videoCount / slice.length).toFixed(3),
    total_saves_in_sample: totalSaves,
    avg_saves_per_pin: +(totalSaves / slice.length).toFixed(1),
    top_dominant_colors: topColors,
    top_linked_domains: topDomains,
  });
});

app.get("/api/pin/rss", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const num = clampInt(req.query.num, 1, 200, 50);
  const items = await resolveItems(res, query, num);
  if (!items) return;
  const xml = buildRSS({ query, items: items.slice(0, num), siteUrl: siteUrl(req) });
  res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=900");
  res.send(xml);
});


// ── CSV export (ported from Pinterest-Scraper's CSV_COLUMNS) ─────────────
function csvCell(v) {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR lead-ins)
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

app.get("/api/pin/export/csv", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const num = clampInt(req.query.num, 1, 2000, 100);
  const items = await resolveItems(res, query, num);
  if (!items) return;
  const cols = [
    "number", "pin_id", "pin_url", "title", "description", "image_url",
    "width", "height", "saves", "comment_count", "reaction_count",
    "creator_username", "creator_name", "board_name", "board_url",
    "external_link", "domain", "dominant_color", "created_at",
    "is_video", "video_url",
  ];
  const lines = [cols.join(",")];
  items.slice(0, num).forEach((item, i) => {
    const row = {
      number: i + 1,
      pin_id: item.id,
      pin_url: `https://www.pinterest.com/pin/${item.id}/`,
      title: item.title || "",
      description: item.description || "",
      image_url: item.original || "",
      width: item.width || "",
      height: item.height || "",
      saves: item.saves ?? "",
      comment_count: item.comment_count ?? "",
      reaction_count: item.reaction_count ?? "",
      creator_username: item.pinner?.username || "",
      creator_name: item.pinner?.full_name || "",
      board_name: item.board?.name || "",
      board_url: item.board?.url || "",
      external_link: item.link || "",
      domain: item.domain || "",
      dominant_color: item.dominant_color || "",
      created_at: item.created_at || "",
      is_video: item.type === "video",
      video_url: item.type === "video" ? item.original || "" : "",
    };
    lines.push(cols.map((c) => csvCell(row[c])).join(","));
  });
  const safeQuery = query.replace(/[^a-z0-9]/gi, "_").slice(0, 40);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="pinterest_${safeQuery}.csv"`);
  res.send(lines.join("\n"));
});

app.post("/api/pin/job", express.json(), async (req, res) => {
  const query = String(req.body?.query || req.query.query || "").trim();
  const callbackUrl = String(req.body?.callback_url || req.query.callback_url || "").trim();
  if (!query) return badRequest(res, "The 'query' field is required.");
  if (query.length > 500) return badRequest(res, "The 'query' field must be at most 500 characters.");
  if (!callbackUrl) return badRequest(res, "A valid callback_url (http/https) is required.");
  // SSRF guard: private/loopback/link-local hosts, DNS-resolved IPs and
  // every redirect hop are validated (src/ssrf.js); fail-closed on bad DNS.
  const callbackCheck = await validateCallbackUrl(callbackUrl);
  if (!callbackCheck.ok) return badRequest(res, `callback_url rejected: ${callbackCheck.error}`);
  const safeCallbackUrl = callbackCheck.url.href;

  const num = clampInt(req.body?.num || req.query.num, 1, MAX_TARGET_CEILING, 1000);
  const unlimited = !!(req.body?.unlimited || req.query.unlimited === "true");
  const jobId = createJob();

  res.status(202).json({ status: true, creator: CREATOR, job_id: jobId, status_url: `/api/pin/job/${jobId}` });

  (async () => {
    updateJob(jobId, { status: "running" });
    try {
      const items = await dedupedSearch(query, num, { unlimited, locales: 1 });
      updateJob(jobId, { status: "done", result: { total: items.length, query } });
      await fireWebhook(safeCallbackUrl, {
        job_id: jobId, status: "done", query, total: items.length,
        results: items.slice(0, num).map(i => i.original),
      });
    } catch (err) {
      updateJob(jobId, { status: "failed", error: err.message });
      await fireWebhook(safeCallbackUrl, { job_id: jobId, status: "failed", error: err.message });
    }
  })();
});

app.get("/api/pin/job/:id", (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ status: false, creator: CREATOR, error: "Job not found or expired." });
  res.json({ status: true, creator: CREATOR, job });
});


// ── Job progress stream, SSE (ported from Pinterest-Scraper's job events) ─
app.get("/api/pin/job/:id/events", (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ status: false, creator: CREATOR, error: "Job not found or expired." });
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("status", { job_id: job.id, status: job.status, result: job.result || null, error: job.error || null });
  if (job.status === "done" || job.status === "failed") return res.end();
  const timer = setInterval(() => {
    const current = getJob(req.params.id);
    if (!current) { clearInterval(timer); return res.end(); }
    send("status", { job_id: current.id, status: current.status, result: current.result || null, error: current.error || null });
    if (current.status === "done" || current.status === "failed") {
      clearInterval(timer);
      res.end();
    }
  }, 1000);
  req.on("close", () => clearInterval(timer));
});

app.get("/api/pin/image", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const numberHint = clampInt(req.query.number, 1, MAX_TARGET_CEILING, 200);
  const items = await resolveItems(res, query, numberHint);
  if (!items) return;
  const number = clampInt(req.query.number, 1, items.length, 0);
  if (!number) return badRequest(res, `The 'number' parameter must be between 1 and ${items.length}.`);
  res.redirect(302, items[number - 1].original);
});

app.get("/api/pin/proxy", async (req, res) => {
  const url = String(req.query.url || "").trim();
  if (!url) return badRequest(res, "The 'url' parameter is required.");
  if (!PINIMG_RE.test(url) && !PINVID_RE.test(url)) {
    return badRequest(res, "Only Pinterest image (i.pinimg.com) or video (v.pinimg.com) URLs are accepted.");
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    const upstream = await fetch(url, {
      headers: { "User-Agent": UA_MOBILE, Referer: "https://www.pinterest.com/" },
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    if (!upstream.ok || !upstream.body) return res.status(502).json({ status: false, creator: CREATOR, error: `Pinterest returned status ${upstream.status}` });
    const ct = upstream.headers.get("content-type") || "image/jpeg";
    const cl = upstream.headers.get("content-length");
    res.setHeader("Content-Type", ct);
    // No wildcard ACAO here any more: the global CORS allowlist applies
    // (the UI calls this same-origin; <img> tags need no CORS at all).
    res.setHeader("Cache-Control", "public, max-age=2592000");
    if (cl) res.setHeader("Content-Length", cl);
    Readable.fromWeb(upstream.body).on("error", () => { try { res.destroy(); } catch {} }).pipe(res);
  } catch {
    res.status(502).json({ status: false, creator: CREATOR, error: "Proxy request failed." });
  }
});

// ── Upstream fetch with one retry ──────────────────────────────────────────
// A single reset mid-download used to surface in Chrome as a failed
// "download.json" (the <a download> link saves any error body under the
// URL's last path segment). Retrying once before giving up kills most of
// those.
async function fetchUpstream(url, timeoutMs, tries = 2) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { headers: { "User-Agent": UA_MOBILE }, signal: ctrl.signal });
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("upstream fetch failed");
}

// Pinterest video pins usually have an HLS-only original (.m3u8 playlist,
// no mp4 variant in video_list). Downloading the playlist file itself is
// useless, so resolve it to real video bytes: byte-range fMP4 playlists
// (Pinterest style) are served as the underlying .cmfv file renamed .mp4,
// plain .ts playlists as one concatenated MPEG-TS file. Encrypted streams
// (#EXT-X-KEY) and oversized ones fall back to the playlist.
const HLS_MAX_SEGMENTS = 400;
function assertPinimgUrl(u) {
  if (!PINIMG_RE.test(u) && !PINVID_RE.test(u)) throw new Error("playlist references a non-Pinterest host");
  return u;
}
const HLS_MAX_BYTES = 150 * 1024 * 1024;
async function fetchHlsAsTs(playlistUrl) {
  const norm = (s) => s.replace(/\r\n?/g, "\n");
  const text = norm(await (await fetchUpstream(playlistUrl, 15000)).text());
  if (/#EXT-X-KEY/i.test(text)) throw new Error("encrypted HLS");
  let mediaUrl = playlistUrl;
  let mediaText = text;
  // Master playlist? Pick the highest-bandwidth variant.
  const variants = [...text.matchAll(/#EXT-X-STREAM-INF:[^\n]*BANDWIDTH=(\d+)[^\n]*\n([^\n#][^\n]*)/g)]
    .map((m) => ({ bw: +m[1], uri: m[2].trim() }))
    .filter((v) => v.uri);
  if (variants.length) {
    variants.sort((a, b) => b.bw - a.bw);
    mediaUrl = assertPinimgUrl(new URL(variants[0].uri, playlistUrl).href);
    mediaText = norm(await (await fetchUpstream(mediaUrl, 15000)).text());
    if (/#EXT-X-KEY/i.test(mediaText)) throw new Error("encrypted HLS");
  }
  const segLines = [...mediaText.matchAll(/^[^#\n][^\n]*$/gm)].map((m) => m[0].trim()).filter(Boolean);
  if (!segLines.length) throw new Error("no segments in playlist");
  // Byte-range fMP4 (Pinterest style): #EXT-X-MAP + #EXT-X-BYTERANGE
  // segments are all byte ranges of ONE .cmfv/.mp4 file. Serve that file
  // itself as .mp4 — a real, playable video file (video track only; the
  // audio lives in a separate .cmfa stream we cannot mux without ffmpeg).
  const mapUris = [...mediaText.matchAll(/#EXT-X-MAP:URI="([^"]+)"/g)].map((m) => m[1]);
  const uniqueFiles = [...new Set([...mapUris, ...segLines])];
  if (uniqueFiles.length === 1) {
    const fileUrl = assertPinimgUrl(new URL(uniqueFiles[0], mediaUrl).href);
    const r = await fetchUpstream(fileUrl, 60000);
    if (!r.ok || !r.body) throw new Error(`media file ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > HLS_MAX_BYTES) throw new Error("video too large");
    return { buffer: buf, ext: ".mp4", contentType: "video/mp4" };
  }
  // Plain .ts segments: concatenate into one MPEG-TS file.
  const tsUris = segLines.filter((u) => /\.ts(\?|$)/i.test(u));
  if (!tsUris.length) throw new Error("no downloadable segments in playlist");
  if (tsUris.length > HLS_MAX_SEGMENTS) throw new Error("too many segments");
  const segUrls = tsUris.map((u) => assertPinimgUrl(new URL(u, mediaUrl).href));
  const chunks = [];
  let total = 0;
  const CONC = 4;
  for (let i = 0; i < segUrls.length; i += CONC) {
    const batch = await Promise.all(segUrls.slice(i, i + CONC).map(async (u) => {
      const r = await fetchUpstream(u, 30000);
      if (!r.ok || !r.body) throw new Error(`segment ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    }));
    for (const b of batch) {
      total += b.length;
      if (total > HLS_MAX_BYTES) throw new Error("video too large");
      chunks.push(b);
    }
  }
  return { buffer: Buffer.concat(chunks), ext: ".ts", contentType: "video/mp2t" };
}

app.get("/api/pin/download", async (req, res) => {
  let url, filename;
  if (req.query.url) {
    url = String(req.query.url);
    if (!PINIMG_RE.test(url)) return badRequest(res, "Only https://i.pinimg.com/ image URLs are accepted.");
    filename = cleanDownloadName({ query: req.query.query, number: req.query.number, ext: path.extname(url.split("?")[0]) || ".jpg" });
  } else {
    const query = String(req.query.query || "").trim();
    if (!query) return badRequest(res, "Please provide 'query' + 'number', or 'url' parameter.");
    const numberHint = clampInt(req.query.number, 1, MAX_TARGET_CEILING, 200);
    const items = await resolveItems(res, query, numberHint);
    if (!items) return;
    const number = clampInt(req.query.number, 1, items.length, 0);
    if (!number) return badRequest(res, `The 'number' parameter must be between 1 and ${items.length}.`);
    const item = items[number - 1];
    url = item.original;
    filename = cleanDownloadName({ query, title: item.title, number, ext: `.${item.ext}` });
  }
  try {
    const upstream = await fetchUpstream(url, 30000);
    if (!upstream.ok || !upstream.body) return res.status(502).json({ status: false, creator: CREATOR, error: `Download failed (status ${upstream.status})` });
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "image/jpeg");
    const cl = upstream.headers.get("content-length");
    if (cl) res.setHeader("Content-Length", cl);
    res.setHeader("Cache-Control", "public, max-age=2592000");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    Readable.fromWeb(upstream.body).on("error", () => { try { res.destroy(); } catch {} }).pipe(res);
  } catch {
    res.status(502).json({ status: false, creator: CREATOR, error: "Image download failed." });
  }
});

app.get("/api/pin/download/video", async (req, res) => {
  const url = String(req.query.url || "").trim();
  if (!url) return badRequest(res, "The 'url' parameter is required.");
  if (!PINVID_RE.test(url)) return badRequest(res, "Only https://v.pinimg.com/ or https://v1.pinimg.com/ video URLs are accepted.");
  // HLS-only originals: serve one concatenated .ts file (a real video),
  // not the 1 KB playlist. Falls back to the playlist if that fails.
  if (/\.m3u8(\?|$)/i.test(url)) {
    try {
      const vid = await fetchHlsAsTs(url);
      const filename = cleanDownloadName({ query: req.query.query, number: req.query.number, ext: vid.ext });
      res.setHeader("Content-Type", vid.contentType);
      res.setHeader("Content-Length", vid.buffer.length);
      res.setHeader("Cache-Control", "public, max-age=2592000");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      return res.end(vid.buffer);
    } catch (err) {
      console.error("HLS->file failed, falling back to playlist:", err.message);
    }
  }
  const filename = cleanDownloadName({ query: req.query.query, number: req.query.number, ext: path.extname(url.split("?")[0]) || ".mp4" });
  try {
    const upstream = await fetchUpstream(url, 60000);
    if (!upstream.ok || !upstream.body) return res.status(502).json({ status: false, creator: CREATOR, error: `Video download failed (status ${upstream.status})` });
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "video/mp4");
    const cl = upstream.headers.get("content-length");
    if (cl) res.setHeader("Content-Length", cl);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    Readable.fromWeb(upstream.body).on("error", () => { try { res.destroy(); } catch {} }).pipe(res);
  } catch {
    res.status(502).json({ status: false, creator: CREATOR, error: "Video download failed." });
  }
});


// ── Downloader resolve (ported from PinterestDownloader, Flask) ──────────
// POST /api/resolve {input, bookmark?} — accepts a pin URL, pin.it short
// link, bare pin id, board URL, profile URL, or a plain search term, and
// returns the same {ok, type, title, pins[], bookmark} shape the
// downloader page expects. Also available as GET ?input=...
const PIN_ID_RE = /\/pin\/([A-Za-z0-9_-]+)/;

function isPinterestUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = (u.hostname || "").toLowerCase();
    return host === "pinterest.com" || host.endsWith(".pinterest.com");
  } catch { return false; }
}

function pathSegments(value) {
  try {
    return new URL(value).pathname.split("/").filter(Boolean);
  } catch { return []; }
}

function isPinItUrl(value) {
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") &&
      u.hostname.toLowerCase() === "pin.it";
  } catch { return false; }
}

function classifyInput(value) {
  const v = String(value).trim();
  if (/^\d+$/.test(v) || /^e1_[A-Za-z0-9_-]{8,}$/.test(v)) return "pin";
  if (isPinItUrl(v)) return "pin";
  if (isPinterestUrl(v)) {
    if (PIN_ID_RE.test(v)) return "pin";
    const segments = pathSegments(v);
    if (segments.length >= 2) return "board";
    if (segments.length === 1) return "profile";
  }
  return "search";
}

async function resolveShortUrl(value) {
  // pin.it short links 302 to the real pin URL — follow it to get the id.
  // Redirects are followed manually and every hop must stay on pin.it or
  // pinterest.com, so a crafted link cannot bounce the server elsewhere.
  let current = value;
  for (let hop = 0; hop <= 5; hop++) {
    if (!isPinItUrl(current) && !isPinterestUrl(current)) return null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(current, {
        headers: { "User-Agent": UA_MOBILE }, redirect: "manual", signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));
      try { res.body?.cancel()?.catch(() => {}); } catch {}
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return null;
        current = new URL(location, current).href;
        const m = PIN_ID_RE.exec(current);
        if (m && isPinterestUrl(current)) return m[1];
        continue;
      }
      const m = PIN_ID_RE.exec(res.url || current);
      if (m && isPinterestUrl(res.url || current)) return m[1];
      return null;
    } catch { return null; }
  }
  return null;
}

function simplifyPin(item, opts) {
  if (!item) return null;
  const isVideo = item.type === "video";
  let downloadUrl = null;
  if (isVideo) {
    // best mp4 format from the detail object, else the item original
    const mp4 = (item.video_formats || []).find((f) => f.url && f.url.includes(".mp4"));
    downloadUrl = (mp4 && mp4.url) || item.original || null;
  } else {
    downloadUrl = item.original || item.medium || item.thumb || null;
  }
  const ext = isVideo ? ".mp4" : (downloadUrl && downloadUrl.toLowerCase().endsWith(".gif") ? ".gif" : ".jpg");
  const o = opts || {};
  return {
    id: item.id,
    pin_id: item.id,
    title: item.title || "Untitled pin",
    pin_url: `https://www.pinterest.com/pin/${item.id}/`,
    thumbnail_url: item.thumb || item.medium || item.original || null,
    download_url: downloadUrl,
    is_video: isVideo,
    filename: cleanDownloadName({ query: o.query, title: item.title, number: o.number, ext }),
  };
}

async function handleResolve(req, res) {
  const body = req.method === "POST" ? (req.body || {}) : req.query;
  const value = String(body.input || "").trim();
  const pageSize = clampInt(body.page_size, 1, 50, 25);
  if (!value) return res.status(400).json({ ok: false, error: "No input provided" });

  const kind = classifyInput(value);
  try {
    if (kind === "pin") {
      let pinId = (PIN_ID_RE.exec(value) || [])[1] || (/^\d+$/.test(value) ? value : null);
      if (!pinId && isPinItUrl(value)) pinId = await resolveShortUrl(value);
      if (!pinId && /^e1_/.test(value)) pinId = value;
      if (!pinId) return res.status(404).json({ ok: false, error: "Cannot extract pin ID from URL" });
      const detail = await getPinDetail(pinId);
      const pin = simplifyPin(detail, { number: 1 });
      if (!pin) return res.status(404).json({ ok: false, error: "Pin not found" });
      return res.json({ ok: true, type: "pin", title: pin.title, pins: [pin], bookmark: null });
    }
    if (kind === "board") {
      const items = await searchByBoard(value, pageSize);
      if (!items.length) return res.status(404).json({ ok: false, error: "Board not found" });
      return res.json({ ok: true, type: "board", title: value, pins: items.map((it, i) => simplifyPin(it, { number: i + 1 })).filter(Boolean), bookmark: null });
    }
    if (kind === "profile") {
      const username = pathSegments(value)[0] || value;
      const items = await searchByUser(username, pageSize);
      if (!items.length) return res.status(404).json({ ok: false, error: "Profile not found" });
      return res.json({ ok: true, type: "profile", title: `@${username}`, pins: items.map((it, i) => simplifyPin(it, { number: i + 1 })).filter(Boolean), bookmark: null });
    }
    const items = await searchPinterest(value, pageSize);
    return res.json({ ok: true, type: "search", title: `Results for "${value}"`, pins: items.map((it, i) => simplifyPin(it, { query: value, number: i + 1 })).filter(Boolean), bookmark: null });
  } catch (err) {
    const msg = err.message || "Resolve failed";
    if (/pin not found/i.test(msg)) {
      return res.status(404).json({ ok: false, error: msg });
    }
    return res.status(502).json({ ok: false, error: msg });
  }
}

app.post("/api/resolve", express.json(), handleResolve);
app.get("/api/resolve", handleResolve);

// ── Flask-compatible direct download: /api/download?url=&filename= ───────
// Accepts Pinterest image (i.pinimg.com) and video (v.pinimg.com) URLs.
// If an /originals/ URL fails (e.g. throttled), falls back to the /736x/
// variant of the same file.
app.get("/api/download", async (req, res) => {
  const url = String(req.query.url || "").trim();
  let filename = String(req.query.filename || "download").replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "").slice(0, 120) || "download";
  // Never serve a raw pin id (`e1_…`) as the saved filename, even if a
  // caller passes one in — fall back to a generic clean name.
  if (/^e1_[A-Za-z0-9_-]+(\.[A-Za-z0-9]{2,5})?$/.test(filename)) {
    filename = `pinterest-pin${filename.includes(".") ? filename.slice(filename.lastIndexOf(".")) : ".jpg"}`;
  }
  if (!url) return badRequest(res, "The 'url' parameter is required.");
  if (!PINIMG_RE.test(url) && !PINVID_RE.test(url)) {
    return badRequest(res, "Only Pinterest image (i.pinimg.com) or video (v.pinimg.com) URLs are accepted.");
  }
  const tryFetch = async (u) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      return await fetch(u, { headers: { "User-Agent": UA_MOBILE, Referer: "https://www.pinterest.com/" }, signal: ctrl.signal }).finally(() => clearTimeout(timer));
    } catch { return null; }
  };
  let upstream = await tryFetch(url);
  if ((!upstream || !upstream.ok) && url.includes("/originals/")) {
    upstream = await tryFetch(url.replace("/originals/", "/736x/"));
  }
  if (!upstream || !upstream.ok || !upstream.body) {
    return res.status(502).json({ status: false, creator: CREATOR, error: `Download failed (status ${upstream ? upstream.status : "network"})` });
  }
  res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/octet-stream");
  const cl = upstream.headers.get("content-length");
  if (cl) res.setHeader("Content-Length", cl);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  Readable.fromWeb(upstream.body).on("error", () => { try { res.destroy(); } catch {} }).pipe(res);
});

function uint32LE(n) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n); return b; }
function uint16LE(n) { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(n); return b; }
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZipEntry(filename, data) {
  const fn = Buffer.from(filename);
  const now = new Date();
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const crc = crc32(data);
  const local = Buffer.concat([
    Buffer.from([0x50, 0x4B, 0x03, 0x04]),
    uint16LE(20), uint16LE(0), uint16LE(0),
    uint16LE(dosTime), uint16LE(dosDate),
    uint32LE(crc), uint32LE(data.length), uint32LE(data.length),
    uint16LE(fn.length), uint16LE(0),
    fn, data,
  ]);
  return { local, crc, size: data.length, fnBuf: fn, dosTime, dosDate };
}
function buildZip(entries) {
  const parts = [];
  const cdParts = [];
  let offset = 0;
  for (const e of entries) {
    const off = offset;
    parts.push(e.local);
    offset += e.local.length;
    cdParts.push(Buffer.concat([
      Buffer.from([0x50, 0x4B, 0x01, 0x02]),
      uint16LE(20), uint16LE(20), uint16LE(0), uint16LE(0),
      uint16LE(e.dosTime), uint16LE(e.dosDate),
      uint32LE(e.crc), uint32LE(e.size), uint32LE(e.size),
      uint16LE(e.fnBuf.length), uint16LE(0), uint16LE(0),
      uint16LE(0), uint16LE(0), uint32LE(0),
      uint32LE(off), e.fnBuf,
    ]));
  }
  const cd = Buffer.concat(cdParts);
  const eocd = Buffer.concat([
    Buffer.from([0x50, 0x4B, 0x05, 0x06]),
    uint16LE(0), uint16LE(0),
    uint16LE(entries.length), uint16LE(entries.length),
    uint32LE(cd.length), uint32LE(offset),
    uint16LE(0),
  ]);
  return Buffer.concat([...parts, cd, eocd]);
}

app.get("/api/pin/bulk", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const num = clampInt(req.query.num, 1, 500, 20);
  const items = await resolveItems(res, query, num + 10);
  if (!items) return;
  const images = items.filter(i => i.type === "image").slice(0, num);
  if (!images.length) return res.status(404).json({ status: false, creator: CREATOR, error: "No images found to download." });

  const BULK_MAX_FILE_BYTES = 25 * 1024 * 1024;
  const BULK_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
  let bulkTotal = 0;
  const fetched = [];
  for (let i = 0; i < images.length; i += 8) {
    const batch = await Promise.allSettled(images.slice(i, i + 8).map(async (item, j) => {
      const idx = i + j;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      const r = await fetch(item.original, { headers: { "User-Agent": UA_MOBILE }, signal: ctrl.signal }).finally(() => clearTimeout(timer));
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      if (Number(r.headers.get("content-length") || 0) > BULK_MAX_FILE_BYTES) throw new Error("image too large");
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > BULK_MAX_FILE_BYTES) throw new Error("image too large");
      bulkTotal += buf.length;
      if (bulkTotal > BULK_MAX_TOTAL_BYTES) throw new Error("bulk total too large");
      const safeExt = /^[a-z0-9]{2,5}$/i.test(item.ext || "") ? item.ext.toLowerCase() : "jpg";
      return { filename: `pinterest_${query.replace(/[^a-z0-9]/gi, "_").slice(0, 40)}_${idx + 1}.${safeExt}`, buf };
    }));
    fetched.push(...batch);
    if (bulkTotal > BULK_MAX_TOTAL_BYTES) break;
  }

  const successful = fetched.filter(r => r.status === "fulfilled").map(r => r.value);
  if (!successful.length) return res.status(502).json({ status: false, creator: CREATOR, error: "Failed to download any images." });

  const entries = successful.map(s => makeZipEntry(s.filename, s.buf));
  const zip = buildZip(entries);
  const safeQuery = query.replace(/[^a-z0-9]/gi, "_").slice(0, 40);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="pinterest_${safeQuery}.zip"`);
  res.setHeader("Content-Length", zip.length);
  res.send(zip);
});

app.get("/api/pin/collage", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return badRequest(res, "The 'query' parameter is required.");
  const perPage = DEFAULT_PER_PAGE;
  const pageHint = clampInt(req.query.page, 1, 50, 1);
  const target = Math.max(500, perPage * pageHint);
  const items = await resolveItems(res, query, target);
  if (!items) return;
  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const page = clampInt(req.query.page, 1, totalPages, 1);
  const start = (page - 1) * perPage;
  const slice = items.slice(start, start + perPage);
  try {
    const svg = await buildCollage(slice, query, page, totalPages, start + 1);
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=600, s-maxage=3600");
    res.send(svg);
  } catch {
    res.status(500).json({ status: false, creator: CREATOR, error: "Failed to generate collage." });
  }
});

app.get("/metrics", async (req, res) => {
  const uptimeSec = Math.floor((Date.now() - startTime) / 1000);
  res.json({
    status: true, creator: CREATOR,
    uptime_seconds: uptimeSec,
    requests_total: requestCount,
    errors_total: errorCount,
    cache_backend: process.env.REDIS_URL ? "redis" : "memory",
    proxy_pool_size: getProxyList().length,
    rate_limit_enabled: rateLimitEnabled(),
    node_version: process.version,
    memory_mb: +(process.memoryUsage().rss / 1024 / 1024).toFixed(1),
  });
});

app.use("/api", (req, res) => res.status(404).json({ status: false, creator: CREATOR, error: "Endpoint not found." }));
app.use((req, res) => {
  if (req.method === "GET" || req.method === "HEAD") {
    return res.status(404).sendFile(path.join(__dirname, "..", "public", "404.html"));
  }
  return res.status(404).json({ status: false, creator: CREATOR, error: "Not found." });
});
app.use((err, req, res, next) => {
  const status = err && (err.status || err.statusCode);
  if (status === 400 || err?.type === "entity.parse.failed") {
    return res.status(400).json({ status: false, creator: CREATOR, error: "Invalid JSON body." });
  }
  if (status === 413 || err?.type === "entity.too.large") {
    return res.status(413).json({ status: false, creator: CREATOR, error: "Request body too large." });
  }
  console.error(err);
  res.status(500).json({ status: false, creator: CREATOR, error: "Internal server error." });
});

module.exports = app;
