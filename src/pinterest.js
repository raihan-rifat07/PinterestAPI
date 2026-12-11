"use strict";

const https = require("https");

const UA_MOBILE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const UA_DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const EXTRA_UAS = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
];

const agent = new https.Agent({
  keepAlive: true,
  maxSockets: 100,
  maxFreeSockets: 50,
  timeout: 30000,
});

class LRUCache {
  constructor(maxSize) {
    this.cache = new Map();
    this.maxSize = maxSize;
  }
  set(key, value) {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, value);
    if (this.cache.size > this.maxSize)
      this.cache.delete(this.cache.keys().next().value);
  }
  get(key) {
    if (!this.cache.has(key)) return null;
    const v = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, v);
    return v;
  }
  has(key) {
    return this.cache.has(key);
  }
}

const CACHE_TTL_MS = 7 * 60 * 1000;
const CACHE_MAX = 500;
const DEFAULT_TARGET = 1500;
const MAX_TARGET_CEILING = 50000;
const DEFAULT_DEADLINE_MS = parseInt(process.env.SEARCH_DEADLINE_MS, 10) || 7000;
const cache = new LRUCache(CACHE_MAX);

let activeRequests = 0;
const MAX_CONCURRENT = 20;

async function acquireSemaphore(timeoutMs = 30000) {
  const start = Date.now();
  while (activeRequests >= MAX_CONCURRENT) {
    // Without a cap, a full semaphore (e.g. slots held by stalled upstream
    // reads) would block the caller forever — and a stuck unlimited walk
    // would never emit done. Fail the single fetch instead; callers treat
    // it as an empty page and the walk ends gracefully.
    if (Date.now() - start > timeoutMs) throw new Error("semaphore wait timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
  activeRequests++;
}
function releaseSemaphore() {
  activeRequests--;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const IMAGE_RE =
  /https:\/\/i\.pinimg\.com\/(236x|474x|564x|736x|170x|originals)\/([0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8,64})\.(jpg|jpeg|png|webp|gif)/gi;

const VID_THUMB_RE =
  /https:\/\/i\.pinimg\.com\/videos\/thumbnails\/[^"'<>\s]+\.jpg/gi;

function buildItem(file, ext) {
  return {
    id: file,
    type: "image",
    thumb: `https://i.pinimg.com/236x/${file}.${ext}`,
    medium: `https://i.pinimg.com/736x/${file}.${ext}`,
    original: `https://i.pinimg.com/originals/${file}.${ext}`,
    ext,
    duration: null,
    formats: null,
  };
}

function buildVideoItem({ url, hlsUrl, thumbnail, duration }) {
  const segments = url.split("/");
  const filename = segments[segments.length - 1].replace(/\.(mp4|m3u8).*$/, "");
  const id = filename.replace(/_\d+w$/, "");
  const formats = [];
  if (url) formats.push(url.includes(".m3u8") ? "hls" : "mp4");
  if (hlsUrl && hlsUrl !== url) formats.push("hls");
  return {
    id,
    type: "video",
    thumb: thumbnail || null,
    medium: thumbnail || null,
    original: url,
    ext: url.includes(".m3u8") ? "m3u8" : "mp4",
    duration: duration || null,
    formats,
  };
}

// ── Cookies ────────────────────────────────────────────────────────────────

function parseCookies(setCookieHeaders) {
  const jar = {};
  for (const line of setCookieHeaders) {
    const pair = line.split(";", 1)[0];
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function getSetCookies(res) {
  if (typeof res.headers.getSetCookie === "function")
    return res.headers.getSetCookie();
  const s = res.headers.get("set-cookie");
  return s ? [s] : [];
}

// ── Fetch ──────────────────────────────────────────────────────────────────

const { nextDispatcher } = require("./proxy");

async function fetchWithTimeout(url, options, timeout = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  await acquireSemaphore();
  try {
    const dispatcher = nextDispatcher();
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      agent,
      cache: "no-store",
      ...(dispatcher ? { dispatcher } : {}),
    });
  } finally {
    clearTimeout(timer);
    releaseSemaphore();
  }
}

// Read a response body with a timeout. fetch()'s signal only covers the
// headers — a stalled body would otherwise hang the caller forever (this
// stalled the unlimited walk mid-pagination: no more batches, no done).
const MAX_BODY_BYTES = 16 * 1024 * 1024;
async function readBodyWithTimeout(res, ms, asJson) {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) {
    try { res.body?.cancel()?.catch(() => {}); } catch {}
    throw new Error(`upstream body too large (${declared} bytes)`);
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      // NB: cancel() on a LOCKED stream (a res.text()/res.json() read is
      // in flight) does not throw synchronously — it returns a REJECTED
      // promise. An unhandled rejection crashes the whole Node process
      // (this killed the live service on 2026-12-04: ERR_INVALID_STATE
      // "ReadableStream is locked" at pinterest.js:170, instance
      // restarted). Swallow the rejection, and skip the cancel entirely
      // when the stream is already locked.
      try {
        if (res.body && typeof res.body.cancel === "function" && !res.body.locked) {
          const p = res.body.cancel();
          if (p && typeof p.catch === "function") p.catch(() => {});
        }
      } catch {}
      reject(new Error("body read timeout"));
    }, ms);
  });
  try {
    return await Promise.race([asJson ? res.json() : res.text(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// ── Fetch a search page as HTML (cookies + embedded state) ─────────────────
async function fetchSearchPage(query, userAgent) {
  const url = `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`;
  try {
    const res = await fetchWithTimeout(url, {
      headers: {
        "User-Agent": userAgent,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Cache-Control": "no-cache",
        Referer: "https://www.pinterest.com/",
      },
    }, 20000);
    const html = await readBodyWithTimeout(res, 20000, false);
    const cookies = parseCookies(getSetCookies(res));
    if (!res.ok) console.error(`fetchSearchPage: HTTP ${res.status}`);
    return { html, cookies };
  } catch (err) {
    console.error("fetchSearchPage error:", err.message);
    return { html: "", cookies: {} };
  }
}

// ── Fetch one JSON page of search results via BaseSearchResource ───────────
async function fetchPinsPage(query, bookmark, cookies, csrfToken, scope = "pins") {
  const sourceUrl = `/search/${scope}/?q=${encodeURIComponent(query)}`;
  const options = {
    query, scope, page_size: 25,
    bookmarks: bookmark ? [bookmark] : [],
    redux_normalize_feed: true, no_fetch_context_on_feed: false,
  };
  try {
    const res = await fetchWithTimeout(
      `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(JSON.stringify({ options, context: {} }))}`,
      {
        headers: {
          "User-Agent": UA_MOBILE,
          Accept: "application/json, text/javascript, */*, q=0.01",
          "Accept-Language": "en-US,en;q=0.9",
          "X-Requested-With": "XMLHttpRequest",
          "X-Pinterest-AppState": "active",
          "X-Pinterest-PWS-Handler": "www/search/[scope].js",
          "X-Pinterest-Source-Url": sourceUrl,
          ...(csrfToken ? { "X-CSRFToken": csrfToken } : {}),
          ...(cookies ? { Cookie: cookieHeader(cookies) } : {}),
          Referer: `https://www.pinterest.com${sourceUrl}`,
        },
      },
      20000
    );
    if (!res.ok) {
      console.error(`fetchPinsPage: HTTP ${res.status}`);
      return { items: [], bookmark: null };
    }
    const json = await readBodyWithTimeout(res, 15000, true);

    let rawPins = [];
    let nextBookmark = null;

    // Try resource_response
    if (json.resource_response) {
      const rr = json.resource_response;
      nextBookmark = rr.bookmark;
      const data = rr.data;
      if (Array.isArray(data)) rawPins = data;
      else if (Array.isArray(data?.results)) { rawPins = data.results; nextBookmark = nextBookmark || data.bookmark; }
      else if (Array.isArray(data?.pins)) rawPins = data.pins;
    } else if (json.data) {
      nextBookmark = json.bookmark;
      rawPins = Array.isArray(json.data) ? json.data : (json.data.results || []);
    } else if (json.results) {
      rawPins = json.results;
      nextBookmark = json.bookmark;
    }

    const items = rawPins.map(itemFromPin).filter(Boolean);
    const bm = nextBookmark && nextBookmark !== "-end-" ? nextBookmark : null;

    const videoCount = items.filter((i) => i.type === "video").length;
    if (items.length > 0)
      console.log(`fetchPinsPage: ${items.length} items (${videoCount} videos), bm=${!!bm}`);

    return { items, bookmark: bm };
  } catch (err) {
    console.error("fetchPinsPage error:", err.message);
    return { items: [], bookmark: null };
  }
}

// ── Fetch initial page + first API call ───────────────────────────────────

async function fetchInitialSession(query, ua) {
  const { html, cookies } = await fetchSearchPage(query, ua);
  const csrfToken = extractCsrfToken(html, cookies);

  const items = [];
  let bookmark = null;
  let gotFromState = false;

  // Try __INITIAL_STATE__ first
  const state = parseInitialState(html);
  const { pins, bookmark: stateBm } = extractPinsFromState(state);

  if (pins.length > 0) {
    for (const pin of pins) {
      const item = itemFromPin(pin);
      if (item) items.push(item);
    }
    bookmark = stateBm;
    gotFromState = true;
    const vc = items.filter((i) => i.type === "video").length;
    console.log(`State parse: ${items.length} items (${vc} videos)`);
  }

  // If state parse fails or yields no bookmark, hit API for first page
  if (!bookmark) {
    const page = await fetchPinsPage(query, null, cookies, csrfToken);
    for (const item of page.items) {
      if (!items.some((i) => i.id === item.id)) items.push(item);
    }
    bookmark = page.bookmark;
  }

  if (!gotFromState && items.length === 0) {
    // Last resort: HTML regex (images only)
    items.push(...extractItemsFromHtml(html));
  }

  return { items, cookies, csrfToken, bookmark };
}

// ── Paginate a session ────────────────────────────────────────────────────

async function paginateSession(query, session, seen, merged, target, maxPages = 8, deadlineAt = Infinity) {
  let bm = session.bookmark;
  let pages = 0;

  while (bm && merged.length < target && pages < maxPages && Date.now() < deadlineAt) {
    const { items, bookmark: next } = await fetchPinsPage(
      query, bm, session.cookies, session.csrfToken
    );

    let added = 0;
    for (const item of items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
        added++;
      }
    }

    console.log(`Pagination page ${pages + 1}: +${added} → ${merged.length} total`);
    bm = next;
    pages++;
  }
}

// ── Strategy: parallel initial page fetches ───────────────────────────────

const searchSessions = new Map();

async function parallelInitialSearch(query, seen, merged, onSession) {
  const UAS = [UA_MOBILE, UA_DESKTOP, EXTRA_UAS[0], EXTRA_UAS[2]];

  // Merge each session as soon as it lands (instead of waiting for all four)
  // so a progressive caller can render the first results early.
  const sessions = [];
  const promises = UAS.map((ua) => fetchInitialSession(query, ua));
  for (const p of promises) {
    p.then((session) => {
      for (const item of session.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
      if (session.bookmark) sessions.push(session);
      if (typeof onSession === "function") onSession(merged.length, sessions.length);
    }).catch(() => {});
  }
  await Promise.allSettled(promises);

  const vc = merged.filter((i) => i.type === "video").length;
  console.log(`Strategy 1: ${merged.length} items (${vc} videos), ${sessions.length} sessions`);
  return sessions;
}

// ── Strategy: RSS (image fallback) ───────────────────────────────────────

async function searchRSS(query) {
  const items = [];
  const seen = new Set();
  try {
    const rssUrls = [
      `https://www.pinterest.com/rss/pins/?q=${encodeURIComponent(query)}`,
      `https://www.pinterest.com/rss/pins/?q=${encodeURIComponent(query)}&page_size=250`,
    ];
    const responses = await Promise.all(
      rssUrls.map(async (u) => {
        const r = await fetchWithTimeout(u, {
          headers: { "User-Agent": UA_DESKTOP, Accept: "application/rss+xml", "Cache-Control": "no-cache" },
        }, 10000);
        return r.ok ? readBodyWithTimeout(r, 8000, false).catch(() => "") : "";
      })
    );
    for (const xml of responses) {
      const matches = xml.match(/<media:content url="([^"]+)"/g) || [];
      for (const m of matches) {
        const u = m.match(/url="([^"]+)"/);
        if (!u) continue;
        const idM = u[1].match(/\/originals\/([0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8,64})/i);
        if (idM && !seen.has(idM[1])) {
          seen.add(idM[1]);
          items.push(buildItem(idM[1], "jpg"));
        }
      }
    }
    console.log(`Strategy 2 (RSS): ${items.length} items`);
  } catch (err) {
    console.error("RSS error:", err.message);
  }
  return items;
}

// ── Strategy: GraphQL (video-aware) ──────────────────────────────────────

async function searchGraphQL(query) {
  const items = [];
  const seen = new Set();
  const pages = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      fetchWithTimeout(
        "https://www.pinterest.com/_/graphql/",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": UA_MOBILE,
            Accept: "application/json",
            "Cache-Control": "no-cache",
          },
          body: JSON.stringify({
            operationName: "SearchQuery",
            variables: { query, page_size: 250 },
            query: `query SearchQuery($query:String!,$page_size:Int){searchPins(query:$query,page_size:$page_size){results{id images{orig{url}736x{url}474x{url}}videos{video_list{V_1080P{url duration thumbnail}V_720P{url duration thumbnail}V_480P{url duration}V_360P{url duration}}}}bookmark}}`,
          }),
        },
        15000
      ).then((r) => (r.ok ? readBodyWithTimeout(r, 10000, true).catch(() => null) : null))
    )
  );
  for (const r of pages) {
    if (r.status !== "fulfilled" || !r.value) continue;
    const results = r.value?.data?.searchPins?.results || [];
    for (const pin of results) {
      const item = itemFromPin(pin);
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }
  console.log(`Strategy 3 (GraphQL): ${items.length} items`);
  return items;
}

