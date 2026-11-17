import { strToU8, zipSync, unzipSync, strFromU8 } from 'fflate';
import { get, isMobile, set, toast } from '../store';
import {
  basename, buildIndex, dirname, joinPath, noteTitle, resolveLink, sanitizeName, todayStamp,
  type Attachment, type Item, type Note,
} from './model';
import { addAttachment, attachmentBytes, createItem, deleteAttachment, deleteItems, rememberLastNote, saveItem, uniquePath } from './vault';

export function openNote(id: string, opts: { line?: number } = {}) {
  const s = get();
  const history = s.activeId && s.activeId !== id ? [...s.history.filter((h) => h !== id), s.activeId].slice(-50) : s.history;
  set({ activeId: id, view: 'note', history, palette: null, mobilePane: 'note' });
  if (opts.line !== undefined) set({ focusLine: { id, line: opts.line, n: Date.now() } });
  if (isMobile()) {
    if (!location.hash.startsWith("#note=")) history_push(id); else history_replace(id);
  } else history_replace(id);
  void rememberLastNote(id);
}

const history_push = (id: string) => window.history.pushState({ note: id }, '', `#note=${id}`);
const history_replace = (id: string) => window.history.replaceState({ note: id }, '', `#note=${id}`);

export function goBack() {
  const h = get().history;
  const prev = [...h].reverse().find((id) => get().items[id]);
  if (prev) {
    set({ history: h.slice(0, h.lastIndexOf(prev)) });
    set({ activeId: prev });
    history_replace(prev);
  }
}

export function activeFolder(): string {
  const s = get();
  const a = s.activeId ? s.items[s.activeId] : undefined;
  return a ? dirname(a.path) : '';
}

export async function newNote(folder = activeFolder(), title = 'Untitled', content = ''): Promise<Note> {
  const path = uniquePath(joinPath(folder, `${sanitizeName(title) || 'Untitled'}.md`));
  const n = (await createItem({ type: 'note', path, content, created: Date.now(), modified: Date.now() })) as Note;
  if (folder) set((s) => ({ expanded: { ...s.expanded, [folder]: true } }));
  openNote(n.id);
  set({ mode: get().mode === 'preview' ? 'edit' : get().mode });
  return n;
}

export async function newFolder(parent: string, name: string) {
  const clean = sanitizeName(name);
  if (!clean) return;
  const path = uniquePath(joinPath(parent, clean));
  await createItem({ type: 'folder', path, created: Date.now() });
  set((s) => ({ expanded: { ...s.expanded, [path]: true, ...(parent ? { [parent]: true } : {}) } }));
}

export async function openDaily() {
  const folder = get().settings.dailyFolder.trim();
  const stamp = todayStamp();
  const path = joinPath(folder, `${stamp}.md`);
  const existing = Object.values(get().items).find((i) => i.type === 'note' && i.path.toLowerCase() === path.toLowerCase());
  if (existing) return openNote(existing.id);
  const heading = new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  await newNote(folder, stamp, `# ${heading}\n\n`);
}

/** Open the note a [[link]] points to, creating it if it doesn't exist (like Obsidian). */
export async function followLink(target: string, heading?: string) {
  const items = Object.values(get().items);
  const hit = resolveLink(target, buildIndex(items));
  if (hit?.type === 'note') {
    let line: number | undefined;
    if (heading) {
      const idx = hit.content.split('\n').findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s*/, '').trim().toLowerCase() === heading.toLowerCase());
      if (idx >= 0) line = idx;
    }
    return openNote(hit.id, { line });
  }
  if (hit?.type === 'attachment') return downloadAttachment(hit);
  const dir = target.includes('/') ? dirname(target) : '';
  await newNote(dir, basename(target), '');
}

