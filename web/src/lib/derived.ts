// Memoised views over the decrypted item map (recomputed only when items change).
import { get } from '../store';
import { buildIndex, parseLinks, parseTags, resolveLink, type Item, type LinkIndex, type Link } from './model';

function memo<T>(fn: (items: Record<string, Item>) => T): () => T {
  let last: Record<string, Item> | null = null;
  let value: T;
  return () => {
    const items = get().items;
    if (items !== last) { value = fn(items); last = items; }
    return value;
  };
}

export const linkIndex = memo<LinkIndex>((items) => buildIndex(Object.values(items)));

const linkCache = new Map<string, { content: string; links: Link[]; tags: string[] }>();
export function noteMeta(id: string, content: string) {
  const hit = linkCache.get(id);
  if (hit && hit.content === content) return hit;
  const v = { content, links: parseLinks(content), tags: parseTags(content) };
  linkCache.set(id, v);
  return v;
}

/** id → set of note ids it links to (resolved). */
export const linkGraph = memo((items) => {
  const idx = linkIndex();
  const out = new Map<string, Set<string>>();
  for (const it of Object.values(items)) {
    if (it.type !== 'note') continue;
    const targets = new Set<string>();
    for (const l of noteMeta(it.id, it.content).links) {
      const r = resolveLink(l.target, idx);
      if (r && r.id !== it.id) targets.add(r.id);
    }
    out.set(it.id, targets);
  }
  return out;
});

export const tagCounts = memo((items) => {
  const counts = new Map<string, number>();
  for (const it of Object.values(items)) {
    if (it.type !== 'note') continue;
    for (const t of noteMeta(it.id, it.content).tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return counts;
});
