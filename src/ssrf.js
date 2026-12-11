"use strict";

// SSRF guard for user-supplied webhook callback URLs.
//
// POST /api/pin/job used to accept any http(s) callback_url and POST job
// results to it with no host/IP validation, following redirects blindly —
// the Render server could be made to hit 169.254.169.254, localhost, or any
// internal service. This module is the fix:
//
//   1. Scheme must be http/https, no embedded credentials.
//   2. IP literals must be public (private/loopback/link-local/reserved
//      ranges are rejected, IPv4 + IPv6, incl. IPv4-mapped IPv6).
//   3. Hostnames are DNS-resolved and EVERY resolved address must be public
//      (fail-closed on DNS failure). Validation runs both at job creation
//      and again right before delivery, so a DNS change between the two
//      is re-checked.
//   4. Redirects are followed manually (max 5 hops), re-validating each
//      hop's host/IP before following it.
//   5. Optional allowlist: set CALLBACK_ALLOWLIST (comma-separated hosts;
//      a leading "." matches subdomains, e.g. ".example.com") to restrict
//      callbacks to hosts you own. When set, nothing else is accepted.
//   6. Optional HMAC: set WEBHOOK_SECRET and every delivery carries
//      X-PinterestAPI-Signature: sha256=<hmac of the raw JSON body> so the
//      receiver can verify the POST really came from this server.
//
// Residual risk (documented, not fixed here): DNS rebinding in the window
// between the last check and the fetch — closing it fully needs IP pinning
// with a custom TLS/SNI setup, which would break normal HTTPS callbacks.

const dns = require("dns").promises;
const net = require("net");
const crypto = require("crypto");

const MAX_REDIRECTS = 5;
const WEBHOOK_TIMEOUT_MS = 15000;

function getAllowlist() {
  const raw = process.env.CALLBACK_ALLOWLIST || "";
  return raw.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
}

function hostAllowedByAllowlist(hostname) {
  const list = getAllowlist();
  if (list.length === 0) return true;
  const host = hostname.toLowerCase();
  return list.some((entry) =>
    entry.startsWith(".") ? host === entry.slice(1) || host.endsWith(entry) : host === entry
  );
}

// --- IP classification -------------------------------------------------

function parseIpv4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d+$/.test(p)) return -1;
    const n = Number(p);
    return n >= 0 && n <= 255 ? n : -1;
  });
  if (nums.some((n) => n < 0)) return null;
  return ((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0;
}

function ipv4InRange(ip, cidr, prefix) {
  const addr = parseIpv4(ip);
  const base = parseIpv4(cidr);
  if (addr === null || base === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (addr & mask) === (base & mask);
}

// Every range below is non-routable / internal / special-use (RFC 1918,
// RFC 3927, RFC 5735/6598/6890, CGNAT, documentation, multicast, reserved).
const IPV4_BLOCKED = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4],
  ["240.0.0.0", 4], ["255.255.255.255", 32],
];

function isPrivateIpv4(ip) {
  return IPV4_BLOCKED.some(([cidr, prefix]) => ipv4InRange(ip, cidr, prefix));
}

