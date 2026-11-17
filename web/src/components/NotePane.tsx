import { useEffect, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { undo, redo } from '@codemirror/commands';
import {
  ArrowLeft, BookOpen, Columns2, PenLine, MoreHorizontal, PanelRight, Bold, Italic, Heading, List, ListChecks,
  Link2, Code, Undo2, Redo2, ImagePlus, Quote, Pin, Trash2, Copy, FolderInput, Menu,
} from 'lucide-react';
import { Editor } from './Editor';
import { Preview } from './Preview';
import { get, set, useStore, type ViewMode } from '../store';
import { dirname, noteTitle, type Note } from '../lib/model';
import { deletePermanently, moveItem, newNote, renameItem, setActiveContent, togglePin, trashItems } from '../lib/actions';
import { wrapSelection, toggleLinePrefix, insertText, toggleTask } from '../lib/editor-ext';
import { addAttachment } from '../lib/vault';
import { confirmDialog, openMenu, promptText } from './overlays';
import { toast } from '../store';

function InlineTitle({ note }: { note: Note }) {
  const [value, setValue] = useState(noteTitle(note.path));
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(noteTitle(note.path)), [note.path]);
  useEffect(() => {
    const el = ref.current;
    if (el) { el.style.height = '0'; el.style.height = el.scrollHeight + 'px'; }
  }, [value]);
  const commit = () => {
    const v = value.trim();
    if (v && v !== noteTitle(note.path)) renameItem(note, v);
    else setValue(noteTitle(note.path));
  };
  return (
    <textarea
      ref={ref}
      className="inline-title"
      value={value}
      rows={1}
      spellCheck={false}
      aria-label="Note title"
      onChange={(e) => setValue(e.target.value.replace(/\n/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); (document.querySelector('.cm-content') as HTMLElement | null)?.focus(); }
        if (e.key === 'Escape') { setValue(noteTitle(note.path)); (e.target as HTMLElement).blur(); }
      }}
    />
  );
}

function MobileToolbar({ view }: { view: EditorView | null }) {
  const fileInput = useRef<HTMLInputElement>(null);
  if (!view) return null;
  const b = (label: string, icon: React.ReactNode, run: () => void) => (
    <button className="tb-btn" aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={run}>{icon}</button>
  );
  return (
    <div className="mobile-toolbar" role="toolbar" aria-label="Formatting">
      {b('Undo', <Undo2 size={18} />, () => undo(view))}
      {b('Redo', <Redo2 size={18} />, () => redo(view))}
      {b('Heading', <Heading size={18} />, () => toggleLinePrefix(view, '## '))}
      {b('Bold', <Bold size={18} />, () => wrapSelection(view, '**'))}
      {b('Italic', <Italic size={18} />, () => wrapSelection(view, '*'))}
      {b('Task', <ListChecks size={18} />, () => { toggleTask(view); view.focus(); })}
      {b('List', <List size={18} />, () => toggleLinePrefix(view, '- '))}
      {b('Link note', <Link2 size={18} />, () => insertText(view, '[[]]', 2))}
      {b('Quote', <Quote size={18} />, () => toggleLinePrefix(view, '> '))}
      {b('Code', <Code size={18} />, () => wrapSelection(view, '`'))}
      {b('Attach image', <ImagePlus size={18} />, () => fileInput.current?.click())}
      <input ref={fileInput} type="file" accept="image/*" hidden onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        try {
          const a = await addAttachment(f);
          insertText(view, `![[${a.path.split('/').pop()}]]\n`);
        } catch (err) { toast((err as Error).message, 'error'); }
      }} />
    </div>
  );
}

