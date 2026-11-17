import { api, ApiError, getBlob, putBlob } from './api';
import {
  DEFAULT_ITERATIONS, b64, decryptBlob, decryptItem, deriveFromPassword, encryptBlob, encryptItem,
  importVaultKey, newId, randomBytes, unwrapVaultKey, wrapVaultKey, type Bytes,
} from './crypto';
import { idb } from './idb';
import { basename, dirname, joinPath, noteTitle, type Attachment, type Item, type ItemData, type Note } from './model';
import { DEFAULT_SETTINGS, get, set, toast, type Account, type Settings } from '../store';
import { WELCOME_NOTES } from './welcome';

interface LocalRecord { id: string; version: number; data: string; deleted: boolean; dirty: 0 | 1 }
interface AuthResponse { user: { id: string; email: string }; kdfSalt: string; kdfIterations: number; wrappedKey: string }

let vaultKey: CryptoKey | null = null;
const records = new Map<string, LocalRecord>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInterval: ReturnType<typeof setInterval> | null = null;
let lockInterval: ReturnType<typeof setInterval> | null = null;
let syncing: Promise<void> | null = null;
let syncAgain = false;
let lastActivity = Date.now();
/** Bumped on unlock/lock/logout; async work started under an older epoch must not touch state. */
let epoch = 0;
const persistChains = new Map<string, Promise<void>>();
/** Edited in memory but not yet written to IndexedDB (or being written). */
const isPending = (id: string) => persistTimers.has(id) || persistChains.has(id);

// ---------------------------------------------------------------- bootstrap

export async function init() {
  const [account, settings] = await Promise.all([
    idb.get<Account>('meta', 'account'),
    idb.get<Settings>('meta', 'settings'),
  ]);
  const s = { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
  set({ settings: s, mode: s.defaultMode });
  if (!account) {
    await loadServerConfig();
    set({ phase: 'auth' });
    return;
  }
  set({ account });
  const stored = s.stayUnlocked ? await idb.get<CryptoKey>('meta', 'deviceKey') : undefined;
  if (stored) {
    await afterUnlock(stored);
    void refreshSession();
  } else {
    set({ phase: 'locked' });
  }
}

export async function loadServerConfig() {
  try {
    const c = await api<{ registration: boolean }>('GET', '/config');
    set({ registrationOpen: c.registration });
  } catch {
    set({ registrationOpen: false });
  }
}

async function saveAccount(r: AuthResponse) {
  const account: Account = {
    userId: r.user.id, email: r.user.email, kdfSalt: r.kdfSalt, kdfIterations: r.kdfIterations, wrappedKey: r.wrappedKey,
  };
  await idb.put('meta', account, 'account');
  set({ account });
  return account;
}

export async function register(email: string, password: string) {
  const kdfSalt = b64(randomBytes(16));
  const { wrapKey, authHash } = await deriveFromPassword(password, kdfSalt, DEFAULT_ITERATIONS);
  const raw = randomBytes(32);
  const wrappedKey = await wrapVaultKey(raw, wrapKey);
  const r = await api<AuthResponse>('POST', '/auth/register', {
    email: email.trim(), authHash, kdfSalt, kdfIterations: DEFAULT_ITERATIONS, wrappedKey,
  });
  await resetLocal();
  await saveAccount(r);
  const key = await importVaultKey(raw);
  raw.fill(0);
  await afterUnlock(key);
  for (const n of WELCOME_NOTES) {
    await createItem({ type: 'note', path: n.path, content: n.content, created: Date.now(), modified: Date.now() });
  }
  const first = Object.values(get().items).find((i) => i.path === WELCOME_NOTES[0].path);
  if (first) set({ activeId: first.id });
}

export async function login(email: string, password: string) {
  const pre = await api<{ kdfSalt: string; kdfIterations: number }>('POST', '/auth/prelogin', { email: email.trim() });
  const { wrapKey, authHash } = await deriveFromPassword(password, pre.kdfSalt, pre.kdfIterations);
  const r = await api<AuthResponse>('POST', '/auth/login', { email: email.trim(), authHash });
  const raw = await unwrapVaultKey(r.wrappedKey, wrapKey);
  const prev = await idb.get<Account>('meta', 'account');
  if (prev && prev.userId !== r.user.id) await resetLocal();
  await saveAccount(r);
  const key = await importVaultKey(raw);
  raw.fill(0);
  await afterUnlock(key);
}

/** Unlock locally with the password. Works fully offline. */
export async function unlock(password: string) {
  const account = get().account!;
  const { wrapKey, authHash } = await deriveFromPassword(password, account.kdfSalt, account.kdfIterations);
  let raw: Bytes;
  try {
    raw = await unwrapVaultKey(account.wrappedKey, wrapKey);
  } catch {
    // Password may have been changed on another device — try the server.
    try {
      await login(account.email, password);
      return;
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) throw new Error('Incorrect password');
      throw e instanceof ApiError && e.status === 401 ? new Error('Incorrect password') : e;
    }
  }
  const key = await importVaultKey(raw);
  raw.fill(0);
  await afterUnlock(key);
  void refreshSession(authHash);
}

