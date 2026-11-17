import { create } from 'zustand';
import type { Item } from './lib/model';

export interface Account { userId: string; email: string; kdfSalt: string; kdfIterations: number; wrappedKey: string }

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  accent: string;
  fontSize: number;
  editorFont: 'sans' | 'serif' | 'mono';
  readableWidth: boolean;
  autoLockMinutes: number; // 0 = never
  stayUnlocked: boolean;
  spellcheck: boolean;
  lineNumbers: boolean;
  defaultMode: 'edit' | 'preview' | 'split';
  dailyFolder: string;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  accent: '#7c6cf2',
  fontSize: 16,
  editorFont: 'sans',
  readableWidth: true,
  autoLockMinutes: 15,
  stayUnlocked: false,
  spellcheck: true,
  lineNumbers: false,
  defaultMode: 'edit',
  dailyFolder: 'Daily',
};

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error' | 'reauth';
export type Phase = 'loading' | 'auth' | 'locked' | 'ready';
export type SideTab = 'files' | 'search' | 'tags';
export type ViewMode = 'edit' | 'preview' | 'split';

interface State {
  phase: Phase;
  account: Account | null;
  registrationOpen: boolean;
  items: Record<string, Item>;
  /** Trashed notes/attachments, kept out of `items` so search, links and the tree ignore them. */
  trash: Record<string, Item>;
  /** True once the first sync after unlock completed (orphan detection is only reliable then). */
  synced: boolean;
  assets: null | 'unused' | 'hidden' | 'trash';
  orphanNotice: number;
  activeId: string | null;
  history: string[];
  view: 'note' | 'graph';
  mode: ViewMode;
  sync: SyncState;
  syncError: string | null;
  lastSync: number | null;
  pending: number;
  settings: Settings;
  sidebarOpen: boolean;
  rightOpen: boolean;
  sideTab: SideTab;
  searchQuery: string;
  palette: null | 'commands' | 'switcher';
  settingsOpen: boolean;
  mobilePane: 'list' | 'note';
  expanded: Record<string, boolean>;
  toast: { id: number; text: string; kind?: 'error' | 'info' } | null;
  focusLine: { id: string; line: number; n: number } | null;
}

export const useStore = create<State>(() => ({
  phase: 'loading',
  account: null,
  registrationOpen: false,
  items: {},
  trash: {},
  synced: false,
  assets: null,
  orphanNotice: 0,
  activeId: null,
  history: [],
  view: 'note',
  mode: 'edit',
  sync: 'idle',
  syncError: null,
  lastSync: null,
  pending: 0,
  settings: DEFAULT_SETTINGS,
  sidebarOpen: typeof window !== 'undefined' ? window.innerWidth > 900 : true,
  rightOpen: typeof window !== 'undefined' ? window.innerWidth > 1280 : false,
  sideTab: 'files',
  searchQuery: '',
  palette: null,
  settingsOpen: false,
  mobilePane: 'list',
  expanded: {},
  toast: null,
  focusLine: null,
}));

export const set = useStore.setState;
export const get = useStore.getState;

let toastN = 0;
export function toast(text: string, kind: 'error' | 'info' = 'info') {
  const id = ++toastN;
  set({ toast: { id, text, kind } });
  setTimeout(() => { if (get().toast?.id === id) set({ toast: null }); }, kind === 'error' ? 5000 : 2600);
}

export const isMobile = () => window.matchMedia('(max-width: 768px)').matches;
