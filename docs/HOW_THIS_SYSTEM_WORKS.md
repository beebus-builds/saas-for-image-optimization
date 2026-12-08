# ImagePro: how the app works

This guide describes the current implementation. For deployment steps and
environment-variable setup, see [`DEPLOY_VERCEL.md`](./DEPLOY_VERCEL.md).

## At a glance

ImagePro has two processing paths:

| Path | Processing location | What it is for |
|---|---|---|
| Browser tools | The user's browser, using Canvas | Interactive edits without uploading local images |
| Image API | Express + Sharp | Authenticated, programmatic image processing |

Local files stay in the browser during normal editing. URL imports are fetched
by the server-side proxy, and optional OCR/ZIP features load libraries from a
CDN. The product does not currently have user accounts or self-serve checkout.

## Run locally

Requirements: Node.js 20 or newer.

```sh
npm install
npm start
npm test
```

The app is served at `http://localhost:3000`. `npm run dev` starts the server
with Node's watch mode. On Windows, `start.bat` is also available.

## Repository map

| Path | Responsibility |
|---|---|
| `public/index.html` | Main single-page UI, browser image workflows, presets, saved projects |
| `public/editor.html` | Separate layered canvas-editor workspace |
| `public/editor.js`, `public/editor.css` | Canvas editing, layer stack, history, and editor styling |
| `public/sw.js` | PWA service worker and static-asset/CDN caching |
| `public/manifest.json`, `public/icon-*.svg` | Installable-app metadata and icons |
| `server/app.js` | Express routes, API authentication, quotas, static-file serving |
| `server/image.js` | Sharp processing and metadata |
| `server/db.js` | API-key and quota data using Neon Postgres or local sql.js |
| `server/security.js` | API-key checks, rate limiting, and safe public-image fetching |
| `server/config.js` | Environment configuration and startup warnings |
| `server/index.js` | Local server entry point |
| `api/index.js` | Vercel serverless entry point |
| `tests/` | Node test-runner coverage for API, security, and frontend behavior |

## Browser workflows

The tools page contains 15 operations: compress, resize, crop, convert,
rotate, filters, border, watermark removal, sharpen, upscale, meme creation,
merge, background removal, image information, and text recognition (OCR).
Images can be selected, dropped, imported from a URL, or extracted from a ZIP.
The browser must support decoding the selected input format; source-format
support therefore varies by browser.

Each image is queued and processed sequentially. Results are encoded with the
browser's Canvas APIs, so browser exports are JPEG, PNG, or WebP—not arbitrary
formats offered by the server API. Encoding and processing errors are reported
instead of producing an empty output. Animated GIFs are treated as still
images. Compression targets are best-effort; the UI reports when the smallest
attempt still exceeds the requested size. PNG preservation is available for
transparent input.

Additional workflow behavior:

- **Presets:** built-in presets and user-created presets are available. Custom
  presets are stored in localStorage and capture settings from the active tool.
- **Saved projects:** IndexedDB stores the selected source images and tool
  settings in this browser. Loading a project restores those sources and
  reprocesses them; projects are not synced to an account or another device.
- **Undo and compare:** each image card can restore the previous result or
  compare the current output with its input. Undo history is limited to 20
  results per image.
- **Merge:** images uploaded in a merge batch produce one merged PNG; a merge
  requires at least two images.
- **ZIP:** ZIP input/output uses JSZip loaded from a CDN.
- **OCR:** the recognition engine is loaded from a CDN when needed.
- **URL/cloud imports:** URL imports use the server proxy. Google Drive and
  Dropbox actions are paste-link shortcuts, not authenticated file pickers.

Background removal is a basic color/edge heuristic, not AI segmentation.
Watermark removal is also an image-editing heuristic and cannot reconstruct
underlying pixels reliably. Neither tool guarantees professional results.

## Layered canvas editor

The separate Canvas editor is the first step toward a fuller free image editor.
It supports opening multiple images as layers, transparent paint layers,
brush and eraser strokes, placing text, drawing outline or filled rectangles
and ellipses, and transforming the active layer's position, uniform scale, and
rotation from the layer inspector. Layers can be shown, hidden, reordered,
deleted, and adjusted for opacity; actions support undo/redo and flattened PNG
export. Text and shapes are separate layers; placed text is rasterized and
cannot yet be edited in place. Documents and edits remain in the current
browser session; editable project files are not implemented yet.

Canvas selection handles, masks, and advanced adjustment layers remain planned
follow-on work, not current features. The editor is a focused foundation
rather than a Photoshop-parity claim.

## Image API

The API is for programmatic use and requires an `x-api-key` header:

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/compress` | Re-encode an image at a requested quality |
| `POST /api/v1/convert` | Convert to a Sharp-supported output format |
| `POST /api/v1/resize` | Resize to a requested width and/or height |
| `POST /api/v1/info` | Return image metadata as JSON |
| `GET /api/health` | Report application and database health |
| `GET /api/v1/docs` | Show the live API reference |

Image endpoints accept a multipart field named `image`. The API key management
routes (`GET/POST /api/keys`, `DELETE /api/keys/:id`) require the admin token;
the plaintext key is returned only when it is created, while its hash is stored
for later authentication.

Daily per-key quotas default to 5 requests for free keys and 100 for premium
keys. The per-minute limit defaults to 60 requests. Configure these with
`FREE_DAILY_LIMIT`, `PREMIUM_DAILY_LIMIT`, and `API_PER_MINUTE_LIMIT`. Local
uploads default to a 50 MB limit; Vercel's request-body limit is lower (about
4.5 MB).

## Data and deployment

Locally, API keys and usage counters use a sql.js database saved as `data.db`.
Set `DATABASE_URL` to use Neon Postgres instead. On Vercel, omitting
`DATABASE_URL` makes the fallback database ephemeral, so API keys and quotas
will not persist across restarts or deployments.

Set `ADMIN_TOKEN` before enabling API-key management in production. Stripe
webhook handling can upgrade a key when configured, but the app does not
provide checkout, subscription management, or end-user accounts. See
[`DEPLOY_VERCEL.md`](./DEPLOY_VERCEL.md) for deployment configuration and
operational details.

The service worker caches the app shell and static assets, and uses the network
for API requests. A previously installed service worker can keep serving an
older cached frontend until its cache version changes and the worker updates.

## Verification and limitations

Run `npm test` for the automated API, security, and frontend checks. The browser
tools still depend on the target browser's decoders, Canvas implementation,
available memory, and CDN access for ZIP/OCR features. URL imports additionally
depend on the remote host allowing the server to fetch the image. These
environment-dependent paths should be tested in the intended deployment and
browser; the automated suite does not establish that every external host or
image format will work.