/** Check the server session; silently re-login if we have the auth hash. */
async function refreshSession(authHash?: string) {
  const account = get().account!;
  try {
    const me = await api<AuthResponse>('GET', '/auth/me');
    if (me.wrappedKey !== account.wrappedKey) await saveAccount(me);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      if (authHash) {
        try {
          const r = await api<AuthResponse>('POST', '/auth/login', { email: account.email, authHash });
          await saveAccount(r);
          void sync();
          return;
        } catch { /* fall through */ }
      }
      set({ sync: 'reauth' });
    }
  }
}

async function afterUnlock(key: CryptoKey) {
  epoch++;
  vaultKey = key;
  if (get().settings.stayUnlocked) await idb.put('meta', key, 'deviceKey');
  records.clear();
  const all = await idb.getAll<LocalRecord>('items');
  const items: Record<string, Item> = {};
  const trash: Record<string, Item> = {};
  let failed = 0;
  await Promise.all(all.map(async (r) => {
    records.set(r.id, r);
    if (r.deleted) return;
    try {
      const it = { ...(await decryptItem<ItemData>(key, r.id, r.data)), id: r.id } as Item;
      (it.type !== 'folder' && it.trashed ? trash : items)[r.id] = it;
    } catch {
      failed++;
    }
  }));
  if (failed) toast(`${failed} item(s) could not be decrypted`, 'error');
  const lastNote = await idb.get<string>('meta', 'lastNote');
  const fromHash = /#note=([\w-]+)/.exec(location.hash)?.[1];
  const activeId = [fromHash, lastNote].find((id) => id && items[id]?.type === 'note') ?? null;
  set({ items, trash, synced: false, phase: 'ready', activeId, pending: countDirty(), sync: navigator.onLine ? 'idle' : 'offline' });
  startTimers();
  void sync();
}

function startTimers() {
  stopTimers();
  syncInterval = setInterval(() => void sync(), 30_000);
  lastActivity = Date.now();
  lockInterval = setInterval(() => {
    const m = get().settings.autoLockMinutes;
    if (m > 0 && Date.now() - lastActivity > m * 60_000) void lock();
  }, 10_000);
}
function stopTimers() {
  if (syncInterval) clearInterval(syncInterval);
  if (lockInterval) clearInterval(lockInterval);
  syncInterval = lockInterval = null;
}

export const noteActivity = () => { lastActivity = Date.now(); };

export async function lock() {
  await flush();
  epoch++;
  stopTimers();
  vaultKey = null;
  records.clear();
  revokeBlobUrls();
  await idb.del('meta', 'deviceKey');
  set({ phase: 'locked', items: {}, trash: {}, synced: false, assets: null, orphanNotice: 0, activeId: null, palette: null, settingsOpen: false });
}

async function resetLocal() {
  await Promise.all([idb.clear('items'), idb.clear('blobs'), idb.del('meta', 'cursor'), idb.del('meta', 'deviceKey'),
    idb.del('meta', 'pendingBlobs'), idb.del('meta', 'pendingBlobDeletes'), idb.del('meta', 'seenOrphans'), idb.del('meta', 'lastSweep'), idb.del('meta', 'lastNote'), idb.del('meta', 'account')]);
  records.clear();
}

