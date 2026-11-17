import { useEffect, useState } from 'react';
import {
  Files, Search, Network, CalendarDays, Settings, Lock, Command, Plus, Cloud, CloudOff, RefreshCw, AlertTriangle, KeyRound, Shuffle,
  ImageOff, Trash2,
} from 'lucide-react';
import { AssetsDialog, OrphanNotice, useUnusedCount } from './Assets';
import { get, set, useStore } from '../store';
import { Sidebar } from './Sidebar';
import { NotePane } from './NotePane';
import { RightPanel } from './RightPanel';
import { Graph } from './Graph';
import { CommandPalette } from './CommandPalette';
import { SettingsModal } from './Settings';
import { Logo } from './Logo';
import { promptText } from './overlays';
import { newNote, openDaily, openNote } from '../lib/actions';
import { lock, reauth, sync } from '../lib/vault';
import { wordCount, type Note } from '../lib/model';

function SyncBadge() {
  const st = useStore((s) => s.sync);
  const pending = useStore((s) => s.pending);
  const err = useStore((s) => s.syncError);
  const last = useStore((s) => s.lastSync);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const ago = last ? Math.round((Date.now() - last) / 60000) : null;
  const map = {
    idle: { icon: <Cloud size={13} />, text: pending ? `${pending} pending` : ago === null ? 'Synced' : ago < 1 ? 'Synced' : `Synced ${ago}m ago`, cls: '' },
    syncing: { icon: <RefreshCw size={13} className="spin" />, text: 'Syncing…', cls: '' },
    offline: { icon: <CloudOff size={13} />, text: pending ? `Offline · ${pending} pending` : 'Offline', cls: 'warn' },
    error: { icon: <AlertTriangle size={13} />, text: 'Sync error', cls: 'bad' },
    reauth: { icon: <KeyRound size={13} />, text: 'Sign in to sync', cls: 'bad' },
  }[st];
  const onClick = async () => {
    if (st === 'reauth') {
      const pw = await promptText('Session expired', '', { password: true, confirmLabel: 'Sign in', message: 'Your session on the server has ended. Enter your password to resume syncing. Local edits are kept.' });
      if (pw) await reauth(pw).catch((e) => useStore.setState({ toast: { id: Date.now(), text: (e as Error).message, kind: 'error' } }));
    } else void sync();
  };
  return (
    <button className={`sync-badge ${map.cls}`} onClick={onClick} title={err ?? 'Click to sync now'} aria-live="polite">
      {map.icon}<span>{map.text}</span>
    </button>
  );
}

function StatusBar() {
  const note = useStore((s) => (s.activeId ? s.items[s.activeId] : undefined)) as Note | undefined;
  return (
    <footer className="statusbar">
      <span className="enc-chip" title="End-to-end encrypted"><Lock size={11} /> E2EE</span>
      {note?.type === 'note' && <span>{wordCount(note.content).toLocaleString()} words</span>}
      <span className="grow" />
      <SyncBadge />
    </footer>
  );
}

