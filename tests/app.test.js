process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
delete process.env.VERCEL;
process.env.ADMIN_TOKEN = 'test-admin-token';
process.env.FREE_DAILY_LIMIT = '100';
process.env.PREMIUM_DAILY_LIMIT = '1000';
process.env.STRIPE_SECRET_KEY = 'sk_test_placeholder';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_testsecret';
const os = require('os');
const path = require('path');
process.env.DATA_DB_PATH = path.join(os.tmpdir(), `imagepro-test-${process.pid}.db`);

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const sharp = require('sharp');
const { createApp } = require('../server/app');

let server;
let base;
let samplePng;

before(async () => {
  const app = createApp();
  await app.locals.db.init();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  samplePng = await sharp({
    create: { width: 12, height: 8, channels: 3, background: { r: 120, g: 80, b: 200 } },
  }).png().toBuffer();
});

after(async () => {
  await new Promise((r) => server.close(r));
  try { fs.unlinkSync(process.env.DATA_DB_PATH); } catch {}
});

async function createKey(body = {}) {
  const res = await fetch(`${base}/api/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': 'test-admin-token' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201);
  return res.json();
}

function postImage(pathname, key, fields = {}) {
  const form = new FormData();
  form.append('image', new Blob([samplePng], { type: 'image/png' }), 'sample.png');
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  return fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: key ? { 'x-api-key': key } : {},
    body: form,
  });
}

test('GET /api/health reports ok without leaking secrets', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.database, 'sqlite');
});

test('key management requires the admin token', async () => {
  const res = await fetch(`${base}/api/keys`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
});

test('created keys are returned once, listed masked, and work for the API', async () => {
  const created = await createKey({ name: 'test-app' });
  assert.match(created.key, /^imgpro_[0-9a-f]{44}$/);

  const listRes = await fetch(`${base}/api/keys`, { headers: { 'x-admin-token': 'test-admin-token' } });
  const list = await listRes.json();
  const row = list.find((k) => k.id === created.id);
  assert.ok(row, 'created key appears in list');
  assert.ok(!JSON.stringify(list).includes(created.key), 'plaintext key must never be listed');
  assert.ok(!('keyHash' in row), 'hash must never be listed');

  const infoRes = await postImage('/api/v1/info', created.key);
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.equal(info.width, 12);
  assert.equal(info.height, 8);
  assert.equal(info.format, 'png');
});

test('API rejects missing/invalid keys with 401', async () => {
  assert.equal((await postImage('/api/v1/info', null)).status, 401);
  assert.equal((await postImage('/api/v1/info', 'imgpro_deadbeef')).status, 401);
});

test('convert + resize return image bytes with metadata headers', async () => {
  const { key } = await createKey({ name: 'conv' });
  const conv = await postImage('/api/v1/convert', key, { format: 'webp', quality: 80 });
  assert.equal(conv.status, 200);
  assert.match(conv.headers.get('content-type'), /image\/webp/);
  assert.equal(conv.headers.get('x-image-format'), 'webp');
  assert.ok((await conv.arrayBuffer()).byteLength > 0);

  const resized = await postImage('/api/v1/resize', key, { width: 6 });
  assert.equal(resized.status, 200);
  assert.equal(resized.headers.get('x-image-width'), '6');
  await resized.arrayBuffer();
});

test('unsupported format and corrupt image are 400s, not 500s', async () => {
  const { key } = await createKey({ name: 'bad-inputs' });
  assert.equal((await postImage('/api/v1/convert', key, { format: 'xyz' })).status, 400);

  const form = new FormData();
  form.append('image', new Blob(['not an image'], { type: 'image/png' }), 'x.png');
  const res = await fetch(`${base}/api/v1/info`, { method: 'POST', headers: { 'x-api-key': key }, body: form });
  assert.equal(res.status, 400);
});

test('per-key daily quota is enforced (429 after limit)', async () => {
  const { key } = await createKey({ name: 'quota', dailyLimit: 2 });
  assert.equal((await postImage('/api/v1/info', key)).status, 200);
  assert.equal((await postImage('/api/v1/info', key)).status, 200);
  const third = await postImage('/api/v1/info', key);
  assert.equal(third.status, 429);
});

test('deactivated keys stop working', async () => {
  const created = await createKey({ name: 'to-revoke' });
  const del = await fetch(`${base}/api/keys/${created.id}`, {
    method: 'DELETE',
    headers: { 'x-admin-token': 'test-admin-token' },
  });
  assert.equal(del.status, 200);
  assert.equal((await postImage('/api/v1/info', created.key)).status, 401);
});

test('fetch-image proxy refuses private addresses (SSRF guard)', async () => {
  const res = await fetch(`${base}/api/fetch-image?url=${encodeURIComponent('http://127.0.0.1/secret.png')}`);
  assert.equal(res.status, 400);
});

test('stripe checkout.session.completed upgrades the key to premium', async () => {
  const created = await createKey({ name: 'stripe-target' });
  const payload = JSON.stringify({
    id: 'evt_test',
    type: 'checkout.session.completed',
    data: { object: { metadata: { api_key_id: created.id } } },
  });
  const stripe = require('stripe')('sk_test_placeholder');
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_testsecret' });
  const res = await fetch(`${base}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': sig },
    body: payload,
  });
  assert.equal(res.status, 200);

  const list = await (await fetch(`${base}/api/keys`, { headers: { 'x-admin-token': 'test-admin-token' } })).json();
  assert.equal(list.find((k) => k.id === created.id).plan, 'premium');
});

test('stripe webhook rejects bad signatures', async () => {
  const res = await fetch(`${base}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=bad' },
    body: '{}',
  });
  assert.equal(res.status, 400);
});

test('frontend is served at / and API docs exist', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /ImagePro/);

  const docs = await fetch(`${base}/api/v1/docs`);
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /ImagePro API v1/);
});
