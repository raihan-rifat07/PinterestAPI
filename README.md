<p align="center">
  <img src="docs/banner.png" alt="Pinterest API — unlimited Pinterest search, boards, users and downloads" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white" alt="Node.js 18+">
  <img src="https://img.shields.io/badge/Express-4.21-000000?logo=express&logoColor=white" alt="Express">
  <img src="https://img.shields.io/badge/Version-6.0.0-E60023" alt="Version 6.0.0">
  <img src="https://img.shields.io/badge/License-AGPL%20v3-blue" alt="AGPL-3.0 License">
  <img src="https://img.shields.io/badge/No_API_Key-Required-E60023" alt="No API key required">
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white" alt="Docker ready">
</p>

<p align="center">
  <img src="https://img.shields.io/github/stars/raihan-rifat07/PinterestAPI?style=for-the-badge&logo=github&label=Stars" alt="Stars">
  <img src="https://img.shields.io/github/forks/raihan-rifat07/PinterestAPI?style=for-the-badge&logo=github&label=Forks" alt="Forks">
  <img src="https://img.shields.io/github/issues/raihan-rifat07/PinterestAPI?style=for-the-badge&label=Issues" alt="Issues">
  <img src="https://img.shields.io/github/last-commit/raihan-rifat07/PinterestAPI?style=for-the-badge&label=Last Commit" alt="Last Commit">
</p>

<p align="center">
  <strong>An unlimited Pinterest search engine and media downloader — all in one.</strong><br>
  Search public Pins, explore boards and profiles, retrieve metadata, download images and videos, export results, generate RSS feeds, and run large background jobs — without requiring a Pinterest API key.
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> ·
  <a href="#api-reference">API Docs</a> ·
  <a href="#quick-start">Self-host</a> ·
  <a href="#features">Features</a> ·
  <a href="#technology-stack">Technology Stack</a> ·
  <a href="#deployment">Deployment</a>
</p>

<p align="center">
  <img src="public/preview/preview.png" alt="Pinterest API homepage — search the web interface" width="100%">
</p>

