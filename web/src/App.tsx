import { useEffect } from 'react';
import { get, set, useStore, isMobile } from './store';
import { AuthScreen, LockScreen } from './components/Auth';
import { Workspace } from './components/Workspace';
import { Overlays } from './components/overlays';
import { Logo } from './components/Logo';
import { flush, init, lock, noteActivity, sync } from './lib/vault';
import { newNote, openDaily, goBack } from './lib/actions';
import { checkNewOrphans } from './lib/assets';

function useTheme() {
  const theme = useStore((s) => s.settings.theme);
  const accent = useStore((s) => s.settings.accent);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1b1b1f' : '#ffffff');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  useEffect(() => { document.documentElement.style.setProperty('--accent', accent); }, [accent]);
}

function useGlobalEvents() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      noteActivity();
      if (get().phase !== 'ready') return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      const run = (fn: () => void) => { e.preventDefault(); e.stopPropagation(); fn(); };
      if (k === 'p' && !e.shiftKey) run(() => set({ palette: get().palette === 'commands' ? null : 'commands' }));
      else if (k === 'o' || (k === 'k' && e.shiftKey)) run(() => set({ palette: get().palette === 'switcher' ? null : 'switcher' }));
      else if (k === 'n' && e.altKey) run(() => void newNote());
      else if (k === 'd' && e.altKey) run(() => void openDaily());
      else if (k === 'e' && !e.shiftKey) run(() => set({ mode: get().mode === 'preview' ? 'edit' : 'preview' }));
      else if (k === 'f' && e.shiftKey) run(() => set({ sideTab: 'search', sidebarOpen: true, mobilePane: 'list' }));
      else if (k === 'l' && e.shiftKey) run(() => void lock());
      else if (k === 'g' && !e.shiftKey) run(() => set({ view: get().view === 'graph' ? 'note' : 'graph' }));
      else if (k === 's') run(() => void sync());
      else if (k === ',') run(() => set({ settingsOpen: true }));
      else if (k === '\\') run(() => set({ sidebarOpen: !get().sidebarOpen }));
      else if (e.altKey && e.key === 'ArrowLeft') run(goBack);
    };
    const activity = () => noteActivity();
    const online = () => { if (get().phase === 'ready') { set({ sync: 'idle' }); void sync(); } };
    const offline = () => set({ sync: 'offline' });
    const vis = () => {
      if (document.visibilityState === 'hidden') void flush().then(() => sync());
      else if (get().phase === 'ready') void sync();
    };
    const pop = () => {
      // Mobile back button: note → list.
      if (isMobile() && !location.hash.startsWith('#note=')) set({ mobilePane: 'list', view: 'note' });
    };
    const beforeUnload = () => { void flush(); };
    addEventListener('keydown', onKey, true);
    addEventListener('pointerdown', activity, { passive: true });
    addEventListener('online', online);
    addEventListener('offline', offline);
    addEventListener('popstate', pop);
    addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', vis);
    // Keep the mobile toolbar above the on-screen keyboard.
    const vv = window.visualViewport;
    const onVv = () => {
      if (!vv) return;
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--kb', `${kb}px`);
      document.documentElement.classList.toggle('kb-open', kb > 120);
    };
    vv?.addEventListener('resize', onVv);
    vv?.addEventListener('scroll', onVv);
    return () => {
      removeEventListener('keydown', onKey, true);
      removeEventListener('pointerdown', activity);
      removeEventListener('online', online);
      removeEventListener('offline', offline);
      removeEventListener('popstate', pop);
      removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('visibilitychange', vis);
      vv?.removeEventListener('resize', onVv);
      vv?.removeEventListener('scroll', onVv);
    };
  }, []);
}

function useOrphanCheck() {
  const synced = useStore((s) => s.synced);
  useEffect(() => { if (synced) void checkNewOrphans(); }, [synced]);
}

export function App() {
  const phase = useStore((s) => s.phase);
  useOrphanCheck();
  useTheme();
  useGlobalEvents();
  useEffect(() => {
    if (!window.isSecureContext || !crypto.subtle) {
      set({ phase: 'auth' });
      return;
    }
    init().catch((e) => { console.error(e); set({ phase: 'auth' }); });
  }, []);

  if (typeof window !== 'undefined' && (!window.isSecureContext || !crypto.subtle)) {
    return (
      <div className="auth-page"><div className="auth-card">
        <h1>Secure connection required</h1>
        <p className="auth-sub">Vellum encrypts your notes with the browser's WebCrypto API, which only works over HTTPS or on localhost. Put this server behind HTTPS, for example Caddy, Cloudflare Tunnel or Tailscale.</p>
      </div></div>
    );
  }

  return (
    <>
      {phase === 'loading' && <div className="splash"><Logo size={48} /></div>}
      {phase === 'auth' && <AuthScreen />}
      {phase === 'locked' && <LockScreen />}
      {phase === 'ready' && <Workspace />}
      <Overlays />
    </>
  );
}
