// Live tests for PinterestAPI v5.0.0 — real requests against Pinterest.
// Pinterest throttles the shared VM IP intermittently (403/empty pages), so
// search-family tests retry once after a short pause. Detail/related/comments
// are lenient: Pinterest's pin closeup is auth-gated for the new encoded pin
// ids, so a 404 with the auth-gate message is an accepted outcome.
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const path = require("node:path");

const PORT = 3130;
const BASE = `http://127.0.0.1:${PORT}`;

let server;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(p, opts = {}) {
  const res = await fetch(BASE + p, { signal: AbortSignal.timeout(opts.timeout || 60000) });
  return res;
}

async function getJson(p, opts = {}) {
  const res = await get(p, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { res, json, text };
}

async function postJson(p, body, opts = {}) {
  const res = await fetch(BASE + p, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeout || 60000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { res, json, text };
}

// Search with one retry on an empty/failed result (throttling noise).
async function searchWithRetry(p) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { res, json } = await getJson(p, { timeout: 90000 });
    if (res.ok && json && Array.isArray(json.results) && json.results.length > 0) return { res, json };
    if (attempt === 1) await sleep(8000);
  }
  const { res, json } = await getJson(p, { timeout: 90000 });
  return { res, json };
}

test.before(async () => {
  // Assistant tests must see a keyless server: explicitly delete any LLM
  // keys inherited from the parent environment.
  const env = { ...process.env, PORT: String(PORT) };
  delete env.GROQ_API_KEY;
  delete env.GEMINI_API_KEY;
  server = spawn("node", ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env,
    stdio: "ignore",
  });
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(BASE + "/api/health", { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  throw new Error("server did not start");
});

test.after(() => { if (server) server.kill("SIGTERM"); });

test("health reports v6.0.0 and the merged endpoints", async () => {
  const { res, json } = await getJson("/api/health");
  assert.equal(res.status, 200);
  assert.equal(json.status, "healthy");
  assert.equal(json.version, "6.0.0");
  for (const ep of ["/api/resolve", "/api/download", "/api/pin/export/csv", "/api/pin/job/events"]) {
    assert.ok(json.endpoints && json.endpoints[ep], `missing endpoint ${ep}`);
  }
});

test("assistant chat: missing/empty/oversize message → 400", async () => {
  const missing = await postJson("/api/assistant/chat", {});
  assert.equal(missing.res.status, 400);
  assert.equal(missing.json.status, false);
  assert.ok(missing.json.error, "400 must carry an error message");

  const empty = await postJson("/api/assistant/chat", { message: "   " });
  assert.equal(empty.res.status, 400);
  assert.equal(empty.json.status, false);

  const wrongType = await postJson("/api/assistant/chat", { message: 123 });
  assert.equal(wrongType.res.status, 400);

  const tooLong = await postJson("/api/assistant/chat", { message: "x".repeat(501) });
  assert.equal(tooLong.res.status, 400);
  assert.equal(tooLong.json.status, false);
});

test("assistant chat: no LLM key set → keyless Pollinations fallback is tried (no fake 503)", async () => {
  const { res, json } = await postJson("/api/assistant/chat", { message: "easy vegan weeknight dinners" });
  // No keys are set in the test env, so the keyless Pollinations fallback
  // runs. It succeeds when the shared IP still has daily quota, else it
  // fails honestly with a 502 naming Pollinations (HTTP 402, daily cap).
  // Either way there must be no invented answer and no 503 needsKey.
  assert.notEqual(res.status, 503, "keyless fallback must be attempted, not 503");
  assert.equal(json.needsKey, undefined);
  assert.equal(json.reply, undefined, "must not invent an answer without a model");
  if (res.status === 200) {
    assert.equal(json.status, true);
    assert.ok(Array.isArray(json.results), "success must carry real pin results");
  } else {
    assert.equal(res.status, 502);
    assert.match(json.error || "", /Pollinations/, "failure must name the provider that failed");
  }
});

test("assistant chat: malformed history/contextPins → 400", async () => {
  const badHistory = await postJson("/api/assistant/chat", { message: "cats", history: "not an array" });
  assert.equal(badHistory.res.status, 400);
  const badPins = await postJson("/api/assistant/chat", { message: "cats", contextPins: "not an array" });
  assert.equal(badPins.res.status, 400);
});

test("health still 200 after assistant route added", async () => {
  const { res, json } = await getJson("/api/health");
  assert.equal(res.status, 200);
  assert.equal(json.status, "healthy");
  assert.ok(json.endpoints && json.endpoints["/api/assistant/chat"], "health must list /api/assistant/chat");
});

test("main UI serves with merged downloader section", async () => {
  const home = await get("/");
  assert.equal(home.status, 200);
  const homeText = await home.text();
  assert.ok(homeText.includes("Downloader"), "main UI lacks Downloader link");
  assert.ok(homeText.includes('id="section-downloader"'), "merged downloader section missing");
  assert.ok(homeText.includes('id="dl-form"'), "downloader form missing");
  assert.ok(!homeText.includes("/downloader.html"), "still links to the removed separate downloader page");
  const dl = await get("/downloader.html");
  assert.equal(dl.status, 404, "separate downloader page should be gone");
});

let samplePin = null;
let sampleVideo = null;
let sampleBoard = null;
let sampleUser = null;

test("search returns real pins", async () => {
  const { res, json } = await searchWithRetry("/api/pin/search?query=cats&num=5");
  assert.equal(res.status, 200, JSON.stringify(json).slice(0, 300));
  assert.equal(json.status, true);
  assert.ok(Array.isArray(json.results) && json.results.length >= 1);
  samplePin = json.results.find((i) => i.id) || json.results[0];
  const bu = samplePin.board?.url;
  sampleBoard = bu ? (bu.startsWith("http") ? bu : "https://www.pinterest.com" + (bu.startsWith("/") ? bu : "/" + bu)) : null;
  sampleUser = samplePin.pinner?.username || null;
  assert.ok(samplePin.thumb || samplePin.medium || samplePin.original, "pin has no image");
});

test("video search returns real videos (scope=videos)", async () => {
  const { res, json } = await searchWithRetry("/api/pin/search?query=cats&type=video&num=5");
  assert.equal(res.status, 200, JSON.stringify(json).slice(0, 300));
  assert.ok(Array.isArray(json.results) && json.results.length >= 1, "no video results");
  const video = json.results.find((i) => i.type === "video" && i.original && i.original.includes(".mp4"))
    || json.results.find((i) => i.type === "video");
  assert.ok(video, "no item typed video in video search");
  assert.ok(video.original, "video item has no original URL");
  sampleVideo = video;
});

test("trending and autocomplete work", async () => {
  const { res, json } = await getJson("/api/pin/trending");
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(json.topics));
  const ac = await getJson("/api/pin/autocomplete?term=cat");
  assert.equal(ac.res.status, 200);
});

