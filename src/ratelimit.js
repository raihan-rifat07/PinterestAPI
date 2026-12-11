"use strict";

// Phase 1 Security Pack: two-tier per-IP rate limiting.
// - General (light reads, static assets): 120 req/min/IP
// - Heavy (scrape / download / LLM-backed): 30 req/min/IP
// - Health/version/metrics: EXEMPT (never limited).
// - On limit: 429 + Retry-After + X-RateLimit-* headers. No retry storm.
// - Enabled by default; opt out ONLY via ENABLE_RATE_LIMIT=false.
// - Keyed by client IP only. (The old code keyed by the X-Api-Key header,
//   which let anyone rotate a random header value for a fresh bucket.)
// - Client IP: app.js sets `trust proxy` so req.ip is the real client IP
//   behind Render's proxy; without it every client would share one bucket.

const buckets = new Map();
const WINDOW_MS = 60_000;

function envLimit(name, fallback) {
  const n = parseInt(process.env[name] || "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
const GENERAL_LIMIT = envLimit("RATE_LIMIT_PER_MIN", 120);
const HEAVY_LIMIT = envLimit("RATE_LIMIT_HEAVY_PER_MIN", 30);

function isEnabled() {
  return process.env.ENABLE_RATE_LIMIT !== "false";
}

function cleanup() {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.start > WINDOW_MS * 2) buckets.delete(key);
  }
}
setInterval(cleanup, 120_000).unref?.();

// Paths that cost an upstream scrape, a proxied download, or an LLM call.
const HEAVY_PREFIXES = [
  "/api/pin/search", // includes /api/pin/search/stream
  "/api/pin/stream",
  "/api/pin/batch",
  "/api/pin/board",
  "/api/pin/user",
  "/api/pin/stats",
  "/api/pin/rss",
  "/api/pin/export",
  "/api/pin/job",
  "/api/resolve",
  "/api/pin/download",
  "/api/download",
  "/api/pin/image",
  "/api/pin/proxy",
  "/api/assistant",
  "/api/pin/bulk",
  "/api/pin/collage",
];
const HEAVY_EXACT = new Set(["/api/pin"]);

// Never limited: health/version + metrics (monitoring must not 429).
const EXEMPT_EXACT = new Set(["/api", "/api/health", "/metrics"]);

function isHeavy(req) {
  const p = req.path || "";
  if (HEAVY_EXACT.has(p)) return true;
  return HEAVY_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + "/"));
}

function isExempt(req) {
  return EXEMPT_EXACT.has(req.path || "");
}

function middleware() {
  return (req, res, next) => {
    if (!isEnabled() || isExempt(req)) return next();

    const heavy = isHeavy(req);
    const limit = heavy ? HEAVY_LIMIT : GENERAL_LIMIT;
    const key = `${heavy ? "heavy" : "general"}:${req.ip || "anon"}`;
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket || now - bucket.start > WINDOW_MS) {
      bucket = { start: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count++;

    res.setHeader("X-RateLimit-Limit", limit);
    res.setHeader("X-RateLimit-Remaining", Math.max(0, limit - bucket.count));

    if (bucket.count > limit) {
      const retryAfter = Math.ceil((bucket.start + WINDOW_MS - now) / 1000);
      res.setHeader("Retry-After", retryAfter);
      return res.status(429).json({
        status: false,
        error: `Rate limit exceeded (${limit} requests/min for this endpoint). Retry after ${retryAfter}s.`,
      });
    }
    next();
  };
}

module.exports = { middleware, isEnabled, GENERAL_LIMIT, HEAVY_LIMIT };