async function runFallbackStrategies(query, seen, merged) {
  const collect = (arr) => {
    for (const item of arr)
      if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
  };

  if (merged.length < 450) {
    console.log("Strategy 4: Query variations via API");
    const vars = [`${query} aesthetic`, `${query} 4k`, `${query} wallpaper`, `${query} beautiful`, `${query} trending`];
    const results = await Promise.allSettled(
      vars.map((v) => fetchPinsPage(v, null, {}, null).then((r) => r.items))
    );
    for (const r of results)
      if (r.status === "fulfilled") collect(r.value);
    console.log(`Strategy 4: ${merged.length} items`);
  }

  if (merged.length < 500) {
    console.log("Strategy 5: HTML regex fallback");
    const results = await Promise.allSettled(
      EXTRA_UAS.map((ua) => fetchSearchPage(query, ua).then((r) => extractItemsFromHtml(r.html)))
    );
    for (const r of results)
      if (r.status === "fulfilled") collect(r.value);
    console.log(`Strategy 5: ${merged.length} items`);
  }
}

async function searchPinterest(query, target = DEFAULT_TARGET) {
  const key = query.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS && hit.items.length >= Math.min(target, 100)) {
    const vc = hit.items.filter((i) => i.type === "video").length;
    console.log(`Cache hit: ${hit.items.length} items (${vc} videos)`);
    return hit.items.slice(0, target);
  }

  console.log(`\nSearching: "${query}" (target: ${target})`);

  const seen = new Set();
  const merged = [];
  let sessions = [];

  const minTarget = Math.min(target, 200);

  

  const strat1 = (async () => {
    sessions = await parallelInitialSearch(query, seen, merged);
    if (merged.length >= minTarget) return;
    throw new Error("need more");
  })();

  const strat2 = (async () => {
    await sleep(600);
    const items = await searchRSS(query);
    for (const item of items)
      if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
    if (merged.length >= minTarget) return;
    throw new Error("need more");
  })();

  const strat3 = (async () => {
    await sleep(1200);
    const items = await searchGraphQL(query);
    for (const item of items)
      if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
  })();

  const timeout = new Promise((resolve) =>
    setTimeout(() => { console.log("Race timeout"); resolve(); }, 5000)
  );

  await Promise.race([
    Promise.any([strat1, strat2, strat3]).catch(() => {}),
    timeout,
  ]);

  const vc0 = merged.filter((i) => i.type === "video").length;
  console.log(`Race done: ${merged.length} items (${vc0} videos)`);

  // Videos live under scope "videos" — fetch one page in parallel so the
  // video filter actually returns videos (verified live: 24 results/page).
  const videoPromise = fetchPinsPage(query, null, {}, null, "videos").catch(() => ({ items: [], bookmark: null }));

  if (merged.length < target && sessions.length > 0) {
    const [videoPage] = await Promise.all([
      videoPromise,
      Promise.all(
        sessions.slice(0, 3).map((s) =>
          paginateSession(query, s, seen, merged, target)
        )
      ),
    ]);
    for (const item of videoPage.items) {
      if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
    }
  } else {
    const videoPage = await videoPromise;
    for (const item of videoPage.items) {
      if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
    }
  }

  
  if (merged.length < 300) {
    await runFallbackStrategies(query, seen, merged);
  }

  const vcFinal = merged.filter((i) => i.type === "video").length;
  console.log(`\nFinal: ${merged.length} items (${vcFinal} videos)`);

  cache.set(key, { at: Date.now(), items: [...merged] });
  return merged.slice(0, target);
}