export async function logout(force = false) {
  await flush();
  if (!force && countDirty() > 0) {
    await sync();
    if (countDirty() > 0) throw new Error('UNSYNCED');
  }
  try { await api('POST', '/auth/logout'); } catch { /* offline is fine */ }
  epoch++;
  stopTimers();
  vaultKey = null;
  revokeBlobUrls();
  await resetLocal();
  set({ phase: 'auth', account: null, items: {}, trash: {}, synced: false, assets: null, orphanNotice: 0, activeId: null, pending: 0, settingsOpen: false, sync: 'idle' });
  await loadServerConfig();
}

export async function updateSettings(patch: Partial<Settings>) {
  const settings = { ...get().settings, ...patch };
  set({ settings });
  await idb.put('meta', settings, 'settings');
  if ('stayUnlocked' in patch) {
    if (patch.stayUnlocked && vaultKey) await idb.put('meta', vaultKey, 'deviceKey');
    else await idb.del('meta', 'deviceKey');
  }
}

export async function changePassword(current: string, next: string) {
  const account = get().account!;
  const cur = await deriveFromPassword(current, account.kdfSalt, account.kdfIterations);
  const raw = await unwrapVaultKey(account.wrappedKey, cur.wrapKey).catch(() => { throw new Error('Current password is incorrect'); });
  const newKdfSalt = b64(randomBytes(16));
  const nk = await deriveFromPassword(next, newKdfSalt, DEFAULT_ITERATIONS);
  const newWrappedKey = await wrapVaultKey(raw, nk.wrapKey);
  raw.fill(0);
  const r = await api<AuthResponse>('POST', '/auth/change-password', {
    currentAuthHash: cur.authHash, newAuthHash: nk.authHash, newKdfSalt, newKdfIterations: DEFAULT_ITERATIONS, newWrappedKey,
  });
  await saveAccount(r);
}

export async function deleteAccount(password: string) {
  const account = get().account!;
  const { authHash } = await deriveFromPassword(password, account.kdfSalt, account.kdfIterations);
  await api('DELETE', '/account', { authHash });
  await logout(true);
}

export const logoutOthers = () => api<{ revoked: number }>('POST', '/auth/logout-others');

// ---------------------------------------------------------------- items

/**
 * Single entry point for changing decrypted items in memory. Routes trashed items to
 * `trash`, live ones to `items`, removes nulls, and drops cached ciphertext of
 * attachments that disappeared (e.g. deleted on another device).
 */
function applyItems(changes: Record<string, Item | null>) {
  const gone: string[] = [];
  set((st) => {
    const items = { ...st.items };
    const trash = { ...st.trash };
    let activeId = st.activeId;
    for (const [id, it] of Object.entries(changes)) {
      const prev = items[id] ?? trash[id];
      delete items[id];
      delete trash[id];
      if (it) (it.type !== 'folder' && it.trashed ? trash : items)[id] = it;
      else if (prev?.type === 'attachment') gone.push(prev.blobId);
      if (activeId === id && !items[id]) activeId = null;
    }
    return { items, trash, activeId };
  });
  for (const b of gone) void idb.del('blobs', b);
}

/** Current decrypted item, live or trashed. */
export const findItem = (id: string): Item | undefined => get().items[id] ?? get().trash[id];

function countDirty() {
  let n = 0;
  for (const r of records.values()) if (r.dirty) n++;
  return n;
}

export async function createItem(data: ItemData): Promise<Item> {
  const item = { ...data, id: newId() } as Item;
  saveItem(item, true);
  return item;
}

/** Update the in-memory item immediately and persist (encrypt + IndexedDB) shortly after. */
export function saveItem(item: Item, immediate = false) {
  applyItems({ [item.id]: item });
  const t = persistTimers.get(item.id);
  if (t) clearTimeout(t);
  if (immediate) void persist(item.id);
  else persistTimers.set(item.id, setTimeout(() => void persist(item.id), 400));
}