> **Live demo:** not linked here — the Render service (pinterestapiii.onrender.com) is currently unreachable (HTTP 404 as of 2026-12-05), so no live URL is claimed. Run it locally or deploy your own instance with the steps in [Deployment](#deployment).

---

## Screenshots

Real screenshots of the current interface — no mockups. All images are in `public/preview/`.

### Desktop

![Search results](public/preview/search.png)

### Downloader

![Downloader Interface](public/preview/downloader.png)

### Mobile

| Mobile Homepage | Mobile Search |
|---|---|
| ![Mobile Homepage](public/preview/mobile-hero.png) | ![Mobile Search](public/preview/mobile-search.png) |

---

## Table of Contents

- [Overview](#overview)
- [What's New](#whats-new)
- [Changelog](#changelog)
- [Screenshots](#screenshots)
- [Features](#features)
- [Quick Start](#quick-start)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
  - [Search Pins](#1-search-pins)
  - [Pin Details](#2-pin-details)
  - [Pin Comments](#3-pin-comments)
  - [Boards and Users](#4-boards-and-users)
  - [Related Pins and Autocomplete](#5-related-pins-and-autocomplete)
  - [Batch Search](#6-batch-search)
  - [Streaming Results](#7-streaming-results)
  - [Pin Statistics](#8-pin-statistics)
  - [RSS Feeds](#9-rss-feeds)
  - [Background Jobs and Webhooks](#10-background-jobs-and-webhooks)
  - [Downloads and Media](#11-downloads-and-media)
  - [Downloader Resolve API](#12-downloader-resolve-api)
  - [CSV Export](#13-csv-export)
  - [Health and Metrics](#14-health-and-metrics)
- [Architecture](#architecture)
- [Technology Stack](#technology-stack)
- [Deployment](#deployment)
- [Project Structure](#project-structure)
- [Limitations](#limitations)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

---

## Overview

Pinterest API is a unified search, scraping, and downloading platform that uses Pinterest's publicly accessible web resources to retrieve content.

The project combines three separate implementations into one application:

| Project | Contribution |
|---|---|
| PinterestAPI v4 | Search engine, boards, users, pin metadata, statistics, RSS, caching, and API infrastructure |
| Pinterest-Scraper | CSV export and Server-Sent Events job progress |
| PinterestDownloader | URL resolution, image/video downloading, and downloader interface |

The result is a single Node.js application with a web interface and a collection of API endpoints.

### Core Capabilities

- Search Pinterest without an API key.
- Retrieve public Pins, boards, and user profiles.
- Paginate through large result collections.
- Merge search results across multiple Pinterest locales.
- Download images and videos.
- Export search results as CSV.
- Generate bulk ZIP archives.
- Stream results using NDJSON.
- Create background jobs with webhook callbacks.
- Generate RSS feeds from search queries.
- Cache results in memory or Redis.
- Optionally rotate outgoing proxies.
- Monitor application activity through `/metrics`.

---

## What's New

<a id="changelog"></a>

### v6.0.0 — 2026 Pinterest UI

- Rebuilt the interface to match the 2026 Pinterest app (dark, mobile-first): 2-column masonry home feed, floating glass Home / Search / Profile pill, pin "..." bottom sheet (See more / See less / Save / Share / Download / Add to collage / Report), Search ideas tiles from real trending topics, search results with topic chips and Less AI filter, skeleton shimmer while loading, local profile (Pins / Boards / Collages) with board suggestions, and a rebuilt pin detail with red Save, Visit site, and related pins.
- Desktop keeps the full header, wide search pill, and 5-column masonry with hover Save.
- Video pins now play in a custom Binje-style player: seek bar with hover knob and time tooltip, ±10s skip, volume + mute (remembered), speed and quality menus, fullscreen, picture-in-picture, resume from the last position, keyboard shortcuts, double-tap skip on touch, buffering spinner, and auto-hiding controls.
- Search items now also expose `video_formats` (every real rendition) so the player quality menu only ever lists renditions that exist — additive, no existing field changed.
- Fixed the home feed racing a search: a feed batch arriving after a search starts no longer replaces the search results. Idea-tile thumbnails are now fetched at most 3 at a time — 14 concurrent thumbnail searches throttled the real search from ~15s to ~2min.
- UI effects inspired by MoeGallery (MIT, Copyright (c) 2026 violetaini — https://github.com/violetaini/MoeGallery): shine sweep on pin cards, glass pin-detail modal (blur overlay, arrow-key/swipe navigation, neighbour prefetch, `?pin=` deep link), front-page slideshow hero with filmstrip rail, and blur-placeholder image fade-in — reimplemented fresh for this project's dark theme (see `public/index.html`, style `#mg-effects`).

### v5.2.1 — Stability and Documentation

- Added real application screenshots to the README.
- Replaced the outdated preview image with screenshots from the current interface.
- Fixed image proxy stream errors that could crash the Node.js process when Pinterest terminated an upstream connection.
- Added safer response destruction on stream failures.
- No API changes in this release.

### v5.2 — Unified Downloader

- Merged the Downloader into the main application interface.
- Removed the need for a separate Downloader page.
- Added support for Pin URLs, `pin.it` links, bare Pin IDs, board URLs, profile URLs, and plain search terms.
- Added individual download actions, Pin links, title captions, video badges, and load-more support.
- Fixed navigation for Features and FAQ sections.
- Improved Render cold-start handling with longer request timeouts and automatic retry.
- Added a server status check that periodically checks `/api/health`.

### v5.1 — Interface Redesign

- Added a floating glass-style navigation header.
- Introduced a floating action bar for Home, Search, Random, Downloader, and Top.
- Updated the interface with Pinterest-inspired colors.
- Improved desktop and mobile layouts.
- Refined buttons, cards, borders, spacing, and shadows.

### v5.0 — Three-Project Integration

Merged PinterestAPI v4, Pinterest-Scraper, and PinterestDownloader into one Node.js and Express application.

Additional improvements included:

- Reconstructed missing scraping engine functions.
- Fixed incomplete application code.
- Improved video search results.
- Added support for encoded Pinterest Pin IDs.
- Normalized board URLs.
- Added downloader endpoints.
- Added CSV export and SSE job progress.

---

## Features

### Search Engine

| Capability | Detail |
|---|---|
| Keyword search | Search by keyword, with pagination and large result collections |
| Board / profile search | Search using board URLs and usernames |
| Related Pins | Retrieve Pins related to a given Pin |
| Media types | Search image and video content |
| Multi-locale merge | Optionally merge results across up to 4 Pinterest locales |
| Unlimited mode | `unlimited=true` paginates until Pinterest's bookmark is exhausted |

### Rich Pin Metadata

| Field | Included |
|---|---|
| Identity | Pin ID, title, description, Pin type |
| Media | Image URLs, dominant color |
| Engagement | Save count, comment count |
| Context | Creator information, board information, linked domain |
| Commerce | Shopping-related fields where Pinterest provides them |

### Media Downloader

| Capability | Detail |
|---|---|
| Single media | Download individual images and videos |
| URL resolution | Resolve Pin URLs, `pin.it` short links, bare Pin IDs, board and profile URLs, plain search terms |
| Search download | Download results from a search, board, or profile |
| Bulk ZIP | Download multiple images as one ZIP archive |
| Video | Dedicated video download flow via the Downloader interface |

### Data and Automation

| Capability | Detail |
|---|---|
| CSV export | Export search results as CSV |
| RSS 2.0 | Generate an RSS feed from any search query |
| Background jobs | Long searches as jobs, with webhook callbacks |
| Progress | Server-Sent Events job progress, NDJSON result streaming |
| Batch | Multiple queries in a single request |
| Statistics | Live search statistics (image/video ratio, colors, domains, saves) |

### Infrastructure

| Capability | Detail |
|---|---|
| Caching | In-memory cache, optional Redis cache |
| Proxies | Optional outgoing proxy rotation |
| Rate limiting | Optional API-key rate limiting |
| Media proxy | Image proxy for Pinterest image/video hosts |
| Deduplication | Perceptual duplicate detection (optional, via `sharp` + perceptual hash) |
| Observability | Health endpoint (`/api/health`) and Prometheus-style `/metrics` |

## Quick Start

### Requirements

- Node.js 18 or newer
- npm
- Git

### Installation

Clone the repository:

```bash
git clone https://github.com/raihan-rifat07/PinterestAPI.git
```

Navigate into the project:

```bash
cd PinterestAPI
```

Install dependencies:

```bash
npm install
```

Start the application:

```bash
npm start
```

Open your browser:

```text
http://localhost:3000
```

The application starts with default settings. Redis and proxy configuration are optional; per-IP rate limiting is on by default (120/min general, 30/min heavy — set `ENABLE_RATE_LIMIT=false` to disable).

### Development

```bash
npm run dev
```

Check the available scripts in `package.json` if your installation uses different script names.

---

## Environment Variables

Create a `.env` file in the project root if you need optional configuration.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Application port |
| `REDIS_URL` | Empty | Redis connection URL |
| `PROXY_LIST` | Empty | Comma-separated proxy URLs |
| `ENABLE_RATE_LIMIT` | `true` | Per-IP rate limiting (set `false` to disable) |
| `RATE_LIMIT_PER_MIN` | `120` | General requests allowed per minute per IP |
| `RATE_LIMIT_HEAVY_PER_MIN` | `30` | Heavy (scrape/download/LLM) requests per minute per IP |

Example:

```env
PORT=3000

# Optional Redis cache
REDIS_URL=

# Optional proxy rotation
PROXY_LIST=

# Rate limiting is on by default; set false to disable
ENABLE_RATE_LIMIT=true
RATE_LIMIT_PER_MIN=120
RATE_LIMIT_HEAVY_PER_MIN=30
```

Do not commit private credentials or sensitive configuration to your repository.

---

# API Reference

## Base URL

Local:

```text
http://localhost:3000
```

All endpoints are served by the same application. The scraping endpoints do not require a Pinterest API key.

### All Endpoints at a Glance

31 endpoints, all served from the same Express app (`src/app.js`).

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `GET` | `/metrics` | Prometheus-style metrics (uptime, requests, errors, cache, memory) |
| `GET` | `/api/pin` | Single Pin lookup |
| `GET` | `/api/pin/search` | Search Pins by keyword |
| `GET` | `/api/pin/search/stream` | Progressive SSE search (batch events as results arrive) |
| `GET` | `/api/pin/detail` | Metadata for one Pin |
| `GET` | `/api/pin/comments` | Public comment thread (best-effort) |
| `GET` | `/api/pin/board` | Pins from a board URL |
| `GET` | `/api/pin/user` | Pins from a username |
| `GET` | `/api/board/list` | List a user's boards |
| `GET` | `/api/pin/trending` | Trending Pins |
| `GET` | `/api/pin/autocomplete` | Typeahead suggestions |
| `GET` | `/api/pin/related` | Pins related to a Pin |
| `GET` | `/api/pin/batch` | Multiple queries in one request |
| `GET` | `/api/pin/stream` | NDJSON streaming results |
| `GET` | `/api/pin/stats` | Statistics for a search query |
| `GET` | `/api/pin/rss` | RSS 2.0 feed from a search |
| `POST` | `/api/pin/job` | Start a background search job |
| `GET` | `/api/pin/job/:id` | Job status |
| `GET` | `/api/pin/job/:id/events` | SSE job progress |
| `GET` | `/api/pin/image` | Image fetch |
| `GET` | `/api/pin/proxy` | Image/video proxy |
| `GET` | `/api/pin/download` | Search-based download |
| `GET` | `/api/pin/download/video` | Video download |
| `GET` | `/api/pin/bulk` | Bulk ZIP download |
| `GET` | `/api/pin/collage` | SVG collage |
| `GET` | `/api/pin/export/csv` | CSV export |
| `GET` | `/api/resolve` | Resolve a Pinterest URL / ID / term (GET form) |
| `POST` | `/api/resolve` | Resolve a Pinterest URL / ID / term (JSON) |
| `GET` | `/api/download` | Download resolved media by URL |
| `POST` | `/api/assistant/chat` | AI assistant: natural language → real pin searches (Groq/Gemini key, else keyless Pollinations fallback) |

### HTTP Status Codes

| Status | Meaning |
|---|---|
| `200` | Success |
| `400` | Missing or invalid parameter (e.g. no `query`, no `id`) |
| `404` | Pin, board, or job not found — or Pinterest refused guest access for that item |
| `202` | Background job accepted (`POST /api/pin/job`) |
| `413` | Request body too large |
| `429` | Rate limit hit (on by default; disable with `ENABLE_RATE_LIMIT=false`) |
| `500` | Upstream or server error (e.g. Pinterest terminated the connection) |
| `502` | Upstream Pinterest request failed |

### Error Response Format

Errors are JSON with a `status: false` flag and a message, for example:

```json
{
  "status": false,
  "error": "query parameter is required"
}
```


## 1. Search Pins

`GET /api/pin/search`

The primary Pinterest search endpoint.

### Parameters

| Parameter | Type | Default | Description |
|---|---|---|---|
| `query` | String | Required | Search keyword |
| `page` | Integer | `1` | Page number |
| `per_page` | Integer | `50` | Results per page (1–500) |
| `type` | String | `all` | `image`, `video`, or `all` |
| `fields` | String | All | Comma-separated field allowlist |
| `unlimited` | Boolean | `false` | Continue pagination until Pinterest's bookmark is exhausted |
| `locales` | Integer | `1` | Merge results across 1–4 locales |

### Example

```http
GET /api/pin/search?query=anime+wallpaper&per_page=21&unlimited=true&locales=3
```

cURL:

```bash
curl "http://localhost:3000/api/pin/search?query=anime+wallpaper&per_page=21&unlimited=true&locales=3"
```

### Example Response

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
      "number": 1,
      "id": "abc123",
      "type": "image",
      "original": "https://i.pinimg.com/originals/ab/cd/ef/x.jpg",
      "description": "Minimalist anime wallpaper collection",
      "dominant_color": "#e8c9a0",
      "saves": 4210,
      "pinner": {
        "username": "artcurator",
        "avatar": "..."
      },
      "board": {
        "name": "Anime Aesthetics",
        "url": "..."
      }
    }
  ]
}
```

The response above is an illustrative example.

## 2. Pin Details

`GET /api/pin/detail`

Retrieve metadata for a specific Pin.

### Parameters

| Parameter | Type | Description |
|---|---|---|
| `id` | String | Pinterest Pin ID |

Example:

```bash
curl "http://localhost:3000/api/pin/detail?id=1234567890123456789"
```

The endpoint attempts to retrieve detailed public Pin information through Pinterest's available web resources.

## 3. Pin Comments

`GET /api/pin/comments`

Retrieve a Pin's public comment thread on a best-effort basis.

### Parameters

| Parameter | Type | Description |
|---|---|---|
| `id` | String | Pinterest Pin ID |
| `num` | Integer | Number of comments requested |

Example:

```bash
curl "http://localhost:3000/api/pin/comments?id=1234567890123456789&num=20"
```

**Important:** This is one of the least stable endpoints. Pinterest does not provide a documented unauthenticated comment-read endpoint for this use case. The implementation attempts available resource and page-state fallbacks, so results may be empty when Pinterest changes its public web interface.

## 4. Boards and Users

### Get Board Pins

`GET /api/pin/board`

```bash
curl "http://localhost:3000/api/pin/board?url=https://www.pinterest.com/username/boardname/&num=500"
```

### Get User Pins

`GET /api/pin/user`

```bash
curl "http://localhost:3000/api/pin/user?username=aesthetic.feed&num=500"
```

### List User Boards

`GET /api/board/list`

```bash
curl "http://localhost:3000/api/board/list?user=aesthetic.feed"
```

These endpoints retrieve publicly accessible board and profile content.

## 5. Related Pins and Autocomplete

### Related Pins

`GET /api/pin/related`

```bash
curl "http://localhost:3000/api/pin/related?id=1234567890&num=50"
```

The implementation tries Pinterest's `RelatedModulesResource` first and falls back to `RelatedPinFeedResource` when needed.

### Autocomplete

`GET /api/pin/autocomplete`

```bash
curl "http://localhost:3000/api/pin/autocomplete?term=anime+wall"
```

Provides autocomplete suggestions based on Pinterest's available typeahead resources.

## 6. Batch Search

`GET /api/pin/batch`

Run multiple search queries in one request.

```bash
curl "http://localhost:3000/api/pin/batch?q=cats&q=dogs&q=birds&per_query=100"
```

### Parameters

| Parameter | Description |
|---|---|
| `q` | Search query; can be repeated |
| `per_query` | Requested result count per query |

## 7. Streaming Results

`GET /api/pin/stream`

Retrieve results through newline-delimited JSON (NDJSON).

```bash
curl -N "http://localhost:3000/api/pin/stream?query=cats&num=1000"
```

Each line contains an individual JSON object, allowing clients to process results as they arrive instead of waiting for the entire collection.

## 8. Pin Statistics

`GET /api/pin/stats`

Generate statistics for a search query.

```bash
curl "http://localhost:3000/api/pin/stats?query=sunset+photography&num=500"
```

The statistics include:

- Image/video ratio.
- Most common dominant colors.
- Top linked domains.
- Average saves per Pin.

Statistics are calculated from the retrieved sample.

## 9. RSS Feeds

`GET /api/pin/rss`

Generate an RSS 2.0 feed from a Pinterest search.

```bash
curl "http://localhost:3000/api/pin/rss?query=nature&num=50"
```

The generated feed includes enclosure tags and can be added to compatible RSS readers.

## 10. Background Jobs and Webhooks

### Create a Job

`POST /api/pin/job`

Start a background search job.

```bash
curl -X POST "http://localhost:3000/api/pin/job" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "anime wallpaper",
    "num": 10000,
    "unlimited": true,
    "callback_url": "https://yourapp.com/webhook"
  }'
```

Example response:

```json
{
  "job_id": "abc123",
  "status_url": "/api/pin/job/abc123"
}
```

### Check Job Status

`GET /api/pin/job/:id`

```bash
curl "http://localhost:3000/api/pin/job/abc123"
```

### Job Events

`GET /api/pin/job/:id/events`

Subscribe to Server-Sent Events for job progress.

```bash
curl -N "http://localhost:3000/api/pin/job/abc123/events"
```

Large background jobs can be polled through their status URL. The job implementation also supports callback delivery through `callback_url`.

## 11. Downloads and Media

### Search-Based Download

`GET /api/pin/download`

```bash
curl -OJ "http://localhost:3000/api/pin/download?query=cats&number=3"
```

### Bulk ZIP Download

`GET /api/pin/bulk`

```bash
curl -OJ "http://localhost:3000/api/pin/bulk?query=cute+cat&num=50"
```

### Image Proxy

`GET /api/pin/proxy`

```bash
curl "http://localhost:3000/api/pin/proxy?url=https://i.pinimg.com/originals/ab/cd/ef/x.jpg"
```

The proxy supports Pinterest image and video hosts used by the application.

### Video Download

The application also exposes video download functionality through:

```text
GET /api/pin/download/video?url=<v.pinimg.com URL>
```

The Downloader interface provides the integrated media resolution and download workflow.

## 12. Downloader Resolve API

`POST /api/resolve`

Resolve a Pinterest URL, short link, Pin ID, board URL, profile URL, or plain search term.

Example:

```bash
curl -X POST "http://localhost:3000/api/resolve" \
  -H "Content-Type: application/json" \
  -d '{"input":"https://www.pinterest.com/pin/123456789/"}'
```

The resolver classifies the input and returns a response containing fields such as:

```json
{
  "ok": true,
  "type": "pin",
  "title": "Example",
  "pins": [],
  "bookmark": null
}
```

The example is illustrative; the returned fields depend on the resolved input.

The endpoint also supports a GET-based input form:

```text
GET /api/resolve?input=...
```

### Supported Input Types

- Pinterest Pin URLs.
- `pin.it` short links.
- Bare Pin IDs.
- Board URLs.
- Profile URLs.
- Plain search keywords.

### Download Resolved Media

`GET /api/download`

```bash
curl -L "http://localhost:3000/api/download?url=IMAGE_URL&filename=image.jpg" -o image.jpg
```

The downloader supports Pinterest image and video media URLs.

## 13. CSV Export

`GET /api/pin/export/csv`

Export Pinterest search results as CSV.

```bash
curl -L "http://localhost:3000/api/pin/export/csv?query=nature&num=100" -o pins.csv
```

The export includes the scraper's CSV column set, such as:

- Pin ID
- Title
- Image URL
- Saves
- Creator
- Board
- Domain
- Video URL

## 14. Health and Metrics

### Health Check

`GET /api/health`

```bash
curl "http://localhost:3000/api/health"
```

Used by the application to check server availability.

### Metrics

`GET /metrics`

```bash
curl "http://localhost:3000/metrics"
```

Provides application metrics such as uptime, request counts, error counts, cache backend, and memory usage.

---

## Architecture

The application is built around a centralized Express API and Pinterest scraping engine.

```mermaid
flowchart TD
    Client[Browser / API Client] --> Express[Express Application]

    Express --> Cache[Cache Layer]
    Express --> RateLimit[Optional Rate Limiter]
    Express --> Engine[Pinterest Scraping Engine]

    Engine --> Proxy[Optional Proxy Rotation]
    Engine --> Pinterest[(Pinterest Public Web Resources)]

    Express --> Downloader[Media Downloader]
    Express --> RSS[RSS Generator]
    Express --> Jobs[Background Jobs]
    Express --> CSV[CSV Export]
    Express --> Collage[SVG Collage]
    Express --> Metrics[Metrics Endpoint]

    Jobs --> SSE[Server-Sent Events]
    Jobs --> Webhook[Webhook Callback]
```

### Request Flow

1. A browser or API client sends a request.
2. Express receives and validates the request.
3. The cache layer checks for reusable results.
4. The scraping engine retrieves data from Pinterest.
5. Optional proxy rotation and request controls are applied.
6. The response is transformed into the requested format.
7. Results are returned, streamed, downloaded, or stored in a background job.

Pinterest-facing requests are centralized through the scraping engine's request handling, including timeout and concurrency controls.

---

## Technology Stack

<p align="center">
  <img src="https://skillicons.dev/icons?i=nodejs,express,js,html,css,docker,git,github" alt="Technology Stack">
</p>

| Technology | Purpose |
|---|---|
| Node.js 18+ | Backend runtime |
| Express 4 | API framework and static serving |
| Vanilla JavaScript | Web UI logic |
| HTML5 / CSS3 | Web interface |
| sharp | Image decoding for perceptual-hash dedup |
| ioredis | Optional Redis cache |
| undici | HTTP client for Pinterest requests |
| Docker | Container deployment |
| Render / Vercel | Hosting targets |

---

## Deployment

### Render

The repository includes a `render.yaml` configuration.

Render's persistent service model is suitable for background jobs, webhooks, and Redis connections.

### Docker

Build the image:

```bash
docker build -t pinterest-api .
```

Run the container:

```bash
docker run -p 3000:3000 --env-file .env pinterest-api
```

Open:

```text
http://localhost:3000
```

The included Dockerfile installs the system dependencies needed by the application, including `libvips` for `sharp`.

### VPS / Self-Hosted

You can also run the application on a Linux VPS:

```bash
git clone https://github.com/raihan-rifat07/PinterestAPI.git
cd PinterestAPI
npm install
npm start
```

For production, use a process manager or container runtime to keep the application running.

### Vercel

The repository includes a Vercel serverless adapter and configuration.

Some functionality is better suited to a persistent server:

- Long-running background jobs may not survive serverless function timeouts.
- Native `sharp` dependencies can increase cold-start overhead.
- Perceptual-hash deduplication is not recommended for constrained serverless deployments.

For the full feature set, use Render, Docker, or a VPS.

---

## Project Structure

```text
PinterestAPI/
│
├── api/
│   └── index.js
│
├── docs/
│   └── banner.png
│
├── public/
│   ├── index.html
│   ├── 404.html
│   ├── 500.html
│   ├── llms.txt
│   ├── robots.txt
│   ├── app/
│   │   ├── assistant.css
│   │   ├── assistant.js
│   │   ├── discover.css
│   │   ├── discover.js
│   │   ├── lens.css
│   │   ├── lens.js
│   │   ├── liquid-glass.js
│   │   ├── shop.css
│   │   └── shop.js
│   ├── preview/
│   │   ├── preview.png
│   │   ├── search.png
│   │   ├── downloader.png
│   │   ├── mobile-hero.png
│   │   └── mobile-search.png
│   └── vendor/
│       ├── gooey-search-tabs.css
│       ├── gooey-search-tabs.js
│       ├── sileo-toast.css
│       └── sileo-toast.js
│
├── src/
│   ├── app.js
│   ├── pinterest.js
│   ├── cache.js
│   ├── proxy.js
│   ├── ratelimit.js
│   ├── rss.js
│   ├── ssrf.js
│   ├── webhook.js
│   ├── phash.js
│   └── collage.js
│
├── test/
│   └── pinterest.test.js
├── .env.example
├── .gitignore
├── .dockerignore
├── Dockerfile
├── render.yaml
├── vercel.json
├── package.json
├── package-lock.json
├── server.js
└── README.md
```

### Main Components

| Component | Responsibility |
|---|---|
| `server.js` | Application entry point |
| `src/app.js` | Express routes and API handling |
| `src/pinterest.js` | Pinterest scraping and data extraction |
| `src/cache.js` | Memory and Redis caching |
| `src/proxy.js` | Optional proxy rotation |
| `src/ratelimit.js` | Optional request rate limiting |
| `src/rss.js` | RSS feed generation |
| `src/webhook.js` | Background jobs and callback delivery |
| `src/phash.js` | Perceptual duplicate detection |
| `src/collage.js` | SVG collage generation |
| `src/ssrf.js` | SSRF protection for outgoing URLs |
| `api/index.js` | Vercel serverless adapter |
| `public/` | Web interface and static assets |
| `public/app/` | Web UI modules (assistant, discover, lens, shop, liquid-glass) |

---

## Limitations

This project uses Pinterest's publicly accessible web resources rather than an official Pinterest API integration.

A few important limitations:

### Pinterest Rate Limits

Pinterest may throttle requests from shared datacenter IP addresses. Heavy parallel requests can result in occasional `403` responses or empty pages.

The application spaces requests out, and retries may help. Optional proxy rotation can distribute requests across multiple outgoing IPs, but it does not eliminate Pinterest's restrictions.

### Unlimited Search

The `unlimited=true` option removes the application's artificial pagination cap. It does not bypass Pinterest's own result availability or bookmark termination.

Search results depend on what Pinterest makes available for the requested query and locale.

### Pin Details

Some newer encoded Pin IDs may be restricted by Pinterest's guest-access resources. The detail, related, and comments endpoints attempt multiple fallback methods and may return a clear `404` when Pinterest refuses access.

Search results already contain substantial Pin metadata, so detail retrieval is not guaranteed to provide additional information.

### Comments

The comments endpoint is best-effort and may return an empty result if Pinterest changes its internal resources.

### Perceptual Deduplication

Perceptual hashing requires image decoding and can increase processing time. It is optional and should be enabled only when needed.

### Third-Party Changes

Pinterest can change its internal web resources, response formats, and access restrictions at any time. Such changes may require updates to the scraping engine.

---

## Roadmap

No feature promises — the maintenance direction is:

- Keep the scraping engine working as Pinterest changes its public web resources.
- Keep the Render / Docker / Vercel deploy paths working.
- Fix upstream breakage (empty pages, 403s, changed formats) as it is found and verified.

Feature requests and bug reports go in [GitHub Issues](https://github.com/raihan-rifat07/PinterestAPI/issues).

---

## Contributing

Contributions, bug reports, and suggestions are welcome.

1. Fork the repository.
2. Create a feature branch:

   ```bash
   git checkout -b feat/my-feature
   ```

3. Follow the existing code style.
4. Test your changes.
5. Commit your work:

   ```bash
   git commit -m "feat: add my feature"
   ```

6. Open a Pull Request.

---

## License
Copyright (C) 2026 Raihan A. (raihan-rifat07).
Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). See LICENSE for the full text.

> PinterestAPI is an independent, unofficial project and is not affiliated with, endorsed by, or sponsored by Pinterest, Inc. Pinterest and its associated trademarks belong to their respective owners. Images and other media remain the property of their respective owners.

---

<p align="center">
  <strong>Pinterest API v6.0.0</strong>
  <br>
  Search. Explore. Download.
  <br><br>
  <a href="https://github.com/raihan-rifat07/PinterestAPI">GitHub Repository</a>
  <br>
  <sub>Built with Node.js · Express · Vanilla JavaScript</sub>
</p>
