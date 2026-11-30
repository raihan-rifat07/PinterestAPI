"use strict";

async function computeAHash(buffer) {
  const sharp = require("sharp");
  const { data } = await sharp(buffer)
    .resize(8, 8, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i];
  const avg = sum / data.length;
  let hash = 0n;
  for (let i = 0; i < data.length; i++) {
    hash = (hash << 1n) | (data[i] >= avg ? 1n : 0n);
  }
  return hash;
}

function hammingDistance(a, b) {
  let x = a ^ b;
  let dist = 0n;
  while (x) {
    dist += x & 1n;
    x >>= 1n;
  }
  return Number(dist);
}

async function dedupeByPHash(items, fetchBuffer, threshold = 6, concurrency = 6) {
  const hashes = [];
  const kept = [];
  const queue = [...items];

  async function worker() {
    while (queue.length) {
      const item = queue.shift();
      try {
        const buf = await fetchBuffer(item.thumb || item.original);
        const h = await computeAHash(buf);
        const isDup = hashes.some(existing => hammingDistance(existing, h) <= threshold);
        if (!isDup) {
          hashes.push(h);
          kept.push(item);
        }
      } catch {
        kept.push(item);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  return kept;
}

module.exports = { computeAHash, hammingDistance, dedupeByPHash };
