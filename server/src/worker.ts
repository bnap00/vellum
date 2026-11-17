import { createApp, SECURITY_HEADERS } from './app.ts';
import { parseConfig, type BlobStore, type Db } from './types.ts';

interface Env {
  DB: D1Database;
  BLOBS: R2Bucket;
  ASSETS: Fetcher;
  REGISTRATION?: string;
  COOKIE_SECURE?: string;
  MAX_STORAGE_MB?: string;
}

function d1(db: D1Database): Db {
  return {
    first: (sql, ...p) => db.prepare(sql).bind(...p).first(),
    all: async (sql, ...p) => (await db.prepare(sql).bind(...p).all()).results as never[],
    run: async (sql, ...p) => ({ changes: (await db.prepare(sql).bind(...p).run()).meta.changes ?? 0 }),
    batch: async (stmts) => (await db.batch(stmts.map((s) => db.prepare(s.sql).bind(...s.params)))).map((r) => r.results as Record<string, unknown>[]),
  };
}

function r2(bucket: R2Bucket): BlobStore {
  return {
    put: async (k, data) => { await bucket.put(k, data); },
    get: async (k) => { const o = await bucket.get(k); return o ? o.arrayBuffer() : null; },
    delete: (k) => bucket.delete(k),
  };
}

let cached: { env: Env; app: ReturnType<typeof createApp> } | null = null;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      if (!cached || cached.env !== env) {
        cached = {
          env,
          app: createApp({
            db: d1(env.DB),
            blobs: r2(env.BLOBS),
            config: parseConfig(env as unknown as Record<string, string>),
            getIp: (r) => r.headers.get('cf-connecting-ip') ?? 'unknown',
          }),
        };
      }
      return cached.app.fetch(req, env);
    }
    // Static assets (normally served before the worker runs; this is the fallback).
    const res = await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
};