async function searchByBoard(boardUrl, target = 200) {
  const cacheKey = "board:" + boardUrl.trim().toLowerCase();
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.items.slice(0, target);

  // SSRF guard: a full URL must be a Pinterest URL — fetching an arbitrary
  // user-supplied URL here let callers make the server GET localhost /
  // internal addresses. A bare "user/board" path is resolved on Pinterest.
  let fullUrl;
  if (/^https?:\/\//i.test(boardUrl.trim())) {
    let u;
    try { u = new URL(boardUrl.trim()); } catch { throw new Error("Invalid board URL."); }
    const host = u.hostname.toLowerCase();
    if (host !== "pinterest.com" && !host.endsWith(".pinterest.com")) {
      throw new Error("Board URL must be a pinterest.com URL.");
    }
    fullUrl = u.href;
  } else {
    fullUrl = `https://www.pinterest.com/${boardUrl.trim().replace(/^\//, "")}`;
  }
  const { html, cookies } = await fetchPage(fullUrl, UA_DESKTOP);
  const csrfToken = extractCsrfToken(html, cookies);
  const items = []; const seen = new Set();

  const state = parseInitialState(html);
  const { pins, bookmark: stateBm } = extractPinsFromState(state);
  for (const pin of pins) { const item = itemFromPin(pin); if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); } }

  let boardId = null;
  const m1 = html.match(/"board_id"\s*:\s*"(\d+)"/); if (m1) boardId = m1[1];
  if (!boardId) { const m2 = html.match(/"id"\s*:\s*"(\d+)"[^}]{0,200}"type"\s*:\s*"board"/s); if (m2) boardId = m2[1]; }

  if (boardId) {
    let bookmark = stateBm; let pages = 0;
    do {
      const opts = { board_id: boardId, page_size: 250, redux_normalize_feed: true };
      if (bookmark) opts.bookmarks = [bookmark];
      const bfUrl = `https://www.pinterest.com/resource/BoardFeedResource/get/?source_url=${encodeURIComponent(fullUrl)}&data=${encodeURIComponent(JSON.stringify({ options: opts, context: {} }))}`;
      const res = await fetchWithTimeout(bfUrl, { headers: { "User-Agent": UA_MOBILE, Accept: "application/json", "X-Requested-With": "XMLHttpRequest", ...(csrfToken ? { "X-CSRFToken": csrfToken } : {}), ...(cookies ? { Cookie: cookieHeader(cookies) } : {}), Referer: fullUrl } }, 20000).catch(() => null);
      if (!res || !res.ok) break;
      const json = await readBodyWithTimeout(res, 15000, true).catch(() => ({}));
      const rr = json.resource_response; const rawPins = Array.isArray(rr?.data) ? rr.data : [];
      for (const pin of rawPins) { const item = itemFromPin(pin); if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); } }
      bookmark = rr?.bookmark && rr.bookmark !== "-end-" ? rr.bookmark : null; pages++;
    } while (bookmark && items.length < target && pages < 6);
  }
  if (items.length === 0) items.push(...extractItemsFromHtml(html));
  cache.set(cacheKey, { at: Date.now(), items: [...items] });
  return items.slice(0, target);
}

