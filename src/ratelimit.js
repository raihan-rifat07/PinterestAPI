"use strict";

const buckets = new Map();
const WINDOW_MS = 60_000;

function cleanup() {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.start > WINDOW_MS * 2) buckets.delete(key);
  }
}
setInterval(cleanup, 120_000).unref?.();

function middleware() {
  return (req, res, next) => {
    const enabled = process.env.ENABLE_RATE_LIMIT === "true";
    if (!enabled) return next();

    const limit = parseInt(process.env.RATE_LIMIT_PER_MIN || "60", 10);
    const key = req.header("x-api-key") || req.ip || "anon";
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
        error: `Rate limit exceeded. Retry after ${retryAfter}s.`,
      });
    }
    next();
  };
}

module.exports = { middleware };
