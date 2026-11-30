# Pinterest — Full Reverse Engineering + 3-Way Merge (v5.0.0)

**Merged:** PinterestAPI v4.0.0 (Node/Express) + Pinterest-Scraper v1.3.0 (Python/FastAPI) + PinterestDownloader (Python/Flask)
**Result:** one Node/Express server, `PinterestAPI v5.0.0`, main UI unchanged (`public/index.html`), Downloader as a separate page (`public/downloader.html`, linked in the nav).
**Date:** 2026-11-30 · **Live probe:** all findings below were verified with real requests from this VM on 2026-11-30 evening. Where Pinterest itself refused, that is stated plainly — nothing is faked.

---

## 1. The three projects

| Project | Stack | What it does | Role in the merge |
|---|---|---|---|
| PinterestAPI v4.0.0 | Node/Express | Unlimited search (multi-strategy), boards, users, pin detail, comments, related, trending, autocomplete, stats, RSS, jobs+webhooks, image proxy, download image+video, bulk ZIP, collage, phash dedup, Redis cache, proxy rotation, metrics; auto-feed + infinite-scroll UI (4154 lines) | **Base** — the whole server + main UI |
| Pinterest-Scraper v1.3.0 | Python/FastAPI | SSE scrape jobs, search/board scrape, dedupe, CSV/JSON/ZIP export, gallery, typeahead; premium UI | CSV export + SSE job events ported |
| PinterestDownloader | Python/Flask | `POST /api/resolve` (classifies pin URL / pin.it / board / profile / search) + `GET /api/download` media proxy; dark-red downloader UI (2320 lines) | `/api/resolve` + `/api/download` + the Downloader page |

