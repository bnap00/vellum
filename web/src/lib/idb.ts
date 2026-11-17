// Tiny IndexedDB wrapper. Everything stored here is ciphertext, except the
// optional non-extractable CryptoKey used for "stay unlocked on this device".
type Store = 'meta' | 'items' | 'blobs';
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open('vellum', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('meta');
        d.createObjectStore('items', { keyPath: 'id' });
        d.createObjectStore('blobs');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: Store, mode: IDBTransactionMode) {
  return (await db()).transaction(name, mode).objectStore(name);
}

export const idb = {
  get: async <T>(s: Store, key: string) => wrap<T | undefined>((await store(s, 'readonly')).get(key)),
  getAll: async <T>(s: Store) => wrap<T[]>((await store(s, 'readonly')).getAll()),
  put: async (s: Store, value: unknown, key?: string) => { await wrap((await store(s, 'readwrite')).put(value, key)); },
  del: async (s: Store, key: string) => { await wrap((await store(s, 'readwrite')).delete(key)); },
  clear: async (s: Store) => { await wrap((await store(s, 'readwrite')).clear()); },
  putMany: async (s: Store, values: unknown[]) => {
    if (!values.length) return;
    const tx = (await db()).transaction(s, 'readwrite');
    const os = tx.objectStore(s);
    for (const v of values) os.put(v);
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
  },
};
