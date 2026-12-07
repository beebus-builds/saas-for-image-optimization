# Deploying ImagePro to Vercel (production guide)

This app was refactored from a plain Express server into a
**Vercel-ready serverless deployment**:

```text
Browser ──► Vercel Edge/CDN ──► public/            (static frontend, PWA)
                │
                └─► /api/* ──► api/index.js        (Express app as a Function)
                                  ├─► Sharp        (in-memory image processing)
                                  ├─► Neon Postgres (DATABASE_URL) — API keys + quotas
                                  │    └─ fallback: local data.db file (dev only)
                                  └─► Stripe webhook (signature-verified)
```

Key serverless adaptations (details in `server/`):

- `server/app.js` builds the Express app; `server/index.js` listens locally,
  `api/index.js` exports the same app as the Vercel function.
- Uploads are processed **from memory buffers** (no temp files — Vercel's
  filesystem is read-only except `/tmp`).
- The database layer (`server/db.js`) uses **Postgres via the Neon
  serverless driver** when `DATABASE_URL` is set, and the original local
  sql.js `data.db` file otherwise. **On Vercel without `DATABASE_URL`, keys
  are ephemeral** — health will report `"persistent": false`.
- API keys are stored as SHA-256 hashes. Key management requires
  `ADMIN_TOKEN`; in production the endpoints fail closed (503) without it.
- `vercel.json` routes `/api/(.*)` to the function (60 s max duration),
  selects no framework/build step for the static frontend, and sets
  security/cache
  headers. **Bump the cache name in `public/sw.js` when you change the
  frontend**, or returning users keep the old service worker assets.

---

## 0. Prerequisites

- A **Vercel** account (free Hobby plan works; see limits below).
- A **Postgres** database for production keys/quotas — this guide uses
  **Neon** (free tier), but any hosted Postgres `DATABASE_URL` works.
- Optional: a Stripe account (only for the premium-upgrade webhook).

## 1. Create the database (Neon)

1. Create an account at <https://neon.tech> → create a project/database.
2. Copy the **pooled** connection string, e.g.:
   `postgresql://user:password@ep-cool-pooler.ap-southeast-1.aws.neon.tech/dbname?sslmode=require`
3. (Optional but recommended) verify locally before deploying:

   ```bash
   DATABASE_URL='postgresql://...' ADMIN_TOKEN=make-something-up npm start
   curl http://localhost:3000/api/health        # → "database": "postgres", "persistent": true
   ```

   Tables (`api_keys`, `usage_counters`) are created automatically on
   first use — there is no migration step to run.

## 2. Import the project into Vercel

**Option A — Git import (recommended)**

1. Push this repo to GitHub/GitLab/Bitbucket.
2. Vercel dashboard → **Add New → Project** → import the repo.
3. Framework preset: **Other**. Build command: leave empty/disabled
   (`vercel.json` already sets `framework: null`). Root directory: `./`.
4. Before the first deploy, add the environment variables from §3.

**Option B — Vercel CLI**

```bash
npm install -g vercel   # or use npx vercel
vercel link             # link this folder to a Vercel project
vercel env add DATABASE_URL production   # paste the Neon URL when prompted
vercel env add ADMIN_TOKEN production    # paste a generated secret
vercel --prod           # production deploy
```

## 3. Environment variables (Vercel → Settings → Environment Variables)

| Variable | Required | Value / notes |
|---|---|---|
| `DATABASE_URL` | **Yes (production)** | Neon pooled Postgres URL from §1. Without it, API keys vanish on redeploy/restart. |
| `ADMIN_TOKEN` | **Yes (production)** | Long random secret guarding `/api/keys`. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `FREE_DAILY_LIMIT` | No (default `5`) | API requests/day per free key. `0` = unlimited. |
| `PREMIUM_DAILY_LIMIT` | No (default `100`) | API requests/day per premium key. |
| `API_PER_MINUTE_LIMIT` | No (default `60`) | Per-key burst limit. In-process on serverless, so treat the daily quota as authoritative. |
| `MAX_UPLOAD_MB` | No (default `50`) | **Caveat:** Vercel Functions reject request bodies over ~4.5 MB regardless. The browser tools are unaffected (client-side); the cap matters only for `/api/v1/*`. |
| `CORS_ORIGIN` | No | Set only if other websites must call the API from browsers. |
| `STRIPE_SECRET_KEY` | For payments | `sk_live_…` in production. |
| `STRIPE_WEBHOOK_SECRET` | For payments | From §4. Without both, the webhook endpoint returns 503. |
| `JWT_SECRET` | No | Reserved for future user accounts; currently unused. |
| `FETCH_IMAGE_TIMEOUT_MS` / `FETCH_IMAGE_MAX_MB` | No | URL-import proxy limits (defaults 10 s / 20 MB). |

After changing env vars: **redeploy** (Deployments → ⋯ → Redeploy) —
functions read env at cold start.

## 4. Stripe (optional — premium upgrades)

