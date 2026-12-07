const fs = require('fs');
const path = require('path');
const { hashApiKey, keyPrefixFor } = require('./security');

/**
 * Data layer with two interchangeable backends:
 *
 *  - Postgres (preferred, esp. on Vercel): used when config.databaseUrl is
 *    set. Talks HTTP via the Neon serverless driver — no TCP pool needed.
 *  - sql.js / SQLite file (local dev fallback): the original data.db,
 *    kept in memory and written back on every write. EPHEMERAL on Vercel.
 *
 * All public methods are async and return normalised rows:
 * { id, name, keyPrefix, plan, dailyLimit, createdAt, active }
 * Secrets are never returned: keys are stored as SHA-256 hashes
 * (key_hash) plus a display prefix; legacy plaintext rows are migrated
 * to hashes at startup.
 */
function createDb(config) {
  const usePostgres = Boolean(config.databaseUrl);
  let pg = null; // neon sql client
  let sqlite = null; // sql.js Database

  if (usePostgres) {
    const { neon } = require('@neondatabase/serverless');
    pg = neon(config.databaseUrl);
  }

  let initPromise = null;

  async function query(text, params = []) {
    if (usePostgres) {
      return pg.query(text, params);
    }
    const stmt = sqlite.prepare(text);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  function saveSqlite() {
    try {
      const data = Buffer.from(sqlite.export());
      fs.mkdirSync(path.dirname(config.dataDbPath), { recursive: true });
      fs.writeFileSync(config.dataDbPath, data);
    } catch (err) {
      // Read-only FS (shouldn't happen: Vercel path falls back to os.tmpdir()).
      console.warn(`[db] could not persist data.db: ${err.message}`);
    }
  }

  async function run(text, params = []) {
    if (usePostgres) {
      await pg.query(text, params);
      return;
    }
    sqlite.run(text, params);
    saveSqlite();
  }

  const COLUMNS = 'id, name, key_prefix, plan, daily_limit, created_at, active';

  function normalize(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      keyPrefix: row.key_prefix || null,
      plan: row.plan || 'free',
      dailyLimit: row.daily_limit ?? null,
      createdAt: row.created_at,
      active: row.active === true || row.active === 1 || row.active === '1',
    };
  }

  async function ensureSchema() {
    if (usePostgres) {
      await pg.query(`
        CREATE TABLE IF NOT EXISTS api_keys (
          id TEXT PRIMARY KEY,
          name TEXT,
          key TEXT,
          key_hash TEXT UNIQUE,
          key_prefix TEXT,
          plan TEXT NOT NULL DEFAULT 'free',
          daily_limit INTEGER,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          active BOOLEAN NOT NULL DEFAULT TRUE
        )`);
      for (const ddl of [
        'ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_hash TEXT UNIQUE',
        'ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_prefix TEXT',
        "ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'free'",
        'ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS daily_limit INTEGER',
      ]) {
        await pg.query(ddl);
      }
      await pg.query(`
        CREATE TABLE IF NOT EXISTS usage_counters (
          key_id TEXT NOT NULL,
          day TEXT NOT NULL,
          requests INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (key_id, day)
        )`);
      return;
    }

    sqlite.run(`CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY, name TEXT, key TEXT,
      key_hash TEXT UNIQUE, key_prefix TEXT,
      plan TEXT NOT NULL DEFAULT 'free', daily_limit INTEGER,
      created_at TEXT DEFAULT (datetime('now')), active INTEGER DEFAULT 1
    )`);
    const cols = sqlite.prepare("PRAGMA table_info(api_keys)");
    const existing = new Set();
    while (cols.step()) existing.add(cols.getAsObject().name);
    cols.free();
    const additions = {
      key_hash: 'TEXT UNIQUE',
      key_prefix: 'TEXT',
      plan: "TEXT NOT NULL DEFAULT 'free'",
      daily_limit: 'INTEGER',
    };
    for (const [col, def] of Object.entries(additions)) {
      if (!existing.has(col)) sqlite.run(`ALTER TABLE api_keys ADD COLUMN ${col} ${def}`);
    }
    sqlite.run(`CREATE TABLE IF NOT EXISTS usage_counters (
      key_id TEXT NOT NULL, day TEXT NOT NULL,
      requests INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (key_id, day)
    )`);
  }

  /** Backfill hashes for legacy rows that only have a plaintext key. */
  async function migrateLegacyPlaintextKeys() {
    const legacy = await query(
      'SELECT id, key FROM api_keys WHERE key IS NOT NULL AND key_hash IS NULL'
    );
    for (const row of legacy) {
      await run('UPDATE api_keys SET key_hash = ?, key_prefix = ? WHERE id = ?', [
        hashApiKey(row.key),
        keyPrefixFor(row.key),
        row.id,
      ]);
    }
  }

  async function init() {
    if (!initPromise) {
      initPromise = (async () => {
        if (!usePostgres) {
          const initSqlJs = require('sql.js');
          const SQL = await initSqlJs();
          try {
            sqlite = new SQL.Database(fs.readFileSync(config.dataDbPath));
          } catch {
            sqlite = new SQL.Database();
          }
          await ensureSchema();
          saveSqlite();
        } else {
          await ensureSchema();
        }
        await migrateLegacyPlaintextKeys();
      })();
    }
    return initPromise;
  }

  const ph = (i) => (usePostgres ? `$${i + 1}` : '?');
  const placeholders = (n) => Array.from({ length: n }, (_, i) => ph(i)).join(', ');

  return {
    kind: usePostgres ? 'postgres' : 'sqlite',
    persistent: usePostgres,
    init,

    async ping() {
      await init();
      await query(usePostgres ? 'SELECT 1 AS ok' : 'SELECT 1 AS ok');
      return true;
    },

    async createApiKey({ id, name, plainKey, plan = 'free', dailyLimit = null }) {
      await init();
      await run(
        `INSERT INTO api_keys (id, name, key_hash, key_prefix, plan, daily_limit)
         VALUES (${placeholders(6)})`,
        [id, name, hashApiKey(plainKey), keyPrefixFor(plainKey), plan, dailyLimit]
      );
      return this.getApiKeyById(id);
    },

    async getApiKeyById(id) {
      await init();
      const rows = await query(`SELECT ${COLUMNS}, key_hash FROM api_keys WHERE id = ${ph(0)}`, [id]);
      return rows.length ? { ...normalize(rows[0]), keyHash: rows[0].key_hash } : null;
    },

    /** Auth lookup by presented plaintext key. Returns normalised row + keyHash. */
    async findActiveKeyByPlaintext(plainKey) {
      await init();
      const hash = hashApiKey(plainKey);
      let rows = await query(
        `SELECT ${COLUMNS}, key_hash FROM api_keys WHERE key_hash = ${ph(0)}`,
        [hash]
      );
      if (!rows.length) {
        // Legacy rows not yet migrated (defensive; startup migration covers this).
        rows = await query(
          `SELECT ${COLUMNS}, key_hash FROM api_keys WHERE key = ${ph(0)}`,
          [plainKey]
        );
        if (rows.length && !rows[0].key_hash) {
          await run('UPDATE api_keys SET key_hash = ?, key_prefix = ? WHERE id = ?', [
            hash,
            keyPrefixFor(plainKey),
            rows[0].id,
          ]);
          rows[0].key_hash = hash;
        }
      }
      const row = rows.length ? normalize(rows[0]) : null;
      return row && row.active ? { ...row, keyHash: rows[0].key_hash } : null;
    },

    async listApiKeys() {
      await init();
      const rows = await query(`SELECT ${COLUMNS} FROM api_keys ORDER BY created_at ASC`);
      return rows.map(normalize);
    },

    async deactivateApiKey(id) {
      await init();
      const existing = await query(`SELECT id FROM api_keys WHERE id = ${ph(0)}`, [id]);
      if (!existing.length) return false;
      await run(`UPDATE api_keys SET active = ${usePostgres ? 'FALSE' : '0'} WHERE id = ${ph(0)}`, [id]);
      return true;
    },

    async setKeyPlan(id, plan) {
      await init();
      // Postgres placeholders are numbered ($1/$2), SQLite '?' binds in
      // order of appearance (plan first) — so parameter order differs.
      await run(
        `UPDATE api_keys SET plan = ${ph(1)} WHERE id = ${ph(0)}`,
        usePostgres ? [id, plan] : [plan, id]
      );
    },

    /**
     * Atomically increment today's request counter for a key and return
     * the new count. `day` is a UTC YYYY-MM-DD string from the caller.
     */
    async incrementDailyUsage(keyId, day) {
      await init();
      const rows = await query(
        `INSERT INTO usage_counters (key_id, day, requests) VALUES (${ph(0)}, ${ph(1)}, 1)
         ON CONFLICT(key_id, day) DO UPDATE SET requests = usage_counters.requests + 1
         RETURNING requests`,
        [keyId, day]
      );
      if (!usePostgres) saveSqlite();
      return rows[0].requests;
    },
  };
}

module.exports = { createDb };
