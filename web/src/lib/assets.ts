// Unused ("orphan") attachment detection and asset actions.
import { get, set, toast } from '../store';
import { idb } from './idb';
import { linkIndex, noteMeta } from './derived';
import { basename, resolveLink, stripCode, type Attachment, type Item } from './model';
import { saveItem } from './vault';
import { insertText } from './editor-ext';
import { editorRef } from './editor-ref';
import { setActiveContent } from './actions';

/** Attachments added this recently aren't flagged, so a paste in progress isn't an orphan. */
const GRACE_MS = 5 * 60_000;

let refCache: { items: Record<string, Item>; ids: Set<string> } | null = null;

/** Ids of live attachments referenced from any live note: ![[x]], [[x]], [[x|alias]], ![](path), [](path). */
export function referencedIds(): Set<string> {
  const items = get().items;
  if (refCache?.items === items) return refCache.ids;
  const idx = linkIndex();
  const ids = new Set<string>();
  for (const n of Object.values(items)) {
    if (n.type !== 'note') continue;
    for (const l of noteMeta(n.id, n.content).links) {
      const hit = resolveLink(l.target, idx);
      if (hit?.type === 'attachment') ids.add(hit.id);
    }
    for (const m of stripCode(n.content).matchAll(/!?\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
      let target = m[1];
      if (/^[a-z]+:/i.test(target)) continue;
      try { target = decodeURIComponent(target); } catch { /* keep raw */ }
      const hit = resolveLink(target.replace(/^\.?\//, ''), idx);
      if (hit?.type === 'attachment') ids.add(hit.id);
    }
  }
  refCache = { items, ids };
  return ids;
}

export function unusedAttachments(): Attachment[] {
  const used = referencedIds();
  const now = Date.now();
  return Object.values(get().items)
    .filter((i): i is Attachment => i.type === 'attachment' && !i.keep && !used.has(i.id) && now - i.created > GRACE_MS)
    .sort((a, b) => b.created - a.created);
}

export function hiddenAttachments(): Attachment[] {
  return Object.values(get().items)
    .filter((i): i is Attachment => i.type === 'attachment' && !!i.keep)
    .sort((a, b) => a.path.localeCompare(b.path));
}

export const isUsed = (a: Attachment) => referencedIds().has(a.id);

/** The markdown that embeds/links this attachment; uses the full path if the name is ambiguous. */
export function embedFor(a: Attachment): string {
  const name = basename(a.path);
  const clash = Object.values(get().items).some((i) => i.id !== a.id && i.type !== 'folder' && basename(i.path).toLowerCase() === name.toLowerCase());
  const target = clash ? a.path : name;
  return a.mime.startsWith('image/') ? `![[${target}]]` : `[[${target}]]`;
}

export function insertIntoNote(a: Attachment): boolean {
  const s = get();
  const note = s.activeId ? s.items[s.activeId] : undefined;
  if (!note || note.type !== 'note') { toast('Open a note first', 'error'); return false; }
  const text = embedFor(a);
  if (editorRef.view && editorRef.noteId === note.id) {
    insertText(editorRef.view, text);
  } else {
    setActiveContent(note, note.content.replace(/\n*$/, '') + (note.content.trim() ? '\n\n' : '') + text + '\n');
  }
  toast(`Inserted into “${basename(note.path).replace(/\.md$/i, '')}”`);
  return true;
}

export async function copyEmbed(a: Attachment) {
  const text = embedFor(a);
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied ${text}`);
  } catch {
    toast('Clipboard unavailable', 'error');
  }
}

export function setKeep(a: Attachment, keep: boolean) {
  const { keep: _k, ...rest } = a;
  saveItem((keep ? { ...rest, keep: true } : rest) as Attachment, true);
}

/** After the first full sync of a session: notify about orphans this device hasn't announced yet. */
export async function checkNewOrphans() {
  const seen = new Set((await idb.get<string[]>('meta', 'seenOrphans')) ?? []);
  const fresh = unusedAttachments().filter((a) => !seen.has(a.id));
  set({ orphanNotice: fresh.length });
}

export async function markOrphansSeen() {
  const ids = unusedAttachments().map((a) => a.id);
  const prev = (await idb.get<string[]>('meta', 'seenOrphans')) ?? [];
  const live = new Set(Object.keys(get().items));
  await idb.put('meta', [...new Set([...prev.filter((id) => live.has(id)), ...ids])], 'seenOrphans');
  set({ orphanNotice: 0 });
}
