export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: { 'x-vellum': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'You appear to be offline');
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function putBlob(id: string, data: Uint8Array<ArrayBuffer>): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/blobs/${id}`, {
      method: 'PUT', credentials: 'same-origin', headers: { 'x-vellum': '1', 'content-type': 'application/octet-stream' }, body: data,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }
  if (!res.ok && res.status !== 409) {
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, d.error ?? 'Upload failed');
  }
}

export async function getBlob(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const res = await fetch(`/api/blobs/${id}`, { credentials: 'same-origin' });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}