/** Writes for one item run strictly in order, so an older encryption can't land last. */
function persist(id: string): Promise<void> {
  const t = persistTimers.get(id);
  if (t) clearTimeout(t);
  persistTimers.delete(id);
  const run = (persistChains.get(id) ?? Promise.resolve()).then(() => persistNow(id)).catch((e) => console.error(e));
  persistChains.set(id, run);
  void run.then(() => { if (persistChains.get(id) === run) persistChains.delete(id); });
  return run;
}

async function persistNow(id: string) {
  const my = epoch;
  if (!vaultKey) return;
  const item = findItem(id);
  const rec: LocalRecord = records.get(id) ?? { id, version: 0, data: '', deleted: false, dirty: 1 };
  if (item) {
    const { id: _omit, ...data } = item;
    const enc = await encryptItem(vaultKey, id, data);
    if (my !== epoch) return;
    rec.data = enc;
    rec.deleted = false;
  } else {
    rec.data = '';
    rec.deleted = true;
  }
  rec.dirty = 1;
  if (rec.deleted && rec.version === 0) {
    records.delete(id);
    await idb.del('items', id);
  } else {
    records.set(id, rec);
    await idb.put('items', rec);
  }
  set({ pending: countDirty() });
  scheduleSync();
}

export async function flush() {
  for (const id of [...persistTimers.keys()]) void persist(id);
  await Promise.all([...persistChains.values()]);
}

export function deleteItems(ids: string[]) {
  applyItems(Object.fromEntries(ids.map((id) => [id, null])));
  for (const id of ids) void persist(id);
}

export function notes(): Note[] {
  return Object.values(get().items).filter((i): i is Note => i.type === 'note');
}

export function uniquePath(path: string, exceptId?: string): string {
  const taken = new Set(Object.values(get().items).filter((i) => i.id !== exceptId).map((i) => i.path.toLowerCase()));
  if (!taken.has(path.toLowerCase())) return path;
  const dir = dirname(path);
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; ; n++) {
    const p = joinPath(dir, `${stem} ${n}${ext}`);
    if (!taken.has(p.toLowerCase())) return p;
  }
}

// ---------------------------------------------------------------- attachments

let metaListChain: Promise<unknown> = Promise.resolve();
/** Serialised read-modify-write of a string list in meta (upload/delete queues). */
function updateMetaList(key: 'pendingBlobs' | 'pendingBlobDeletes', fn: (ids: string[]) => string[]): Promise<void> {
  const run = metaListChain.then(async () => {
    const cur = (await idb.get<string[]>('meta', key)) ?? [];
    await idb.put('meta', fn(cur), key);
  });
  metaListChain = run.catch(() => {});
  return run;
}
const updatePendingBlobs = (fn: (ids: string[]) => string[]) => updateMetaList('pendingBlobs', fn);

const blobUrls = new Map<string, string>();
function revokeBlobUrls() {
  for (const u of blobUrls.values()) URL.revokeObjectURL(u);
  blobUrls.clear();
}