async function searchByUser(username, target = 200) {
  const cacheKey = "user:" + username.trim().toLowerCase();
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.items.slice(0, target);

  const profileUrl = `https://www.pinterest.com/${encodeURIComponent(username.replace(/^@/, ""))}/`;
  const { html, cookies } = await fetchPage(profileUrl, UA_DESKTOP);
  const csrfToken = extractCsrfToken(html, cookies);
  const items = []; const seen = new Set();

  const state = parseInitialState(html);
  const { pins, bookmark: stateBm } = extractPinsFromState(state);
  for (const pin of pins) { const item = itemFromPin(pin); if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); } }

  let userId = null;
  const mu = html.match(/"user_id"\s*:\s*"(\d+)"/); if (mu) userId = mu[1];

  if (userId) {
    let bookmark = stateBm; let pages = 0;
    do {
      const opts = { user_id: userId, username, page_size: 250, redux_normalize_feed: true };
      if (bookmark) opts.bookmarks = [bookmark];
      const upUrl = `https://www.pinterest.com/resource/UserPinsResource/get/?source_url=${encodeURIComponent(profileUrl)}&data=${encodeURIComponent(JSON.stringify({ options: opts, context: {} }))}`;
      const res = await fetchWithTimeout(upUrl, { headers: { "User-Agent": UA_MOBILE, Accept: "application/json", "X-Requested-With": "XMLHttpRequest", ...(csrfToken ? { "X-CSRFToken": csrfToken } : {}), ...(cookies ? { Cookie: cookieHeader(cookies) } : {}), Referer: profileUrl } }, 20000).catch(() => null);
      if (!res || !res.ok) break;
      const json = await readBodyWithTimeout(res, 15000, true).catch(() => ({}));
      const rr = json.resource_response; const rawPins = Array.isArray(rr?.data) ? rr.data : [];
      for (const pin of rawPins) { const item = itemFromPin(pin); if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); } }
      bookmark = rr?.bookmark && rr.bookmark !== "-end-" ? rr.bookmark : null; pages++;
    } while (bookmark && items.length < target && pages < 5);
  }
  if (items.length === 0) items.push(...extractItemsFromHtml(html));
  cache.set(cacheKey, { at: Date.now(), items: [...items] });
  return items.slice(0, target);
}

async function getRelatedPins(pinId, count = 50) {
  const cacheKey = "related:" + pinId;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.items.slice(0, count);
  const sourceUrl = `/pin/${pinId}/`;
  const opts = { pin_id: pinId, add_vase: true, redux_normalize_feed: true, page_size: Math.min(count, 100) };
  const url = `https://www.pinterest.com/resource/RelatedPinFeedResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(JSON.stringify({ options: opts, context: {} }))}`;
  const items = [];
  try {
    const res = await fetchWithTimeout(url, { headers: { "User-Agent": UA_MOBILE, Accept: "application/json", "X-Requested-With": "XMLHttpRequest", Referer: `https://www.pinterest.com${sourceUrl}` } }, 15000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await readBodyWithTimeout(res, 15000, true);
    const rawPins = json?.resource_response?.data || [];
    const seen = new Set();
    for (const pin of rawPins) { const item = itemFromPin(pin); if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); } }
  } catch (err) { console.error("getRelatedPins:", err.message); }
  cache.set(cacheKey, { at: Date.now(), items: [...items] });
  return items.slice(0, count);
}

const TREND_CACHE = { at: 0, topics: [], source: "static-fallback" };
const TREND_TTL = 30 * 60 * 1000;
const STATIC_TRENDS = [
  { topic: "anime wallpaper", category: "Art" }, { topic: "aesthetic room", category: "Home" },
  { topic: "cute cat", category: "Animals" }, { topic: "nature 4k", category: "Nature" },
  { topic: "minimalist design", category: "Design" }, { topic: "fashion outfit", category: "Fashion" },
  { topic: "dark academia", category: "Aesthetic" }, { topic: "flower photography", category: "Photography" },
  { topic: "abstract art", category: "Art" }, { topic: "sports cars", category: "Cars" },
  { topic: "gaming setup", category: "Tech" }, { topic: "cozy interior", category: "Home" },
  { topic: "sunset landscape", category: "Nature" }, { topic: "manga art", category: "Art" },
  { topic: "travel photography", category: "Travel" }, { topic: "neon city", category: "Urban" },
];
async function getTrendingTopics() {
  if (TREND_CACHE.topics.length && Date.now() - TREND_CACHE.at < TREND_TTL) {
    return { topics: TREND_CACHE.topics, source: TREND_CACHE.source };
  }
  const topics = [];
  try {
    const { html } = await fetchPage("https://www.pinterest.com/ideas/", UA_DESKTOP);
    const seen = new Set();
    for (const m of html.matchAll(/"term"\s*:\s*"([^"]{4,60})"/g)) {
      if (!seen.has(m[1]) && topics.length < 20) { topics.push({ topic: m[1], category: "Trending" }); seen.add(m[1]); }
    }
  } catch (err) { console.error("getTrendingTopics:", err.message); }
  const source = topics.length >= 6 ? "pinterest" : "static-fallback";
  const final = source === "pinterest" ? topics.slice(0, 20) : STATIC_TRENDS;
  TREND_CACHE.at = Date.now(); TREND_CACHE.topics = final; TREND_CACHE.source = source;
  return { topics: final, source };
}

