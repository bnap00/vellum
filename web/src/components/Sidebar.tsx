import { useMemo, useState, type DragEvent } from 'react';
import {
  ChevronRight, FilePlus, FolderPlus, FileText, Folder, FolderOpen, Image, Paperclip, MoreHorizontal, Pencil, Trash2,
  Pin, PinOff, ChevronsDownUp, Search, Hash, Files, X, Star, ArrowDownAZ, Clock, CornerDownLeft, Copy,
} from 'lucide-react';
import { copyEmbed, insertIntoNote } from '../lib/assets';
import { set, useStore } from '../store';
import { basename, dirname, noteTitle, type Item, type Note } from '../lib/model';
import { noteMeta, tagCounts } from '../lib/derived';
import { deletePermanently, downloadAttachment, moveItem, newFolder, newNote, openNote, renameItem, togglePin, trashItems } from '../lib/actions';
import { confirmDialog, openMenu, promptText, type MenuItem } from './overlays';

interface TreeNode { name: string; path: string; folder?: Item; children: Map<string, TreeNode>; files: Item[] }

function buildTree(items: Item[]): TreeNode {
  const root: TreeNode = { name: '', path: '', children: new Map(), files: [] };
  const ensure = (path: string): TreeNode => {
    if (!path) return root;
    const parent = ensure(dirname(path));
    const name = basename(path);
    let n = parent.children.get(name.toLowerCase());
    if (!n) { n = { name, path, children: new Map(), files: [] }; parent.children.set(name.toLowerCase(), n); }
    return n;
  };
  for (const it of items) {
    if (it.type === 'folder') ensure(it.path).folder = it;
    else ensure(dirname(it.path)).files.push(it);
  }
  return root;
}

type SortMode = 'name' | 'modified';

function itemMenu(it: Item): MenuItem[] {
  const out: MenuItem[] = [];
  if (it.type === 'folder') {
    out.push({ label: 'New note here', icon: <FilePlus size={15} />, onClick: () => void newNote(it.path) });
    out.push({ label: 'New folder here', icon: <FolderPlus size={15} />, onClick: async () => { const n = await promptText('New folder', '', { placeholder: 'Folder name', confirmLabel: 'Create' }); if (n) void newFolder(it.path, n); } });
  }
  if (it.type === 'note') out.push({ label: it.pinned ? 'Unpin' : 'Pin to top', icon: it.pinned ? <PinOff size={15} /> : <Pin size={15} />, onClick: () => togglePin(it) });
  if (it.type === 'attachment') {
    out.push({ label: 'Insert into note', icon: <CornerDownLeft size={15} />, onClick: () => insertIntoNote(it) });
    out.push({ label: 'Copy embed code', icon: <Copy size={15} />, onClick: () => void copyEmbed(it) });
    out.push({ label: 'Download', icon: <Paperclip size={15} />, onClick: () => void downloadAttachment(it) });
  }
  out.push({
    label: 'Rename', icon: <Pencil size={15} />,
    onClick: async () => {
      const cur = it.type === 'note' ? noteTitle(it.path) : basename(it.path);
      const n = await promptText(`Rename ${it.type}`, cur, { confirmLabel: 'Rename' });
      if (n && n !== cur) renameItem(it, n);
    },
  });
  out.push({
    label: 'Move to…', icon: <Folder size={15} />,
    onClick: async () => {
      const n = await promptText('Move to folder', dirname(it.path), { placeholder: 'Folder path, e.g. Projects/2026 (empty for root)', confirmLabel: 'Move' });
      if (n !== null) moveItem(it, n.split('/').map((s) => s.trim()).filter(Boolean).join('/'));
    },
  });
  const name = it.type === 'note' ? noteTitle(it.path) : basename(it.path);
  out.push({ label: 'Move to trash', icon: <Trash2 size={15} />, divider: true, onClick: () => trashItems(it) });
  out.push({
    label: 'Delete permanently', icon: <Trash2 size={15} />, danger: true,
    onClick: async () => {
      const ok = await confirmDialog(`Permanently delete “${name}”?`,
        it.type === 'folder' ? 'The folder and everything inside it will be removed from every device and the server. This cannot be undone.' : 'It will be removed from every device and the server. This cannot be undone.',
        { danger: true, confirmLabel: 'Delete permanently' });
      if (ok) await deletePermanently(it);
    },
  });
  return out;
}

