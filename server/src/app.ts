import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import type { Deps } from './types.ts';
import {
  b64, b64url, hmac, isB64, isEmail, isId, now, pbkdf2, randomBytes, sha256Hex, timingSafeEqual,
} from './util.ts';

type Env = { Variables: { userId: string; sessionId: string } };

const COOKIE = 'vellum_session';
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const MAX_ITEM_CHARS = 1_500_000; // stays under D1's 2 MB row limit
const MAX_BLOB_BYTES = 25 * 1024 * 1024;
const MAX_PUSH = 40;
const PULL_LIMIT = 200;
const PULL_MAX_CHARS = 8_000_000;
const DEFAULT_KDF_ITERATIONS = 600_000;

interface UserRow {
  id: string; email: string; auth_hash: string; auth_salt: string;
  kdf_salt: string; kdf_iterations: number; wrapped_key: string;
}

export function createApp(deps: Deps) {
  const { db, blobs, config } = deps;
  const app = new Hono<Env>().basePath('/api');

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'Internal server error' }, 500);
  });

  // Defence in depth against CSRF on top of SameSite=Strict cookies: every
  // state-changing request must carry a header a cross-site form cannot set.
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('x-vellum') !== '1') {
      return c.json({ error: 'Missing request header' }, 400);
    }
    await next();
    c.header('Cache-Control', 'no-store');
  });

  // ---------- helpers ----------
  async function serverSecret(): Promise<string> {
    const row = await db.first<{ value: string }>('SELECT value FROM kv WHERE key = ?', 'server_secret');
    if (row) return row.value;
    await db.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', 'server_secret', b64(randomBytes(32)));
    return (await db.first<{ value: string }>('SELECT value FROM kv WHERE key = ?', 'server_secret'))!.value;
  }

  async function rateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const t = now();
    const row = await db.first<{ count: number }>(
      `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN reset_at < ? THEN 1 ELSE count + 1 END,
         reset_at = CASE WHEN reset_at < ? THEN ? ELSE reset_at END
       RETURNING count`,
      key, t + windowMs, t, t, t + windowMs,
    );
    return (row?.count ?? 0) <= limit;
  }

  const ip = (c: Context) => deps.getIp(c.req.raw, c.env);

  async function createSession(c: Context, userId: string) {
    const token = b64url(randomBytes(32));
    const t = now();
    await db.run(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      await sha256Hex(token), userId, t, t + SESSION_TTL, t, (c.req.header('user-agent') ?? '').slice(0, 200),
    );
    setCookie(c, COOKIE, token, {
      httpOnly: true, secure: config.cookieSecure, sameSite: 'Strict', path: '/api', maxAge: SESSION_TTL / 1000,
    });
  }

  const publicUser = (u: UserRow) => ({
    user: { id: u.id, email: u.email },
    kdfSalt: u.kdf_salt,
    kdfIterations: u.kdf_iterations,
    wrappedKey: u.wrapped_key,
  });

  async function verifyAuth(u: UserRow, authHash: unknown): Promise<boolean> {
    if (!isB64(authHash, 40, 64)) return false;
    return timingSafeEqual(await pbkdf2(authHash, u.auth_salt), u.auth_hash);
  }

  const auth = async (c: Context<Env>, next: () => Promise<void>) => {
    const token = getCookie(c, COOKIE);
    if (!token) return c.json({ error: 'Not signed in' }, 401);
    const id = await sha256Hex(token);
    const s = await db.first<{ user_id: string; expires_at: number; last_seen: number }>(
      'SELECT user_id, expires_at, last_seen FROM sessions WHERE id = ?', id,
    );
    const t = now();
    if (!s || s.expires_at < t) {
      if (s) await db.run('DELETE FROM sessions WHERE id = ?', id);
      deleteCookie(c, COOKIE, { path: '/api' });
      return c.json({ error: 'Session expired' }, 401);
    }
    if (t - s.last_seen > 3600_000) {
      await db.run('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?', t, t + SESSION_TTL, id);
    }
    c.set('userId', s.user_id);
    c.set('sessionId', id);
    await next();
  };

  const json = async <T = Record<string, unknown>>(c: Context): Promise<T> => {
    try { return (await c.req.json()) as T; } catch { return {} as T; }
  };

  // ---------- public ----------
  app.get('/health', (c) => c.json({ ok: true }));

  app.get('/config', async (c) => {
    let registration = config.registration !== 'closed';
    if (config.registration === 'first') {
      registration = !(await db.first('SELECT id FROM users LIMIT 1'));
    }
    return c.json({ registration, defaultKdfIterations: DEFAULT_KDF_ITERATIONS });
  });

  app.post('/auth/prelogin', async (c) => {
    const { email } = await json<{ email: unknown }>(c);
    if (!isEmail(email)) return c.json({ error: 'Invalid email' }, 400);
    const u = await db.first<UserRow>('SELECT kdf_salt, kdf_iterations FROM users WHERE email = ?', email.toLowerCase());
    if (u) return c.json({ kdfSalt: u.kdf_salt, kdfIterations: u.kdf_iterations });
    // Unknown account: answer with a stable fake salt so emails can't be enumerated.
    const fake = await hmac(await serverSecret(), 'prelogin:' + email.toLowerCase());
    return c.json({ kdfSalt: b64(fake.slice(0, 16)), kdfIterations: DEFAULT_KDF_ITERATIONS });
  });

  app.post('/auth/register', async (c) => {
    const body = await json<Record<string, unknown>>(c);
    const { email, authHash, kdfSalt, kdfIterations, wrappedKey } = body;
    if (config.registration === 'closed') return c.json({ error: 'Registration is disabled' }, 403);
    if (config.registration === 'first' && (await db.first('SELECT id FROM users LIMIT 1'))) {
      return c.json({ error: 'Registration is disabled' }, 403);
    }
    if (!(await rateLimit('register:' + ip(c), 5, 3600_000))) return c.json({ error: 'Too many attempts, try later' }, 429);
    if (!isEmail(email)) return c.json({ error: 'Invalid email' }, 400);
    if (!isB64(authHash, 40, 64) || !isB64(kdfSalt, 16, 64)) return c.json({ error: 'Invalid key material' }, 400);
    if (typeof kdfIterations !== 'number' || !Number.isInteger(kdfIterations) || kdfIterations < 100_000 || kdfIterations > 10_000_000) {
      return c.json({ error: 'Invalid KDF parameters' }, 400);
    }
    if (typeof wrappedKey !== 'string' || wrappedKey.length > 512) return c.json({ error: 'Invalid wrapped key' }, 400);

    const id = crypto.randomUUID();
    const authSalt = b64(randomBytes(16));
    const t = now();
    try {
      await db.run(
        `INSERT INTO users (id, email, auth_hash, auth_salt, kdf_salt, kdf_iterations, wrapped_key, seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id, email.toLowerCase(), await pbkdf2(authHash, authSalt), authSalt, kdfSalt, kdfIterations, wrappedKey, t, t,
      );
    } catch (e) {
      if (String(e).includes('UNIQUE')) return c.json({ error: 'An account with this email already exists' }, 409);
      throw e;
    }
    await createSession(c, id);
    const u = (await db.first<UserRow>('SELECT * FROM users WHERE id = ?', id))!;
    return c.json(publicUser(u));
  });

  app.post('/auth/login', async (c) => {
    const { email, authHash } = await json<{ email: unknown; authHash: unknown }>(c);
    if (!isEmail(email)) return c.json({ error: 'Invalid email or password' }, 401);
    const key = 'login:' + ip(c) + ':' + email.toLowerCase();
    if (!(await rateLimit(key, 10, 15 * 60_000))) return c.json({ error: 'Too many attempts, try again in 15 minutes' }, 429);
    const u = await db.first<UserRow>('SELECT * FROM users WHERE email = ?', email.toLowerCase());
    if (!u) {
      await pbkdf2(String(authHash ?? ''), b64(randomBytes(16))); // equalise timing
      return c.json({ error: 'Invalid email or password' }, 401);
    }
    if (!(await verifyAuth(u, authHash))) return c.json({ error: 'Invalid email or password' }, 401);
    await db.run('DELETE FROM sessions WHERE expires_at < ?', now());
    await createSession(c, u.id);
    return c.json(publicUser(u));
  });

  // ---------- authenticated ----------
  app.use('/auth/me', auth);
  app.use('/auth/logout', auth);
  app.use('/auth/logout-others', auth);
  app.use('/auth/change-password', auth);
  app.use('/account', auth);
  app.use('/sync', auth);
  app.use('/blobs', auth);
  app.use('/blobs/*', auth);
  app.use('/usage', auth);

  app.get('/auth/me', async (c) => {
    const u = await db.first<UserRow>('SELECT * FROM users WHERE id = ?', c.get('userId'));
    if (!u) return c.json({ error: 'Not signed in' }, 401);
    return c.json(publicUser(u));
  });

  app.post('/auth/logout', async (c) => {
    await db.run('DELETE FROM sessions WHERE id = ?', c.get('sessionId'));
    deleteCookie(c, COOKIE, { path: '/api' });
    return c.json({ ok: true });
  });

  app.post('/auth/logout-others', async (c) => {
    const r = await db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', c.get('userId'), c.get('sessionId'));
    return c.json({ ok: true, revoked: r.changes });
  });

  app.post('/auth/change-password', async (c) => {
    const b = await json<Record<string, unknown>>(c);
    const u = (await db.first<UserRow>('SELECT * FROM users WHERE id = ?', c.get('userId')))!;
    if (!(await rateLimit('chpw:' + u.id, 10, 3600_000))) return c.json({ error: 'Too many attempts' }, 429);
    if (!(await verifyAuth(u, b.currentAuthHash))) return c.json({ error: 'Current password is incorrect' }, 403);
    const { newAuthHash, newKdfSalt, newKdfIterations, newWrappedKey } = b;
    if (!isB64(newAuthHash, 40, 64) || !isB64(newKdfSalt, 16, 64) || typeof newWrappedKey !== 'string' || newWrappedKey.length > 512
      || typeof newKdfIterations !== 'number' || newKdfIterations < 100_000 || newKdfIterations > 10_000_000) {
      return c.json({ error: 'Invalid key material' }, 400);
    }
    const authSalt = b64(randomBytes(16));
    await db.run(
      'UPDATE users SET auth_hash = ?, auth_salt = ?, kdf_salt = ?, kdf_iterations = ?, wrapped_key = ?, updated_at = ? WHERE id = ?',
      await pbkdf2(newAuthHash, authSalt), authSalt, newKdfSalt, newKdfIterations, newWrappedKey, now(), u.id,
    );
    await db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', u.id, c.get('sessionId'));
    const fresh = (await db.first<UserRow>('SELECT * FROM users WHERE id = ?', u.id))!;
    return c.json(publicUser(fresh));
  });

  app.delete('/account', async (c) => {
    const { authHash } = await json<{ authHash: unknown }>(c);
    const userId = c.get('userId');
    const u = (await db.first<UserRow>('SELECT * FROM users WHERE id = ?', userId))!;
    if (!(await verifyAuth(u, authHash))) return c.json({ error: 'Password is incorrect' }, 403);
    const owned = await db.all<{ id: string }>('SELECT id FROM blobs WHERE user_id = ?', userId);
    for (const b of owned) await blobs.delete(`${userId}/${b.id}`);
    await db.run('DELETE FROM blobs WHERE user_id = ?', userId);
    await db.run('DELETE FROM items WHERE user_id = ?', userId);
    await db.run('DELETE FROM sessions WHERE user_id = ?', userId);
    await db.run('DELETE FROM users WHERE id = ?', userId);
    deleteCookie(c, COOKIE, { path: '/api' });
    return c.json({ ok: true });
  });

  app.get('/usage', async (c) => {
    const userId = c.get('userId');
    const i = await db.first<{ n: number; s: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS s FROM items WHERE user_id = ? AND deleted = 0', userId);
    const b = await db.first<{ n: number; s: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS s FROM blobs WHERE user_id = ?', userId);
    return c.json({ items: i?.n ?? 0, itemBytes: i?.s ?? 0, blobs: b?.n ?? 0, blobBytes: b?.s ?? 0, limitBytes: config.maxStorageBytes });
  });

  // ---------- sync ----------
  app.get('/sync', async (c) => {
    const since = Math.max(0, Number(c.req.query('since') ?? 0) || 0);
    const rows = await db.all<{ id: string; version: number; seq: number; deleted: number; data: string; updated_at: number }>(
      'SELECT id, version, seq, deleted, data, updated_at FROM items WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?',
      c.get('userId'), since, PULL_LIMIT,
    );
    const items = [];
    let size = 0;
    for (const r of rows) {
      if (items.length && size + r.data.length > PULL_MAX_CHARS) break;
      size += r.data.length;
      items.push({ id: r.id, version: r.version, seq: r.seq, deleted: !!r.deleted, data: r.data, updatedAt: r.updated_at });
    }
    const cursor = items.length ? items[items.length - 1].seq : since;
    return c.json({ items, cursor, more: items.length < rows.length || rows.length === PULL_LIMIT });
  });

  app.post(
    '/sync',
    bodyLimit({ maxSize: 40 * 1024 * 1024, onError: (c) => c.json({ error: 'Payload too large' }, 413) }),
    async (c) => {
      const userId = c.get('userId');
      const { changes } = await json<{ changes: unknown }>(c);
      if (!Array.isArray(changes) || changes.length > MAX_PUSH) return c.json({ error: `Send 1-${MAX_PUSH} changes` }, 400);
      for (const ch of changes) {
        if (!ch || !isId(ch.id) || typeof ch.baseVersion !== 'number' || typeof ch.deleted !== 'boolean') {
          return c.json({ error: 'Invalid change' }, 400);
        }
        if (ch.deleted ? ch.data !== '' : typeof ch.data !== 'string' || !ch.data.startsWith('v1.') || ch.data.length > MAX_ITEM_CHARS) {
          return c.json({ error: 'Invalid item data' }, 400);
        }
      }
      if (!changes.length) return c.json({ applied: [], conflicts: [] });

      const list = changes as { id: string; baseVersion: number; deleted: boolean; data: string }[];
      const usage = await db.first<{ s: number }>(
        'SELECT (SELECT COALESCE(SUM(size),0) FROM items WHERE user_id = ?) + (SELECT COALESCE(SUM(size),0) FROM blobs WHERE user_id = ?) AS s',
        userId, userId,
      );
      // Quota: a replacement only counts the bytes it adds over the row it overwrites.
      const existing = await db.all<{ id: string; size: number }>(
        `SELECT id, size FROM items WHERE user_id = ? AND id IN (${list.map(() => '?').join(',')})`, userId, ...list.map((ch) => ch.id),
      );
      const oldSize = new Map(existing.map((r) => [r.id, r.size]));
      // Count only growth; shrinkage isn't credited because that change might still conflict.
      const growth = list.reduce((n, ch) => n + Math.max(0, ch.data.length - (oldSize.get(ch.id) ?? 0)), 0);
      if (growth > 0 && (usage?.s ?? 0) + growth > config.maxStorageBytes) return c.json({ error: 'Storage quota exceeded' }, 413);

      // Allocate each seq and write its item in one transaction, so seqs become
      // visible in order and a pull can never advance past an unwritten seq.
      const t = now();
      const stmts: { sql: string; params: unknown[] }[] = [];
      for (const ch of list) {
        stmts.push({ sql: 'UPDATE users SET seq = seq + 1 WHERE id = ?', params: [userId] });
        if (ch.baseVersion === 0) {
          stmts.push({
            sql: `INSERT INTO items (user_id, id, version, seq, deleted, data, size, updated_at)
                  SELECT ?, ?, 1, seq, ?, ?, ?, ? FROM users WHERE id = ?
                  ON CONFLICT(user_id, id) DO NOTHING RETURNING version, seq`,
            params: [userId, ch.id, ch.deleted ? 1 : 0, ch.data, ch.data.length, t, userId],
          });
        } else {
          stmts.push({
            sql: `UPDATE items SET version = version + 1, seq = (SELECT seq FROM users WHERE id = ?), deleted = ?, data = ?, size = ?, updated_at = ?
                  WHERE user_id = ? AND id = ? AND version = ? RETURNING version, seq`,
            params: [userId, ch.deleted ? 1 : 0, ch.data, ch.data.length, t, userId, ch.id, ch.baseVersion],
          });
        }
      }
      const results = await db.batch(stmts);
      const applied = [];
      const conflicts = [];
      for (let i = 0; i < list.length; i++) {
        const ch = list[i];
        const row = results[i * 2 + 1][0] as { version: number; seq: number } | undefined;
        if (row) { applied.push({ id: ch.id, version: row.version, seq: row.seq }); continue; }
        const cur = await db.first<{ id: string; version: number; seq: number; deleted: number; data: string; updated_at: number }>(
          'SELECT id, version, seq, deleted, data, updated_at FROM items WHERE user_id = ? AND id = ?', userId, ch.id,
        );
        conflicts.push(cur
          ? { id: cur.id, version: cur.version, seq: cur.seq, deleted: !!cur.deleted, data: cur.data, updatedAt: cur.updated_at }
          : { id: ch.id, version: 0, seq: 0, deleted: true, data: '', updatedAt: 0 });
      }
      return c.json({ applied, conflicts });
    },
  );

  // ---------- encrypted attachments ----------
  // Lists this user's blob ids so the client (which alone can read attachment metadata)
  // can find and delete orphans.
  app.get('/blobs', async (c) => {
    const rows = await db.all<{ id: string; size: number; created_at: number }>(
      'SELECT id, size, created_at FROM blobs WHERE user_id = ?', c.get('userId'),
    );
    return c.json({ blobs: rows.map((r) => ({ id: r.id, size: r.size, createdAt: r.created_at })) });
  });

  app.put(
    '/blobs/:id',
    bodyLimit({ maxSize: MAX_BLOB_BYTES, onError: (c) => c.json({ error: 'Attachment too large (25 MB max)' }, 413) }),
    async (c) => {
      const userId = c.get('userId');
      const id = c.req.param('id');
      if (!isId(id)) return c.json({ error: 'Invalid id' }, 400);
      const data = await c.req.arrayBuffer();
      if (data.byteLength < 28) return c.json({ error: 'Invalid blob' }, 400);
      const usage = await db.first<{ s: number }>(
        'SELECT (SELECT COALESCE(SUM(size),0) FROM items WHERE user_id = ?) + (SELECT COALESCE(SUM(size),0) FROM blobs WHERE user_id = ?) AS s',
        userId, userId,
      );
      if ((usage?.s ?? 0) + data.byteLength > config.maxStorageBytes) return c.json({ error: 'Storage quota exceeded' }, 413);
      if (await db.first('SELECT id FROM blobs WHERE user_id = ? AND id = ?', userId, id)) {
        return c.json({ error: 'Blob already exists' }, 409);
      }
      await blobs.put(`${userId}/${id}`, data);
      await db.run('INSERT INTO blobs (user_id, id, size, created_at) VALUES (?, ?, ?, ?)', userId, id, data.byteLength, now());
      return c.json({ ok: true });
    },
  );

  app.get('/blobs/:id', async (c) => {
    const id = c.req.param('id');
    if (!isId(id)) return c.json({ error: 'Invalid id' }, 400);
    const data = await blobs.get(`${c.get('userId')}/${id}`);
    if (!data) return c.json({ error: 'Not found' }, 404);
    return new Response(data, {
      headers: { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' },
    });
  });

  app.delete('/blobs/:id', async (c) => {
    const userId = c.get('userId');
    const id = c.req.param('id');
    if (!isId(id)) return c.json({ error: 'Invalid id' }, 400);
    await blobs.delete(`${userId}/${id}`);
    await db.run('DELETE FROM blobs WHERE user_id = ? AND id = ?', userId, id);
    return c.json({ ok: true });
  });

  app.all('*', (c) => c.json({ error: 'Not found' }, 404));
  return app;
}

/** Security headers applied to every HTML/asset response. */
export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
};