function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Rewrite [[links]] pointing at `oldPath` after a rename/move. */
function rewriteLinks(oldPath: string, newPath: string, movedIds: Set<string>) {
  const oldTitle = noteTitle(oldPath);
  const newTitle = noteTitle(newPath);
  const oldFull = oldPath.replace(/\.md$/i, '');
  const newFull = newPath.replace(/\.md$/i, '');
  if (oldFull === newFull) return 0;
  void movedIds;
  const before = buildIndex(Object.values(get().items));
  const re = new RegExp(`(!?\\[\\[)(${escapeRe(oldFull)}|${escapeRe(oldTitle)})((?:#[^\\]|]*)?(?:\\|[^\\]]*)?\\]\\])`, 'gi');
  let count = 0;
  for (const n of Object.values(get().items)) {
    if (n.type !== 'note') continue;
    let changed = false;
    const content = n.content.replace(re, (m, open: string, target: string, rest: string) => {
      // Only rewrite links that actually resolved to the renamed note.
      const resolved = resolveLink(target, before);
      if (resolved && resolved.path !== newPath && resolved.path !== oldPath) return m;
      changed = true;
      count++;
      return open + (target.includes('/') ? newFull : newTitle) + rest;
    });
    if (changed) saveItem({ ...n, content, modified: Date.now() });
  }
  return count;
}

export function renameItem(item: Item, newName: string): boolean {
  const clean = sanitizeName(newName.replace(/\.md$/i, ''));
  if (!clean) return false;
  const dir = dirname(item.path);
  if (item.type === 'folder') return moveFolder(item.path, joinPath(dir, clean));
  const ext = item.type === 'note' ? '.md' : '';
  const target = joinPath(dir, item.type === 'note' ? clean + ext : clean);
  if (target === item.path) return false;
  const path = uniquePath(target, item.id);
  const oldPath = item.path;
  // Update the item first so the index used for rewriting sees the new name.
  const updated = { ...item, path, ...(item.type === 'note' ? { modified: Date.now() } : {}) } as Item;
  saveItem(updated, true);
  const n = rewriteLinks(oldPath, path, new Set([item.id]));
  if (n) toast(`Updated ${n} link${n === 1 ? '' : 's'}`);
  return true;
}

export function moveItem(item: Item, folder: string) {
  if (item.type === 'folder') {
    if (folder === item.path || folder.startsWith(item.path + '/')) return;
    moveFolder(item.path, joinPath(folder, basename(item.path)));
    return;
  }
  if (dirname(item.path) === folder) return;
  const path = uniquePath(joinPath(folder, basename(item.path)), item.id);
  const oldPath = item.path;
  saveItem({ ...item, path } as Item, true);
  if (item.type === 'note') rewriteLinks(oldPath, path, new Set([item.id]));
  if (folder) set((s) => ({ expanded: { ...s.expanded, [folder]: true } }));
}

function moveFolder(from: string, to: string): boolean {
  if (from === to) return false;
  const all = Object.values(get().items);
  if (all.some((i) => i.path.toLowerCase() === to.toLowerCase() && i.type === 'folder')) {
    toast('A folder with that name already exists', 'error');
    return false;
  }
  const affected = all.filter((i) => i.path === from || i.path.startsWith(from + '/'));
  if (!affected.some((i) => i.type === 'folder' && i.path === from)) {
    void createItem({ type: 'folder', path: to, created: Date.now() });
  }
  for (const i of affected) saveItem({ ...i, path: to + i.path.slice(from.length) } as Item, true);
  set((s) => ({ expanded: { ...s.expanded, [to]: true } }));
  return true;
}

/** Items affected by acting on `item` (a folder covers everything inside it). */
function affected(item: Item): Item[] {
  if (item.type !== 'folder') return [item];
  return Object.values(get().items).filter((i) => i.path === item.path || i.path.startsWith(item.path + '/'));
}

/** Move to trash (recoverable for 30 days). Folders are structure only, so they're removed. */
export function trashItems(item: Item) {
  const now = Date.now();
  const targets = affected(item);
  const wasOpen = targets.some((t) => t.id === get().activeId);
  for (const t of targets) if (t.type !== 'folder') saveItem({ ...t, trashed: now } as Item, true);
  deleteItems(targets.filter((t) => t.type === 'folder').map((t) => t.id));
  if (wasOpen && isMobile()) set({ mobilePane: 'list' });
  const n = targets.filter((t) => t.type !== 'folder').length;
  toast(n === 1 ? 'Moved to trash' : `Moved ${n} items to trash`);
}