function TreeFolder({ node, depth, sort }: { node: TreeNode; depth: number; sort: SortMode }) {
  const expanded = useStore((s) => s.expanded[node.path]);
  const [over, setOver] = useState(false);
  const folderItem: Item = node.folder ?? { id: `virtual:${node.path}`, type: 'folder', path: node.path, created: 0 };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    const id = e.dataTransfer.getData('text/vellum-id');
    const it = useStore.getState().items[id];
    if (it) moveItem(it, node.path);
  };
  return (
    <div className={over ? 'drop-over' : ''} onDragOver={(e) => { if (e.dataTransfer.types.includes('text/vellum-id')) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={() => setOver(false)} onDrop={drop}>
      <div
        className="tree-row folder"
        style={{ paddingLeft: 8 + depth * 14 }}
        role="treeitem"
        aria-expanded={!!expanded}
        tabIndex={0}
        draggable={!!node.folder}
        onDragStart={(e) => node.folder && e.dataTransfer.setData('text/vellum-id', node.folder.id)}
        onClick={() => set((s) => ({ expanded: { ...s.expanded, [node.path]: !expanded } }))}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set((s) => ({ expanded: { ...s.expanded, [node.path]: !expanded } })); } }}
        onContextMenu={(e) => { e.preventDefault(); openMenu(e, itemMenu(folderItem)); }}
      >
        <ChevronRight size={14} className={`chev ${expanded ? 'open' : ''}`} />
        {expanded ? <FolderOpen size={15} className="ic" /> : <Folder size={15} className="ic" />}
        <span className="name">{node.name}</span>
        <button className="row-more" aria-label="Folder actions" onClick={(e) => { e.stopPropagation(); openMenu(e.currentTarget.getBoundingClientRect(), itemMenu(folderItem)); }}>
          <MoreHorizontal size={14} />
        </button>
      </div>
      {expanded && <TreeChildren node={node} depth={depth + 1} sort={sort} />}
    </div>
  );
}

