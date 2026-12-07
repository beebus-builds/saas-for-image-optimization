require('dotenv').config();
const os = require('os');
const path = require('path');

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function boolEnv(name) {
  return ['1', 'true', 'yes'].includes((process.env[name] || '').toLowerCase());
}

/**
 * Central configuration. Everything environment-specific is read here so
 * the rest of the server stays testable and Vercel-friendly.
 */
function loadConfig(overrides = {}) {
  const isVercel = Boolean(process.env.VERCEL);
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    isVercel;

  const config = {
    port: intEnv('PORT', 3000),
    isProduction,
    isVercel,
    isTest: process.env.NODE_ENV === 'test',

    // Postgres connection string (Neon on Vercel). When unset we fall back
    // to a local sql.js file — fine for local dev, EPHEMERAL on Vercel.
    databaseUrl: process.env.DATABASE_URL || '',
    dataDbPath:
      process.env.DATA_DB_PATH ||
      (isVercel
        ? path.join(os.tmpdir(), 'imagepro-data.db')
        : path.join(__dirname, '..', 'data.db')),

    // Guards /api/keys management endpoints. REQUIRED in production.
    adminToken: process.env.ADMIN_TOKEN || '',

    // Optional CORS origin for the JSON API, e.g. https://app.example.com
    corsOrigin: process.env.CORS_ORIGIN || '',

    // Per-plan daily quotas for /api/v1/*. 0 = unlimited.
    freeDailyLimit: intEnv('FREE_DAILY_LIMIT', 5),
    premiumDailyLimit: intEnv('PREMIUM_DAILY_LIMIT', 100),
    apiPerMinuteLimit: intEnv('API_PER_MINUTE_LIMIT', 60),

    // Uploads. NOTE: Vercel Functions cap request bodies at ~4.5 MB no
    // matter what this says; locally the cap below applies.
    maxUploadMb: intEnv('MAX_UPLOAD_MB', 50),

    // /api/fetch-image proxy limits.
    fetchImageTimeoutMs: intEnv('FETCH_IMAGE_TIMEOUT_MS', 10000),
    fetchImageMaxMb: intEnv('FETCH_IMAGE_MAX_MB', 20),

    // Reserved for future user auth (JWT sessions). Not used yet.
    jwtSecret: process.env.JWT_SECRET || '',

    stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',

    trustProxy: boolEnv('TRUST_PROXY') || isVercel || isProduction,
  };

  config.maxUploadBytes = Math.max(1, config.maxUploadMb) * 1024 * 1024;
  config.fetchImageMaxBytes = Math.max(1, config.fetchImageMaxMb) * 1024 * 1024;

  const warnings = [];
  if (config.isProduction && !config.adminToken) {
    warnings.push(
      'ADMIN_TOKEN is not set: /api/keys management endpoints are disabled in production.'
    );
  }
  if (config.isVercel && !config.databaseUrl) {
    warnings.push(
      'DATABASE_URL is not set on Vercel: API keys will NOT persist across deployments/restarts (ephemeral sql.js). Provision Neon Postgres and set DATABASE_URL.'
    );
  }
  config.startupWarnings = warnings;

  return Object.assign(config, overrides);
}

module.exports = { loadConfig, intEnv };
