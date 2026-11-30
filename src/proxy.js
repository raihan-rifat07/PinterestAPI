"use strict";

function getProxyList() {
  const raw = process.env.PROXY_LIST || "";
  return raw.split(",").map(s => s.trim()).filter(Boolean);
}

let cursor = 0;

function nextDispatcher() {
  const list = getProxyList();
  if (!list.length) return undefined;
  const proxyUrl = list[cursor % list.length];
  cursor++;
  try {
    const { ProxyAgent } = require("undici");
    return new ProxyAgent(proxyUrl);
  } catch (err) {
    console.warn("[proxy] Failed to create dispatcher:", err.message);
    return undefined;
  }
}

function isEnabled() {
  return getProxyList().length > 0;
}

module.exports = { nextDispatcher, getProxyList, isEnabled };