### ⚠️ The uploaded v4.0.0 code was corrupt/truncated in several files
Verified by `node --check` and runtime errors; all fixed in v5.0.0:
- `src/app.js:32-33` — two regexes cut mid-line (`PINIMG_RE`, `PINVID_RE`) → restored to `/^https:\/\/i\.pinimg\.com\//` and `/^https:\/\/v1?\.pinimg\.com\//`.
- `src/app.js:498` — callback-URL validation cut → restored.
- `src/collage.js:27` — SVG string cut at `xmlns="http:` → restored.
- `src/pinterest.js:361` — GraphQL URL cut at `"https:` → `https://www.pinterest.com/_/graphql/`.
- `src/pinterest.js:156` — `fetchSearchPage` had the WRONG body (it was `fetchPinsPage`'s JSON body with free variables → ReferenceError) → replaced with a correct HTML `fetchSearchPage` + resource-API `fetchPinsPage`.
- `src/pinterest.js` ended mid-string at old line 626 — the **entire tail was missing**: `fetchResourceGet`, `fetchPage`, `itemFromPin`, `extractCsrfToken`, `parseInitialState`, `extractPinsFromState`, `extractItemsFromHtml`, `searchPinterestUnlimited`, `getPinDetail`, `getPinComments`, `getUserBoards`, `autocomplete`, `getPinRelatedV2`, `module.exports` → reconstructed from the app.js call sites + the two Python projects' protocol code.

---

## 2. How Pinterest's web app actually works (live findings)

### 2.1 No API key, no login — but throttled
All endpoints below work **unauthenticated** from a plain HTTP client with a desktop/mobile User-Agent. Pinterest throttles aggressively from shared datacenter IPs: occasional 403s / empty pages under parallel bursts. The server spaces requests out and retries; on Render it behaves better.

### 2.2 The search page HTML contains NO pin data
- Search HTML (~1.2 MB) has no `__INITIAL_STATE__`; `__PWS_DATA__` is config-only. Data comes only from resource-API calls.
- Home page HTML has `__PWS_DATA__` + `appVersion` + a `csrftoken` cookie — that is the session bootstrap.

### 2.3 Resource API — the real search surface
- `POST https://www.pinterest.com/resource/BaseSearchResource/get/` with `X-Pinterest-PWS-Handler: www/search/[scope].js`, `source_url: /search/<scope>/?q=<query>`, `data: {"options": {"query", "scope", "page_size": 25, "bookmarks": [...], "redux_normalize_feed": true, ...}}`.
- Returns only **6 results per call** even when `page_size: 25` is requested. Bookmark pagination works; the server chains bookmarks until the target count is reached.
- **Scopes matter:** scope `pins` returns ~0 videos. Scope **`videos`** returns ~24 video pins/page. v5.0 merges one `videos`-scope page into every search so `type=video` works.
- **Pin ids are now opaque encoded ids**, e.g. `e1_AfqPShzu5jCdpZDVR_AlPoed7Y8gv8yKml6PEgkg6OESgJhTYXT_` (base64 → random bytes; `node_id` decodes to `Pin:<encoded>`). Occasionally numeric (even negative) or short ids appear. Boards/users still have numeric ids.
- Pin objects carry `images` with only **170x/236x/474x/736x** — **no `orig` variant**. Title often empty (use `grid_title`); `description` exists; saves via `aggregated_pin_data.aggregated_stats.saves`; `reaction_counts` present; pinner + board objects present.
- **Synthesized `originals/` URL works:** `https://i.pinimg.com/originals/<same path as 736x>` → HTTP 200 live. The server synthesizes `original` this way and falls back to 736x on download failure.
- Video pins carry `videos.video_list`: `V_HLSV4` (.m3u8) + `V_720P` (real mp4 on `v1.pinimg.com`). MP4 is preferred over HLS.

### 2.4 Pin detail — the auth gate (the important finding)
- `PinResource/get` with an encoded id → **404 "Pin not found"** (endpoint name `v3_get_pin`). It only resolves classic numeric ids.
- Pidgets widget API (`widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=`) rejects encoded ids ("Non-numeric value in list"); works with numeric ids.
- **GraphQL closeup solved mechanically:** the pin page HTML embeds SSR Relay payloads (`window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__(...)`) revealing the exact persisted queries:
  - **CloseupPageQuery** `4b1b1b5c0de8d6466166acf4e86ac8198a2f7f7729c0ec4fe52843d61e689eba`
  - **CloseupDetailQuery** `4cbc63338637fbb5a42cbb1509d57191e034b4091915946401a85bb8987e640c`
  - Sent as `POST /_/graphql/` with `{"queryHash": <id>, "variables": {...}}` + session cookies + `X-CSRFToken`. Exact variables for CloseupDetailQuery: `{"isAuth":false,"isAuthDesktop":false,"isDesktop":true,"isUnauth":true,"pinId":"<encoded>","shouldFetchAIInsight":false,"shouldFetchDesktopShoppingModule":false,"shouldFetchMobileShoppingModule":false,"shouldFetchUnauthAmazonModule":false,"shouldShowSeoDrawerOption":true}`; CloseupPageQuery: same minus shopping/seo vars, plus `"shouldPrefetchStoryPinFragment":false`. Root field `v3GetPinQueryv2`, arg `pin` ← variable `pinId`.
- **But even Pinterest's own SSR gets `PinNotFound` for these ids** (the SSR payload in the pin page itself shows `{"__typename":"PinNotFound"}`; another showed `AuthGateBlocked`). Verified conclusion: **unauthenticated closeup resolution of the new pin ids is auth-gated/broken server-side** — the GraphQL implementation is correct, Pinterest is the limiter.
- v5.0 detail is therefore 4-step with an honest 404 fallback: GraphQL CloseupPageQuery → PinResource → pidgets (numeric only) → scan the pin page's SSR Relay payloads for a resolved `v3GetPinQueryv2` Pin. The search result already carries the pin's full metadata (title, images, video, pinner, board), so nothing is lost.
- Related pins and comments use the same resource-API surface and share the same limitation for encoded ids.

### 2.5 Boards, users, trending, autocomplete
- Board scrape: `BoardResource`-style resource calls on the board URL; user pins the same way on the profile URL. Board URLs are normalized whether Pinterest returns them relative (`/user/board/`) or absolute (a double-prefix bug in v4 broke some board links — fixed).
- Trending topics + autocomplete: Pinterest's own typeahead/resource endpoints, unauthenticated.
- RSS: the server renders RSS 2.0 from search results (Pinterest has no public per-search RSS).

### 2.6 Downloader protocol (from PinterestDownloader)
- `POST /api/resolve {input}` → `{ok, type, title, pins: [{pin_id, id, title, pin_url, thumbnail_url, download_url, is_video, filename}], bookmark}`.
  - pin URL (`/pin/<id>/`) or `pin.it` short link (follow the 302 to get the id) or bare id → detail; 2-segment pinterest.com URL → board; 1-segment → profile pins; anything else → search.
- `GET /api/download?url=<media url>&filename=<name>` — must accept BOTH `i.pinimg.com` (images) and `v.pinimg.com` (videos); streams with `Content-Disposition: attachment`.

---

## 3. All features (v5.0.0)

**Search & discovery:** unlimited search (bookmark-chain pagination, `unlimited=true`), multi-locale merge (US/UK/IN/JP), type filter image/video, board URL search, username search, related pins, trending topics, autocomplete, batch search (up to 10 queries), SSE stream of results.
**Pins:** rich pin objects (title, description, link, domain, dominant color, saves, comment/reaction counts, pinner, board, shopping fields), detail, comments, video formats (MP4 preferred, HLS fallback).
**Downloads:** original-quality image download, video download (MP4/HLS), bulk ZIP, CSV export, SVG collage, image proxy, `/api/download` alias.
**Downloader page:** separate `/downloader.html` — paste any pin/board/profile/search input, grid of results, per-pin download, favorites, command palette, light/dark theme.
**Jobs & automation:** background jobs + webhooks, SSE job progress events, RSS feeds per query, live stats (image/video ratio, colors, domains), phash dedup, Redis cache (optional), proxy rotation (optional), rate limiting (optional), `/metrics`.
**UI:** main UI unchanged from v4 (auto-feed home, infinite scroll, numbered results, per-page/sort/size controls, unlimited toggle) + Downloader link in the nav and footer.

---

## 4. API reference (new in v5.0 in bold)

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Health + endpoint list (now includes `version: "5.0.0"`) |
| `GET /api/pin/search?query=&num=&type=&page=&per_page=&unlimited=&locales=` | Search (results in `results`, paginated) |
| `GET /api/pin?query=&num=` | Simple search (array of original URLs) |
| `GET /api/pin/board?url=&num=` | Board pins |
| `GET /api/pin/user?username=&num=` | User pins |
| `GET /api/board/list?username=` | List a user's boards |
| `GET /api/pin/detail?id=` | Pin detail (auth-gate 404 possible — see §2.4) |
| `GET /api/pin/related?id=&num=` | Related pins |
| `GET /api/pin/comments?id=&num=` | Pin comments |
| `GET /api/pin/trending` | Trending topics |
| `GET /api/pin/autocomplete?term=` | Typeahead suggestions |
| `GET /api/pin/batch?q=&q=` | Multi-query search |
| `GET /api/pin/stream?query=` | SSE result stream |
| `GET /api/pin/stats?query=&num=` | Live stats for a query |
| `GET /api/pin/rss?query=&num=` | RSS 2.0 feed |
| `GET /api/pin/image?query=&number=` | Image proxy |
| `GET /api/pin/download?query=&number=` / `?url=` | Image download |
| `GET /api/pin/download/video?url=` | Video download |
| `GET /api/pin/bulk?query=&num=` | Bulk ZIP |
| `GET /api/pin/collage?query=` | SVG collage |
| `POST /api/pin/job` + `GET /api/pin/job/:id` | Background jobs + webhooks |
| **`GET /api/pin/job/:id/events`** | **SSE job progress** |
| **`GET /api/pin/export/csv?query=&num=`** | **CSV export (Scraper columns)** |
| **`POST /api/resolve` / `GET /api/resolve?input=`** | **Downloader resolve** |
| **`GET /api/download?url=&filename=`** | **Direct image/video download** |
| `GET /metrics` | Prometheus-style metrics |

---

## 5. Verification (2026-11-30, live)

- `npm test` — **14/14 pass** (`node:test`, real requests against Pinterest): health v5.0.0 + new endpoints, main UI + downloader page serve, search returns real pins, video search returns real videos, trending + autocomplete, board + user, detail/related/comments (auth-gate 404 accepted), resolve for search/board/profile/pin inputs, image bytes + video bytes through `/api/download`, CSV export columns, bulk ZIP + collage + RSS + stats.
- Bugs found by the tests and fixed: board URLs returned absolute by Pinterest got a doubled `https://www.pinterest.com` prefix (broke resolve classification); resolve returned 502 instead of 404 for auth-gated pins; health had no `version` field.
- Playwright desktop (1280×800) + mobile (390×844), local server, **0 page errors**: main search renders 21 cards, downloader search renders 25 cards (`Results for "cats"`, `25 pins`), download anchors point at `/api/download` with real `v1.pinimg.com` mp4 URLs. (VM headless browser cannot reach external hosts — pin thumbnails show blank in screenshots only; real browsers/Render are unaffected.)
- Known limits: pin detail auth-gated for encoded ids (§2.4); Pinterest throttles shared datacenter IPs (occasional 403s, retries succeed); search returns 6 pins/resource call (pagination compensates); Docker build unverified.

## 6. Run & deploy

```bash
npm install
npm start          # PORT env or 3000
npm test           # live tests (needs internet)
```

Render: `render.yaml` included (Docker, health check `/api/health`). No env vars required; optional: `REDIS_URL`, `PROXY_LIST`, `ENABLE_RATE_LIMIT`, `RATE_LIMIT_PER_MIN`.

## 7. Project structure

```
server.js                 entry (PORT env or 3000)
src/
  app.js                  Express routes (all endpoints incl. resolve/download/CSV/SSE)
  pinterest.js            Pinterest protocol: resource API, GraphQL closeup, search, boards, users
  cache.js  proxy.js  ratelimit.js  rss.js  webhook.js  collage.js  phash.js
public/
  index.html              main UI (v4, unchanged + Downloader nav link)
  downloader.html         Downloader page (from PinterestDownloader)
  asset/Logo.png          downloader logo
test/pinterest.test.js    live tests (node:test, 14 tests)
render.yaml  Dockerfile  vercel.json  api/
```

## 8. v5.1.0 → v5.2.0 (2026-11-30 evening)

**v5.1.0 — soft UI:** neo-brutalist cream/yellow theme replaced with Sfile-style soft UI + real Pinterest colors (`#E60023` red, white bg, `#EFEFEF` search pill, `#111` ink, DM Sans). Floating glass header bar (fixed pill, blur 18px) + floating action bar at the bottom (Home / Search / Random / Downloader / Top). Footer was still black — fixed to light in v5.2.0.

**v5.2.0 — downloader merged into the main UI:** the separate `/downloader.html` page is deleted. Nav **Downloader**, the footer link and the FAB now open a Downloader section in the same page and theme: paste pin URL / pin.it / bare id / board / profile / keyword → `POST /api/resolve` → grid with per-pin Download (`/api/download`) + Open pin, title captions, video badges, Load more via resolve bookmark, example chips for search/board/profile. Also fixed the broken Features/FAQ nav (the old switch only toggled Home/Docs, so Features/FAQ showed a blank page — now generic). Verified: `npm test` 14/14, Playwright desktop+mobile — nav downloader, resolve "cats" 25 cards, card download 200 (video/mp4, 579,617 B), board + profile chips 25 cards each, FAB downloader, Features/FAQ nav, 0 page errors.

**Render "NO CONNECTION" fix (https://pinterestapiii.onrender.com):** diagnosed live — the service is healthy and fast when warm (home 200 in 1.4s, search 50 results in ~1s). The error only happens on a **cold start**: Render's free tier sleeps when idle and takes 30–60s+ to wake, while the UI aborted every search after 35s. Fix: search/resolve now wait **120s** and **auto-retry once** with a "Server is waking up — retrying automatically" state instead of the error page. The status pill already re-checks `/api/health` every 15s until it shows Online.

**v5.2.1 — real README screenshots + proxy crash fix (2026-11-30 night):** the old `public/preview/preview.png` (old UI) is replaced by 5 live screenshots of the v5.2 UI in `public/preview/` — home hero, desktop search, merged Downloader section, mobile home + mobile search — and the README now shows them in a gallery. Taking them caught a real bug: when Pinterest drops an upstream socket mid-stream, `Readable.fromWeb(upstream.body).pipe(res)` in `/api/pin/proxy` (and 3 other stream sites) threw an uncaught error that **crashed the whole Node process** — the server died mid-screenshot run. All 4 sites now destroy the response on stream error instead of crashing. Screenshot note: the VM headless browser cannot reach `i.pinimg.com` directly (proxy blocks it) and the in-server proxy 502s on first attempt, so the shots were taken with pin thumbnails pre-downloaded via direct fetch and served from a local cache — the images in the screenshots are real Pinterest pins, only the delivery path was local.
