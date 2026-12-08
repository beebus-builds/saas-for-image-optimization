# ImagePro — Online Image Tools

Compress (best effort to a target KB), resize, crop, convert, rotate, filter, border,
watermark-erase, sharpen, upscale, meme maker, merge, background removal,
image-info/palette, and OCR. The separate canvas editor also supports image
layers, brush/eraser painting, text, rectangle and ellipse layers, layer
transforms, opacity/order, undo/redo, and PNG export.
Most edits run in your browser (Canvas API, no signup); URL/cloud imports and
OCR download external resources, and an optional server-side **image API** is
powered by Sharp for programmatic use.
Browser exports are JPEG, PNG, and WebP; animated GIFs are treated as still
images. Background removal uses basic color/edge detection, not AI. Exact
compression targets are not always possible, and the result will say when
the smallest available output is still over the requested size.

## Quick start (local)

```bash
npm install
cp .env.example .env     # optional for local dev
npm start                # → http://localhost:3000
npm run dev              # auto-restart on save (node --watch)
npm test                 # test suite (node:test, no extra deps)
```

Windows: double-click `start.bat`.

## Deploy to Vercel

Prepared for Vercel serverless: static frontend from the CDN, Express API
as a function (`api/index.js`), Sharp from memory buffers, and Postgres
(Neon) via `DATABASE_URL` for persistent API keys/quotas. It is not yet a
self-serve paid SaaS: checkout and user accounts are not implemented.

**→ Full step-by-step: [`docs/DEPLOY_VERCEL.md`](docs/DEPLOY_VERCEL.md)**
(env vars, Neon setup, Stripe webhook, post-deploy checklist, troubleshooting)

## Project structure

```
public/index.html   Main SPA with the 15 image tools
public/editor.html  Layered canvas editor workspace
public/editor.js    Canvas editing, layer stack, and history
public/editor.css   Canvas editor layout and responsive styles
public/sw.js        Service worker (cache-first static + CDN, bump CACHE on UI changes)
public/manifest.json
server/app.js       Express app (routes, auth, quotas, security headers)
server/db.js        Data layer: Postgres (Neon) or local sql.js data.db fallback
server/image.js     Sharp pipeline (buffer-in/buffer-out, EXIF rotate)
server/security.js  SSRF-safe fetch proxy, key hashing, admin guard, rate limiter
server/config.js    Environment configuration + startup warnings
server/index.js     Local entry point (`npm start`)
api/index.js        Vercel serverless entry point (exports the same app)
tests/              node:test suites (API, security, frontend syntax)
docs/               HOW_THIS_SYSTEM_WORKS.md · DEPLOY_VERCEL.md
```

## API (server-side, key required)

```bash
# mint a key (admin only; plaintext shown once, only its hash is stored)
curl -X POST http://localhost:3000/api/keys \
  -H "Content-Type: application/json" -H "x-admin-token: $ADMIN_TOKEN" \
  -d '{"name":"my-app"}'

# use it
curl -X POST http://localhost:3000/api/v1/compress \
  -H "x-api-key: imgpro_…" -F "image=@photo.jpg" -F "quality=70" > out.jpg
```

Endpoints: `POST /api/v1/compress|convert|resize|info`, `GET /api/health`,
`GET /api/v1/docs`. Per-key daily quotas (`FREE_DAILY_LIMIT` /
`PREMIUM_DAILY_LIMIT`) and a per-minute burst limit are enforced server-side.

## Docs

- [`docs/HOW_THIS_SYSTEM_WORKS.md`](docs/HOW_THIS_SYSTEM_WORKS.md) — the idea,
  development history, and how every tool/algorithm works.
- [`docs/DEPLOY_VERCEL.md`](docs/DEPLOY_VERCEL.md) — production deployment.
