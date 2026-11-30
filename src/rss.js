"use strict";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildRSS({ query, items, siteUrl }) {
  const now = new Date().toUTCString();
  const entries = items.map(item => {
    const title = item.description
      ? item.description.slice(0, 80)
      : `${query} result #${item.number}`;
    return `
    <item>
      <title>${esc(title)}</title>
      <link>${esc(item.original)}</link>
      <guid isPermaLink="false">${esc(item.id)}</guid>
      <pubDate>${now}</pubDate>
      <enclosure url="${esc(item.original)}" type="image/${esc(item.ext || "jpeg")}" length="0" />
      <description><![CDATA[<img src="${esc(item.thumb || item.original)}" alt="${esc(title)}" />]]></description>
    </item>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http:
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
