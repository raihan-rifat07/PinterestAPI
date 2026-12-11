"use strict";

function getProxyList() {
  const raw = process.env.PROXY_LIST || "";
  return raw.split(",").map(s => s.trim()).filter(Boolean);
}

let cursor = 0;
// Cache one ProxyAgent per proxy URL — creating a new agent (and its
// connection pool) on every upstream fetch leaked sockets.
const agents = new Map();

function nextDispatcher() {
  const list = getProxyList();
  if (!list.length) return undefined;
  const proxyUrl = list[cursor % list.length];
  cursor++;
  try {
    if (!agents.has(proxyUrl)) {
      const { ProxyAgent } = require("undici");
      agents.set(proxyUrl, new ProxyAgent(proxyUrl));
    }
    return agents.get(proxyUrl);
  } catch (err) {
    console.warn("[proxy] Failed to create dispatcher:", err.message);
    return undefined;
  }
}

function isEnabled() {
  return getProxyList().length > 0;
}

module.exports = { nextDispatcher, getProxyList, isEnabled };
