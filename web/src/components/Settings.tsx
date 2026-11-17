import { useEffect, useRef, useState } from 'react';
import { X, Shield, Palette, PenLine, Database, User, Info } from 'lucide-react';
import { get, set, toast, useStore, type Settings as S } from '../store';
import { changePassword, deleteAccount, logout, logoutOthers, updateSettings } from '../lib/vault';
import { exportZip, importFiles } from '../lib/actions';
import { api } from '../lib/api';
import { passwordStrength } from '../lib/crypto';
import { confirmDialog, promptText } from './overlays';

type Tab = 'appearance' | 'editor' | 'security' | 'data' | 'account' | 'about';

function Row({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label"><div>{label}</div>{desc && <small>{desc}</small>}</div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button role="switch" aria-checked={checked} aria-label={label} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><span /></button>;
}

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);

export function SettingsModal() {
  const open = useStore((s) => s.settingsOpen);
  const s = useStore((st) => st.settings);
  const account = useStore((st) => st.account);
  const [tab, setTab] = useState<Tab>('appearance');
  const [usage, setUsage] = useState<{ items: number; itemBytes: number; blobs: number; blobBytes: number; limitBytes: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open && tab === 'data') api<typeof usage>('GET', '/usage').then(setUsage).catch(() => setUsage(null)); }, [open, tab]);
  useEffect(() => { dirRef.current?.setAttribute('webkitdirectory', ''); }, [open, tab]);
  if (!open) return null;
  const up = (p: Partial<S>) => void updateSettings(p);
  const close = () => set({ settingsOpen: false });

  const tabs: [Tab, React.ReactNode, string][] = [
    ['appearance', <Palette size={16} />, 'Appearance'], ['editor', <PenLine size={16} />, 'Editor'], ['security', <Shield size={16} />, 'Security'],
    ['data', <Database size={16} />, 'Import & export'], ['account', <User size={16} />, 'Account'], ['about', <Info size={16} />, 'About'],
  ];

  const doChangePw = async () => {
    const cur = await promptText('Current password', '', { password: true, confirmLabel: 'Next' });
    if (!cur) return;
    const next = await promptText('New password', '', { password: true, confirmLabel: 'Next', message: 'At least 10 characters. A passphrase of 4+ random words works well.' });
    if (!next) return;
    if (next.length < 10 || passwordStrength(next).score < 2) return toast('That password is too weak', 'error');
    const again = await promptText('Confirm new password', '', { password: true, confirmLabel: 'Change password' });
    if (again !== next) return toast('Passwords do not match', 'error');
    try {
      await changePassword(cur, next);
      toast('Password changed. Other devices have been signed out.');
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="modal settings" role="dialog" aria-modal="true" aria-label="Settings">
        <nav className="set-nav">
          <h2>Settings</h2>
          {tabs.map(([k, ic, label]) => (
            <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{ic}<span>{label}</span></button>
          ))}
        </nav>
        <div className="set-body">
          <button className="icon-btn set-close" aria-label="Close settings" onClick={close}><X size={18} /></button>
          {tab === 'appearance' && (
            <>
              <h3>Appearance</h3>
              <Row label="Theme">
                <select className="input" value={s.theme} onChange={(e) => up({ theme: e.target.value as S['theme'] })}>
                  <option value="system">Match system</option><option value="light">Light</option><option value="dark">Dark</option>
                </select>
              </Row>
              <Row label="Accent color">
                <div className="swatches">
                  {['#7c6cf2', '#3b82f6', '#0ea5a4', '#22c55e', '#f59e0b', '#ef4444', '#ec4899', '#64748b'].map((c) => (
                    <button key={c} className={`swatch ${s.accent === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Accent ${c}`} onClick={() => up({ accent: c })} />
                  ))}
                </div>
              </Row>
              <Row label="Readable line length" desc="Limit text width for comfortable reading.">
                <Toggle label="Readable line length" checked={s.readableWidth} onChange={(v) => up({ readableWidth: v })} />
              </Row>
            </>
          )}
          {tab === 'editor' && (
            <>
              <h3>Editor</h3>
              <Row label="Font size"><div className="range"><input type="range" min={13} max={22} value={s.fontSize} onChange={(e) => up({ fontSize: +e.target.value })} /><span>{s.fontSize}px</span></div></Row>
              <Row label="Font">
                <select className="input" value={s.editorFont} onChange={(e) => up({ editorFont: e.target.value as S['editorFont'] })}>
                  <option value="sans">Sans-serif</option><option value="serif">Serif</option><option value="mono">Monospace</option>
                </select>
              </Row>
              <Row label="Default view for notes">
                <select className="input" value={s.defaultMode} onChange={(e) => { up({ defaultMode: e.target.value as S['defaultMode'] }); set({ mode: e.target.value as S['defaultMode'] }); }}>
                  <option value="edit">Live preview</option><option value="preview">Reading</option><option value="split">Split</option>
                </select>
              </Row>
              <Row label="Spellcheck"><Toggle label="Spellcheck" checked={s.spellcheck} onChange={(v) => up({ spellcheck: v })} /></Row>
              <Row label="Line numbers"><Toggle label="Line numbers" checked={s.lineNumbers} onChange={(v) => up({ lineNumbers: v })} /></Row>
              <Row label="Daily notes folder"><input className="input" value={s.dailyFolder} onChange={(e) => up({ dailyFolder: e.target.value })} /></Row>
            </>
          )}
          {tab === 'security' && (
            <>
              <h3>Security</h3>
              <Row label="Auto-lock" desc="Lock the vault and clear keys from memory after inactivity.">
                <select className="input" value={s.autoLockMinutes} onChange={(e) => up({ autoLockMinutes: +e.target.value })}>
                  {[1, 5, 15, 30, 60, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`}</option>)}
                  <option value={0}>Never</option>
                </select>
              </Row>
              <Row label="Stay unlocked on this device" desc="Keeps a non-extractable key in this browser so you don't need your password on reload. Only enable this on devices you trust.">
                <Toggle label="Stay unlocked" checked={s.stayUnlocked} onChange={(v) => up({ stayUnlocked: v })} />
              </Row>
              <Row label="Password" desc="Re-encrypts your vault key. Your notes do not need to be re-uploaded.">
                <button className="btn" onClick={doChangePw}>Change password</button>
              </Row>
              <Row label="Other sessions" desc="Sign out every other browser and device.">
                <button className="btn" onClick={async () => { try { const r = await logoutOthers(); toast(`Signed out ${r.revoked} other session(s)`); } catch (e) { toast((e as Error).message, 'error'); } }}>Sign out others</button>
              </Row>
              <div className="sec-box">
                <Shield size={18} />
                <div>
                  <strong>How your data is protected</strong>
                  <p>Your password is stretched with PBKDF2-SHA256 (600,000 rounds) on this device. Part of the result unlocks a random 256-bit vault key. Every note, folder name and attachment is encrypted with AES-256-GCM before it leaves this device. The server stores only ciphertext and a separately hashed login token, so it cannot read your notes or recover your password.</p>
                </div>
              </div>
            </>
          )}
          {tab === 'data' && (
            <>
              <h3>Import & export</h3>
              <Row label="Export everything" desc="Download a decrypted .zip of Markdown files and attachments. It opens in Obsidian or any editor. Store it somewhere safe.">
                <button className="btn" onClick={() => void exportZip()}>Export .zip</button>
              </Row>
              <Row label="Import files" desc="Markdown files (.md), a .zip export, or images.">
                <button className="btn" onClick={() => fileRef.current?.click()}>Choose files</button>
                <input ref={fileRef} type="file" multiple hidden accept=".md,.markdown,.txt,.zip,image/*,application/pdf"
                  onChange={(e) => { if (e.target.files?.length) void importFiles(e.target.files); e.target.value = ''; }} />
              </Row>
              <Row label="Import an Obsidian vault" desc="Select the vault folder. Hidden folders such as .obsidian are skipped.">
                <button className="btn" onClick={() => dirRef.current?.click()}>Choose folder</button>
                <input ref={dirRef} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) void importFiles(e.target.files); e.target.value = ''; }} />
              </Row>
              {usage && (
                <Row label="Storage" desc={`${usage.items} items · ${usage.blobs} attachments (encrypted size)`}>
                  <div className="usage">
                    <div className="usage-bar"><span style={{ width: `${Math.min(100, ((usage.itemBytes + usage.blobBytes) / usage.limitBytes) * 100)}%` }} /></div>
                    <small>{fmtBytes(usage.itemBytes + usage.blobBytes)} of {fmtBytes(usage.limitBytes)}</small>
                  </div>
                </Row>
              )}
            </>
          )}
          {tab === 'account' && (
            <>
              <h3>Account</h3>
              <Row label="Email"><span className="mono">{account?.email}</span></Row>
              <Row label="Sign out" desc="Removes all local data from this device.">
                <button className="btn" onClick={async () => {
                  try { await logout(); } catch (e) {
                    if ((e as Error).message === 'UNSYNCED' && await confirmDialog('Unsynced changes', 'Some changes have not reached the server yet. Signing out now will lose them.', { danger: true, confirmLabel: 'Sign out anyway' })) await logout(true);
                  }
                }}>Sign out</button>
              </Row>
              <Row label="Delete account" desc="Permanently deletes your account and all encrypted data from the server. This cannot be undone.">
                <button className="btn btn-danger" onClick={async () => {
                  const pw = await promptText('Delete account permanently', '', { password: true, danger: true, confirmLabel: 'Delete forever', message: 'Enter your password to confirm. Export your notes first if you want to keep them.' });
                  if (!pw) return;
                  try { await deleteAccount(pw); } catch (e) { toast((e as Error).message, 'error'); }
                }}>Delete account</button>
              </Row>
            </>
          )}
          {tab === 'about' && (
            <>
              <h3>About Vellum</h3>
              <p className="muted">An open, end-to-end encrypted Markdown notebook. Your notes are plain Markdown with [[wikilinks]], so you can always export and take them elsewhere.</p>
              <Row label="Sync status"><span>{get().sync}{get().lastSync ? ` · last synced ${new Date(get().lastSync!).toLocaleTimeString()}` : ''}</span></Row>
              <Row label="Encryption">AES-256-GCM · PBKDF2-SHA256 600k</Row>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
