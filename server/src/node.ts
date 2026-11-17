// Self-hosted entrypoint: Node >= 22.13, SQLite via node:sqlite, attachments on disk.
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono } from 'hono';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, SECURITY_HEADERS } from './app.ts';
import { parseConfig, type BlobStore, type Db } from './types.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(root, 'data'));
const WEB_DIR = resolve(process.env.WEB_DIR ?? join(root, 'web/dist'));
const PORT = Number(process.env.PORT ?? 8787);
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

mkdirSync(join(DATA_DIR, 'blobs'), { recursive: true });
const sqlite = new DatabaseSync(join(DATA_DIR, 'vellum.db'));
sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

// Apply migrations (same files wrangler uses for D1).
sqlite.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
const migDir = join(root, 'migrations');
for (const f of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
  if (sqlite.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(f)) continue;
  sqlite.exec('BEGIN');
  try {
    sqlite.exec(readFileSync(join(migDir, f), 'utf8'));
    sqlite.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(f, Date.now());
    sqlite.exec('COMMIT');
    console.log(`applied migration ${f}`);
  } catch (e) {
    sqlite.exec('ROLLBACK');
    throw e;
  }
}

const norm = (p: unknown[]) => p.map((v) => (v === undefined ? null : v)) as never[];
const db: Db = {
  first: async (sql, ...p) => (sqlite.prepare(sql).get(...norm(p)) as never) ?? null,
  all: async (sql, ...p) => sqlite.prepare(sql).all(...norm(p)) as never[],
  run: async (sql, ...p) => ({ changes: Number(sqlite.prepare(sql).run(...norm(p)).changes) }),
  // Synchronous inside one tick, so no other request can interleave.
  batch: async (stmts) => {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const out = stmts.map((s) => sqlite.prepare(s.sql).all(...norm(s.params)) as Record<string, unknown>[]);
      sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      sqlite.exec('ROLLBACK');
      throw e;
    }
  },
};

const blobPath = (key: string) => {
  const [user, id] = key.split('/');
  if (!/^[\w-]+$/.test(user) || !/^[\w-]+$/.test(id)) throw new Error('bad blob key');
  return join(DATA_DIR, 'blobs', user, id);
};
const blobs: BlobStore = {
  put: async (k, data) => { const p = blobPath(k); await mkdir(dirname(p), { recursive: true }); await writeFile(p, new Uint8Array(data)); },
  get: async (k) => { try { const b = await readFile(blobPath(k)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } catch { return null; } },
  delete: async (k) => { await rm(blobPath(k), { force: true }); },
};

const api = createApp({
  db,
  blobs,
  config: parseConfig(process.env),
  getIp: (req, env) => {
    if (TRUST_PROXY) {
      const fwd = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0];
      if (fwd) return fwd.trim();
    }
    try {
      return getConnInfo({ env } as never).remote.address ?? 'unknown';
    } catch {
      return 'unknown';
    }
  },
});

const app = new Hono();
app.route('/', api);
app.use('*', async (c, next) => {
  await next();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
  if (c.req.path.startsWith('/assets/')) c.header('Cache-Control', 'public, max-age=31536000, immutable');
  else c.header('Cache-Control', 'no-cache');
});
if (existsSync(WEB_DIR)) {
  app.use('*', serveStatic({ root: WEB_DIR }));
  app.get('*', serveStatic({ path: join(WEB_DIR, 'index.html') }));
} else {
  console.warn(`web build not found at ${WEB_DIR} — API only (run "npm run build").`);
}

serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST ?? '0.0.0.0' }, (info) => {
  console.log(`Vellum listening on http://localhost:${info.port}  (data: ${DATA_DIR})`);
});
