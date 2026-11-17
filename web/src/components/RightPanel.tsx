import { useMemo } from 'react';
import { Link2, ListTree, Info, X } from 'lucide-react';
import { set, useStore } from '../store';
import { formatDate, noteTitle, parseHeadings, wordCount, type Note } from '../lib/model';
import { linkGraph, noteMeta } from '../lib/derived';
import { openNote } from '../lib/actions';

export function RightPanel() {
  const note = useStore((s) => (s.activeId ? s.items[s.activeId] : undefined)) as Note | undefined;
  const items = useStore((s) => s.items);

  const backlinks = useMemo(() => {
    if (!note) return [];
    const g = linkGraph();
    const out: { n: Note; ctx: string; line: number }[] = [];
    for (const [id, targets] of g) {
      if (!targets.has(note.id)) continue;
      const n = items[id] as Note;
      const title = noteTitle(note.path).toLowerCase();
      const lines = n.content.split('\n');
      const line = Math.max(0, lines.findIndex((l) => l.toLowerCase().includes('[[' + title) || l.toLowerCase().includes('/' + title)));
      out.push({ n, ctx: lines[line]?.trim().slice(0, 140) ?? '', line });
    }
    return out.sort((a, b) => noteTitle(a.n.path).localeCompare(noteTitle(b.n.path)));
  }, [note?.id, note?.path, items]);

  const outgoing = useMemo(() => (note ? [...(linkGraph().get(note.id) ?? [])].map((id) => items[id]).filter(Boolean) : []), [note?.id, items]);
  const headings = useMemo(() => (note ? parseHeadings(note.content) : []), [note?.content]);
  if (!note || note.type !== 'note') return <aside className="right-panel" />;
  const tags = noteMeta(note.id, note.content).tags;
  const minLevel = Math.min(...headings.map((h) => h.level), 6);

  return (
    <aside className="right-panel" aria-label="Note info">
      <button className="icon-btn panel-close" aria-label="Close panel" onClick={() => set({ rightOpen: false })}><X size={16} /></button>
      <section>
        <h3><Link2 size={14} /> Backlinks <span className="count">{backlinks.length}</span></h3>
        {backlinks.length === 0 && <p className="muted">No other notes link here yet.</p>}
        {backlinks.map(({ n, ctx, line }) => (
          <button key={n.id} className="link-card" onClick={() => openNote(n.id, { line })}>
            <strong>{noteTitle(n.path)}</strong>
            {ctx && <span>{ctx}</span>}
          </button>
        ))}
      </section>
      {outgoing.length > 0 && (
        <section>
          <h3><Link2 size={14} /> Outgoing <span className="count">{outgoing.length}</span></h3>
          {outgoing.map((n) => <button key={n.id} className="link-row" onClick={() => openNote(n.id)}>{noteTitle(n.path)}</button>)}
        </section>
      )}
      <section>
        <h3><ListTree size={14} /> Outline</h3>
        {headings.length === 0 && <p className="muted">Add headings with <code>#</code> to build an outline.</p>}
        {headings.map((h, i) => (
          <button key={i} className="outline-row" style={{ paddingLeft: 8 + (h.level - minLevel) * 12 }} onClick={() => openNote(note.id, { line: h.line })}>
            {h.text.replace(/[*_`[\]]/g, '')}
          </button>
        ))}
      </section>
      <section>
        <h3><Info size={14} /> Info</h3>
        <dl className="info">
          <dt>Words</dt><dd>{wordCount(note.content).toLocaleString()}</dd>
          <dt>Characters</dt><dd>{note.content.length.toLocaleString()}</dd>
          <dt>Created</dt><dd>{formatDate(note.created)}</dd>
          <dt>Modified</dt><dd>{formatDate(note.modified)}</dd>
        </dl>
        {tags.length > 0 && (
          <div className="tag-list">
            {tags.map((t) => <button key={t} className="tag-pill" onClick={() => set({ sideTab: 'search', searchQuery: `tag:${t}`, sidebarOpen: true })}>#{t}</button>)}
          </div>
        )}
      </section>
    </aside>
  );
}
