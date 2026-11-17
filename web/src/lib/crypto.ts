// All encryption happens here, in the browser. The server only ever receives
// ciphertext, a KDF salt, and an auth hash that cannot be used to decrypt.
//
//   password ──PBKDF2-SHA256(600k)──► 512 bits
//                                     ├─ first 256  → wrapKey  (AES-GCM, never leaves device)
//                                     └─ last  256  → authHash (sent to server, re-hashed there)
//   vaultKey (random 256-bit) ──AES-GCM(wrapKey)──► wrappedKey (stored on server)
//   every item / attachment ──AES-GCM(vaultKey, random IV, AAD=id)──► ciphertext

const enc = new TextEncoder();
const dec = new TextDecoder();

export type Bytes = Uint8Array<ArrayBuffer>;

export function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
export function fromB64(s: string): Bytes {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64url = (b: Uint8Array) => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const randomBytes = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(n)));
export const newId = () => b64url(randomBytes(16));

export const DEFAULT_ITERATIONS = 600_000;

export async function deriveFromPassword(password: string, kdfSalt: string, iterations: number) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(kdfSalt), iterations }, base, 512),
  );
  const wrapKey = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const authHash = b64(bits.slice(32));
  bits.fill(0);
  return { wrapKey, authHash };
}

async function seal(key: CryptoKey, plain: Bytes, aad: string): Promise<{ iv: Bytes; ct: Bytes }> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, plain));
  return { iv, ct };
}
async function open(key: CryptoKey, iv: Bytes, ct: Bytes, aad: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, ct));
}

const VAULT_AAD = 'vellum:vault-key:v1';

export async function wrapVaultKey(raw: Bytes, wrapKey: CryptoKey): Promise<string> {
  const { iv, ct } = await seal(wrapKey, raw, VAULT_AAD);
  return `v1.${b64(iv)}.${b64(ct)}`;
}

/** Throws if the password (wrapKey) is wrong — AES-GCM authentication fails. */
export async function unwrapVaultKey(wrapped: string, wrapKey: CryptoKey): Promise<Bytes> {
  const [v, iv, ct] = wrapped.split('.');
  if (v !== 'v1') throw new Error('Unsupported key format');
  return open(wrapKey, fromB64(iv), fromB64(ct), VAULT_AAD);
}

/** Vault key is imported non-extractable: even script running in the page can't read its bytes. */
export const importVaultKey = (raw: Bytes) =>
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

const PAD = 256;
export async function encryptItem(key: CryptoKey, id: string, value: unknown): Promise<string> {
  const json = JSON.stringify(value);
  // Pad to hide exact note length (JSON.parse ignores trailing whitespace).
  const padded = json + ' '.repeat((PAD - (enc.encode(json).length % PAD)) % PAD);
  const { iv, ct } = await seal(key, enc.encode(padded) as Bytes, `vellum:item:${id}`);
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function decryptItem<T>(key: CryptoKey, id: string, data: string): Promise<T> {
  const [v, iv, ct] = data.split('.');
  if (v !== 'v1') throw new Error('Unsupported item format');
  return JSON.parse(dec.decode(await open(key, fromB64(iv), fromB64(ct), `vellum:item:${id}`))) as T;
}

export async function encryptBlob(key: CryptoKey, id: string, plain: Bytes): Promise<Bytes> {
  const { iv, ct } = await seal(key, plain, `vellum:blob:${id}`);
  const out = new Uint8Array(new ArrayBuffer(12 + ct.length));
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

export async function decryptBlob(key: CryptoKey, id: string, data: Bytes): Promise<Bytes> {
  return open(key, data.slice(0, 12), data.slice(12), `vellum:blob:${id}`);
}

/** Rough password strength (0-4) without shipping a big dictionary. */
export function passwordStrength(pw: string): { score: number; label: string } {
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/\d/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 32;
  const unique = new Set(pw).size;
  let bits = Math.log2(Math.max(pool, 1)) * Math.min(pw.length, unique * 2);
  if (/^(.)\1+$/.test(pw) || /password|123456|qwerty|letmein/i.test(pw)) bits = Math.min(bits, 20);
  const score = bits < 35 ? 0 : bits < 50 ? 1 : bits < 65 ? 2 : bits < 80 ? 3 : 4;
  return { score, label: ['Very weak', 'Weak', 'Fair', 'Strong', 'Excellent'][score] };
}