export async function addAttachment(file: File, folder = 'Attachments'): Promise<Attachment> {
  if (!vaultKey) throw new Error('Locked');
  if (file.size > 20 * 1024 * 1024) throw new Error('Attachments are limited to 20 MB');
  const blobId = newId();
  const plain = new Uint8Array(await file.arrayBuffer());
  const enc = await encryptBlob(vaultKey, blobId, plain);
  await idb.put('blobs', enc, blobId);
  await updatePendingBlobs((ids) => [...ids, blobId]);
  const name = (file.name || `pasted-${Date.now()}.${file.type.split('/')[1] ?? 'bin'}`).replace(/[\\/:*?"<>|#^[\]]/g, '-');
  const item = (await createItem({
    type: 'attachment', path: uniquePath(joinPath(folder, name)), mime: file.type || 'application/octet-stream',
    size: file.size, blobId, created: Date.now(),
  })) as Attachment;
  blobUrls.set(blobId, URL.createObjectURL(new Blob([plain], { type: item.mime })));
  return item;
}

export async function attachmentUrl(a: Attachment): Promise<string | null> {
  const hit = blobUrls.get(a.blobId);
  if (hit) return hit;
  if (!vaultKey) return null;
  let enc = await idb.get<Bytes>('blobs', a.blobId);
  if (!enc) {
    enc = (await getBlob(a.blobId)) ?? undefined;
    if (!enc) return null;
    await idb.put('blobs', enc, a.blobId);
  }
  const plain = await decryptBlob(vaultKey, a.blobId, enc);
  const url = URL.createObjectURL(new Blob([plain], { type: a.mime }));
  blobUrls.set(a.blobId, url);
  return url;
}

export async function attachmentBytes(a: Attachment): Promise<Bytes | null> {
  if (!vaultKey) return null;
  const enc = (await idb.get<Bytes>('blobs', a.blobId)) ?? (await getBlob(a.blobId));
  return enc ? decryptBlob(vaultKey, a.blobId, enc) : null;
}

/** Permanent delete. The server-side blob delete is queued and retried until it succeeds. */
export async function deleteAttachment(a: Attachment) {
  deleteItems([a.id]);
  await idb.del('blobs', a.blobId);
  await updatePendingBlobs((ids) => ids.filter((id) => id !== a.blobId));
  await updateMetaList('pendingBlobDeletes', (ids) => (ids.includes(a.blobId) ? ids : [...ids, a.blobId]));
  scheduleSync(300);
}

/** Blob ids referenced by any attachment we know of (live or trashed). */
function knownBlobIds(): Set<string> {
  const ids = new Set<string>();
  for (const it of [...Object.values(get().items), ...Object.values(get().trash)]) if (it.type === 'attachment') ids.add(it.blobId);
  return ids;
}

async function processBlobDeletes() {
  const pending = (await idb.get<string[]>('meta', 'pendingBlobDeletes')) ?? [];
  if (!pending.length) return;
  // Wait until every deletion has been acknowledged by the server; a conflict may yet restore the attachment.
  for (const r of records.values()) if (r.dirty && r.deleted) return;
  const known = knownBlobIds();
  const done = new Set<string>();
  for (const id of pending) {
    if (known.has(id)) { done.add(id); continue; } // restored or re-linked: cancel the delete
    try {
      await api('DELETE', `/blobs/${id}`);
      done.add(id);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 0 || e.status === 401)) break;
    }
  }
  await updateMetaList('pendingBlobDeletes', (ids) => ids.filter((id) => !done.has(id)));
}

const TRASH_DAYS = 30;
const SWEEP_EVERY = 24 * 3600_000;
const SWEEP_MIN_AGE = 3600_000;

/**
 * Housekeeping that needs a complete view of the vault, so it runs only after a full sync:
 * purge trash older than 30 days, and delete server blobs no attachment references.
 */
async function maintenance(my: number) {
  const cutoff = Date.now() - TRASH_DAYS * 86400_000;
  for (const it of Object.values(get().trash)) {
    if (it.type !== 'folder' && it.trashed && it.trashed < cutoff) {
      if (it.type === 'attachment') await deleteAttachment(it); else deleteItems([it.id]);
    }
  }
  const last = (await idb.get<number>('meta', 'lastSweep')) ?? 0;
  if (Date.now() - last < SWEEP_EVERY || my !== epoch) return;
  const res = await api<{ blobs: { id: string; createdAt: number }[] }>('GET', '/blobs');
  if (my !== epoch) return;
  const known = knownBlobIds();
  for (const id of (await idb.get<string[]>('meta', 'pendingBlobs')) ?? []) known.add(id);
  // Skip very recent blobs: another device may have uploaded one whose metadata hasn't synced yet.
  const orphans = res.blobs.filter((b) => !known.has(b.id) && Date.now() - b.createdAt > SWEEP_MIN_AGE).map((b) => b.id);
  if (orphans.length) await updateMetaList('pendingBlobDeletes', (ids) => [...new Set([...ids, ...orphans])]);
  await idb.put('meta', Date.now(), 'lastSweep');
  if (orphans.length) await processBlobDeletes();
}

// ---------------------------------------------------------------- sync

export function scheduleSync(delay = 1500) {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => void sync(), delay);
}

export function sync(): Promise<void> {
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      syncAgain = false;
      await syncOnce();
    } while (syncAgain && vaultKey);
  })().finally(() => { syncing = null; });
  return syncing;
}