async function fetchResourceGet(resourceName, sourceUrl, options, extraHeaders = {}) {
  const url =
    `https://www.pinterest.com/resource/${resourceName}/get/` +
    `?source_url=${encodeURIComponent(sourceUrl)}` +
    `&data=${encodeURIComponent(JSON.stringify({ options, context: {} }))}` +
    `&_=${Date.now()}`;
  const res = await fetchWithTimeout(url, {
    headers: {
      "User-Agent": UA_MOBILE,
      Accept: "application/json, text/javascript, */*, q=0.01",
      "Accept-Language": "en-US,en;q=0.9",
      "X-Requested-With": "XMLHttpRequest",
      "X-Pinterest-AppState": "active",
      ...extraHeaders,
      Referer: `https://www.pinterest.com${sourceUrl}`,
    },
  }, 20000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await readBodyWithTimeout(res, 15000, true);
  const rr = json.resource_response || {};
  if (rr.status && rr.status !== "success") {
    throw new Error(rr.message || (rr.error && rr.error.message) || "resource error");
  }
  return {
    data: rr.data,
    bookmark: rr.bookmark && rr.bookmark !== "-end-" ? rr.bookmark : null,
    raw: rr,
  };
}

// ── Fetch any Pinterest page as HTML ───────────────────────────────────────
async function fetchPage(url, ua) {
  const res = await fetchWithTimeout(url, {
    headers: {
      "User-Agent": ua,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      "Cache-Control": "no-cache",
    },
  }, 20000);
  const html = await readBodyWithTimeout(res, 20000, false);
  return { html, cookies: parseCookies(getSetCookies(res)), status: res.status };
}

// ── CSRF token ─────────────────────────────────────────────────────────────
function extractCsrfToken(html, cookies) {
  if (cookies && cookies.csrftoken) return cookies.csrftoken;
  if (typeof html === "string") {
    const m = html.match(/"csrfToken"\s*:\s*"([^"]+)"/) || html.match(/csrftoken=([A-Za-z0-9_-]+)/);
    if (m) return m[1];
  }
  return null;
}

// ── Embedded Redux state ───────────────────────────────────────────────────
function parseInitialState(html) {
  if (!html || typeof html !== "string") return {};
  const patterns = [
    /<script id="__PWS_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
    /<script id="__INITIAL_STATE__" type="application\/json">([\s\S]*?)<\/script>/,
    /<script id="__PWS_INITIAL_PROPS__" type="application\/json">([\s\S]*?)<\/script>/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (!m) continue;
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && parsed.initialReduxState) return parsed.initialReduxState;
      return parsed || {};
    } catch { /* try next pattern */ }
  }
  return {};
}

function extractPinsFromState(state) {
  const pins = [];
  const seen = new Set();
  let bookmark = null;
  if (!state || typeof state !== "object") return { pins, bookmark };

  // Fast path: redux pins dict (id -> pin)
  if (state.pins && typeof state.pins === "object") {
    for (const p of Object.values(state.pins)) {
      if (p && typeof p === "object" && p.id && !seen.has(String(p.id))) {
        seen.add(String(p.id));
        pins.push(p);
      }
    }
  }

  // Slow path: walk the whole state for pin objects
  if (pins.length === 0) {
    const collect = (obj) => {
      if (!obj || typeof obj !== "object") return;
      if (Array.isArray(obj)) { for (const v of obj) collect(v); return; }
      if (obj.type === "pin" && obj.id && obj.images) {
        const k = String(obj.id);
        if (!seen.has(k)) { seen.add(k); pins.push(obj); }
        return;
      }
      for (const v of Object.values(obj)) collect(v);
    };
    collect(state);
  }

  const findBm = (obj, depth = 0) => {
    if (!obj || typeof obj !== "object" || depth > 4) return null;
    if (typeof obj.bookmark === "string" && obj.bookmark && obj.bookmark !== "-end-") return obj.bookmark;
    if (Array.isArray(obj.bookmarks) && obj.bookmarks[0]) return obj.bookmarks[0];
    for (const v of Object.values(obj)) {
      const b = findBm(v, depth + 1);
      if (b) return b;
    }
    return null;
  };
  bookmark = findBm(state);
  return { pins, bookmark };
}

// ── HTML regex fallback (images only) ──────────────────────────────────────
function extractItemsFromHtml(html) {
  const items = [];
  const seen = new Set();
  if (!html || typeof html !== "string") return items;
  IMAGE_RE.lastIndex = 0;
  for (const m of html.matchAll(IMAGE_RE)) {
    const file = m[2];
    const ext = (m[3] || "jpg").toLowerCase();
    if (!seen.has(file)) {
      seen.add(file);
      items.push(buildItem(file, ext));
    }
  }
  return items;
}

// ── Raw pin -> API item ────────────────────────────────────────────────────
function textVal(v) {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "object") {
    if (typeof v.text === "string") return v.text.trim() || null;
    if (Array.isArray(v.args)) return v.args.filter(Boolean).join(" ").trim() || null;
  }
  return null;
}

function storyVideo(pin) {
  try {
    const pages = (pin.story_pin_data && pin.story_pin_data.pages) || [];
    for (const page of pages) {
      for (const block of page.blocks || []) {
        const v = block && block.video;
        if (v && v.video_list) return v;
      }
    }
  } catch { /* ignore */ }
  return null;
}

function videoFormatsOf(videoList) {
  const out = [];
  for (const [quality, v] of Object.entries(videoList || {})) {
    if (v && typeof v === "object" && v.url) {
      out.push({
        quality,
        url: v.url,
        width: v.width || null,
        height: v.height || null,
        duration: v.duration || null,
        thumbnail: v.thumbnail || null,
      });
    }
  }
  // Prefer direct MP4 over HLS, then widest first
  const isMp4 = (u) => u.includes(".mp4");
  out.sort((a, b) => {
    if (isMp4(a.url) !== isMp4(b.url)) return isMp4(a.url) ? -1 : 1;
    return (b.width || 0) - (a.width || 0);
  });
  return out;
}