function Ribbon() {
  const unused = useUnusedCount();
  const view = useStore((s) => s.view);
  const tab = useStore((s) => s.sideTab);
  const open = useStore((s) => s.sidebarOpen);
  const side = (t: 'files' | 'search') => set({ sideTab: t, sidebarOpen: !(open && tab === t) || view === 'graph' ? true : false, view: view === 'graph' ? 'note' : view });
  return (
    <nav className="ribbon" aria-label="Main">
      <div className="ribbon-logo"><Logo size={26} /></div>
      <button className={`rb ${open && tab === 'files' ? 'on' : ''}`} onClick={() => side('files')} title="Files" aria-label="Files"><Files size={19} /></button>
      <button className={`rb ${open && tab === 'search' ? 'on' : ''}`} onClick={() => side('search')} title="Search (Ctrl+Shift+F)" aria-label="Search"><Search size={19} /></button>
      <button className={`rb ${view === 'graph' ? 'on' : ''}`} onClick={() => set({ view: view === 'graph' ? 'note' : 'graph' })} title="Graph view (Ctrl+G)" aria-label="Graph view"><Network size={19} /></button>
      <button className="rb" onClick={() => void openDaily()} title="Today's daily note (Ctrl+Alt+D)" aria-label="Daily note"><CalendarDays size={19} /></button>
      <button className="rb" onClick={() => { const ns = Object.values(get().items).filter((i) => i.type === 'note'); if (ns.length) openNote(ns[Math.floor(Math.random() * ns.length)].id); }} title="Random note" aria-label="Random note"><Shuffle size={19} /></button>
      <button className="rb" onClick={() => set({ palette: 'commands' })} title="Command palette (Ctrl+P)" aria-label="Command palette"><Command size={19} /></button>
      <span className="grow" />
      <div className="rb-anchor">
        <button className="rb" onClick={() => set({ assets: 'unused' })} title="Unused attachments" aria-label={`Unused attachments${unused ? ` (${unused})` : ''}`}>
          <ImageOff size={19} />{unused > 0 && <span className="badge">{unused > 99 ? '99+' : unused}</span>}
        </button>
        <OrphanNotice />
      </div>
      <button className="rb" onClick={() => set({ assets: 'trash' })} title="Trash" aria-label="Trash"><Trash2 size={19} /></button>
      <button className="rb" onClick={() => void lock()} title="Lock vault (Ctrl+Shift+L)" aria-label="Lock vault"><Lock size={19} /></button>
      <button className="rb" onClick={() => set({ settingsOpen: true })} title="Settings (Ctrl+,)" aria-label="Settings"><Settings size={19} /></button>
    </nav>
  );
}

function MobileNav() {
  const view = useStore((s) => s.view);
  const tab = useStore((s) => s.sideTab);
  return (
    <nav className="mobile-nav" aria-label="Main">
      <button className={tab === 'files' && view !== 'graph' ? 'on' : ''} onClick={() => set({ sideTab: 'files', view: 'note', mobilePane: 'list' })}><Files size={21} /><span>Notes</span></button>
      <button className={tab === 'search' && view !== 'graph' ? 'on' : ''} onClick={() => set({ sideTab: 'search', view: 'note', mobilePane: 'list' })}><Search size={21} /><span>Search</span></button>
      <button className="fab" onClick={() => void newNote()} aria-label="New note"><Plus size={24} /></button>
      <button onClick={() => void openDaily()}><CalendarDays size={21} /><span>Today</span></button>
      <button className={view === 'graph' ? 'on' : ''} onClick={() => set({ view: 'graph', mobilePane: 'note' })}><Network size={21} /><span>Graph</span></button>
    </nav>
  );
}

function MobileListHeader() {
  const unused = useUnusedCount();
  return (
    <header className="mobile-list-header">
      <Logo size={24} />
      <h1>Vellum</h1>
      <span className="grow" />
      <SyncBadge />
      <div className="rb-anchor">
        <button className="icon-btn badge-host" aria-label={`Attachments and trash${unused ? ` (${unused} unused)` : ''}`} onClick={() => set({ assets: unused ? 'unused' : 'trash' })}>
          <ImageOff size={19} />{unused > 0 && <span className="badge">{unused > 99 ? '99+' : unused}</span>}
        </button>
        <OrphanNotice />
      </div>
      <button className="icon-btn" aria-label="Command palette" onClick={() => set({ palette: 'commands' })}><Command size={19} /></button>
      <button className="icon-btn" aria-label="Lock vault" onClick={() => void lock()}><Lock size={19} /></button>
      <button className="icon-btn" aria-label="Settings" onClick={() => set({ settingsOpen: true })}><Settings size={19} /></button>
    </header>
  );
}

export function Workspace() {
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const rightOpen = useStore((s) => s.rightOpen);
  const view = useStore((s) => s.view);
  const mobilePane = useStore((s) => s.mobilePane);
  const hasNote = useStore((s) => !!s.activeId);

  return (
    <div className={`app ${sidebarOpen ? 'side-open' : 'side-closed'} ${rightOpen && view === 'note' && hasNote ? 'right-open' : ''} mobile-${mobilePane}`}>
      <Ribbon />
      <div className="side-wrap">
        <MobileListHeader />
        <Sidebar />
      </div>
      <main className="main">{view === 'graph' ? <Graph /> : <NotePane />}</main>
      {view === 'note' && hasNote && <RightPanel />}
      <StatusBar />
      <MobileNav />
      <CommandPalette />
      <SettingsModal />
      <AssetsDialog />
    </div>
  );
}