async function syncOnce() {
  if (!vaultKey || get().sync === 'reauth') return;
  if (!navigator.onLine) { set({ sync: 'offline' }); return; }
  const my = epoch;
  set({ sync: 'syncing' });
  try {
    await flush();
    if (my !== epoch) return;
    const uploaded = await uploadPendingBlobs();
    if (my !== epoch) return;
    await push(my, uploaded);
    if (my !== epoch) return;
    await prunePendingBlobs(uploaded);
    await pull(my);
    if (my !== epoch) return;
    await processBlobDeletes();
    if (my !== epoch) return;
    if (!get().synced) set({ synced: true });
    // Housekeeping must never surface as a sync failure; it retries on the next sync.
    await maintenance(my).catch((e) => console.warn('maintenance skipped', e));
    if (my !== epoch) return;
    set({ sync: 'idle', syncError: null, lastSync: Date.now(), pending: countDirty() });
  } catch (e) {
    if (my !== epoch) return;
    if (e instanceof ApiError && e.status === 401) set({ sync: 'reauth' });
    else if (e instanceof ApiError && e.status === 0) set({ sync: 'offline' });
    else { set({ sync: 'error', syncError: (e as Error).message }); console.error(e); }
  }
}

/** Uploads queued ciphertext. Returns the blob ids confirmed on the server this sync. */
async function uploadPendingBlobs(): Promise<Set<string>> {
  const pending = (await idb.get<string[]>('meta', 'pendingBlobs')) ?? [];
  const uploaded = new Set<string>();
  if (!pending.length) return uploaded;
  const done = new Set<string>();
  for (const id of pending) {
    const data = await idb.get<Bytes>('blobs', id);
    if (!data) { done.add(id); continue; }
    try {
      await putBlob(id, data); // 409 (already there) counts as success
      uploaded.add(id);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 0 || e.status === 401)) break;
      toast(`Attachment upload failed: ${(e as Error).message}`, 'error');
    }
  }
  await updatePendingBlobs((ids) => ids.filter((id) => !done.has(id)));
  return uploaded;
}

/**
 * After a push: an upload leaves the queue only once its attachment's metadata is acknowledged
 * (record clean). Until then it is re-sent each sync, so a blob swept by another device in the
 * meantime is restored before the metadata that references it is published.
 */
async function prunePendingBlobs(uploaded: Set<string>) {
  const acked = new Set<string>();
  for (const it of [...Object.values(get().items), ...Object.values(get().trash)]) {
    if (it.type !== 'attachment' || !uploaded.has(it.blobId)) continue;
    const r = records.get(it.id);
    if (r && !r.dirty && r.version > 0) acked.add(it.blobId);
  }
  await updatePendingBlobs((ids) => ids.filter((id) => !acked.has(id)));
}

async function push(my: number, uploaded: Set<string>) {
  // A never-published attachment may only publish once its ciphertext was confirmed on the
  // server in this sync. Published attachments (version > 0) were only ever published that
  // way, so later edits (rename, hide, trash) are safe. Held-back records stay dirty and retry.
  const blocked = (r: LocalRecord) => {
    const it = findItem(r.id);
    return it?.type === 'attachment' && !r.deleted && r.version === 0 && !uploaded.has(it.blobId);
  };
  const dirty = [...records.values()].filter((r) => r.dirty && !blocked(r));
  for (let i = 0; i < dirty.length; i += 25) {
    if (my !== epoch) return;
    const batch = dirty.slice(i, i + 25);
    const sent = new Map(batch.map((r) => [r.id, r.data]));
    const res = await api<{ applied: { id: string; version: number }[]; conflicts: ServerItem[] }>('POST', '/sync', {
      changes: batch.map((r) => ({ id: r.id, baseVersion: r.version, deleted: r.deleted, data: r.deleted ? '' : r.data })),
    });
    if (my !== epoch) return;
    const updates: LocalRecord[] = [];
    for (const a of res.applied) {
      const r = records.get(a.id);
      if (!r) continue;
      r.version = a.version;
      if (r.data === sent.get(a.id)) r.dirty = 0; // unchanged while in flight
      updates.push(r);
    }
    for (const s of res.conflicts) {
      await resolveConflict(s, updates, my);
      if (my !== epoch) return;
    }
    await idb.putMany('items', updates);
  }
}