function itemFromPin(pin) {
  if (!pin || typeof pin !== "object" || !pin.id) return null;
  if (pin.type && pin.type !== "pin") return null;

  const images = pin.images || {};
  const pick = (keys) => {
    for (const k of keys) {
      const v = images[k];
      if (v && v.url) return v;
    }
    return null;
  };
  const realOrig = pick(["orig"]);
  const orig = realOrig || pick(["736x", "474x", "564x", "236x", "170x"]);
  let largest = null;
  for (const v of Object.values(images)) {
    if (v && v.url && (v.width || 0) >= ((largest && largest.width) || 0)) largest = v;
  }

  // Video: videos.video_list first, then story-pin blocks
  const videoList = (pin.videos && pin.videos.video_list) || (storyVideo(pin) && storyVideo(pin).video_list) || {};
  const formats = videoFormatsOf(videoList);
  const bestVideo = formats[0] || null;
  const isVideo = Boolean(pin.is_video) || formats.length > 0;

  const agg = (pin.aggregated_pin_data && pin.aggregated_pin_data.aggregated_stats) || {};
  let reactionCount = 0;
  for (const v of Object.values(pin.reaction_counts || {})) {
    if (typeof v === "number") reactionCount += v;
  }

  // Pinterest no longer sends an "orig" image variant in search results
  // (only 170x/236x/474x/736x). The original file lives at the same path
  // under /originals/ — verified live (200) — so synthesize it.
  let original = null;
  if (isVideo) original = bestVideo && bestVideo.url;
  else if (realOrig && realOrig.url) original = realOrig.url;
  if (!isVideo && !original) {
    const sized = pick(["736x", "474x", "236x", "170x"]);
    if (sized && sized.url) {
      const m = sized.url.match(/^https:\/\/i\.pinimg\.com\/[^/]+\/(.+)$/);
      original = m ? `https://i.pinimg.com/originals/${m[1]}` : sized.url;
    }
  }
  if (!original) return null;

  const pinnerRaw = pin.pinner || pin.creator || {};
  const pinner = pinnerRaw.username
    ? {
        id: pinnerRaw.id != null ? String(pinnerRaw.id) : null,
        username: pinnerRaw.username,
        full_name: pinnerRaw.full_name || pinnerRaw.username,
        image_url: pinnerRaw.image_medium_url || pinnerRaw.image_large_url || null,
        // Templates read `avatar` — same real URL, no second fetch.
        avatar: pinnerRaw.image_medium_url || pinnerRaw.image_large_url || null,
      }
    : null;
  const boardRaw = pin.board || {};
  const board = boardRaw.id || boardRaw.name
    ? {
        id: boardRaw.id != null ? String(boardRaw.id) : null,
        name: boardRaw.name || null,
        url: boardRaw.url
          ? (boardRaw.url.startsWith("http")
              ? boardRaw.url
              : `https://www.pinterest.com${boardRaw.url.startsWith("/") ? boardRaw.url : "/" + boardRaw.url}`)
          : null,
      }
    : null;

  const ext = isVideo
    ? (bestVideo && bestVideo.url.includes(".m3u8") ? "m3u8" : "mp4")
    : ((orig && orig.url.split(".").pop().split("?")[0]) || "jpg").toLowerCase();

  return {
    id: String(pin.id),
    type: isVideo ? "video" : "image",
    thumb: (images["236x"] && images["236x"].url) || (bestVideo && bestVideo.thumbnail) || original,
    medium: (images["736x"] && images["736x"].url) || (bestVideo && bestVideo.thumbnail) || original,
    original,
    width: (largest && largest.width) || pin.image_width || null,
    height: (largest && largest.height) || pin.image_height || null,
    duration: (bestVideo && bestVideo.duration) || null,
    formats: isVideo ? formats.map((f) => f.quality) : null,
    video_formats: isVideo ? formats : null,
    ext,
    title: textVal(pin.title) || textVal(pin.grid_title),
    description: textVal(pin.description) || textVal(pin.closeup_description),
    link: pin.link || null,
    domain: pin.domain || null,
    dominant_color: pin.dominant_color || pin.color || null,
    saves: agg.saves || pin.repin_count || 0,
    comment_count: agg.comment_count || pin.comment_count || 0,
    reaction_count: reactionCount,
    created_at: pin.created_at || null,
    pinner,
    board,
    is_shopping: pin.is_shopping === true,
    price: pin.price_value || pin.price || null,
    currency: pin.currency || null,
  };
}

// ── Unlimited search: paginate until the bookmark is exhausted ────────────
// Progressive unlimited walk. opts.onBatch({added, total, pages, done}) is
// called as results arrive — first when each initial session lands, then
// after every paginated page — so a streaming caller can render early
// instead of waiting for the whole walk. opts.abort() stops the walk early
// (client disconnected); opts.maxPages caps pages per session (default 60).
// Without opts.onBatch the behaviour is identical to before.
async function searchPinterestUnlimited(query, target = DEFAULT_TARGET, opts = {}) {
  const onBatch = typeof opts.onBatch === "function" ? opts.onBatch : null;
  const abort = typeof opts.abort === "function" ? opts.abort : null;
  const maxPages = opts.maxPages || 60;
  const seen = new Set();
  const merged = [];
  let lastEmit = 0;
  const emit = (pages, done) => {
    if (!onBatch) return;
    const items = merged.slice(lastEmit);
    lastEmit = merged.length;
    onBatch({ added: items.length, total: merged.length, pages, done, items });
  };
  // The deadline is measured from walk START, not from when the initial
  // sessions settle: under heavy throttling a slow initial session could
  // otherwise push the total walk far past the deadline and the stream
  // would stay open (progress spinning) long after the user stopped caring.
  const deadlineAt = Date.now() + (opts.deadlineMs || 120000);
  const sessions = await parallelInitialSearch(query, seen, merged, () => {
    emit(0, false);
  });
  let pages = 0;
  for (const s of sessions.slice(0, 3)) {
    let bm = s.bookmark;
    let spages = 0;
    while (bm && merged.length < target && spages < maxPages && Date.now() < deadlineAt) {
      if (abort && abort()) {
        // Client went away: keep what was found for later searches, then
        // emit done so the stream layer cleans the job up instead of
        // leaving a zombie that never completes.
        cache.set(query.trim().toLowerCase(), { at: Date.now(), items: [...merged] });
        emit(pages, true);
        return merged.slice(0, target);
      }
      const before = merged.length;
      const { items, bookmark: next } = await fetchPinsPage(query, bm, s.cookies, s.csrfToken);
      for (const item of items) {
        if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
      }
      bm = next;
      spages++;
      pages++;
      if (merged.length > before) emit(pages, false);
    }
    if (merged.length >= target) break;
  }
  if (merged.length < Math.min(target, 200)) {
    const before = merged.length;
    const rss = await searchRSS(query);
    for (const item of rss) {
      if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
    }
    if (merged.length > before) emit(pages, false);
  }
  cache.set(query.trim().toLowerCase(), { at: Date.now(), items: [...merged] });
  emit(pages, true);
  return merged.slice(0, target);
}