test("board and user endpoints work", async (t) => {
  if (!sampleBoard) t.skip("no board from search");
  const b = await getJson(`/api/pin/board?url=${encodeURIComponent(sampleBoard)}&num=5`);
  assert.equal(b.res.status, 200, JSON.stringify(b.json).slice(0, 300));
  assert.ok(Array.isArray(b.json.results) && b.json.results.length >= 1);
  if (!sampleUser) t.skip("no user from search");
  const u = await getJson(`/api/pin/user?username=${encodeURIComponent(sampleUser)}&num=5`);
  assert.equal(u.res.status, 200, JSON.stringify(u.json).slice(0, 300));
  assert.ok(Array.isArray(u.json.results) && u.json.results.length >= 1);
});

test("pin detail / related / comments (auth-gate 404 is accepted)", async (t) => {
  if (!samplePin) t.skip("no pin from search");
  const id = samplePin.id;
  const d = await getJson(`/api/pin/detail?id=${encodeURIComponent(id)}`, { timeout: 90000 });
  assert.ok([200, 404].includes(d.res.status), `detail status ${d.res.status}`);
  if (d.res.status === 404) assert.match(JSON.stringify(d.json), /auth-gated|not found/i);
  const r = await getJson(`/api/pin/related?id=${encodeURIComponent(id)}&num=5`, { timeout: 90000 });
  assert.ok([200, 404].includes(r.res.status), `related status ${r.res.status}`);
  const c = await getJson(`/api/pin/comments?id=${encodeURIComponent(id)}&num=5`, { timeout: 90000 });
  assert.ok([200, 404].includes(c.res.status), `comments status ${c.res.status}`);
});

test("resolve: search input returns Flask-compatible shape", async () => {
  const { res, json } = await getJson("/api/resolve?input=cats", { timeout: 90000 });
  assert.equal(res.status, 200, JSON.stringify(json).slice(0, 300));
  assert.equal(json.ok, true);
  assert.equal(json.type, "search");
  assert.ok(Array.isArray(json.pins) && json.pins.length >= 1);
  const p = json.pins[0];
  for (const k of ["id", "pin_id", "title", "pin_url", "download_url", "filename"]) {
    assert.ok(p[k], `resolve pin missing ${k}`);
  }
});

