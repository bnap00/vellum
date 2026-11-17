export interface Db {
  first<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | null>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<{ changes: number }>;
  /** Run statements in one atomic transaction; returns each statement's rows. */
  batch(stmts: { sql: string; params: unknown[] }[]): Promise<Record<string, unknown>[][]>;
}

export interface BlobStore {
  put(key: string, data: ArrayBuffer): Promise<void>;
  get(key: string): Promise<ArrayBuffer | null>;
  delete(key: string): Promise<void>;
}

export type RegistrationMode = 'open' | 'first' | 'closed';

export interface Config {
  /** open: anyone may sign up; first: only the first account; closed: nobody. */
  registration: RegistrationMode;
  cookieSecure: boolean;
  maxStorageBytes: number;
}

export interface Deps {
  db: Db;
  blobs: BlobStore;
  config: Config;
  getIp: (req: Request, raw: unknown) => string;
}

export function parseConfig(env: Record<string, string | undefined>): Config {
  const reg = (env.REGISTRATION ?? 'first').toLowerCase();
  return {
    registration: reg === 'open' || reg === 'closed' ? reg : 'first',
    cookieSecure: env.COOKIE_SECURE !== 'false',
    maxStorageBytes: Math.max(1, Number(env.MAX_STORAGE_MB ?? 1024)) * 1024 * 1024,
  };
}