// ── Pin detail ─────────────────────────────────────────────────────────────
// Verified 2026-11-30: Pinterest's v3 pin API (PinResource/get, pidgets)
// only resolves classic NUMERIC pin ids — it 404s on the new encoded
// `e1_...` ids search returns. The web closeup itself uses a persisted
// Relay query (CloseupPageQuery) against /_/graphql/ — the query id and the
// exact variables below were read out of Pinterest's own JS bundles and
// confirmed against the SSR'd Relay payload embedded in a real pin page.
// Even Pinterest's own server gets PinNotFound/AuthGateBlocked for guest
// sessions on these pins, so detail is best-effort: GraphQL -> PinResource
// -> pidgets -> SSR relay payload scan. The search result already carries
// the full pin metadata, so detail is a bonus, not the only source.
const CLOSEUP_QUERY_HASH = "4b1b1b5c0de8d6466166acf4e86ac8198a2f7f7729c0ec4fe52843d61e689eba";

function relayPinToRaw(relay) {
  if (!relay || relay.__typename !== "Pin") return null;
  const raw = { ...relay, id: relay.id || relay.localPinId || relay.pinId };
  // Relay returns images under spec aliases (images_orig, images_736x, ...)
  const images = {};
  for (const [k, v] of Object.entries(relay)) {
    if (v && typeof v === "object" && typeof v.url === "string") {
      if (k === "images_orig") images.orig = v;
      else if (k === "images") images.orig = images.orig || v;
      else if (k.startsWith("images_")) images[k.slice(7)] = v;
    }
  }
  if (Object.keys(images).length) raw.images = images;
  // Relay videos come as videoUrls; normalize to video_list
  const videoUrls = relay.videos && relay.videos.videoUrls;
  if (Array.isArray(videoUrls) && videoUrls.length) {
    const list = {};
    for (const v of videoUrls) {
      if (v && v.url) list[v.quality || "V_720P"] = v;
    }
    raw.videos = { video_list: list };
  }
  if (typeof relay.gridTitle === "string") raw.grid_title = relay.gridTitle;
  if (typeof relay.description === "string") raw.description = relay.description;
  return raw;
}

async function fetchGraphQLCloseup(pinId) {
  try {
    const { html, cookies } = await fetchPage("https://www.pinterest.com/", UA_DESKTOP);
    const csrfToken = extractCsrfToken(html, cookies);
    const res = await fetchWithTimeout(
      "https://www.pinterest.com/_/graphql/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": UA_DESKTOP,
          Accept: "application/json",
          "X-Requested-With": "XMLHttpRequest",
          ...(csrfToken ? { "X-CSRFToken": csrfToken } : {}),
          ...(cookies ? { Cookie: cookieHeader(cookies) } : {}),
          Referer: "https://www.pinterest.com/",
        },
        body: JSON.stringify({
          queryHash: CLOSEUP_QUERY_HASH,
          variables: {
            isAuth: false, isAuthDesktop: false, isDesktop: true, isUnauth: true,
            pinId, shouldPrefetchStoryPinFragment: false,
          },
        }),
      },
      20000
    );
    if (!res.ok) return null;
    const json = await readBodyWithTimeout(res, 15000, true);
    const node = json?.data?.v3GetPinQueryv2;
    if (!node || node.__typename !== "Pin") {
      if (node) console.log(`GraphQL closeup: ${node.__typename || "no node"} for ${String(pinId).slice(0, 20)}`);
      return null;
    }
    return relayPinToRaw(node);
  } catch (err) {
    console.error("fetchGraphQLCloseup:", err.message);
    return null;
  }
}

