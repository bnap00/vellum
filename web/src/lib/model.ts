export interface NoteData { type: 'note'; path: string; content: string; created: number; modified: number; pinned?: boolean; trashed?: number }
export interface FolderData { type: 'folder'; path: string; created: number }
export interface AttachmentData { type: 'attachment'; path: string; mime: string; size: number; blobId: string; created: number; trashed?: number; keep?: boolean }
export type ItemData = NoteData | FolderData | AttachmentData;
export type Item = ItemData & { id: string };
export type Note = NoteData & { id: string };
export type Folder = FolderData & { id: string };
export type Attachment = AttachmentData & { id: string };

export const isNote = (i: Item | undefined): i is Note => i?.type === 'note';

export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const noteTitle = (p: string) => basename(p).replace(/\.md$/i, '');

/** Strip characters that are illegal in file names on common platforms (keeps export portable). */
export const sanitizeName = (s: string) =>
  s.replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);

export interface Link { target: string; heading?: string; alias?: string; embed: boolean }

/** Remove fenced and inline code so links/tags inside code aren't picked up. */
export function stripCode(src: string): string {
  return src.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1\s*$|$(?![\s\S]))/gm, '').replace(/`[^`\n]*`/g, '');
}

const WIKI_RE = /(!?)\[\[([^\]\n]+?)\]\]/g;
export function parseLinks(src: string): Link[] {
  const out: Link[] = [];
  for (const m of stripCode(src).matchAll(WIKI_RE)) out.push(parseWikiTarget(m[2], m[1] === '!'));
  return out;
}

export function parseWikiTarget(inner: string, embed = false): Link {
  const [left, alias] = inner.split('|');
  const [target, heading] = left.split('#');
  return { target: target.trim(), heading: heading?.trim() || undefined, alias: alias?.trim() || undefined, embed };
}

const TAG_RE = /(?:^|[\s(])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;
export function parseTags(src: string): string[] {
  const tags = new Set<string>();
  const fm = /^---\n([\s\S]*?)\n---/.exec(src);
  if (fm) {
    const line = /^tags:\s*\[?([^\]\n]*)\]?/m.exec(fm[1]);
    line?.[1].split(/[,\s]+/).map((t) => t.replace(/^#/, '').trim()).filter(Boolean).forEach((t) => tags.add(t.toLowerCase()));
  }
  for (const m of stripCode(src).matchAll(TAG_RE)) tags.add(m[1].toLowerCase());
  return [...tags];
}

export interface Heading { level: number; text: string; line: number }
export function parseHeadings(src: string): Heading[] {
  const out: Heading[] = [];
  let inCode = false;
  src.split('\n').forEach((l, i) => {
    if (/^(```|~~~)/.test(l)) inCode = !inCode;
    if (inCode) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) out.push({ level: m[1].length, text: m[2], line: i });
  });
  return out;
}

export function wordCount(src: string): number {
  const m = src.replace(/^---\n[\s\S]*?\n---/, '').match(/[\p{L}\p{N}'’-]+/gu);
  return m ? m.length : 0;
}

/** Index for resolving [[links]] Obsidian-style: by full path, else by file name. */
export interface LinkIndex { byPath: Map<string, Item>; byName: Map<string, Item[]> }
export function buildIndex(items: Item[]): LinkIndex {
  const byPath = new Map<string, Item>();
  const byName = new Map<string, Item[]>();
  for (const it of items) {
    if (it.type === 'folder') continue;
    const p = it.path.toLowerCase();
    byPath.set(p, it);
    const name = it.type === 'note' ? noteTitle(p) : basename(p);
    const arr = byName.get(name);
    if (arr) arr.push(it); else byName.set(name, [it]);
    if (it.type === 'attachment') byName.set(basename(p), byName.get(basename(p)) ?? [it]);
  }
  for (const arr of byName.values()) arr.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  return { byPath, byName };
}

export function resolveLink(target: string, idx: LinkIndex): Item | undefined {
  const t = target.trim().toLowerCase();
  if (!t) return undefined;
  return idx.byPath.get(t) ?? idx.byPath.get(t + '.md') ?? idx.byName.get(t)?.[0] ?? idx.byName.get(basename(t))?.[0];
}

export function slugify(s: string) {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export function formatDate(t: number) {
  return new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function todayStamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
