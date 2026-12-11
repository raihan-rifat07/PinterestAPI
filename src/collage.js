"use strict";

function esc(value) {
  return String(value).replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case "<": return "&lt;";
      case ">": return "&gt;";
      case "&": return "&amp;";
      case "'": return "&apos;";
      default: return "&quot;";
    }
  });
}

function buildCollage(items, query, page, totalPages, startNumber = 1) {
  const W = 800;
  const pad = 15;
  const cols = 3;
  const headerH = 110;
  const footerH = 70;
  const cellW = Math.floor((W - pad * (cols + 1)) / cols);
  const cellH = Math.round(cellW * 1.3);
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const H = headerH + pad + rows * (cellH + pad) + footerH;
  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
  );
  parts.push(`<rect width="${W}" height="${H}" fill="#1e1e1e"/>`);
  parts.push(
    `<text x="20" y="45" font-size="24" fill="#ffffff">Pinterest Search</text>`
  );
  const subtitle = `Search results for "${esc(query)}", showing ${items.length} images.`;
  parts.push(
    `<text x="20" y="75" font-size="16" fill="#b0b0b0">${subtitle}</text>`
  );
  items.forEach((item, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + pad);
    const y = headerH + pad + row * (cellH + pad);
    const number = startNumber + i;
    parts.push(`<clipPath id="cell${i}"><rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="12" ry="12"/></clipPath>`);
    parts.push(`<g clip-path="url(#cell${i})">`);
    parts.push(`<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" fill="#2a2a2e"/>`);
    parts.push(
      `<image x="${x}" y="${y}" width="${cellW}" height="${cellH}" preserveAspectRatio="xMidYMid slice" href="${esc(item.thumb)}" xlink:href="${esc(item.thumb)}"/>`
    );
    parts.push(`</g>`);
    parts.push(`<rect x="${x}" y="${y}" width="50" height="24" rx="4" fill="rgba(0,0,0,0.55)"/>`);
    parts.push(
      `<text x="${x + 25}" y="${y + 17}" font-size="14" font-weight="bold" fill="#ffffff" text-anchor="middle">#${number}</text>`
    );
  });
  const footerY = H - footerH / 2 + 7;
  parts.push(
    `<text x="${W / 2}" y="${footerY}" font-size="18" font-weight="bold" fill="#ffffff" text-anchor="middle">Pinterest API — Page ${page}/${totalPages}</text>`
  );
  parts.push(`</svg>`);
  return parts.join("\n");
}

module.exports = { buildCollage };
