# ImagePro — How This System Was Developed & How It Works

> A complete walkthrough of **ImagePro** (`saas-for-image-optimization`): the idea
> behind it, how it was put together, and exactly how every part works —
> the browser tools, the server API, the tiny database, and the parts that
> are still only skeletons.
>
> **Production update:** since this doc was written, the backend was refactored
> for Vercel deployment (`server/app.js` + `api/index.js`, Postgres via
> `DATABASE_URL` with the sql.js file as local fallback, memory-uploads,
> hashed API keys behind `ADMIN_TOKEN`, enforced daily quotas, SSRF-hardened
> fetch proxy, tests, and fixes for three syntax-breaking fragments in the
> frontend). §§7/13 below describe the *original* design — where they differ
> from the code, the code (and `docs/DEPLOY_VERCEL.md`) wins.

---

## Table of contents

1. [The idea](#1-the-idea)
2. [How it was developed (history)](#2-how-it-was-developed-history)
3. [The big picture: architecture](#3-the-big-picture-architecture)
4. [Repository map](#4-repository-map)
5. [Tech stack](#5-tech-stack)
6. [Frontend — `public/index.html`](#6-frontend--publicindexhtml)
   - [6.1 App shell & navigation](#61-app-shell--navigation)
   - [6.2 How an image flows through the app](#62-how-an-image-flows-through-the-app)
   - [6.3 The 15 tools, one by one](#63-the-15-tools-one-by-one)
   - [6.4 Batch actions, compare, undo](#64-batch-actions-compare-undo)
   - [6.5 Ways images get in](#65-ways-images-get-in)
7. [Backend — `server/index.js`](#7-backend--serverindexjs)
   - [7.1 Startup & request pipeline](#71-startup--request-pipeline)
   - [7.2 The database (sql.js)](#72-the-database-sqljs)
   - [7.3 Sharp image processing](#73-sharp-image-processing)
   - [7.4 API v1 endpoints](#74-api-v1-endpoints)
   - [7.5 Fetch-image proxy](#75-fetch-image-proxy)
   - [7.6 Stripe webhook (Phase 2 skeleton)](#76-stripe-webhook-phase-2-skeleton)
8. [PWA — manifest & service worker](#8-pwa--manifest--service-worker)
9. [Configuration (.env)](#9-configuration-env)
10. [How to run & develop](#10-how-to-run--develop)
11. [End-to-end flows](#11-end-to-end-flows)
12. [Design decisions & trade-offs](#12-design-decisions--trade-offs)
13. [Known limitations & incomplete parts](#13-known-limitations--incomplete-parts)
14. [Suggested next steps](#14-suggested-next-steps)

---

## 1. The idea

Most online image tools work like this: you upload your photo to somebody's
server, they process it, you download it back. That is slow, it costs the
site owner bandwidth/CPU on every single image, and it means your private
photos live on a stranger's machine.

ImagePro flips that model in two halves:

| Half | Who does the work | Why |
|---|---|---|
| **Free web tools** (the main site) | The **user's own browser**, via the Canvas API | Private ("your photos never leave your computer"), zero server cost, works offline as a PWA, no signup |
| **Premium server API** (`/api/v1/*`) | The **server**, via Node + Sharp | Developers/programmatic users pay $9/mo (planned) for API keys; server-side Sharp can do formats/quality browsers can't (AVIF, TIFF, palette PNG…) |

The product promises, in its own UI copy:

- *"Fix your images, no signup required"*
- *"Every tool runs right inside your browser. Your photos never leave your computer. Promise."*
- Free plan: all 15 tools, client-side. Premium plan ($9/mo, **"Coming Soon"**):
  server-side processing, API access with your own key, faster batching.

So the system was designed as a **client-first SaaS skeleton**: give away the
browser tools (cheap to serve, genuinely private), and build the paid layer
(API keys + Stripe) on the server side, to be switched on later. The Stripe
button in the UI literally says *"Premium coming soon — Stripe integration
in Phase 2"*, which tells you the intended roadmap.

## 2. How it was developed (history)

The Git history is very short — two commits:

```
cf2c809  first commit
         └─ README.md only (placeholder)

afcd023  feat: initial ImagePro SaaS - client canvas tools + Express + Sharp API
         └─ 12 files, ~4,000 insertions, all in ONE commit
```

That second commit added everything at once: the whole frontend
(`public/index.html`, ~1,900 lines), the whole backend (`server/index.js`,
236 lines), PWA files, `package.json`, `.env.example`, `start.bat`.

What that tells you about how it was developed:

- **Big-bang MVP, not incremental.** There is no commit-by-commit evolution
  to learn from — the first working version landed complete. This is typical
  of a quickly-built prototype/MVP.
- **No build step.** No bundler, no TypeScript, no framework. The frontend is
  one hand-written HTML file with inline CSS/JS; the backend is one plain
  Node file. You edit a file, refresh/run, done.
- **No tests, no CI, no linting** exist in the repo. Correctness is "open it
  in a browser and try it."
- **Windows-first local dev**: `start.bat` double-clicks the server up on
  Windows (`npm start`, opens at `http://localhost:3000`).
- The original `README.md` is still just a 64-byte placeholder
  (`# saas-for-image-optimization`) — which is why this document exists.

## 3. The big picture: architecture

There are only **two moving parts**: a static single-page frontend, and one
Express server that (a) serves that frontend and (b) offers an optional
paid-style API. The free tools never touch the server at all.

```mermaid
flowchart TB
    subgraph Browser["User's browser"]
        UI["public/index.html<br/>SPA: Home / Tools / Pricing<br/>15 canvas tools"]
        SW["public/sw.js<br/>Service worker (PWA cache)"]
        UI --- SW
    end

    subgraph Server["server/index.js — Express :3000"]
        direction TB
        STATIC["express.static(public/)<br/>+ SPA fallback"]
        PROXY["GET /api/fetch-image<br/>URL import proxy"]
        API["POST /api/v1/compress|convert|resize|info<br/>x-api-key + 60 req/min"]
        KEYS["/api/keys CRUD"]
        STRIPE["POST /api/stripe/webhook<br/>(stub)"]
        SHARP["sharpProcess()<br/>Sharp pipeline → Buffer"]
        DB["sql.js in-memory SQLite<br/>data.db file"] 
        API --> SHARP
        KEYS --> DB
        API -.-> DB
    end

    CDN["CDNs (loaded on demand)<br/>JSZip · Tesseract.js · Dropbox dropins"]
    DBFY["Google Drive / Dropbox<br/>(user's own cloud)"]

    Browser -->|"page load, URL-import,<br/>cloud URLs"| Server
    Browser -->|"JSZip, OCR engine"| CDN
    Browser -->|"optional, BYO key"| DBFY
    Server -->|"fetch the image URL"| Internet["Any image URL on the internet"]
```

Key insight: **the server is almost optional for the website itself.**
You could host `public/` on any static host and the 15 tools would still
work. The server exists for (1) URL imports (browsers can't fetch many
URLs cross-origin), and (2) the monetizable API.

## 4. Repository map

```
saas-for-image-optimization/
├── package.json            # name "image-saas", scripts: start / dev
├── package-lock.json
├── .env.example            # PORT, JWT_SECRET, limits, Stripe keys
├── .gitignore              # node_modules, .env, data.db, public/uploads/
├── start.bat               # Windows double-click launcher
├── README.md               # placeholder only (superseded by this doc)
├── docs/
│   └── HOW_THIS_SYSTEM_WORKS.md   # ← this file
├── server/
│   └── index.js            # 236 lines — the ENTIRE backend
└── public/
    ├── index.html          # ~1,900 lines / ~102 KB — the ENTIRE frontend
    ├── manifest.json       # PWA manifest
    ├── sw.js               # service worker
    ├── icon-192.svg / icon-512.svg / icon-192.png
    └── uploads/            # created at runtime; API temp files land here
                            # (and are deleted immediately after use)
```

Created at runtime (gitignored): `data.db` (the SQLite file) and
`public/uploads/`.

## 5. Tech stack

| Layer | Choice | Version (package.json) | Why / role |
|---|---|---|---|
| Runtime | Node.js | — (any modern Node; developed on Node 26/Windows) | Runs the server |
| Web server | Express | `^4.21.0` | Serves SPA + API |
| Server image engine | **Sharp** (libvips) | `^0.35.3` | Fast native image processing: resize, convert (incl. AVIF/TIFF), compress |
| Uploads | Multer | `^1.4.5-lts.1` | Multipart file upload → temp file (50 MB cap) |
| Rate limiting | express-rate-limit | `^7.4.0` | 60 req/min on API v1 |
| Database | sql.js (SQLite compiled to WASM) | `^1.11.0` | Real SQLite with **zero native build** — `npm install` just works everywhere |
| IDs | uuid | `^10.0.0` | API key / row IDs |
| Config | dotenv | `^16.4.5` | `.env` → `process.env` |
| Payments | stripe | `^22.3.2` | Webhook verification only (skeleton — see §7.6) |
| Frontend | Vanilla HTML/CSS/JS + Canvas 2D | — | No framework/bundler; Inter font from Google Fonts |
| Frontend libs (CDN) | JSZip 3.10.1, Tesseract.js 5.1.1, Dropbox dropins | loaded lazily at runtime | ZIP in/out, OCR, cloud picker — only fetched when needed |

## 6. Frontend — `public/index.html`

Everything the user touches lives in this one file: all CSS in a `<style>`
block, all markup, and ~1,400 lines of inline `<script>`. It is a
**single-page app without a router**: three `<section>` "pages"
(`#page-home`, `#page-tools`, `#page-pricing`), shown/hidden by toggling a
CSS class. The URL never changes.

### 6.1 App shell & navigation

- `showPage(name)` — hides all `.page` sections, activates one, highlights
  the nav link, scrolls to top. Wired to header nav, the hero CTA
  ("Start Free"), the pricing buttons.
- **Home**: hero + a grid of 12 feature cards describing the tools.
- **Pricing**: Free ($0, all tools client-side) vs Premium ($9/mo, API —
  button currently just toasts *"Premium coming soon — Stripe integration
  in Phase 2"*).
- **Tools**: the actual app (below).
- A toast helper (`toast(msg)`) gives 3-second bottom-pill feedback for
  almost every action/error.
- On load it also: registers the service worker, injects JSZip from CDN,
  shows a random tip ("WebP is usually 25–35% smaller than JPEG…"), and
  stamps a "🔒 Free mode — all tools run client-side" banner.

### 6.2 How an image flows through the app

```
 drop / pick / URL / paste ──► handleFiles() ──► addItem(file)
                                                        │
                              renderCard() ◄────────────┘  (card appears: "Queued…")
                                  │
                              queue (addItem._queue)
                                  │
                    processNextFromQueue()   ← requestIdleCallback, timeout 200 ms
                                  │            (intended sequential, keeps UI smooth)
                                  ▼
                    processItem(item)          ← reads activeTool AT THIS MOMENT
                        ├─ loadImage(file)     ← object URL, FileReader fallback
                        └─ switch (activeTool) → one processXxx(item, img) function
                                  │
                                  ▼  returns { blob, dataUrl }
                    history.push(previous)  (undo stack, max 20)
                    updateCard('done')      ← thumbnail, KB badges, "saved n%"
```

Important details of that pipeline:

- **State** is just a global `items[]` array. Each item:
  `{ id, file, name, status, origSize, finalSize, origUrl, finalBlob,
  finalUrl, sourceZip, history[] }`.
- **Tool settings are read live from the DOM** at processing time (e.g.
  `document.getElementById('cmpTarget').value`). Consequence: if you drop
  5 images and switch tool tab mid-batch, queued images process with the
  *new* tool/settings. That's the actual behaviour.
- **Each tool function** follows the same contract: draw the decoded
  `<img>` onto an offscreen `<canvas>`, manipulate, then
  `blobFromCanvas()` (a Promise wrapper around `canvas.toBlob`) and return
  `{ blob, dataUrl: URL.createObjectURL(blob) }`.
- **Cards** show processing state (pulsing border), original vs new size
  badges, % saved, and buttons: Download, Compare, Undo (↩), Remove (✖).
  Removing/revoking correctly calls `URL.revokeObjectURL`.
- Pixel-level tools (`getImageData`/`putImageData` loops) run on the main
  thread, so very large images will jank/freeze briefly — there is no Web
  Worker. The idle-callback queue is the mitigation.

### 6.3 The 15 tools, one by one

All tabs share one dropzone + one results grid; switching tabs swaps the
settings panel and sets `activeTool`.

| # | Tool | How it actually works (in `processXxx`) |
|---|---|---|
| 1 | **Compress** (`processCompress`) | The cleverest one. Goal: get under a **target KB**. If already under, returns the original file untouched. Detects transparency by sampling a 64×64 copy (`checkAlphaSmall`: >2% pixels with alpha <254 → needs PNG). Tries format strategies (JPEG→WebP if supported, else PNG for alpha) at scales `[1, 0.8/0.7, 0.6/0.5, 0.4]`; at each scale does a quick quality-50 test, then a **binary search (5 iterations, quality 10–90)** for the highest quality that still fits the target. Last resort: scale down 0.3→0.1 at JPEG q40. |
| 2 | **Resize** (`processResize`) | Reads target W×H (H=0 = auto). With "keep ratio" it fits inside the box preserving aspect ratio; draws scaled onto a W×H canvas; exports JPEG (or PNG if source was PNG) at q92. |
| 3 | **Crop** (`processCrop`) | Insets from top/bottom/left/right, drawn with `drawImage(img, x, y, cw, ch, 0,0, cw,ch)`. Optional aspect-ratio presets (1:1, 4:3, 16:9, 3:2) shrink w/h to fit the ratio, anchored top-left. Exports PNG. |
| 4 | **Convert** (`processConvert`) | Redraws at natural size and re-encodes via `toBlob` mime map: jpeg/png/webp/gif/bmp at chosen quality. JPEG gets a white background fill first (no alpha in JPEG). Note: browser `toBlob` silently falls back to PNG for unsupported types (e.g. GIF/BMP in some browsers). |
| 5 | **Rotate / Flip** (`processRotate`) | 90°/−90°/180° via `translate(center)+rotate`, hflip/vflip via `scale(±1)`, swapping canvas w/h for ±90°. Exports q92 (PNG kept if source PNG). |
| 6 | **Filters** (`processFilters`) | Sliders for grayscale, sepia, blur, brightness, contrast, saturation are composed into a CSS `ctx.filter` string and baked into the canvas. Moving sliders also **live-previews** by setting `style.filter` on result thumbnails (+ a dynamically-added Reset button). Exports PNG. |
| 7 | **Border** (`processBorder`) | Canvas grows by 2×border-width on each axis, filled with the chosen colour; image drawn inset; optional rounded-corner clip path. Exports PNG. |
| 8 | **Erase Watermark** (`processWatermark`, tab labelled "Watermark") | User picks an approximate corner/centre region (as % of w/h) + strength, *not* a drag-selection. Three pixel methods: **Blur** = multi-pass 3×3 box blur over the region; **Patch** = copy nearest pixel from outside the region, blended by distance; **Smart Fill** = median colour of an 8 px ring around the region, blended inward (best on solid backgrounds). Exports PNG. |
| 9 | **Sharpen** (`processSharpen`) | Optional **median denoise** (per-channel median over a radius window, radius = denoise slider), then an **unsharp-mask convolution** with a cross kernel `[0,-k,0, -k,1+2k,-k, 0,-k,0]`, clamped 0–255. Exports PNG. |
| 10 | **Upscale** (`processUpscale`) | 2×/3×/4× enlargement. *Smooth*: single high-quality smoothing draw. *Sharp*: enlarges in ≤2× steps, applying a light sharpen convolution after each step (round-tripping through `canvasToImg`). This is interpolation, not AI upscaling. Exports PNG. |
| 11 | **Meme** (`processMeme`) | Semi-transparent black bars + stroked/filled Impact text (top/bottom, custom size/colour) drawn over the image. Exports PNG. |
| 12 | **Info / Palette** (`processInfo`) | No output image (returns original). Samples every 4th pixel, **bucket-quantizes** colours (round RGB to nearest 32), counts, keeps top 8 → hex palette swatches. Fills the info panel table: dimensions, aspect ratio, size, megapixels, palette. |
| 13 | **Merge** (`processMerge`) | Loads *all* other queued items' files, sums widths (horizontal) or heights (vertical) + gaps, draws them in a row/column on one canvas. Only the current item's card receives the merged PNG. Batch bar is hidden in this mode. |
| 14 | **Remove BG** (`processRemoveBg`) | Two modes. **Chroma key**: pixels within tolerance distance (squared) of the key colour → alpha 0. **Smart Edge Detect**: grayscale (0.3/0.59/0.11 luminance) → **Sobel edge detection** (magnitude > tolerance) → dilate edges 3×3 → **flood-fill from every border pixel** avoiding edges → flooded pixels become transparent. A classic pre-AI background remover; works on solid/simple backgrounds. Exports PNG. |
| 15 | **OCR** (`processOcr`) | Lazily injects **Tesseract.js 5.1.1** from cdnjs on first use, renders the image to a PNG data URL, calls `Tesseract.recognize(dataUrl, lang)` (10 languages) with live progress in the status line. Result appears in a copyable text box. Returns the original blob. First run downloads the OCR engine + language data (~MBs), then it's cached by the service worker. |

Shared helpers: `loadImage` (object-URL decode with `FileReader` fallback),
`blobFromCanvas`, `canvasToImg`, `esc()` (HTML escaping for filenames),
`downloadOne()` (extension from blob MIME type).

### 6.4 Batch actions, compare, undo

- **Download All as ZIP** — JSZip packs every finished `finalBlob` into
  `images.zip` (extension re-derived from MIME type).
- **Reprocess All / Apply to All** — resets/re-runs `processSequential()`,
  which steps through items with `setTimeout` + `requestIdleCallback` so
  the browser can paint between heavy jobs.
- **Compare** — modal with a draggable before/after slider (mouse + touch):
  original underneath, processed clipped in an overlay whose width follows
  the handle.
- **Undo (↩)** — per-item `history[]` stack (last 20 results); pops the
  previous blob/URL back onto the card.
- **ZIP intake** — dropping a `.zip` unpacks it with JSZip and feeds every
  image entry through the same `addItem()` path.
- Supported intake extensions: `jpg jpeg png webp bmp tiff tif gif avif svg
  ico heic heif jfif` (+ `.zip`). Note HEIC/AVIF/TIFF decoding depends on
  the browser — Chrome/Safari handle some of these natively, Firefox
  handles fewer; failures surface as a decode error on the card.

### 6.5 Ways images get in

1. **Drag-drop / file picker** — the dropzone (`accept="image/*,.zip"`, multiple).
2. **URL import** — paste a URL → `GET /api/fetch-image?url=…` on the server
   proxies it (browsers can't fetch cross-origin images directly) → blob →
   `addItem()`. This is the one feature that *requires* the Node server.
3. **Google Drive** — asks for the user's own API key (`localStorage`),
   but the picker itself is a stub: it opens drive.google.com in a new tab
   and toasts to paste a share link into the URL field instead.
4. **Dropbox** — loads the real Dropbox dropins SDK with the user's app key
   (`localStorage`), lets them pick files, then routes each file's link
   through `/api/fetch-image` like a normal URL.

## 7. Backend — `server/index.js`

One file, 236 lines, five responsibilities. Everything is plain Express —
no routes folder, no controllers, no ORM.

### 7.1 Startup & request pipeline

```js
require('dotenv').config();
app.post('/api/stripe/webhook', express.raw(...), ...)   // FIRST, on purpose:
app.use(express.json());                                  // raw body must be
app.use(express.urlencoded(...));                         // read before JSON parsing
await initDb();                                           // sql.js + data.db
app.listen(PORT)                                          // only after DB ready
```

Route registration order matters and is deliberate:

1. **Stripe webhook** with `express.raw()` — signature verification needs
   the untouched body, so it is registered *before* `express.json()`.
2. JSON/urlencoded body parsing.
3. `/api/fetch-image` proxy.
4. `/api/keys` management.
5. `/api/v1/*` image API (key auth → rate limit → multer → handler).
6. Static files (`public/`) + SPA fallback: unknown non-API paths return
   `index.html`; unknown `/api/` or `/uploads/` paths return JSON 404.

### 7.2 The database (sql.js)

There is exactly **one table**:

```sql
CREATE TABLE IF NOT EXISTS api_keys (
  id         TEXT PRIMARY KEY,
  name       TEXT DEFAULT 'Default',
  key        TEXT UNIQUE NOT NULL,          -- e.g. imgpro_<44 hex chars>
  created_at TEXT DEFAULT (datetime('now')),
  active     INTEGER DEFAULT 1
);
```

How it works:

- `initDb()` loads WASM SQLite via sql.js; if `data.db` exists at the repo
  root it's opened, otherwise a fresh empty DB is created.
- Data lives **in memory** while running. `saveDb()` calls `db.export()`
  and writes the whole file back to `data.db` — this happens on *every*
  `dbRun()` write (and at init).
- Tiny helpers wrap the sql.js prepared-statement API:
  `dbGet` (one row → object), `dbAll` (many rows), `dbRun` (write + persist).

Trade-off: zero native dependencies (`npm install` never fails on a
compiler), perfect for a single-process MVP — but rewriting the entire DB
file per write and one-process-at-a-time don't scale to multiple server
instances (see §13).

### 7.3 Sharp image processing

One helper powers all API endpoints:

```js
async function sharpProcess(filePath, opts) {
  meta = await sharp(filePath).metadata();
  if (opts.width || opts.height)
    pipeline.resize(w, h, { fit: opts.fit || 'contain', withoutEnlargement: true });
  fmt = FORMAT_MAP[opts.format] || (meta.format === 'svg' ? 'png' : meta.format);
  pipeline.toFormat(fmt, fmt === 'png' ? { palette: true } : { quality: q });
  return { buffer, format, width, height, size };
}
```

- `FORMAT_MAP`: jpeg/jpg/png/webp/gif/avif/tiff. SVG input falls back to PNG.
- PNG always uses `palette: true` (quantized, smaller); other formats use
  the requested quality (default 80 compress / 85 convert+resize).
- Result metadata is returned in response headers
  (`X-Image-Width`, `X-Image-Height`, `X-Image-Format`).

Uploads: Multer `dest: public/uploads`, `fileSize` cap **50 MB**,
single file field named `image`. Each handler deletes its temp file in a
`finally` block after processing.

### 7.4 API v1 endpoints

All four require header `x-api-key: imgpro_…` (checked by
`apiKeyMiddleware` against the `api_keys` table, `active = 1`) and share a
rate limiter of **60 requests/minute** (`express-rate-limit`; on overflow:
`429 { "error": "Rate limit exceeded (60/min)" }`). Params may come from
query string *or* multipart body. Success = raw image bytes back (except
`/info`, which returns JSON). Errors: `401` bad/missing key, `400` bad
params, `429` rate limit, `500` processing error.

| Endpoint | Params (defaults) | Returns |
|---|---|---|
| `POST /api/v1/compress` | `quality` (80), `format` (original) | compressed image + `X-Image-*` headers |
| `POST /api/v1/convert` | `format` (required-ish, default jpeg; validated against FORMAT_MAP), `quality` (85) | converted image |
| `POST /api/v1/resize` | `width`/`height` (one required), `fit` (`contain`), `format`, `quality` (85) | resized image |
| `POST /api/v1/info` | — | JSON: width, height, format, size, space, channels, density, hasAlpha, aspectRatio |

API-key management (note: **not** authenticated — see §13):

| Endpoint | Behaviour |
|---|---|
| `GET /api/keys` | Lists all keys (id, name, full key value, created_at, active) |
| `POST /api/keys` | Creates key: `imgpro_` + uuid hex ×2. Body `{ name? }` |
| `DELETE /api/keys/:id` | Soft-delete: sets `active = 0` (row kept for audit) |

Interactive docs are served as a hard-coded HTML string at
`GET /api/v1/docs` (styled dark page with curl examples).

Example:

```bash
curl -X POST -H "x-api-key: imgpro_xxx" \
  -F "image=@photo.jpg" -F "quality=70" \
  http://localhost:3000/api/v1/compress > out.jpg
```

### 7.5 Fetch-image proxy

`GET /api/fetch-image?url=<encoded URL>` — plain `http`/`https.get`, checks
the response `content-type` starts with `image/`, then pipes the bytes to
the browser. This is what makes "paste an image URL" and the Dropbox flow
work despite CORS. (Hardening notes in §13.)

### 7.6 Stripe webhook (Phase 2 skeleton)

`POST /api/stripe/webhook` correctly reads the raw body and verifies the
signature with `stripe.webhooks.constructEvent(...)` (400 on bad
signature). **But that is all it does** — it replies `{received: true}` and
never looks at the event (no code path grants premium, creates keys, or
records users). There is no checkout flow, no user table, and the frontend
Premium button is a toast. Payments are designed-for but not implemented.

## 8. PWA — manifest & service worker

- **`manifest.json`**: name "ImagePro", `display: standalone`,
  theme `#6c5ce7`, SVG icons 192/512 — installable as an app.
- **`sw.js`** registers from `index.html` and uses three caching strategies:
  - **Static assets** (`/`, `index.html`, manifest, icons): cache-first,
    populated on `install` (`imgpro-v2`), old caches purged on `activate`.
  - **CDN scripts** (cdnjs/jsdelivr): cache-on-first-fetch into
    `imgpro-cdn` — this is what makes JSZip and the Tesseract engine work
    on repeat visits, even offline. (Cache-first with no revalidation, so a
    CDN update needs a cache-name bump.)
  - **`/api/*`**: network-only; offline returns a JSON `503 {error:"Offline"}`.

## 9. Configuration (.env)

Copy `.env.example` → `.env`. What each variable *actually* does today:

| Variable | Used? | Effect |
|---|---|---|
| `PORT` (default `3000`) | ✅ | Server port |
| `STRIPE_SECRET_KEY` | ✅ (partially) | Webhook verification only |
| `STRIPE_WEBHOOK_SECRET` | ✅ (partially) | Webhook signing secret |
| `JWT_SECRET` | ❌ defined, never read | Placeholder for a future user-auth system |
| `FREE_DAILY_LIMIT` (5) | ❌ defined, never read | Intended free-tier quota — not enforced |
| `PREMIUM_DAILY_LIMIT` (100) | ❌ defined, never read | Intended premium quota — not enforced (the *pricing page copy* mentions "100/day") |

## 10. How to run & develop

**Prerequisites:** Node.js (modern LTS+ is fine) and npm. No build step,
no database server to install.

```bash
# 1. install dependencies
npm install

# 2. (optional) configure
cp .env.example .env        # Windows: copy .env.example .env

# 3a. run
npm start                   # node server/index.js
# 3b. or run with auto-restart on save
npm run dev                 # node --watch server/index.js

# Windows double-click option:
start.bat                   # → npm start, prints http://localhost:3000
```

Then open <http://localhost:3000>. First run creates `data.db` and
`public/uploads/` automatically.

**Typical dev loop:** edit `public/index.html` → refresh browser (bump the
service-worker cache name in `sw.js` if you change caching behaviour) ·
edit `server/index.js` → restart / use `npm run dev`.

**Making an API key** (no UI exists for this — use curl/Postman):

```bash
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" -d '{"name":"my-app"}'
# → { "id": "...", "name": "my-app", "key": "imgpro_…" }
```

## 11. End-to-end flows

**A. Compress a photo to 100 KB (free, no server involved)**

```
Drop photo → Compress tab (Target 100 KB) → canvas encode loop:
  try JPEG q50 → binary-search highest q ≤100 KB → card shows
  "87.3 KB (saved 74%)" → Download / Download-All-ZIP
```

**B. Paste an image URL**

```
URL field → GET /api/fetch-image?url=… → server pipes image bytes
→ browser blob → File → addItem() → same canvas pipeline as (A)
```

**C. Programmatic API use (the future premium path)**

```
POST /api/keys → key stored in data.db
POST /api/v1/resize  (x-api-key, -F image=@in.jpg -F width=800)
→ multer temp file → sharp resize/convert → bytes + X-Image-* headers
→ temp file deleted
```

**D. OCR a screenshot**

```
OCR tab → drop image → Tesseract.js injected from CDN (cached by SW)
→ recognize(pngDataUrl, lang) with % progress → text box → Copy button
```

## 12. Design decisions & trade-offs

| Decision | Why | Cost |
|---|---|---|
| Process in the browser first | Privacy, zero marginal server cost, offline | Main-thread jank on huge images; limited to what canvas encoders support (no AVIF encode, GIF/BMP flaky) |
| One giant `index.html`, no framework/bundler | Fastest possible MVP; deploy = serve a folder | Hard to navigate/test; everything global; ~1,900 lines in one file |
| One `server/index.js` | Same as above | Same; route order is load-bearing (Stripe raw-body must stay first) |
| sql.js + `data.db` file | No native deps, no separate DB server, survives restarts | Whole-file rewrite per write; single-process assumption; no concurrent writers |
| API keys in a table + `x-api-key` header | Simple monetizable gate for Sharp API | No users, no quotas enforced yet, key-management endpoints are unauthenticated |
| Lazy CDN libs (JSZip/Tesseract/Dropbox) | Small initial load; pay-for-what-you-use | First-use latency; requires internet once (then SW-cached) |
| PWA + service worker | "Installable", offline repeat visits | Cache invalidation is manual (bump `imgpro-v2`); see icon issue in §13 |

## 13. Known limitations & incomplete parts

Documented honestly so nobody mistakes the skeleton for the finished SaaS:

**Monetization/auth — designed, not built**
- Stripe webhook verifies signatures but ignores the event: no checkout,
  no premium granting, no user accounts table. Premium CTA is a toast.
- `JWT_SECRET`, `FREE_DAILY_LIMIT`, `PREMIUM_DAILY_LIMIT` are defined in
  `.env.example` but **never read by any code**. The "$9/mo · 100/day"
  pricing copy describes intent, not enforcement.
- `GET/POST/DELETE /api/keys` have **no authentication** — anyone who can
  reach the server can list every API key (including secret values) or
  create/deactivate keys. Fine for localhost dev; must be fixed before any
  public deployment.
- Rate limit is per-IP (express-rate-limit default), not per-API-key.

**Backend hardening**
- `/api/fetch-image` is an open proxy: it fetches any `http(s)` URL the
  server can reach (no allowlist/blocklist for private IPs → SSRF risk),
  with no timeout or size cap; it only checks `content-type`.
- Uploads land in `public/uploads/` (a static-served directory) — random
  Multer filenames + immediate deletion in `finally` keep this low-risk,
  but a memory-stream (Sharp-from-buffer) design would be cleaner.
- No server-side file-type validation; a non-image upload just fails in
  Sharp with a 500.
- sql.js whole-file persistence means concurrent multi-instance deploys
  would corrupt/lose writes. `data.db` must be on persistent storage.

**Frontend caveats**
- Google Drive button is a stub (opens Drive in a tab; real flow is
  "paste a share link"). Dropbox flow needs the user's own app key.
- HEIC/AVIF/TIFF *inputs* only decode if the browser supports them natively.
- A few leftover dead-code fragments exist in `index.html` (unreachable
  statements after `return` in the compress fallback, a stray closing
  fragment in the border function, an orphaned snippet after
  `smartFill`) — harmless at runtime, worth cleaning up.
- Service worker precaches `/icon-512.png`, but the repo ships
  `icon-512.svg` (no 512 PNG) — `cache.addAll` can reject on that 404 and
  fail SW installation. Ship the PNG or fix the list.
- Settings are read at processing time, so changing tool/settings while a
  batch queues changes what queued items get.
- `README.md` in the repo root is still the placeholder title only.

## 14. Suggested next steps

In the order the original design implies (Phase 2 first):

1. **Auth + users**: use the dormant `JWT_SECRET`; add a `users` table;
   protect `/api/keys` (owner-only) and list them in a dashboard UI.
2. **Finish Stripe**: checkout session → webhook on
   `checkout.session.completed` → link user ↔ API key/premium; enforce
   `FREE_DAILY_LIMIT` / `PREMIUM_DAILY_LIMIT` per user/key (the env vars
   and pricing copy are already written for this).
3. **Per-key rate limiting** (keyGenerator = API key id), and move limits
   into the `apiKeyMiddleware` that already loads the key row.
4. **Harden `/api/fetch-image`**: block private/link-local IPs, cap size,
   add timeout, allowlist `https` only.
5. **Fix PWA precache** (add real `icon-512.png` or drop it from `sw.js`),
   and delete the dead code fragments in `index.html`.
6. **Split the monoliths when it hurts**: `public/` into modules (tool
   functions are already cleanly separated as `processXxx`), server into
   routes/middleware/db files. Add tests around `sharpProcess` and the
   compress-to-target loop.
7. **Performance**: move pixel-heavy tools (Remove BG, Sharpen, Watermark)
   into a Web Worker so the UI never freezes; replace sql.js with a real
   SQLite/Postgres connection if deploying multi-instance.
8. **Finish cloud import**: implement the real Google Picker (the callback
   shell exists) so Drive works without the paste-a-link workaround.

---

*Generated from a full read of the codebase (`server/index.js`,
`public/index.html`, `public/sw.js`, `public/manifest.json`,
`package.json`, `.env.example`, git history). Where the code disagrees
with the UI copy, this document sides with the code.*
