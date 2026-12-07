const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { loadConfig } = require('./config');
const { createDb } = require('./db');
const { sharpProcess, imageInfo, FORMAT_MAP, clampQuality } = require('./image');
const {
  HttpError,
  fetchPublicImage,
  requireAdmin,
  createMinuteLimiter,
} = require('./security');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      // The single-file frontend uses inline script/style; tighten later
      // when the bundle is split and hashed.
      "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://www.dropbox.com https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://www.dropbox.com data: blob:",
      "frame-src https://www.dropbox.com https://drive.google.com",
      "worker-src 'self' blob:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ')
  );
  next();
}

function param(req, name) {
  if (req.query && req.query[name] !== undefined) return req.query[name];
  return req.body ? req.body[name] : undefined;
}

function intParam(req, name) {
  const v = Number.parseInt(param(req, name), 10);
  return Number.isFinite(v) ? v : null;
}

function generateApiKey() {
  return 'imgpro_' + uuidv4().replace(/-/g, '') + uuidv4().replace(/-/g, '').slice(0, 12);
}

const API_DOCS_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>ImagePro API v1 Docs</title>
<style>body{font-family:sans-serif;background:#0a0a10;color:#e4e4ec;max-width:900px;margin:0 auto;padding:30px 20px}
pre{background:#1e1e32;padding:16px;border-radius:8px;overflow-x:auto;font-size:.85rem}
code{background:#1e1e32;padding:2px 6px;border-radius:4px;font-size:.85rem}
h2{border-bottom:1px solid #2a2a3a;padding-bottom:8px;margin-top:30px}
.endpoint{background:#12121e;padding:16px 20px;border-radius:8px;margin:12px 0;border-left:4px solid #6c5ce7}
.endpoint .url{font-weight:bold;font-size:1rem;color:#a29bfe}
.endpoint .desc{color:#8a8aa0;font-size:.85rem;margin:4px 0 8px}
table{width:100%;border-collapse:collapse;font-size:.85rem}
td,th{border:1px solid #2a2a3a;padding:8px 12px;text-align:left}
</style></head><body>
<h1>&#x1F4F7; ImagePro API v1</h1>
<p>Server-side image processing API. All endpoints require an API key
(in the <code>x-api-key</code> header) and are quota-limited per key
(daily plan limit + per-minute limit). Health check: <code>GET /api/health</code>.</p>
<h2>Authentication</h2>
<pre>curl -H "x-api-key: imgpro_xxx" https://yourdomain.com/api/v1/compress</pre>
<h2>Endpoints (multipart field: <code>image</code>, max 50 MB locally / ~4.5 MB on Vercel)</h2>
<div class="endpoint"><div class="url">POST /api/v1/compress</div><div class="desc">Compress/re-encode (quality 1-100, default 80; optional format: original if omitted)</div>
<pre>curl -X POST -H "x-api-key: imgpro_xxx" -F "image=@photo.jpg" -F "quality=70" https://.../api/v1/compress &gt; out.jpg</pre></div>
<div class="endpoint"><div class="url">POST /api/v1/convert</div><div class="desc">Convert format (jpeg, png, webp, gif, avif, tiff; default jpeg, quality default 85)</div>
<pre>curl -X POST -H "x-api-key: imgpro_xxx" -F "image=@photo.png" -F "format=webp" https://.../api/v1/convert &gt; out.webp</pre></div>
<div class="endpoint"><div class="url">POST /api/v1/resize</div><div class="desc">Resize (width and/or height required; fit default contain; quality default 85)</div>
<pre>curl -X POST -H "x-api-key: imgpro_xxx" -F "image=@photo.jpg" -F "width=800" https://.../api/v1/resize &gt; resized.jpg</pre></div>
<div class="endpoint"><div class="url">POST /api/v1/info</div><div class="desc">Image metadata as JSON</div>
<pre>curl -X POST -H "x-api-key: imgpro_xxx" -F "image=@photo.jpg" https://.../api/v1/info</pre></div>
<h2>Errors</h2><p><code>400</code> bad params / unsupported image, <code>401</code> bad key,
<code>413</code> too large, <code>429</code> quota exceeded, <code>500</code> server error</p>
</body></html>`;

function createApp(deps = {}) {
  const config = deps.config || loadConfig(deps.configOverrides);
  const db = deps.db || createDb(config);
  const checkMinuteLimit = createMinuteLimiter(config.apiPerMinuteLimit);

  for (const w of config.startupWarnings) console.warn(`[config] ${w}`);

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.locals.config = config;
  app.locals.db = db;

  app.use(securityHeaders);

  // Optional CORS (API is otherwise same-origin / server-to-server).
  if (config.corsOrigin) {
    app.use((req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, x-admin-token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') return res.status(204).end();
      return next();
    });
  }

  // Minimal request logging (no bodies, no secrets).
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (req.path === '/api/health') return;
      console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`);
    });
    next();
  });

  // ─── Stripe webhook: MUST be registered before express.json() ──────────
  app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    if (!config.stripeSecretKey || !config.stripeWebhookSecret) {
      return res.status(503).json({ error: 'Stripe webhook is not configured on this server' });
    }
    let event;
    try {
      const stripe = require('stripe')(config.stripeSecretKey);
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], config.stripeWebhookSecret);
    } catch {
      return res.status(400).json({ error: 'Invalid signature' });
    }
    try {
      await db.init();
      if (event.type === 'checkout.session.completed') {
        const keyId =
          event.data?.object?.metadata?.api_key_id ||
          event.data?.object?.client_reference_id;
        if (keyId) {
          await db.setKeyPlan(keyId, 'premium');
          console.log(`[stripe] checkout completed → key ${keyId} upgraded to premium`);
        }
      } else if (event.type === 'invoice.payment_failed') {
        console.warn(`[stripe] payment failed: ${event.data?.object?.customer || 'unknown customer'}`);
      }
    } catch (err) {
      console.error('[stripe] handler error:', err.message);
      return res.status(500).json({ error: 'Webhook handler failed' });
    }
    return res.json({ received: true, type: event.type });
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // DB must be ready before any /api route (lazy init on cold start).
  app.use('/api', async (req, res, next) => {
    try {
      await db.init();
      next();
    } catch (err) {
      console.error('[db] init failed:', err.message);
      res.status(503).json({ error: 'Database unavailable' });
    }
  });

  // ─── Health ─────────────────────────────────────────────────────────────
  app.get('/api/health', async (req, res) => {
    try {
      await db.ping();
      res.json({
        status: 'ok',
        database: db.kind,
        persistent: db.persistent,
        uptime: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(503).json({ status: 'degraded', database: db.kind, error: err.message, timestamp: new Date().toISOString() });
    }
  });

  // ─── Image URL import proxy (SSRF-hardened) ─────────────────────────────
  app.get('/api/fetch-image', async (req, res, next) => {
    try {
      const url = req.query.url;
      if (!url) return res.status(400).json({ error: 'url query param required' });
      const { buffer, contentType } = await fetchPublicImage(url, {
        timeoutMs: config.fetchImageTimeoutMs,
        maxBytes: config.fetchImageMaxBytes,
      });
      res.set('Content-Type', contentType || 'application/octet-stream');
      res.set('Cache-Control', 'private, no-store');
      return res.send(buffer);
    } catch (err) {
      return next(err);
    }
  });

  // ─── API key management (admin only; never returns secrets) ─────────────
  const adminOnly = requireAdmin(config);

  app.get('/api/keys', adminOnly, async (req, res, next) => {
    try {
      const keys = await db.listApiKeys();
      res.json(keys.map((k) => ({
        id: k.id,
        name: k.name,
        keyPrefix: k.keyPrefix,
        plan: k.plan,
        dailyLimit: k.dailyLimit,
        createdAt: k.createdAt,
        active: k.active,
      })));
    } catch (err) { next(err); }
  });

  app.post('/api/keys', adminOnly, async (req, res, next) => {
    try {
      const name = String(req.body?.name || 'API Key').slice(0, 100);
      const plan = String(req.body?.plan || 'free').toLowerCase();
      if (!['free', 'premium'].includes(plan)) {
        return res.status(400).json({ error: "plan must be 'free' or 'premium'" });
      }
      let dailyLimit = null;
      if (req.body?.dailyLimit !== undefined && req.body?.dailyLimit !== null) {
        dailyLimit = Number.parseInt(req.body.dailyLimit, 10);
        if (!Number.isFinite(dailyLimit) || dailyLimit < 0) {
          return res.status(400).json({ error: 'dailyLimit must be a non-negative integer (0 = unlimited)' });
        }
      }
      const id = uuidv4();
      const plainKey = generateApiKey();
      await db.createApiKey({ id, name, plainKey, plan, dailyLimit });
      // Plaintext is returned ONCE here; only its hash is stored.
      return res.status(201).json({ id, name, key: plainKey, plan, dailyLimit, message: 'Store this key now — it will not be shown again.' });
    } catch (err) { return next(err); }
  });

  app.delete('/api/keys/:id', adminOnly, async (req, res, next) => {
    try {
      const ok = await db.deactivateApiKey(req.params.id);
      if (!ok) return res.status(404).json({ error: 'Key not found' });
      return res.json({ success: true });
    } catch (err) { return next(err); }
  });

  // ─── API v1 auth + quotas ───────────────────────────────────────────────
  async function apiKeyAuth(req, res, next) {
    const key = req.headers['x-api-key'];
    if (!key) return res.status(401).json({ error: 'x-api-key header required' });
    const row = await db.findActiveKeyByPlaintext(key);
    if (!row) return res.status(401).json({ error: 'Invalid or inactive API key' });
    req.apiUser = row;
    return next();
  }

  async function quotaMiddleware(req, res, next) {
    const user = req.apiUser;
    if (!checkMinuteLimit(user.id)) {
      res.set('Retry-After', '60');
      return res.status(429).json({ error: `Rate limit exceeded (${config.apiPerMinuteLimit}/min)` });
    }
    const limit = user.dailyLimit ?? (user.plan === 'premium' ? config.premiumDailyLimit : config.freeDailyLimit);
    if (limit > 0) {
      const day = new Date().toISOString().slice(0, 10); // UTC day
      const count = await db.incrementDailyUsage(user.id, day);
      res.set('X-RateLimit-Limit', String(limit));
      res.set('X-RateLimit-Remaining', String(Math.max(0, limit - count)));
      if (count > limit) {
        return res.status(429).json({ error: `Daily quota exceeded (${limit}/day for plan '${user.plan}')` });
      }
    }
    return next();
  }

  // Memory storage: no temp files (required on Vercel's read-only FS,
  // and uploaded files are never web-accessible this way).
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1 },
  });

  function handleUpload(req, res, next) {
    upload.single('image')(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        return res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `File too large (max ${config.maxUploadMb} MB)` : err.message });
      }
      if (err) return next(err);
      if (!req.file) return res.status(400).json({ error: 'No file uploaded (multipart field "image" required)' });
      return next();
    });
  }

  function sendImageResult(res, result) {
    res.set('X-Image-Width', String(result.width));
    res.set('X-Image-Height', String(result.height));
    res.set('X-Image-Format', result.format);
    res.set('X-Image-Size', String(result.size));
    res.set('Content-Type', `image/${result.format}`);
    res.set('Cache-Control', 'no-store');
    return res.send(result.buffer);
  }

  const v1 = (handler) => async (req, res, next) => {
    try { await handler(req, res); } catch (err) { next(err); }
  };

  app.post('/api/v1/compress', apiKeyAuth, handleUpload, quotaMiddleware, v1(async (req, res) => {
    const quality = clampQuality(param(req, 'quality'), 80);
    const format = param(req, 'format') ? String(param(req, 'format')).toLowerCase() : undefined;
    const result = await sharpProcess(req.file.buffer, { quality, format });
    sendImageResult(res, result);
  }));

  app.post('/api/v1/convert', apiKeyAuth, handleUpload, quotaMiddleware, v1(async (req, res) => {
    const format = String(param(req, 'format') || 'jpeg').toLowerCase();
    if (!FORMAT_MAP[format]) return res.status(400).json({ error: 'Unsupported format: ' + format });
    const quality = clampQuality(param(req, 'quality'), 85);
    const result = await sharpProcess(req.file.buffer, { format, quality });
    sendImageResult(res, result);
  }));

  app.post('/api/v1/resize', apiKeyAuth, handleUpload, quotaMiddleware, v1(async (req, res) => {
    const width = intParam(req, 'width');
    const height = intParam(req, 'height');
    if (!width && !height) return res.status(400).json({ error: 'Provide width or height' });
    const rawFit = String(param(req, 'fit') || 'contain').toLowerCase();
    const fit = ['cover', 'contain', 'fill', 'inside', 'outside'].includes(rawFit) ? rawFit : 'contain';
    const format = param(req, 'format') ? String(param(req, 'format')).toLowerCase() : undefined;
    const quality = clampQuality(param(req, 'quality'), 85);
    const result = await sharpProcess(req.file.buffer, { width, height, fit, format, quality });
    sendImageResult(res, result);
  }));

  app.post('/api/v1/info', apiKeyAuth, handleUpload, quotaMiddleware, v1(async (req, res) => {
    const info = await imageInfo(req.file.buffer, req.file.size);
    res.json(info);
  }));

  // ─── API docs ───────────────────────────────────────────────────────────
  app.get('/api/v1/docs', (req, res) => {
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(API_DOCS_HTML);
  });

  // ─── Static frontend + SPA fallback ─────────────────────────────────────
  app.use(express.static(PUBLIC_DIR, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    if (!fs.existsSync(indexPath)) return res.status(404).json({ error: 'Not found' });
    return res.sendFile(indexPath);
  });

  // ─── Central error handler ──────────────────────────────────────────────
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err instanceof HttpError ? err.statusCode : err.status || 500;
    if (status >= 500) console.error('[error]', err.message);
    if (res.headersSent) return;
    return res.status(status).json({ error: status >= 500 && config.isProduction ? 'Internal server error' : err.message });
  });

  return app;
}

module.exports = { createApp, generateApiKey };