1. Deploy once so you have a public URL.
2. Stripe dashboard → Developers → Webhooks → **Add endpoint**:
   `https://YOUR-DOMAIN/api/stripe/webhook`, events:
   `checkout.session.completed`, `invoice.payment_failed`.
3. Put the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET` and your
   key in `STRIPE_SECRET_KEY`; redeploy.
4. When creating a Checkout Session (in your own billing code — checkout
   creation itself is not part of this repo), attach the API key to upgrade:

   ```js
   // metadata.api_key_id  (or client_reference_id) = the key's id from POST /api/keys
   stripe.checkout.sessions.create({ /* ... */ metadata: { api_key_id: '<key-id>' } })
   ```

   On `checkout.session.completed` the webhook flips that key's plan to
   `premium` (higher daily quota). Re-verify delivery in the Stripe UI.

## 5. Post-deploy checklist

```bash
# 1. Site loads
open https://YOUR-DOMAIN/

# 2. Health — must show postgres + persistent:true
curl https://YOUR-DOMAIN/api/health

# 3. Create an API key (admin token from your env vars; never commit it)
curl -X POST https://YOUR-DOMAIN/api/keys \
  -H "Content-Type: application/json" \
  -H "x-admin-token: YOUR_ADMIN_TOKEN" \
  -d '{"name":"my-app","plan":"free"}'
# → copy the returned "key" now; only its hash is stored

# 4. Use the API
curl -X POST https://YOUR-DOMAIN/api/v1/info \
  -H "x-api-key: imgpro_…" -F "image=@photo.jpg"

# 5. Docs page
open https://YOUR-DOMAIN/api/v1/docs
```

Also verify: one browser tool end-to-end (e.g. Compress a photo — this is
pure client-side and should work even before the database is configured),
and a URL import (exercises `/api/fetch-image`).

## 6. Custom domain

Vercel project → Settings → Domains → add your domain, then point your DNS
(at your registrar) at Vercel as instructed (typically a `CNAME` to
`cname.vercel-dns.com` on subdomains, or `A` records for the apex).
Update Stripe's webhook URL if the canonical domain changes.

## 7. Plan limits that affect this app

- **Request body ≈ 4.5 MB max** into the function, despite
  `MAX_UPLOAD_MB=50` locally. Large-file users must use the browser tools.
  Vercel documents a 20 MiB opt-in for Node.js with Fluid compute and 4 GB
  memory (`VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`), but that is a paid-plan
  performance setting; treat 4.5 MB as the safe public limit.
- **Function duration:** `vercel.json` sets 60 s. Hobby supports up to
  300 s; raise `maxDuration` only if image jobs really need it.
- **Cold starts:** the function loads sql.js/Sharp lazily; first API call
  after idle may take ~1 s extra. With Postgres, no WASM DB load occurs.
- **Neon free tier** suspends compute when idle (brief wake-up latency);
  keep the project active per Neon's policy.

## 8. Troubleshooting

| Symptom | Likely cause → fix |
|---|---|
| `GET /api/keys` → `503 … ADMIN_TOKEN missing` | Set `ADMIN_TOKEN` in Vercel env, redeploy (§3). |
| `/api/health` → `"persistent": false` | `DATABASE_URL` unset/invalid on Production scope. Keys won't survive redeploys. |
| `POST /api/v1/*` → `413` on a 10 MB photo | Vercel's ~4.5 MB function body cap (§7). Use the web tools for big files. |
| Webhook → `400 Invalid signature` | Wrong `STRIPE_WEBHOOK_SECRET` (use the *endpoint's* secret), or test-mode vs live-mode key mismatch. |
| Webhook → `503 not configured` | `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` missing — set both, redeploy. |
| `429` daily quota | Key exhausted its plan limit (UTC day resets). Check `X-RateLimit-*` headers; mint a premium key or raise limits. |
| Users stuck on an old UI | Service-worker cache: bump `CACHE` in `public/sw.js` and redeploy. |
| Function errors in dashboard | Vercel → Project → Logs; filter by `/api`. Request logs also print `METHOD path status ms` (no secrets). |

## 9. Ongoing operations

- **Rotate `ADMIN_TOKEN`** by changing the env var + redeploy (old token stops working immediately after).
- **Rotate API keys**: `DELETE /api/keys/:id` with the admin token soft-deactivates a key; mint a replacement.
- **Backups**: with Postgres, Neon's point-in-time restore covers `api_keys`/`usage_counters`. The local `data.db` fallback is dev-only.
- **Rollback**: Vercel → Deployments → promote a previous deployment; env vars are unchanged by rollbacks.
- **Tests before deploying**: `npm test` (20 tests: API keys, quotas, SSRF guard, Stripe signature/upgrade, frontend syntax). Run them in CI on every push if you add GitHub Actions.

## 10. Still intentionally out of scope

- User accounts / login / self-service key signup (keys are minted by you
  via the admin-protected endpoint; `JWT_SECRET` is reserved for this).
- Creating Stripe Checkout Sessions (the webhook *consumes* one).
- AI upscaling/background removal — upscale is interpolation, Remove BG is
  chroma-key + Sobel edge flood-fill, all client-side.
