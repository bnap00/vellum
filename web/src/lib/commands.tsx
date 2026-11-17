import type { ReactNode } from 'react';
import { FilePlus, CalendarDays, Search, Network, Lock, Settings, RefreshCw, BookOpen, PanelLeft, PanelRight, Download, Moon, FolderPlus, Shuffle, Command, ImageOff, EyeOff, Trash2 } from 'lucide-react';
import { get, set } from '../store';
import { exportZip, newFolder, newNote, openDaily, openNote } from './actions';
import { lock, sync, updateSettings } from './vault';
import { promptText } from '../components/overlays';

export interface Cmd { id: string; label: string; hint?: string; icon?: ReactNode; run: () => void }

const mod = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+');

export function commands(): Cmd[] {
  const m = mod();
  return [
    { id: 'new', label: 'New note', hint: `${m}Alt+N`, icon: <FilePlus size={15} />, run: () => void newNote() },
    { id: 'folder', label: 'New folder', icon: <FolderPlus size={15} />, run: async () => { const n = await promptText('New folder', '', { confirmLabel: 'Create' }); if (n) void newFolder('', n); } },
    { id: 'daily', label: "Open today's daily note", hint: `${m}Alt+D`, icon: <CalendarDays size={15} />, run: () => void openDaily() },
    { id: 'switch', label: 'Quick switcher: open note', hint: `${m}O`, icon: <Command size={15} />, run: () => set({ palette: 'switcher' }) },
    { id: 'search', label: 'Search all notes', hint: `${m}Shift+F`, icon: <Search size={15} />, run: () => set({ sideTab: 'search', sidebarOpen: true, mobilePane: 'list' }) },
    { id: 'graph', label: 'Open graph view', hint: `${m}G`, icon: <Network size={15} />, run: () => set({ view: 'graph', mobilePane: 'note' }) },
    { id: 'random', label: 'Open random note', icon: <Shuffle size={15} />, run: () => { const ns = Object.values(get().items).filter((i) => i.type === 'note'); if (ns.length) openNote(ns[Math.floor(Math.random() * ns.length)].id); } },
    { id: 'preview', label: 'Toggle reading view', hint: `${m}E`, icon: <BookOpen size={15} />, run: () => set({ mode: get().mode === 'preview' ? 'edit' : 'preview' }) },
    { id: 'split', label: 'Toggle split view', icon: <BookOpen size={15} />, run: () => set({ mode: get().mode === 'split' ? 'edit' : 'split' }) },
    { id: 'left', label: 'Toggle left sidebar', hint: `${m}\\`, icon: <PanelLeft size={15} />, run: () => set({ sidebarOpen: !get().sidebarOpen }) },
    { id: 'right', label: 'Toggle backlinks & outline', icon: <PanelRight size={15} />, run: () => set({ rightOpen: !get().rightOpen }) },
    { id: 'theme', label: 'Cycle theme (system / light / dark)', icon: <Moon size={15} />, run: () => { const t = get().settings.theme; void updateSettings({ theme: t === 'system' ? 'light' : t === 'light' ? 'dark' : 'system' }); } },
    { id: 'sync', label: 'Sync now', hint: `${m}S`, icon: <RefreshCw size={15} />, run: () => void sync() },
    { id: 'unused', label: 'Review unused attachments', icon: <ImageOff size={15} />, run: () => set({ assets: 'unused' }) },
    { id: 'hidden', label: 'Show hidden attachments', icon: <EyeOff size={15} />, run: () => set({ assets: 'hidden' }) },
    { id: 'trash', label: 'Open trash', icon: <Trash2 size={15} />, run: () => set({ assets: 'trash' }) },
    { id: 'export', label: 'Export vault as Markdown (.zip)', icon: <Download size={15} />, run: () => void exportZip() },
    { id: 'settings', label: 'Open settings', hint: `${m},`, icon: <Settings size={15} />, run: () => set({ settingsOpen: true }) },
    { id: 'lock', label: 'Lock vault', hint: `${m}Shift+L`, icon: <Lock size={15} />, run: () => void lock() },
  ];
}
