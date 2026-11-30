<div align="center">

<img src="public/preview/preview.png" alt="Pinterest API — home" width="100%" style="border-radius:12px;" />

| Search (desktop) | Downloader (desktop) |
| --- | --- |
| <img src="public/preview/search.png" alt="Search results" width="100%" style="border-radius:12px;" /> | <img src="public/preview/downloader.png" alt="Downloader section" width="100%" style="border-radius:12px;" /> |

| Mobile home | Mobile search |
| --- | --- |
| <img src="public/preview/mobile-hero.png" alt="Mobile home" width="100%" style="border-radius:12px;" /> | <img src="public/preview/mobile-search.png" alt="Mobile search" width="100%" style="border-radius:12px;" /> |

<br /><br />

# Pinterest API v5.2.1

**Unlimited Pinterest search + a full downloader — merged from PinterestAPI v4, Pinterest-Scraper and PinterestDownloader. Boards, users, pin detail, comments, related, live stats, RSS, webhooks, CSV export, SSE job events, and the Downloader merged into the main UI. No API key.**

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![Express](https://img.shields.io/badge/Express-4.x-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?style=for-the-badge&logo=docker&logoColor=white)](https://docker.com)
[![Redis](https://img.shields.io/badge/Redis-optional-DC382D?style=for-the-badge&logo=redis&logoColor=white)](https://redis.io)
[![License](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)](LICENSE)

[![Deploy to Render](https://img.shields.io/badge/Deploy_to-Render-46E3B7?style=for-the-badge&logo=render&logoColor=white)](https://render.com)
[![Stars](https://img.shields.io/github/stars/raihan07/pinterest-api?style=for-the-badge&color=gold)](https://github.com/raihan07/pinterest-api/stargazers)

<p>
  <a href="#-whats-new-in-v40">What's New</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-api-reference">API Reference</a> ·
  <a href="#-architecture">Architecture</a> ·
  <a href="#-deployment">Deployment</a> ·
  <a href="#-honest-limitations">Limitations</a>
</p>

</div>

---

## 🆕 What's New in v5.2.1 — real screenshots in the README + proxy crash fix

- **README now shows real screenshots** — the old `preview.png` (old UI) is gone. New shots taken live from the running v5.2 UI: home hero, desktop search (real cat pins), merged Downloader section, mobile home + mobile search — all in `public/preview/`.
- **Fixed a server crash in the image proxy** — when Pinterest dropped an upstream socket mid-stream, `Readable.fromWeb(...).pipe(res)` threw an uncaught error and killed the whole Node process (the server died mid-screenshot run). All 4 stream sites in `src/app.js` now destroy the response on stream error instead of crashing.
- No API changes. Verified: `npm test` 14/14, Playwright desktop+mobile, 0 page errors.

## 🆕 What's New in v5.2 — downloader merged into the main UI + Render cold-start fix

- **Downloader is now part of the main UI** — no more separate `/downloader.html` page (deleted). Nav **Downloader**, the footer link and the floating action bar all open a Downloader section in the same page, same soft Pinterest theme: paste a pin URL / pin.it / bare id / board URL / profile URL / plain keyword → `POST /api/resolve` → grid of pins with per-pin **Download** (via `/api/download`) and **Open pin** buttons, title captions, video badges, and **Load more** via the resolve bookmark. Example chips for search, board and profile included.
- **Fixed broken Features/FAQ nav** — the old section switch only toggled Home/Docs, so Features/FAQ showed a blank page. The switch is now generic: every `data-section` link activates its matching section.
- **Fixed Render "NO CONNECTION" on cold start** — Render's free tier sleeps when idle and takes 30–60s+ to wake; the UI aborted searches after 35s. Search and resolve now wait **120s** and **auto-retry once** with a "Server is waking up — retrying automatically" state instead of the error. The status pill already re-checks `/api/health` every 15s until Online. (Verified live: warm Render search returns 50 results in ~1s — the failure only happens on a cold start.)
- No API changes. Verified: `npm test` 14/14, Playwright desktop+mobile downloader flows, 0 page errors.

## 🆕 What's New in v5.1 — soft UI (Sfile-style, Pinterest-real colors)

- **Floating glass header bar** — fixed top pill (white 86% + blur 18px, like Sfile's `nav-glass`), red Pinterest logo pill, black-pill active nav, green Online pill. Stays fixed while scrolling; on mobile the nav links hide and it stays a clean pill with 12px side margins.
- **Floating action bar (bottom)** — iOS-style glass pill: Home / Search (focuses the search bar) / Random (fires a random suggestion chip) / Downloader / Top (red, scrolls to top). Works on desktop + mobile.
- **Real Pinterest color theme** — `#E60023` red / `#AD081B` hover, white background, `#EFEFEF` grey search pill, `#111111` ink, `#767676` muted, DM Sans (Sfile's font). Neo-brutalist cream/yellow + hard borders/shadows removed everywhere: soft 1px `#EFEFEF` borders, soft shadows, 16–24px radii, red-tint pills and buttons, red CTA banner, red-tinted feature icons.
- No functionality changed — same search, modes, controls, grid, docs, modal, favorites, bulk mode. Verified: Playwright desktop+mobile, header fixed + pill, FAB all 5 actions work, search 21 cards, 0 page errors.

## 🆕 What's New in v5.0 — the 3-way merge

v5.0 merges three projects into one Node/Express server, keeping the v4 web UI untouched and adding a separate **Downloader** page (`/downloader.html`, linked in the nav).

| Source | What it contributed |
|---|---|
| **PinterestAPI v4.0** | The whole base: unlimited search, boards, users, detail, comments, related, stats, RSS, webhooks, collage, bulk ZIP, phash dedup, proxy rotation, Redis cache |
| **Pinterest-Scraper (Python/FastAPI)** | CSV export (`GET /api/pin/export/csv` — pin_id, title, image_url, saves, creator, board, domain, video_url…) and SSE job progress (`GET /api/pin/job/:id/events`) |
| **PinterestDownloader (Python/Flask)** | `POST /api/resolve` — pin URL / pin.it short link / bare pin id / board URL / profile URL / plain search term → `{ok, type, title, pins[], bookmark}` — plus `GET /api/download?url=&filename=` (image + video) and the dark-red Downloader UI as its own page |

### Fixes in v5.0 (the uploaded v4.0 code was truncated in places)
- `src/app.js` had two regexes cut mid-line and a broken callback-URL check — restored.
- `src/pinterest.js` was missing its entire tail (`fetchResourceGet`, `fetchPage`, `itemFromPin`, `extractCsrfToken`, `parseInitialState`, `searchPinterestUnlimited`, `getPinDetail`, `getPinComments`, `getUserBoards`, `autocomplete`, `getPinRelatedV2`, exports) and `fetchSearchPage` had another function's body — all reconstructed from the call sites and the two Python projects' protocol code.
- `src/collage.js` had a cut SVG string — restored.
- Video search now actually returns videos: `searchPinterest` merges one page of scope `videos` (pins scope returns ~0 videos — verified live).
- Search results carry no `orig` image variant any more, so `original` is synthesized as `https://i.pinimg.com/originals/<same path>` (verified HTTP 200 live) with a 736x fallback on download.
- Board URLs are normalized whether Pinterest returns them relative or absolute (a double-prefix bug broke some board links).
- `/api/pin/detail`, `/related`, `/comments` accept Pinterest's new encoded pin ids (`e1_…`) instead of stripping them to digits.

### Honest limitations (verified live 2026-11-30)
- **Pin detail is auth-gated for the new encoded ids.** `PinResource/get` 404s on them, the pidgets widget API rejects them, and even Pinterest's own SSR closeup returns `PinNotFound`/`AuthGateBlocked` for guest sessions. Detail/related/comments fall back through GraphQL CloseupPageQuery (persisted id `4b1b1b5c…`), PinResource, pidgets and the SSR Relay payload — and return a clear 404 when Pinterest refuses. The search result already carries the pin's full metadata, so nothing is lost.
- Pinterest throttles aggressively from shared datacenter IPs: occasional 403s / empty pages under parallel bursts. The server spaces requests out; retries usually succeed. On Render it behaves better.
- Search pages return only 6 pins per resource call (requested 25) — pagination compensates.

### New endpoints in v5.0
| Endpoint | Purpose |
|---|---|
| `POST /api/resolve` (also `GET ?input=`) | Classify + resolve pin / pin.it / board / profile / search term |
| `GET /api/download?url=&filename=` | Direct image/video download (i.pinimg.com + v.pinimg.com), originals→736x fallback |
| `GET /api/pin/export/csv?query=&num=` | CSV export, Scraper column set |
| `GET /api/pin/job/:id/events` | SSE stream of job progress until done/failed |
| `GET /downloader.html` | The Downloader UI as a separate page |

---
## 🆕 What's New in v4.0

| Category | Additions |
|---|---|
| **Volume** | `unlimited=true` flag removes the artificial page cap — pagination runs until Pinterest's own bookmark cursor is exhausted, not until *we* decide to stop |
| **Coverage** | Multi-locale merge (`locales=1-4`) fires the same query across US/UK/IN/JP Pinterest to pull in region-personalized results the default locale misses |
| **Rich data** | Every pin now carries `description`, `title`, `link`, `domain`, `dominant_color`, `saves`, `comment_count`, `pinner`, `board`, shopping fields — extracted straight from Pinterest's own JSON, zero extra requests |
| **New endpoints** | `/api/pin/detail`, `/api/pin/comments`, `/api/board/list`, `/api/pin/autocomplete`, `/api/pin/batch`, `/api/pin/stream`, `/api/pin/stats`, `/api/pin/rss`, `/api/pin/job` |
| **Infra** | Pluggable cache (memory → Redis via `REDIS_URL`), proxy rotation (`PROXY_LIST`), optional per-key rate limiting, `/metrics` |
| **Dedup** | Perceptual hashing (aHash) to filter near-duplicate reposts — opt-in, since it decodes every thumbnail |
| **UI** | Home feed auto-populates on load — like opening Pinterest itself, before you've typed anything — plus infinite scroll and an "Unlimited" toggle |

---

## ✨ Features

- 🔍 **Search** by keyword, board URL, username, or related pin ID — unauthenticated
- ♾️ **Unlimited mode** — no artificial result ceiling, deep bookmark-chain pagination
- 🌍 **Multi-locale merge** — pull unique results across up to 4 Pinterest regions in parallel
- 🖼️ **Rich pin data** — description, saves, pinner, board, dominant color, shopping fields
- 💬 **Comments** — best-effort fetch of a pin's public comment thread
- 📌 **Boards** — scrape any board, or list every public board a user has
- 🔗 **Related & Autocomplete** — Pinterest's own recommendation + typeahead surfaces
- 📊 **Live stats** — image/video ratio, dominant colors, top linked domains for any query
- 📡 **RSS feeds** — turn any search into a subscribable RSS 2.0 feed
- 🪝 **Webhooks** — fire a large background job, get a POST callback when it's done
- 🎬 **Video** — MP4 + HLS, in-browser playback
- 🖼️ **SVG collage** — numbered per-page collage generation
- 💾 **Bulk ZIP** — download N images as one file, zero native dependencies for the ZIP itself
- 🌐 **Image proxy** — CORS-safe passthrough for `i.pinimg.com` / `v.pinimg.com`
- 🧹 **Perceptual dedup** — Hamming-distance near-duplicate filtering (opt-in, `dedup=phash`)
- 🔄 **Proxy rotation** — spread requests across your own proxy pool via `PROXY_LIST`
- 🗄️ **Pluggable cache** — in-memory by default, Redis when `REDIS_URL` is set
- 🚦 **Rate limiting** — optional, per-API-key, off by default
- 📈 **`/metrics`** — uptime, request/error counts, cache backend, memory usage
- 🎨 **Auto-feed UI** — the homepage fills with a curated feed on load, the way Pinterest's own homepage does, before any search

---

## 🚀 Quick Start

```bash
git clone https://github.com/raihan07/pinterest-api.git
cd pinterest-api
npm install
npm start
# → http://localhost:3000
```

**Requires Node.js 18+** (native `fetch`/`undici`). Everything above works with zero configuration — `REDIS_URL`, `PROXY_LIST`, and rate limiting are all optional.

---

## 📡 API Reference

Base URL: `http://localhost:3000` or your deployment. No auth on any endpoint.

<details>
<summary><strong>GET /api/pin/search</strong> — the main search endpoint</summary>

| Parameter | Type | Default | Description |
|---|---|---|---|
| `query` | string | — | **Required.** Search term |
| `page` | integer | `1` | Page number |
| `per_page` | integer | `50` | Results per page (1–500) |
| `type` | string | `all` | `image` \| `video` \| `all` |
| `fields` | string | *(all)* | Comma-separated field allowlist, e.g. `fields=id,original,description` |
| `unlimited` | boolean | `false` | Remove the page cap — paginate until Pinterest's bookmark runs out |
| `locales` | integer | `1` | Merge results across 1–4 Pinterest locales (US/UK/IN/JP) |

```bash
curl "http://localhost:3000/api/pin/search?query=anime+wallpaper&per_page=21&unlimited=true&locales=3"
```

```json
{
  "status": true,
  "query": "anime wallpaper",
  "total": 4821,
  "page": 1,
  "total_pages": 230,
  "unlimited": true,
  "locales_merged": 3,
  "results": [
    {
      "number": 1, "id": "abc123", "type": "image",
      "original": "https://i.pinimg.com/originals/ab/cd/ef/x.jpg",
      "description": "Minimalist anime wallpaper collection",
      "dominant_color": "#e8c9a0",
      "saves": 4210,
      "pinner": { "username": "artcurator", "avatar": "..." },
      "board": { "name": "Anime Aesthetics", "url": "..." }
    }
  ]
}
```
</details>

<details>
<summary><strong>GET /api/pin/detail</strong> — full metadata for one pin</summary>

```bash
curl "http://localhost:3000/api/pin/detail?id=1234567890123456789"
```

Uses Pinterest's `PinResource` with `field_set_key=auth_web_main_pin` — the same field set the public pin page itself renders, unauthenticated.
</details>

<details>
<summary><strong>GET /api/pin/comments</strong> — a pin's comment thread</summary>

```bash
curl "http://localhost:3000/api/pin/comments?id=1234567890123456789&num=20"
```

> ⚠️ **Least stable endpoint in this API.** Unlike search/board/user/related — which are confirmed-live unauthenticated resources — Pinterest has no publicly documented unauthenticated comment-read endpoint. This tries a resource-name convention match, falling back to extracting from the pin page's server-rendered state. It may return an empty array if Pinterest has changed this surface since. Everything else in this API is built on endpoints validated against live Pinterest captures; this one is the exception, and it's flagged as such on purpose.
</details>

<details>
<summary><strong>GET /api/pin/board · GET /api/pin/user · GET /api/board/list</strong></summary>

```bash
curl "http://localhost:3000/api/pin/board?url=https://www.pinterest.com/username/boardname/&num=500"
curl "http://localhost:3000/api/pin/user?username=aesthetic.feed&num=500"
curl "http://localhost:3000/api/board/list?user=aesthetic.feed"
```
</details>

<details>
<summary><strong>GET /api/pin/related · GET /api/pin/autocomplete</strong></summary>

```bash
curl "http://localhost:3000/api/pin/related?id=1234567890&num=50"
curl "http://localhost:3000/api/pin/autocomplete?term=anime+wall"
```

Related pins try Pinterest's `RelatedModulesResource` first, falling back to `RelatedPinFeedResource` if the first comes back empty — two independent resources, so one drifting doesn't take the endpoint down.
</details>

<details>
<summary><strong>GET /api/pin/batch</strong> — many queries in one call</summary>

```bash
curl "http://localhost:3000/api/pin/batch?q=cats&q=dogs&q=birds&per_query=100"
```
</details>

<details>
<summary><strong>GET /api/pin/stream</strong> — NDJSON streaming, no waiting for the full page</summary>

```bash
curl -N "http://localhost:3000/api/pin/stream?query=cats&num=1000"
```

Each line is one complete JSON object — start processing results the moment they arrive instead of waiting for the whole batch.
</details>

<details>
<summary><strong>GET /api/pin/stats</strong> — analytics for a query</summary>

```bash
curl "http://localhost:3000/api/pin/stats?query=sunset+photography&num=500"
```

Returns image/video ratio, top dominant colors, top linked domains, average saves per pin — computed over a live sample.
</details>

<details>
<summary><strong>GET /api/pin/rss</strong> — subscribe to a search as RSS</summary>

```bash
curl "http://localhost:3000/api/pin/rss?query=nature&num=50"
```

Valid RSS 2.0 with `<enclosure>` tags — drop the URL into any feed reader.
</details>

<details>
<summary><strong>POST /api/pin/job · GET /api/pin/job/:id</strong> — background jobs + webhooks</summary>

```bash
curl -X POST "http://localhost:3000/api/pin/job" \
  -H "Content-Type: application/json" \
  -d '{"query":"anime wallpaper","num":10000,"unlimited":true,"callback_url":"https://yourapp.com/webhook"}'

# → { "job_id": "abc123", "status_url": "/api/pin/job/abc123" }

curl "http://localhost:3000/api/pin/job/abc123"
```

Fire-and-forget for very large `unlimited` pulls. Your `callback_url` receives a POST with the full result set once the job finishes; jobs also stay pollable via `status_url` for 30 minutes.
</details>

<details>
<summary><strong>Download & media: /api/pin/download · /download/video · /bulk · /proxy · /collage</strong></summary>

```bash
curl -OJ "http://localhost:3000/api/pin/download?query=cats&number=3"
curl -OJ "http://localhost:3000/api/pin/bulk?query=cute+cat&num=50"
curl "http://localhost:3000/api/pin/proxy?url=https://i.pinimg.com/originals/ab/cd/ef/x.jpg"
curl "http://localhost:3000/api/pin/collage?query=nature&page=1" -o collage.svg
```
</details>

<details>
<summary><strong>GET /api/health · GET /metrics</strong></summary>

```bash
curl "http://localhost:3000/api/health"
curl "http://localhost:3000/metrics"
```
</details>

---

## 🏗️ Architecture

```mermaid
flowchart LR
    Client([Client / Browser]) --> API[Express app.js]
    API --> Cache{{cache.js<br/>memory or Redis}}
    API --> RateLimit[ratelimit.js<br/>optional]
    API --> Engine[pinterest.js<br/>scraping engine]
    Engine --> Proxy[proxy.js<br/>rotation, optional]
    Engine -->|BaseSearchResource| PIN1[(Pinterest)]
    Engine -->|PinResource| PIN1
    Engine -->|BoardFeedResource| PIN1
    Engine -->|RelatedModulesResource| PIN1
    Engine -->|multi-locale headers| PIN1
    API --> RSS[rss.js]
    API --> Webhook[webhook.js]
    API --> PHash[phash.js<br/>opt-in]
```

Every Pinterest-facing call funnels through one `fetchWithTimeout()` in `pinterest.js`, which is where proxy rotation, the concurrency semaphore, and timeouts all live — add a capability there and every endpoint inherits it.

---

## 🚢 Deployment

| Target | Fit | Notes |
|---|---|---|
| **Render (Docker)** | ✅ Best fit | Persistent process — background jobs, webhooks, and Redis connections all need this. `render.yaml` included. |
| **Docker / VPS** | ✅ Best fit | Same reasons as Render. `sharp` needs `libvips` — the Dockerfile already installs it. |
| **Vercel** | ⚠️ Partial | Search/board/user/download work fine as serverless functions. **Background jobs (`/api/pin/job`) won't survive a function timeout**, and `sharp`'s native binary adds real cold-start weight — skip `phash` dedup on Vercel. |

```bash
docker build -t pinterest-api .
docker run -p 3000:3000 --env-file .env pinterest-api
```

### Environment variables (all optional)

```bash
PORT=3000
REDIS_URL=                 # redis://... — cross-instance cache, survives restarts
PROXY_LIST=                # http://user:pass@host:port,http://host2:port
ENABLE_RATE_LIMIT=false
RATE_LIMIT_PER_MIN=60
```

---

## ⚠️ Honest Limitations

Being direct about what "unlimited" and "aggressive" actually mean here, rather than oversell it:

- **"Unlimited" removes *our* artificial cap, not Pinterest's.** With `unlimited=true`, pagination keeps going until Pinterest's own bookmark cursor returns `-end-` — for a broad query that's often several thousand pins; for a narrow one, it's however many exist. There's no infinite well to draw from, because there isn't one on Pinterest's side either.
- **A single IP will eventually get rate-limited by Pinterest itself** on sustained heavy `unlimited` use. `PROXY_LIST` mitigates this by spreading requests across multiple egress IPs — it doesn't make the limit disappear, it raises the ceiling.
- **`/api/pin/comments` is best-effort**, flagged as such above — everything else is built on resource names validated against live Pinterest traffic.
- **`sharp`-based perceptual dedup adds real latency** (it decodes every thumbnail), so it's opt-in, not default.
- This project reverse-engineers Pinterest's own public web API. It's unauthenticated and rate-limit-friendly by design, but it isn't an official Pinterest product — expect to revisit resource names if Pinterest restructures its frontend.

---

## 🗂️ Project Structure

```
pinterest-api/
├── server.js
├── package.json
├── Dockerfile              libvips for sharp, Node 20 slim
├── render.yaml
├── vercel.json
├── .env.example
│
├── api/
│   └── index.js            Vercel serverless adapter
│
├── src/
│   ├── app.js               Express routes — 20 endpoints
│   ├── pinterest.js          scraping engine — search, board, user, detail,
│   │                          comments, related, trending, autocomplete
│   ├── cache.js              pluggable: memory ↔ Redis
│   ├── proxy.js               PROXY_LIST rotation via undici ProxyAgent
│   ├── ratelimit.js           optional per-key token bucket
│   ├── rss.js                 RSS 2.0 generator
│   ├── webhook.js             background jobs + callback delivery
│   ├── phash.js                aHash perceptual dedup
│   └── collage.js              SVG collage generator
│
└── public/
    ├── index.html            web UI — auto-feed, infinite scroll, unlimited toggle
    ├── 404.html
    ├── 500.html
    └── preview/               README screenshots (real UI, live)
        ├── preview.png         home hero (also the og:image)
        ├── search.png          desktop search
        ├── downloader.png      merged Downloader section
        ├── mobile-hero.png     mobile home
        └── mobile-search.png   mobile search
```

---

## 🤝 Contributing

1. Fork → `git checkout -b feat/my-feature`
2. Keep the existing code style (no comments, `const`/`let`, early returns)
3. `git commit -m "feat: add my feature"` → open a PR

---

## ⚖️ License

MIT © [raihan07](https://github.com/raihan07)

> Not affiliated with, endorsed by, or sponsored by Pinterest, Inc. Images remain the property of their respective owners.

---

<div align="center">Built by <a href="https://github.com/raihan07">raihan07</a></div>