// Expand an IPv6 literal to its 8 hextets (numbers), or null if invalid.
// Handles "::" compression and a dotted-quad tail (::ffff:127.0.0.1).
// NOTE: Node's URL parser normalizes http://[::ffff:127.0.0.1]/ to the
// hostname "[::ffff:7f00:1]" — the hex form MUST be judged too, or the
// mapped-loopback check is trivially bypassed.
function expandIpv6(ip) {
  let s = String(ip).toLowerCase();
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const v4 = parseIpv4(dotted[1]);
    if (v4 === null) return null;
    s = s.slice(0, s.length - dotted[1].length) +
      ((v4 >>> 16) & 0xffff).toString(16) + ":" + (v4 & 0xffff).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const parts = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  const nums = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

function embeddedIpv4(h) {
  return `${(h[6] >> 8) & 0xff}.${h[6] & 0xff}.${(h[7] >> 8) & 0xff}.${h[7] & 0xff}`;
}

function isPrivateIpv6(ip) {
  const h = expandIpv6(ip);
  if (!h) return true; // unparseable — treat as unsafe
  const [a, b, c, d, e, f] = h;
  if (h.every((x) => x === 0)) return true;                    // :: unspecified
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && (f === 0 || f === 0xffff)) {
    // Loopback ::1, IPv4-mapped ::ffff:x.x.x.x (f === 0xffff), and the
    // deprecated IPv4-compatible ::x.x.x.x (f === 0): judge embedded IPv4.
    if (f === 0 && h[6] === 0 && h[7] === 1) return true;      // ::1 loopback
    return isPrivateIpv4(embeddedIpv4(h));
  }
  if (a === 0x64 && b === 0xff9b) return isPrivateIpv4(embeddedIpv4(h)); // NAT64 64:ff9b::/96 + 64:ff9b:1::/48
  if ((a & 0xffc0) === 0xfe80) return true;                    // fe80::/10 link-local
  if ((a & 0xfe00) === 0xfc00) return true;                    // fc00::/7 unique-local
  if ((a & 0xff00) === 0xff00) return true;                    // ff00::/8 multicast
  if (a === 0x0100 && b === 0 && c === 0 && d === 0) return true; // 100::/64 discard
  if (a === 0x2001 && b === 0x0db8) return true;               // 2001:db8::/32 documentation
  if (a === 0x2001 && b === 0x0000) return true;               // 2001::/32 Teredo (embeds IPv4)
  if (a === 0x2002) return isPrivateIpv4(`${(b >> 8) & 0xff}.${b & 0xff}.${(c >> 8) & 0xff}.${c & 0xff}`); // 6to4
  return false;
}

function isPrivateIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true; // not a parseable IP — treat as unsafe
}

// --- URL validation ----------------------------------------------------

async function validateCallbackUrl(urlString) {
  let url;
  try {
    url = new URL(String(urlString || "").trim());
  } catch {
    return { ok: false, error: "not a valid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "only http:// and https:// callbacks are allowed" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "credentials in the callback URL are not allowed" };
  }
  // Node's URL keeps brackets on IPv6 literals (hostname === "[::1]") —
  // strip them before the IP check / DNS lookup.
  const rawHostname = url.hostname;
  const hostname = rawHostname.startsWith("[") && rawHostname.endsWith("]")
    ? rawHostname.slice(1, -1)
    : rawHostname;
  if (!hostname) return { ok: false, error: "callback URL has no hostname" };
  if (!hostAllowedByAllowlist(hostname)) {
    return { ok: false, error: `host "${hostname}" is not in CALLBACK_ALLOWLIST` };
  }

  // IP literal: judge it directly, no DNS needed.
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      return { ok: false, error: `host "${hostname}" resolves to a private/internal IP` };
    }
    return { ok: true, url };
  }

  // Hostname: resolve and require EVERY address to be public.
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    return { ok: false, error: `could not resolve host "${hostname}"` };
  }
  if (!addresses || addresses.length === 0) {
    return { ok: false, error: `host "${hostname}" has no DNS addresses` };
  }
  for (const { address } of addresses) {
    if (isPrivateIp(address)) {
      return { ok: false, error: `host "${hostname}" resolves to a private/internal IP` };
    }
  }
  return { ok: true, url };
}

// --- Safe delivery -----------------------------------------------------

function signBody(secret, body) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
}

// POSTs JSON to a user-supplied callback URL with manual redirect handling:
// each hop is re-validated (host/IP/DNS) before it is followed. Returns true
// if any HTTP response was received, false on network/validation failure.
// Never throws.
async function fetchWebhook(urlString, payload) {
  const body = JSON.stringify(payload);
  const secret = process.env.WEBHOOK_SECRET || "";
  let current = String(urlString);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validateCallbackUrl(current);
    if (!check.ok) {
      console.warn("[webhook] delivery refused:", check.error);
      return false;
    }
    const target = check.url;
    try {
      const headers = { "Content-Type": "application/json" };
      if (secret) headers["X-PinterestAPI-Signature"] = signBody(secret, body);
      const res = await fetch(target.href, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      // Free the socket: we never read the response body.
      try { res.body?.cancel()?.catch(() => {}); } catch {}
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return true; // redirect with nowhere to go — delivered
        if (hop === MAX_REDIRECTS) {
          console.warn("[webhook] too many redirects");
          return false;
        }
        current = new URL(location, target.href).href;
        continue;
      }
      return true;
    } catch (err) {
      console.warn("[webhook] delivery failed:", err.message);
      return false;
    }
  }
  return false;
}

module.exports = { validateCallbackUrl, fetchWebhook, isPrivateIp };