export function restoreItem(item: Item) {
  if (item.type === 'folder') return;
  const { trashed: _t, ...rest } = item;
  saveItem({ ...rest, path: uniquePath(rest.path, item.id) } as Item, true);
  if (dirname(rest.path)) set((s) => ({ expanded: { ...s.expanded, [dirname(rest.path)]: true } }));
}

/** Irreversible: removes the item everywhere, including the encrypted file on the server. */
export async function deletePermanently(item: Item) {
  const targets = affected(item);
  const wasOpen = targets.some((t) => t.id === get().activeId);
  for (const t of targets) if (t.type === 'attachment') await deleteAttachment(t as Attachment);
  deleteItems(targets.filter((t) => t.type !== 'attachment').map((t) => t.id));
  if (wasOpen && isMobile()) set({ mobilePane: 'list' });
}

export async function emptyTrash() {
  for (const t of Object.values(get().trash)) await deletePermanently(t);
}

export async function downloadAttachment(a: Attachment) {
  const bytes = await attachmentBytes(a);
  if (!bytes) return toast('Attachment unavailable offline', 'error');
  saveFile(new Blob([bytes], { type: a.mime }), basename(a.path));
}

function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Decrypted export as a plain Markdown vault — readable by Obsidian or any editor. */
export async function exportZip() {
  const files: Record<string, Uint8Array> = {};
  for (const i of Object.values(get().items)) {
    if (i.type === 'note') files[i.path] = strToU8(i.content);
    else if (i.type === 'attachment') {
      const b = await attachmentBytes(i);
      if (b) files[i.path] = b;
    } else files[i.path + '/'] = new Uint8Array();
  }
  const zip = zipSync(files, { level: 6 });
  saveFile(new Blob([zip], { type: 'application/zip' }), `vellum-export-${todayStamp()}.zip`);
}

/** Import .md files, a folder (Obsidian vault) or a .zip. */
export async function importFiles(list: FileList | File[]) {
  const existing = new Set(Object.values(get().items).map((i) => i.path.toLowerCase()));
  let n = 0;
  const addMd = async (path: string, content: string) => {
    path = path.split('/').map((p, idx, arr) => (idx === arr.length - 1 ? p : sanitizeName(p))).filter(Boolean).join('/');
    if (existing.has(path.toLowerCase())) path = uniquePath(path);
    existing.add(path.toLowerCase());
    await createItem({ type: 'note', path, content, created: Date.now(), modified: Date.now() });
    n++;
  };
  for (const f of Array.from(list)) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (rel.split('/').some((seg) => seg.startsWith('.'))) continue; // skip .obsidian etc
    if (/\.zip$/i.test(f.name)) {
      const entries = unzipSync(new Uint8Array(await f.arrayBuffer()));
      for (const [p, data] of Object.entries(entries)) {
        if (p.endsWith('/') || p.split('/').some((s) => s.startsWith('.') || s === '__MACOSX')) continue;
        if (/\.(md|markdown|txt)$/i.test(p)) await addMd(p.replace(/\.(markdown|txt)$/i, '.md'), strFromU8(data));
        else if (data.length) {
          await addAttachment(new File([data as Uint8Array<ArrayBuffer>], basename(p), { type: guessMime(p) }), dirname(p) || 'Attachments');
          n++;
        }
      }
    } else if (/\.(md|markdown|txt)$/i.test(f.name)) {
      await addMd(rel.replace(/\.(markdown|txt)$/i, '.md'), await f.text());
    } else if (f.size) {
      await addAttachment(f, dirname(rel) || 'Attachments');
      n++;
    }
  }
  toast(`Imported ${n} file${n === 1 ? '' : 's'}`);
}

function guessMime(p: string) {
  const ext = p.split('.').pop()?.toLowerCase() ?? '';
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' } as Record<string, string>)[ext]
    ?? 'application/octet-stream';
}

export function setActiveContent(note: Note, content: string) {
  if (note.content === content) return;
  saveItem({ ...note, content, modified: Date.now() });
}

export function togglePin(note: Note) {
  saveItem({ ...note, pinned: !note.pinned }, true);
}
