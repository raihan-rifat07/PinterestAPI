"use strict";

class MemoryCache {
  constructor(maxSize = 8000) {
    this.store = new Map();
    this.maxSize = maxSize;
  }
  async get(key) {
    const hit = this.store.get(key);
    if (!hit) return null;
    if (hit.exp && Date.now() > hit.exp) {
      this.store.delete(key);
      return null;
    }
    this.store.delete(key);
    this.store.set(key, hit);
    return hit.value;
  }
  async set(key, value, ttlMs) {
    this.store.delete(key);
    this.store.set(key, { value, exp: ttlMs ? Date.now() + ttlMs : null });
    if (this.store.size > this.maxSize) {
      this.store.delete(this.store.keys().next().value);
    }
  }
  async del(key) {
    this.store.delete(key);
  }
  async size() {
    return this.store.size;
  }
}

class RedisCache {
  constructor(client) {
    this.client = client;
  }
  async get(key) {
    const raw = await this.client.get(key).catch(() => null);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
  async set(key, value, ttlMs) {
    const payload = JSON.stringify(value);
    if (ttlMs) await this.client.set(key, payload, "PX", ttlMs).catch(() => {});
    else await this.client.set(key, payload).catch(() => {});
  }
  async del(key) {
    await this.client.del(key).catch(() => {});
  }
  async size() {
    return -1;
  }
}

function createCache() {
  if (process.env.REDIS_URL) {
    try {
      const Redis = require("ioredis");
      const client = new Redis(process.env.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 2 });
      client.on("error", () => {});
      console.log("[cache] Using Redis backend");
      return new RedisCache(client);
    } catch (err) {
      console.warn("[cache] Redis unavailable, falling back to memory:", err.message);
    }
  }
  console.log("[cache] Using in-memory backend");
  return new MemoryCache();
}

module.exports = { createCache, MemoryCache, RedisCache };