interface ServerItem { id: string; version: number; deleted: boolean; data: string }

async function decodeServer(s: ServerItem): Promise<Item | null> {
  if (s.deleted || !vaultKey) return null;
  try { return { ...(await decryptItem<ItemData>(vaultKey, s.id, s.data)), id: s.id }; } catch { return null; }
}

/** Synchronous: callers decrypt first, re-check state, then apply with no await in between. */
function applyServer(s: ServerItem, item: Item | null, updates: LocalRecord[]) {
  const rec: LocalRecord = { id: s.id, version: s.version, data: s.data, deleted: s.deleted, dirty: 0 };
  records.set(s.id, rec);
  updates.push(rec);
  applyItems({ [s.id]: item });
}

async function resolveConflict(server: ServerItem, updates: LocalRecord[], my: number) {
  const theirs = await decodeServer(server);
  if (my !== epoch) return;
  // Read local state only after the await, so edits made meanwhile are included.
  const local = records.get(server.id);
  if (!local) return;
  const mine = findItem(server.id);
  if (server.deleted || local.deleted || !mine) {
    // Server deleted & we edited → keep ours (re-push on top of tombstone).
    // We deleted & server edited → keep theirs (never lose content).
    if (local.deleted && !server.deleted) applyServer(server, theirs, updates);
    else { local.version = server.version; updates.push(local); }
    return;
  }
  const { id: _id, ...mineData } = mine;
  if (theirs && JSON.stringify({ ...theirs, id: undefined, modified: 0 }) === JSON.stringify({ ...mineData, modified: 0 })) {
    local.version = server.version;
    local.dirty = 0;
    updates.push(local);
    return;
  }
  // Both edited: server wins the id; our version is kept as a conflict copy.
  applyServer(server, theirs, updates);
  if (mine.type === 'note') {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
    const path = uniquePath(joinPath(dirname(mine.path), `${noteTitle(mine.path)} (conflict ${stamp}).md`));
    void createItem({ ...mine, path, modified: Date.now() });
    toast(`Sync conflict in “${noteTitle(mine.path)}” — your version was saved as a copy`);
  }
}

async function pull(my: number) {
  let cursor = (await idb.get<number>('meta', 'cursor')) ?? 0;
  for (;;) {
    const res = await api<{ items: ServerItem[]; cursor: number; more: boolean }>('GET', `/sync?since=${cursor}`);
    if (my !== epoch) return;
    const candidates = res.items.filter((s) => { const l = records.get(s.id); return !(l && l.version >= s.version); });
    const decoded = await Promise.all(candidates.map(decodeServer));
    if (my !== epoch) return;
    // Apply synchronously after decryption. Dirty or unpersisted local edits are kept;
    // their stale base version makes the next push conflict and keep both versions.
    const updates: LocalRecord[] = [];
    const changed: Record<string, Item | null> = {};
    candidates.forEach((s, i) => {
      const local = records.get(s.id);
      if (local?.dirty || isPending(s.id) || (local && local.version >= s.version)) return;
      const rec: LocalRecord = { id: s.id, version: s.version, data: s.data, deleted: s.deleted, dirty: 0 };
      records.set(s.id, rec);
      updates.push(rec);
      changed[s.id] = decoded[i];
    });
    if (Object.keys(changed).length) applyItems(changed);
    await idb.putMany('items', updates);
    if (my !== epoch) return;
    cursor = res.cursor;
    await idb.put('meta', cursor, 'cursor');
    if (!res.more) break;
  }
}

export async function rememberLastNote(id: string | null) {
  if (id) await idb.put('meta', id, 'lastNote');
}

// Re-auth while unlocked (e.g. session expired or revoked).
export async function reauth(password: string) {
  const account = get().account!;
  set({ sync: 'idle' });
  try {
    await login(account.email, password);
  } catch (e) {
    set({ sync: 'reauth' });
    throw e;
  }
}