function TreeFile({ it, depth }: { it: Item; depth: number }) {
  const active = useStore((s) => s.activeId === it.id);
  const isImg = it.type === 'attachment' && it.mime.startsWith('image/');
  const label = it.type === 'note' ? noteTitle(it.path) : basename(it.path);
  const open = () => (it.type === 'note' ? openNote(it.id) : it.type === 'attachment' ? void downloadAttachment(it) : null);
  return (
    <div
      className={`tree-row file ${active ? 'active' : ''} ${it.type}`}
      style={{ paddingLeft: 8 + depth * 14 + 18 }}
      role="treeitem"
      tabIndex={0}
      aria-current={active || undefined}
      draggable
      onDragStart={(e) => { e.dataTransfer.setData('text/vellum-id', it.id); e.dataTransfer.setData('text/plain', `[[${label}]]`); }}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter') open(); if (e.key === 'F2') itemMenu(it).find((m) => m.label === 'Rename')?.onClick(); }}
      onContextMenu={(e) => { e.preventDefault(); openMenu(e, itemMenu(it)); }}
    >
      {it.type === 'note' ? (it.pinned ? <Star size={14} className="ic pin" /> : <FileText size={14} className="ic" />) : isImg ? <Image size={14} className="ic" /> : <Paperclip size={14} className="ic" />}
      <span className="name">{label}</span>
      <button className="row-more" aria-label="Note actions" onClick={(e) => { e.stopPropagation(); openMenu(e.currentTarget.getBoundingClientRect(), itemMenu(it)); }}>
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}

function TreeChildren({ node, depth, sort }: { node: TreeNode; depth: number; sort: SortMode }) {
  const folders = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const files = [...node.files].sort((a, b) => {
    const pa = a.type === 'note' && a.pinned ? 0 : 1;
    const pb = b.type === 'note' && b.pinned ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (a.type !== b.type) return a.type === 'note' ? -1 : 1;
    if (sort === 'modified' && a.type === 'note' && b.type === 'note') return b.modified - a.modified;
    return basename(a.path).localeCompare(basename(b.path), undefined, { numeric: true });
  });
  return (
    <div role="group">
      {folders.map((f) => <TreeFolder key={f.path} node={f} depth={depth} sort={sort} />)}
      {files.map((f) => <TreeFile key={f.id} it={f} depth={depth} />)}
    </div>
  );
}

function FileTree() {
  const items = useStore((s) => s.items);
  const [sort, setSort] = useState<SortMode>('name');
  const tree = useMemo(() => buildTree(Object.values(items)), [items]);
  const empty = Object.keys(items).length === 0;
  return (
    <>
      <div className="side-actions">
        <button className="icon-btn" title="New note (Ctrl+Alt+N)" aria-label="New note" onClick={() => void newNote()}><FilePlus size={17} /></button>
        <button className="icon-btn" title="New folder" aria-label="New folder"
          onClick={async () => { const n = await promptText('New folder', '', { placeholder: 'Folder name', confirmLabel: 'Create' }); if (n) void newFolder('', n); }}>
          <FolderPlus size={17} />
        </button>
        <button className="icon-btn" title={sort === 'name' ? 'Sorted by name' : 'Sorted by last modified'} aria-label="Change sort order" onClick={() => setSort(sort === 'name' ? 'modified' : 'name')}>
          {sort === 'name' ? <ArrowDownAZ size={17} /> : <Clock size={17} />}
        </button>
        <button className="icon-btn" title="Collapse all" aria-label="Collapse all folders" onClick={() => set({ expanded: {} })}><ChevronsDownUp size={17} /></button>
      </div>
      <div
        className="tree"
        role="tree"
        onDragOver={(e) => { if (e.dataTransfer.types.includes('text/vellum-id')) e.preventDefault(); }}
        onDrop={(e) => { const it = useStore.getState().items[e.dataTransfer.getData('text/vellum-id')]; if (it) moveItem(it, ''); }}
      >
        {empty ? (
          <div className="side-empty">
            <p>No notes yet.</p>
            <button className="btn btn-primary" onClick={() => void newNote()}>Create a note</button>
          </div>
        ) : <TreeChildren node={tree} depth={0} sort={sort} />}
      </div>
    </>
  );
}

export interface SearchHit { note: Note; score: number; snippet: { before: string; match: string; after: string } | null; line: number }

export function searchNotes(query: string, notes: Note[]): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const tags: string[] = [];
  const paths: string[] = [];
  const terms: string[] = [];
  for (const tok of q.match(/"[^"]+"|\S+/g) ?? []) {
    const t = tok.replace(/^"|"$/g, '');
    if (/^tag:/i.test(t)) tags.push(t.slice(4).replace(/^#/, '').toLowerCase());
    else if (t.startsWith('#') && t.length > 1) tags.push(t.slice(1).toLowerCase());
    else if (/^path:/i.test(t)) paths.push(t.slice(5).toLowerCase());
    else terms.push(t.toLowerCase());
  }
  const out: SearchHit[] = [];
  for (const n of notes) {
    const title = noteTitle(n.path).toLowerCase();
    const body = n.content.toLowerCase();
    if (paths.some((p) => !n.path.toLowerCase().includes(p))) continue;
    if (tags.length) {
      const nt = noteMeta(n.id, n.content).tags;
      if (!tags.every((t) => nt.some((x) => x === t || x.startsWith(t + '/')))) continue;
    }
    let score = 0;
    let ok = true;
    for (const t of terms) {
      const inTitle = title.includes(t);
      const inBody = body.includes(t);
      if (!inTitle && !inBody) { ok = false; break; }
      score += (inTitle ? 10 : 0) + (title.startsWith(t) ? 5 : 0) + (inBody ? Math.min(5, body.split(t).length - 1) : 0);
    }
    if (!ok) continue;
    let snippet = null;
    let line = 0;
    const first = terms.find((t) => body.includes(t));
    if (first) {
      const i = body.indexOf(first);
      line = n.content.slice(0, i).split('\n').length - 1;
      const s = Math.max(0, i - 50);
      snippet = { before: (s > 0 ? '…' : '') + n.content.slice(s, i), match: n.content.slice(i, i + first.length), after: n.content.slice(i + first.length, i + first.length + 90) };
    }
    out.push({ note: n, score: score + n.modified / 1e14, snippet, line });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 200);
}

function SearchPanel() {
  const query = useStore((s) => s.searchQuery);
  const items = useStore((s) => s.items);
  const hits = useMemo(() => searchNotes(query, Object.values(items).filter((i): i is Note => i.type === 'note')), [query, items]);
  return (
    <div className="search-panel">
      <div className="search-box">
        <Search size={15} />
        <input autoFocus className="search-input" placeholder="Search notes…  try tag:ideas or path:Projects" value={query}
          onChange={(e) => set({ searchQuery: e.target.value })} aria-label="Search notes" />
        {query && <button className="icon-btn" aria-label="Clear search" onClick={() => set({ searchQuery: '' })}><X size={14} /></button>}
      </div>
      <div className="search-meta">{query ? `${hits.length} result${hits.length === 1 ? '' : 's'}` : 'Search runs entirely on this device. Your queries never leave it.'}</div>
      <div className="search-results">
        {hits.map((h) => (
          <button key={h.note.id} className="search-hit" onClick={() => openNote(h.note.id, { line: h.line })}>
            <div className="hit-title">{noteTitle(h.note.path)}<span className="hit-path">{dirname(h.note.path)}</span></div>
            {h.snippet && <div className="hit-snippet">{h.snippet.before}<mark>{h.snippet.match}</mark>{h.snippet.after}</div>}
          </button>
        ))}
      </div>
    </div>
  );
}

function TagsPanel() {
  const items = useStore((s) => s.items);
  const tags = useMemo(() => { void items; return [...tagCounts()].sort((a, b) => a[0].localeCompare(b[0])); }, [items]);
  return (
    <div className="tags-panel">
      {tags.length === 0 && <div className="side-empty"><p>No tags yet. Add <code>#tag</code> anywhere in a note.</p></div>}
      {tags.map(([t, n]) => (
        <button key={t} className="tag-row" style={{ paddingLeft: 12 + (t.split('/').length - 1) * 14 }}
          onClick={() => set({ sideTab: 'search', searchQuery: `tag:${t}` })}>
          <Hash size={13} /><span className="name">{t.split('/').pop()}</span><span className="count">{n}</span>
        </button>
      ))}
    </div>
  );
}

export function Sidebar() {
  const tab = useStore((s) => s.sideTab);
  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="side-tabs" role="tablist">
        {([['files', Files, 'Files'], ['search', Search, 'Search'], ['tags', Hash, 'Tags']] as const).map(([k, Icon, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`side-tab ${tab === k ? 'active' : ''}`} onClick={() => set({ sideTab: k })} title={label}>
            <Icon size={16} /><span>{label}</span>
          </button>
        ))}
      </div>
      {tab === 'files' && <FileTree />}
      {tab === 'search' && <SearchPanel />}
      {tab === 'tags' && <TagsPanel />}
    </aside>
  );
}