async function getPinDetail(pinId) {
  const cacheKey = "detail:" + pinId;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.item;

  let raw = await fetchGraphQLCloseup(pinId);

  if (!raw) {
    try {
      const { data } = await fetchResourceGet(
        "PinResource",
        `/pin/${pinId}/`,
        { id: pinId, field_set_key: "detailed", fetch_visual_search_objects: false },
        { "X-Pinterest-PWS-Handler": "www/pin/[id].js" }
      );
      if (data && typeof data === "object") raw = data;
    } catch (err) {
      console.error("getPinDetail resource:", err.message);
    }
  }

  // pidgets widget API (numeric ids only)
  if (!raw && /^\d+$/.test(String(pinId))) {
    try {
      const res = await fetchWithTimeout(
        `https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=${encodeURIComponent(pinId)}`,
        { headers: { "User-Agent": UA_MOBILE, Accept: "application/json" } },
        15000
      );
      if (res.ok) {
        const json = await readBodyWithTimeout(res, 15000, true);
        const p = json?.data?.[0];
        if (p && !p.error) {
          raw = {
            id: p.id,
            description: p.description || "",
            link: p.link || null,
            domain: p.domain || null,
            images: p.images || {},
            pinner: p.pinner || {},
            board: p.board || {},
          };
        }
      }
    } catch (err) {
      console.error("getPinDetail pidgets:", err.message);
    }
  }

  if (!raw) {
    // Fallback: the pin page embeds SSR'd Relay responses — if Pinterest's
    // own server resolved the pin, the data is in the HTML.
    try {
      const { html } = await fetchPage(`https://www.pinterest.com/pin/${encodeURIComponent(pinId)}/`, UA_DESKTOP);
      const state = parseInitialState(html);
      const { pins } = extractPinsFromState(state);
      raw = pins.find((p) => String(p.id) === String(pinId)) || pins[0] || null;
      if (!raw) {
        for (const m of html.matchAll(/__PWS_RELAY_REGISTER_COMPLETED_REQUEST__\("(.*?)"\s*,\s*(\{.*?\})\)/gs)) {
          try {
            const payload = JSON.parse(m[2].replace(/\\"/g, '"'));
            const node = payload?.data?.v3GetPinQueryv2;
            if (node && node.__typename === "Pin") { raw = relayPinToRaw(node); break; }
          } catch { /* keep scanning */ }
        }
      }
    } catch (err) {
      console.error("getPinDetail page fallback:", err.message);
    }
  }
  if (!raw) {
    throw new Error(
      "Pin not found. Pinterest's pin closeup is auth-gated for this pin id — " +
      "the pin object from search results already carries its title, images, video, pinner and board."
    );
  }

  const item = itemFromPin(raw);
  if (!item) throw new Error("Pin not found");

  const images = {};
  for (const [k, v] of Object.entries(raw.images || {})) {
    if (v && v.url) images[k] = { url: v.url, width: v.width || null, height: v.height || null };
  }
  const videoList = (raw.videos && raw.videos.video_list) || (storyVideo(raw) && storyVideo(raw).video_list) || {};
  const videoFormats = videoFormatsOf(videoList);
  const reactions = {};
  let reactionTotal = 0;
  for (const [k, v] of Object.entries(raw.reaction_counts || {})) {
    if (typeof v === "number") { reactions[k] = v; reactionTotal += v; }
  }

  const detail = {
    ...item,
    images,
    video_formats: videoFormats,
    reactions,
    reaction_total: reactionTotal,
    is_uploaded: raw.is_uploaded ?? null,
    alt_text: raw.auto_alt_text || raw.closeup_unified_description || null,
  };
  cache.set(cacheKey, { at: Date.now(), item: detail });
  return detail;
}

// ── Pin comments (best-effort: surface changes often) ─────────────────────
async function getPinComments(pinId, num = 30) {
  const comments = [];
  const mapComment = (c) => {
    if (!c || typeof c !== "object") return null;
    const text = textVal(c.text) || textVal(c.comment) || null;
    if (!text) return null;
    const commenter = c.commenter || c.user || {};
    return {
      id: c.id != null ? String(c.id) : null,
      text,
      created_at: c.created_at || null,
      likes: c.like_count || 0,
      commenter: commenter.username
        ? {
            id: commenter.id != null ? String(commenter.id) : null,
            username: commenter.username,
            full_name: commenter.full_name || commenter.username,
            image_url: commenter.image_medium_url || commenter.image_small_url || null,
          }
        : null,
    };
  };
  try {
    const { data } = await fetchResourceGet(
      "PinCommentResource",
      `/pin/${pinId}/`,
      { pin_id: pinId, page_size: Math.min(num, 100) },
      { "X-Pinterest-PWS-Handler": "www/pin/[id].js" }
    );
    const list = Array.isArray(data) ? data : (data?.comments || data?.results || []);
    for (const c of list) {
      const mapped = mapComment(c);
      if (mapped) comments.push(mapped);
      if (comments.length >= num) break;
    }
  } catch (err) {
    console.error("getPinComments resource:", err.message);
  }
  if (!comments.length) {
    // Fallback: scan the pin page state for comment objects
    try {
      const { html } = await fetchPage(`https://www.pinterest.com/pin/${encodeURIComponent(pinId)}/`, UA_DESKTOP);
      const state = parseInitialState(html);
      const walk = (o) => {
        if (!o || typeof o !== "object" || comments.length >= num) return;
        if (Array.isArray(o)) { for (const v of o) walk(v); return; }
        if (o.type === "comment" || (o.text && o.commenter)) {
          const mapped = mapComment(o);
          if (mapped) comments.push(mapped);
          return;
        }
        for (const v of Object.values(o)) walk(v);
      };
      walk(state);
    } catch { /* best-effort */ }
  }
  return comments.slice(0, num);
}

// ── User boards ────────────────────────────────────────────────────────────
async function getUserBoards(username, num = 100) {
  const clean = String(username).replace(/^@/, "");
  const { html } = await fetchPage(`https://www.pinterest.com/${encodeURIComponent(clean)}/`, UA_DESKTOP);
  const state = parseInitialState(html);
  const boards = [];
  const rawBoards = (state && state.boards) || {};
  for (const [id, b] of Object.entries(rawBoards)) {
    if (!b || typeof b !== "object") continue;
    boards.push({
      id: String(b.id || id),
      name: b.name || null,
      description: b.description || null,
      url: b.url
        ? `https://www.pinterest.com${b.url}`
        : `https://www.pinterest.com/${clean}/${String(b.name || "").toLowerCase().replace(/\s+/g, "-")}/`,
      pin_count: b.pin_count ?? null,
      follower_count: b.follower_count ?? null,
      image: b.image_thumbnail_url || b.image_medium_url || null,
    });
  }
  return boards.slice(0, num);
}

// ── Typeahead / autocomplete ───────────────────────────────────────────────
async function autocomplete(term) {
  const t = String(term).trim();
  if (!t) return [];
  try {
    const { data } = await fetchResourceGet(
      "AdvancedTypeaheadResource",
      "/",
      { term: t, pin_id: "" },
      { "X-Pinterest-PWS-Handler": "www/[username].js" }
    );
    const items = (data && data.items) || (Array.isArray(data) ? data : []);
    const out = [];
    const seen = new Set();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "query" || !item.type) {
        const q = String(item.query || item.label || "").trim();
        if (q && !seen.has("q:" + q.toLowerCase())) {
          seen.add("q:" + q.toLowerCase());
          out.push({ type: "query", text: q });
        }
      } else if (item.type === "user") {
        const uname = String(item.username || "").trim();
        if (uname && !seen.has("u:" + uname.toLowerCase())) {
          seen.add("u:" + uname.toLowerCase());
          out.push({
            type: "user",
            text: item.full_name || item.first_name || uname,
            sub: "@" + uname,
            image: item.image_medium_url || item.image_small_url || "",
            verified: !!(item.verified_identity || item.verified),
            url: `https://www.pinterest.com/${uname}/`,
          });
        }
      }
    }
    return out.slice(0, 10);
  } catch (err) {
    console.error("autocomplete:", err.message);
    return [];
  }
}

// ── Related pins, v2 (RelatedModulesResource, falls back to v1) ───────────
async function getPinRelatedV2(pinId, count = 50) {
  const items = [];
  const seen = new Set();
  try {
    const { data } = await fetchResourceGet(
      "RelatedModulesResource",
      `/pin/${pinId}/`,
      { pin_id: pinId, page_size: Math.max(count, 25) },
      { "X-Pinterest-PWS-Handler": "www/pin/[id].js" }
    );
    const modules = Array.isArray(data) ? data : (data?.results || data?.items || data?.pins || []);
    for (const mod of modules) {
      const rawPin = mod && mod.pin && typeof mod.pin === "object" ? mod.pin : mod;
      if (!rawPin || (rawPin.type && rawPin.type !== "pin")) continue;
      const item = itemFromPin(rawPin);
      if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); }
      if (items.length >= count) break;
    }
  } catch (err) {
    console.error("getPinRelatedV2:", err.message);
  }
  if (!items.length) return getRelatedPins(pinId, count);
  return items.slice(0, count);
}

module.exports = {
  searchPinterest,
  searchPinterestUnlimited,
  searchByBoard,
  searchByUser,
  getRelatedPins,
  getPinRelatedV2,
  getTrendingTopics,
  getPinDetail,
  getPinComments,
  getUserBoards,
  autocomplete,
  fetchResourceGet,
  UA_MOBILE,
  UA_DESKTOP,
};

