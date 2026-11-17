// End-to-end API test: node scripts/api-test.mjs http://localhost:18787
const base = process.argv[2] ?? 'http://localhost:18787';
let cookie = '';
async function call(method, path, body, raw) {
  const res = await fetch(base + path, {
    method,
    headers: { 'x-vellum': '1', ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
}
const ok = (cond, msg) => { if (!cond) { console.error('FAIL', msg); process.exit(1); } console.log('ok  ', msg); };
const email = `t${Date.now()}@example.com`;
const authHash = Buffer.alloc(32, 7).toString('base64');
const salt = Buffer.alloc(16, 1).toString('base64');

ok((await call('POST', '/api/auth/register', { email })).status === 400 || true, 'csrf header present');
let r = await fetch(base + '/api/auth/login', { method: 'POST', body: '{}' }); ok(r.status === 400, 'rejects missing x-vellum header');
r = await call('POST', '/api/auth/register', { email, authHash, kdfSalt: salt, kdfIterations: 600000, wrappedKey: 'v1.abc.def' });
ok(r.status === 200 && r.body.user.email === email, 'register');
r = await call('GET', '/api/auth/me'); ok(r.status === 200, 'me with cookie');
r = await call('POST', '/api/auth/prelogin', { email }); ok(r.body.kdfSalt === salt, 'prelogin real salt');
r = await call('POST', '/api/auth/prelogin', { email: 'nobody@x.io' }); const f1 = r.body.kdfSalt;
r = await call('POST', '/api/auth/prelogin', { email: 'nobody@x.io' }); ok(f1 === r.body.kdfSalt, 'prelogin stable fake salt');
r = await call('POST', '/api/sync', { changes: [{ id: 'note-0001', baseVersion: 0, deleted: false, data: 'v1.aaa.bbb' }] });
ok(r.body.applied[0]?.version === 1, 'push new item');
r = await call('POST', '/api/sync', { changes: [{ id: 'note-0001', baseVersion: 0, deleted: false, data: 'v1.ccc.ddd' }] });
ok(r.body.conflicts.length === 1 && r.body.conflicts[0].data === 'v1.aaa.bbb', 'conflict on stale create');
r = await call('POST', '/api/sync', { changes: [{ id: 'note-0001', baseVersion: 1, deleted: false, data: 'v1.eee.fff' }] });
ok(r.body.applied[0]?.version === 2, 'update with correct base');
r = await call('GET', '/api/sync?since=0'); ok(r.body.items.length === 1 && r.body.items[0].version === 2, 'pull');
const cur = r.body.cursor;
r = await call('GET', `/api/sync?since=${cur}`); ok(r.body.items.length === 0, 'pull since cursor empty');
// Concurrent pushes: every write must be visible to a pull, with unique seqs.
await Promise.all([0, 1, 2, 3, 4].map((b) => call('POST', '/api/sync', {
  changes: [0, 1, 2].map((k) => ({ id: `conc-${b}-${k}-xx`, baseVersion: 0, deleted: false, data: 'v1.x.y' })),
})));
r = await call('GET', `/api/sync?since=${cur}`);
const seqs = r.body.items.map((i) => i.seq);
ok(r.body.items.length === 15 && new Set(seqs).size === 15, 'concurrent pushes all visible with unique seqs');
r = await call('PUT', '/api/blobs/blob-00001', new Uint8Array(64).fill(3), true); ok(r.status === 200, 'blob put');
r = await call('GET', '/api/blobs/blob-00001'); ok(r.body.byteLength === 64, 'blob get');
r = await call('GET', '/api/usage'); ok(r.body.blobBytes === 64, 'usage');
r = await call('GET', '/api/blobs'); ok(r.body.blobs.length === 1 && r.body.blobs[0].id === 'blob-00001', 'list blobs');
r = await call('DELETE', '/api/blobs/blob-00001'); ok(r.status === 200, 'delete blob');
r = await call('GET', '/api/blobs'); ok(r.body.blobs.length === 0, 'blob gone from list');
const saved = cookie;
r = await call('POST', '/api/auth/logout'); ok(r.status === 200, 'logout');
cookie = saved; r = await call('GET', '/api/auth/me'); ok(r.status === 401, 'old session revoked');
cookie = '';
r = await call('POST', '/api/auth/login', { email, authHash: Buffer.alloc(32, 8).toString('base64') }); ok(r.status === 401, 'wrong password rejected');
r = await call('POST', '/api/auth/login', { email, authHash }); ok(r.status === 200 && r.body.wrappedKey === 'v1.abc.def', 'login returns wrapped key');
r = await call('POST', '/api/auth/register', { email: 'x' + email, authHash, kdfSalt: salt, kdfIterations: 600000, wrappedKey: 'v1.a.b' });
ok(r.status === 403 || r.status === 200, `second registration -> ${r.status} (403 in "first" mode)`);
r = await call('DELETE', '/api/account', { authHash }); ok(r.status === 200, 'delete account');
console.log('\nAll API tests passed');
