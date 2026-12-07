const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

/** API keys are stored as SHA-256 hashes; the plaintext is shown once. */
function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function keyPrefixFor(key) {
  return `${String(key).slice(0, 12)}…`;
}

/** Constant-time token comparison (hashing first equalises lengths). */
function safeTokenEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ─── Private / reserved IP detection (SSRF guard) ──────────────────────────

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true; // unparsable → treat as unsafe
  }
  const [a, b] = parts;
  return (
    a === 0 || // 0.0.0.0/8 "this host"
    a === 10 || // 10.0.0.0/8 private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // link-local (cloud metadata endpoints!)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
    (a === 192 && b === 0) || // 192.0.0.0/24 IETF special
    (a === 192 && b === 168) || // 192.168.0.0/16 private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast + reserved + broadcast
  );
}

function isPrivateIpv6(ip) {
  const lower = ip.toLowerCase();
  // IPv4-mapped ::ffff:a.b.c.d → judge by the embedded IPv4.
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  if (lower === '::1' || lower === '::') return true; // loopback / unspecified
  const firstHextet = parseInt(lower.split(':')[0] || '0', 16);
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // multicast
  return false;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  if (net.isIPv6(ip)) return isPrivateIpv6(ip);
  return true;
}

/**
 * Validate that a user-supplied URL is safe for the server to fetch:
 * http(s) only, no credentials, and every resolved address must be public.
 * Note: DNS is re-resolved by fetch() afterwards, so a hostile DNS could
 * still rebind — residual risk accepted for this proxy (documented).
 */
async function assertSafePublicUrl(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    throw new HttpError(400, 'Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, 'Only http(s) URLs are allowed');
  }
  if (url.username || url.password) {
    throw new HttpError(400, 'URLs with embedded credentials are not allowed');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new HttpError(400, 'URL resolves to a non-public address');
    return url;
  }

  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new HttpError(502, 'Could not resolve URL host');
  }
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new HttpError(400, 'URL resolves to a non-public address');
  }
  return url;
}

/**
 * Fetch an image from a public URL with redirect re-validation, a timeout,
 * and a hard size cap. Returns { buffer, contentType }.
 */
async function fetchPublicImage(urlString, { timeoutMs = 10000, maxBytes = 20 * 1024 * 1024 } = {}) {
  let current = String(urlString);
  for (let hop = 0; hop <= 5; hop++) {
    const url = await assertSafePublicUrl(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, { redirect: 'manual', signal: controller.signal });
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') throw new HttpError(504, 'Timed out fetching image URL');
      throw new HttpError(502, 'Failed to fetch image');
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new HttpError(502, 'Upstream redirect without Location');
      if (hop === 5) throw new HttpError(502, 'Too many redirects');
      current = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) throw new HttpError(502, `Upstream responded ${res.status}`);

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
      throw new HttpError(415, 'URL does not point to an image');
    }
    if (!res.body) throw new HttpError(502, 'Empty response from upstream');

    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, 'Image is too large');
      }
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks), contentType: contentType || 'application/octet-stream' };
  }
  throw new HttpError(502, 'Too many redirects');
}

/**
 * Gate for /api/keys management. In production ADMIN_TOKEN is mandatory
 * (fail closed with 503). Locally (non-production) it is open for DX.
 */
function requireAdmin(config) {
  return (req, res, next) => {
    if (!config.adminToken) {
      if (config.isProduction) {
        return res.status(503).json({ error: 'API key management is not configured on this server (ADMIN_TOKEN missing)' });
      }
      return next();
    }
    const presented = req.headers['x-admin-token'] || '';
    if (!safeTokenEqual(presented, config.adminToken)) {
      return res.status(401).json({ error: 'x-admin-token header required or invalid' });
    }
    return next();
  };
}

/** Per-key fixed-window minute limiter (in-process; the DB daily quota is authoritative). */
function createMinuteLimiter(limitPerMinute) {
  const hits = new Map(); // keyId -> timestamps[]
  return function checkMinuteLimit(keyId) {
    const now = Date.now();
    const windowStart = now - 60_000;
    const stamps = (hits.get(keyId) || []).filter((t) => t > windowStart);
    if (stamps.length >= limitPerMinute) {
      hits.set(keyId, stamps);
      return false;
    }
    stamps.push(now);
    hits.set(keyId, stamps);
    if (hits.size > 10000) { // opportunistic prune
      for (const [k, v] of hits) if (!v.length || v[v.length - 1] < windowStart) hits.delete(k);
    }
    return true;
  };
}

module.exports = {
  HttpError,
  hashApiKey,
  keyPrefixFor,
  safeTokenEqual,
  isPrivateIp,
  assertSafePublicUrl,
  fetchPublicImage,
  requireAdmin,
  createMinuteLimiter,
};
