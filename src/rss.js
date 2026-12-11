"use strict";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function mimeFor(item) {
  const ext = String(item.ext || "").toLowerCase();
  if (item.type === "video" || ext === "mp4") return "video/mp4";
  if (ext === "m3u8") return "application/vnd.apple.mpegurl";
  if (ext === "png" || ext === "gif" || ext === "webp") return `image/${ext}`;
  return "image/jpeg";
}

function buildRSS({ query, items, siteUrl }) {
  const now = new Date().toUTCString();
  const entries = items.map((item, idx) => {
    const title = item.description
      ? item.description.slice(0, 80)
      : `${query} result #${item.number ?? idx + 1}`;
    return `
    <item>
      <title>${esc(title)}</title>
      <link>${esc(item.original)}</link>
      <guid isPermaLink="false">${esc(item.id)}</guid>
      <pubDate>${now}</pubDate>
      <enclosure url="${esc(item.original)}" type="${mimeFor(item)}" length="0" />
      <description><![CDATA[<img src="${esc(item.thumb || item.original)}" alt="${esc(title)}" />]]></description>
    </item>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
  <title>Pinterest API — ${esc(query)}</title>
  <link>${esc(siteUrl)}</link>
  <atom:link href="${esc(siteUrl)}" rel="self" type="application/rss+xml" xmlns:atom="http://www.w3.org/2005/Atom" />
  <description>Live Pinterest search feed for "${esc(query)}"</description>
  <language>en-us</language>
  <lastBuildDate>${now}</lastBuildDate>
  <generator>Pinterest API by raihan07</generator>${entries}
</channel>
</rss>`;
}

module.exports = { buildRSS };
