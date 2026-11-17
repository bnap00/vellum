import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Plus, CornerDownLeft } from 'lucide-react';
import { get, set, useStore } from '../store';
import { dirname, noteTitle, type Note } from '../lib/model';
import { newNote, openNote } from '../lib/actions';
import { commands } from '../lib/commands';

function fuzzy(q: string, s: string): number {
  q = q.toLowerCase();
  s = s.toLowerCase();
  if (!q) return 1;
  const idx = s.indexOf(q);
  if (idx >= 0) return 100 - idx + (idx === 0 ? 50 : 0);
  let si = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    const f = s.indexOf(ch, si);
    if (f < 0) return 0;
    streak = f === si ? streak + 1 : 0;
    score += 1 + streak * 2;
    si = f + 1;
  }
  return score;
}

export function CommandPalette() {
  const kind = useStore((s) => s.palette);
  const items = useStore((s) => s.items);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { setQ(''); setSel(0); }, [kind]);

  const results = useMemo(() => {
    if (kind === 'commands') {
      return commands().map((c) => ({ c, s: fuzzy(q, c.label) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)
        .map(({ c }) => ({ key: c.id, label: c.label, hint: c.hint, run: c.run, icon: c.icon }));
    }
    const notes = Object.values(items).filter((i): i is Note => i.type === 'note');
    const recent = [...get().history].reverse();
    const scored = notes.map((n) => {
      let s = fuzzy(q, noteTitle(n.path)) * 2 + fuzzy(q, n.path) * 0.5;
      if (!q) s = 1 + (recent.includes(n.id) ? 1000 - recent.indexOf(n.id) : n.modified / 1e13);
      return { n, s };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 60);
    const out = scored.map(({ n }) => ({ key: n.id, label: noteTitle(n.path), hint: dirname(n.path), run: () => openNote(n.id), icon: <FileText size={15} /> }));
    if (q.trim() && !notes.some((n) => noteTitle(n.path).toLowerCase() === q.trim().toLowerCase())) {
      out.push({ key: '__new', label: `Create “${q.trim()}”`, hint: '', run: () => void newNote(undefined, q.trim(), ''), icon: <Plus size={15} /> });
    }
    return out;
  }, [kind, q, items]);

  useEffect(() => { list.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  if (!kind) return null;
  const close = () => set({ palette: null });
  const run = (i: number) => { const r = results[i]; if (!r) return; close(); r.run(); };

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={kind === 'commands' ? 'Command palette' : 'Quick switcher'}>
        <input
          autoFocus
          className="palette-input"
          placeholder={kind === 'commands' ? 'Type a command…' : 'Find or create a note…'}
          value={q}
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); if ((e.metaKey || e.ctrlKey) && kind === 'switcher' && q.trim()) { close(); void newNote(undefined, q.trim()); } else run(sel); }
          }}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={results[sel] ? `pi-${sel}` : undefined}
        />
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {results.length === 0 && <div className="palette-empty">No matches</div>}
          {results.map((r, i) => (
            <div key={r.key} id={`pi-${i}`} role="option" aria-selected={i === sel} className={`palette-item ${i === sel ? 'active' : ''}`}
              onMouseMove={() => setSel(i)} onClick={() => run(i)}>
              <span className="pi-icon">{r.icon}</span>
              <span className="pi-label">{r.label}</span>
              {r.hint && <span className="pi-hint">{r.hint}</span>}
              {i === sel && <CornerDownLeft size={13} className="pi-enter" />}
            </div>
          ))}
        </div>
        <div className="palette-foot"><span><kbd>↑↓</kbd> navigate</span><span><kbd>↵</kbd> open</span>{kind === 'switcher' && <span><kbd>Ctrl ↵</kbd> create</span>}<span><kbd>esc</kbd> close</span></div>
      </div>
    </div>
  );
}