test("resolve: board and profile inputs", async (t) => {
  if (!sampleBoard) t.skip("no board from search");
  const b = await getJson(`/api/resolve?input=${encodeURIComponent(sampleBoard)}`, { timeout: 90000 });
  assert.equal(b.res.status, 200, JSON.stringify(b.json).slice(0, 300));
  assert.equal(b.json.ok, true);
  assert.equal(b.json.type, "board");
  assert.ok(b.json.pins.length >= 1);
  if (!sampleUser) t.skip("no user from search");
  const u = await getJson(`/api/resolve?input=https://www.pinterest.com/${encodeURIComponent(sampleUser)}/`, { timeout: 90000 });
  assert.equal(u.res.status, 200, JSON.stringify(u.json).slice(0, 300));
  assert.equal(u.json.ok, true);
  assert.equal(u.json.type, "profile");
});

test("resolve: pin input (auth-gate 404 is accepted)", async (t) => {
  if (!samplePin) t.skip("no pin from search");
  const r = await getJson(`/api/resolve?input=https://www.pinterest.com/pin/${encodeURIComponent(samplePin.id)}/`, { timeout: 90000 });
  assert.ok([200, 404].includes(r.res.status), `resolve pin status ${r.res.status}`);
  if (r.res.status === 200) {
    assert.equal(r.json.ok, true);
    assert.equal(r.json.type, "pin");
    assert.equal(r.json.pins.length, 1);
  }
});

test("download: image bytes through /api/download", async (t) => {
  if (!samplePin) t.skip("no pin from search");
  const url = samplePin.medium || samplePin.thumb || samplePin.original;
  let res = await get(`/api/download?url=${encodeURIComponent(url)}&filename=test.jpg`, { timeout: 60000 });
  if (res.status !== 200) { // Pinterest throttles the shared VM IP — one retry
    await sleep(6000);
    res = await get(`/api/download?url=${encodeURIComponent(url)}&filename=test.jpg`, { timeout: 60000 });
  }
  assert.equal(res.status, 200, `download status ${res.status}`);
  assert.match(res.headers.get("content-type") || "", /image\//);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 1000, `image too small: ${buf.length}`);
});

test("download: video bytes through /api/download", async (t) => {
  if (!sampleVideo) t.skip("no video from search");
  if (sampleVideo.original && sampleVideo.original.includes(".m3u8")) t.skip("video has HLS-only original (no direct mp4 in search result)");
  const res = await get(`/api/download?url=${encodeURIComponent(sampleVideo.original)}&filename=test.mp4`, { timeout: 90000 });
  assert.equal(res.status, 200, `video download status ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 10000, `video too small: ${buf.length}`);
});

test("search pins carry a real creator avatar URL (pinner.avatar)", async () => {
  const { json } = await searchWithRetry("/api/pin/search?query=cats&num=5");
  assert.ok(Array.isArray(json.results) && json.results.length >= 1);
  const withAvatar = json.results.filter((i) => i.pinner?.image_url);
  assert.ok(withAvatar.length >= 1, "no pinner with image_url in results");
  for (const i of withAvatar) assert.equal(i.pinner.avatar, i.pinner.image_url, "avatar must equal image_url");
});

test("download: HLS-only video returns a real video file (not the playlist)", async () => {
  const { json } = await searchWithRetry("/api/pin/search?query=live%20wallpaper&type=video&num=5");
  const hls = (json.results || []).find((i) => i.type === "video" && i.original && i.original.includes(".m3u8"));
  assert.ok(hls, "no HLS video found in search");
  const res = await get(`/api/pin/download/video?url=${encodeURIComponent(hls.original)}`, { timeout: 120000 });
  assert.equal(res.status, 200, `HLS download status ${res.status}`);
  assert.match(res.headers.get("content-type") || "", /video\//);
  assert.match(res.headers.get("content-disposition") || "", /\.mp4|\.ts/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 10000, `HLS video too small: ${buf.length}`);
  assert.ok(buf.toString("latin1", 4, 8) === "ftyp" || buf[0] === 0x47, "not an mp4 or MPEG-TS file");
});

test("CSV export returns Scraper columns", async () => {
  const res = await get("/api/pin/export/csv?query=cats&num=3", { timeout: 90000 });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(text.startsWith("number,pin_id,pin_url,title,description,image_url"), text.slice(0, 120));
  assert.ok(text.split("\n").length >= 2);
});

test("bulk ZIP, collage, RSS and stats", async () => {
  if (!samplePin) test.skip("no pin from search");
  const zipRes = await get("/api/pin/bulk?query=cats&num=3", { timeout: 90000 });
  assert.equal(zipRes.status, 200);
  assert.match(zipRes.headers.get("content-type") || "", /zip/);
  const col = await get("/api/pin/collage?query=cats", { timeout: 90000 });
  assert.equal(col.status, 200);
  assert.match(col.headers.get("content-type") || "", /image\//);
  const rss = await get("/api/pin/rss?query=cats");
  assert.equal(rss.status, 200);
  const st = await getJson("/api/pin/stats?query=cats");
  assert.equal(st.res.status, 200);
});