export function NotePane() {
  const note = useStore((s) => (s.activeId ? s.items[s.activeId] : undefined));
  const mode = useStore((s) => s.mode);
  const rightOpen = useStore((s) => s.rightOpen);
  const settings = useStore((s) => s.settings);
  const [view, setView] = useState<EditorView | null>(null);

  if (!note || note.type !== 'note') return <EmptyState />;

  const effective: ViewMode = mode;
  const modeBtn = (m: ViewMode, icon: React.ReactNode, label: string) => (
    <button className={`seg ${effective === m ? 'active' : ''}`} onClick={() => set({ mode: m })} aria-pressed={effective === m} title={label} aria-label={label}>{icon}</button>
  );
  const folder = dirname(note.path);

  const more = (e: React.MouseEvent<HTMLButtonElement>) => openMenu(e.currentTarget.getBoundingClientRect(), [
    { label: note.pinned ? 'Unpin' : 'Pin to top', icon: <Pin size={15} />, onClick: () => togglePin(note) },
    { label: 'Duplicate', icon: <Copy size={15} />, onClick: () => void newNote(folder, `${noteTitle(note.path)} copy`, note.content) },
    {
      label: 'Move to…', icon: <FolderInput size={15} />, onClick: async () => {
        const n = await promptText('Move to folder', folder, { placeholder: 'Folder path (empty for root)', confirmLabel: 'Move' });
        if (n !== null) moveItem(note, n.split('/').map((s) => s.trim()).filter(Boolean).join('/'));
      },
    },
    { label: 'Toggle info panel', icon: <PanelRight size={15} />, onClick: () => set({ rightOpen: !get().rightOpen }) },
    { label: 'Move to trash', icon: <Trash2 size={15} />, divider: true, onClick: () => trashItems(note) },
    {
      label: 'Delete permanently', icon: <Trash2 size={15} />, danger: true, onClick: async () => {
        if (await confirmDialog(`Permanently delete “${noteTitle(note.path)}”?`, 'It will be removed from every device and the server. This cannot be undone.', { danger: true, confirmLabel: 'Delete permanently' })) await deletePermanently(note);
      },
    },
  ]);

  return (
    <section className={`note-pane mode-${effective}`} aria-label={noteTitle(note.path)}>
      <header className="note-header">
        <button className="icon-btn mobile-only" aria-label="Back to notes" onClick={() => { set({ mobilePane: 'list' }); if (location.hash) history.back(); }}>
          <ArrowLeft size={20} />
        </button>
        <button className="icon-btn desktop-only" aria-label="Toggle sidebar" title="Toggle sidebar (Ctrl+\)" onClick={() => set({ sidebarOpen: !get().sidebarOpen })}>
          <Menu size={18} />
        </button>
        <div className="crumbs" title={note.path}>
          {folder && folder.split('/').map((f, i) => <span key={i} className="crumb">{f}<span className="sep">/</span></span>)}
          <span className="crumb current">{noteTitle(note.path)}</span>
        </div>
        <div className="seg-group" role="group" aria-label="View mode">
          {modeBtn('edit', <PenLine size={16} />, 'Edit (live preview)')}
          <span className="desktop-only">{modeBtn('split', <Columns2 size={16} />, 'Split view')}</span>
          {modeBtn('preview', <BookOpen size={16} />, 'Reading view')}
        </div>
        <button className={`icon-btn desktop-only ${rightOpen ? 'on' : ''}`} aria-label="Toggle info panel" title="Backlinks & outline" onClick={() => set({ rightOpen: !rightOpen })}>
          <PanelRight size={18} />
        </button>
        <button className="icon-btn" aria-label="More actions" onClick={more}><MoreHorizontal size={18} /></button>
      </header>
      <div className={`note-body ${settings.readableWidth ? 'readable' : ''} font-${settings.editorFont}`} style={{ ['--editor-size' as string]: `${settings.fontSize}px` }}>
        {(effective === 'edit' || effective === 'split') && (
          <div className="pane-edit">
            <div className="doc">
              <InlineTitle note={note} />
              <Editor note={note} onChange={(c) => setActiveContent(get().items[note.id] as Note, c)} onView={setView} />
            </div>
          </div>
        )}
        {(effective === 'preview' || effective === 'split') && (
          <div className="pane-preview">
            <div className="doc">
              {effective === 'preview' && <InlineTitle note={note} />}
              <Preview note={note} />
            </div>
          </div>
        )}
      </div>
      {effective !== 'preview' && <MobileToolbar view={view} />}
    </section>
  );
}

function EmptyState() {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  return (
    <section className="note-pane empty">
      <header className="note-header">
        <button className="icon-btn desktop-only" aria-label="Toggle sidebar" onClick={() => set({ sidebarOpen: !get().sidebarOpen })}><Menu size={18} /></button>
      </header>
      <div className="empty-state">
        <h2>No note open</h2>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={() => void newNote()}>Create new note</button>
          <button className="btn" onClick={() => set({ palette: 'switcher' })}>Go to file</button>
        </div>
        <dl className="shortcuts">
          <dt>Quick switcher</dt><dd><kbd>{mod}</kbd><kbd>O</kbd></dd>
          <dt>Command palette</dt><dd><kbd>{mod}</kbd><kbd>P</kbd></dd>
          <dt>New note</dt><dd><kbd>{mod}</kbd><kbd>Alt</kbd><kbd>N</kbd></dd>
          <dt>Daily note</dt><dd><kbd>{mod}</kbd><kbd>Alt</kbd><kbd>D</kbd></dd>
          <dt>Search</dt><dd><kbd>{mod}</kbd><kbd>Shift</kbd><kbd>F</kbd></dd>
        </dl>
      </div>
    </section>
  );
}
