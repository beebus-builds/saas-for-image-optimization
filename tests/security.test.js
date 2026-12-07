process.env.NODE_ENV = 'test';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  isPrivateIp,
  assertSafePublicUrl,
  hashApiKey,
  safeTokenEqual,
  requireAdmin,
} = require('../server/security');

test('isPrivateIp flags loopback, private, link-local and reserved ranges', () => {
  for (const ip of [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata endpoint
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
  ]) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
});

test('isPrivateIp allows public addresses', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('assertSafePublicUrl rejects dangerous URLs', async () => {
  await assert.rejects(() => assertSafePublicUrl('http://127.0.0.1/secret.png'), /non-public/);
  await assert.rejects(() => assertSafePublicUrl('http://169.254.169.254/latest/meta-data'), /non-public/);
  await assert.rejects(() => assertSafePublicUrl('file:///etc/passwd'), /Only http/);
  await assert.rejects(() => assertSafePublicUrl('ftp://example.com/x.png'), /Only http/);
  await assert.rejects(() => assertSafePublicUrl('https://user:pass@example.com/x.png'), /credentials/);
  await assert.rejects(() => assertSafePublicUrl('not a url'), /Invalid URL/);
});

test('hashApiKey is deterministic and safeTokenEqual is exact', () => {
  assert.equal(hashApiKey('imgpro_x'), hashApiKey('imgpro_x'));
  assert.notEqual(hashApiKey('imgpro_x'), hashApiKey('imgpro_y'));
  assert.equal(safeTokenEqual('secret', 'secret'), true);
  assert.equal(safeTokenEqual('secret', 'secreT'), false);
  assert.equal(safeTokenEqual('short', 'a-very-longer-token'), false);
});

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('requireAdmin fails closed (503) in production without ADMIN_TOKEN', async () => {
  const mw = requireAdmin({ adminToken: '', isProduction: true });
  const res = fakeRes();
  let nextCalled = false;
  mw({ headers: {} }, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 503);
});

test('requireAdmin rejects wrong tokens and accepts the right one', async () => {
  const mw = requireAdmin({ adminToken: 's3cret-token', isProduction: true });
  const bad = fakeRes();
  mw({ headers: { 'x-admin-token': 'nope' } }, bad, () => assert.fail('must not pass'));
  assert.equal(bad.statusCode, 401);

  let nextCalled = false;
  mw({ headers: { 'x-admin-token': 's3cret-token' } }, fakeRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
