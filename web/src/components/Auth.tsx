import { useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck, KeyRound, Loader2 } from 'lucide-react';
import { login, logout, register, unlock } from '../lib/vault';
import { passwordStrength } from '../lib/crypto';
import { useStore } from '../store';
import { Logo } from './Logo';

function PasswordInput(props: { value: string; onChange: (v: string) => void; placeholder: string; autoComplete: string; autoFocus?: boolean; id: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="pw-input">
      <input id={props.id} className="input" type={show ? 'text' : 'password'} value={props.value} placeholder={props.placeholder}
        autoComplete={props.autoComplete} autoFocus={props.autoFocus} onChange={(e) => props.onChange(e.target.value)} required />
      <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} tabIndex={-1}>
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

export function AuthScreen() {
  const registrationOpen = useStore((s) => s.registrationOpen);
  const [mode, setMode] = useState<'login' | 'register'>(registrationOpen ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const strength = passwordStrength(password);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (mode === 'register') {
      if (password.length < 10) return setError('Use at least 10 characters.');
      if (strength.score < 2) return setError('Choose a stronger password. A passphrase of 4 or more random words works well.');
      if (password !== confirm) return setError('Passwords do not match.');
      if (!ack) return setError('Please confirm you understand that your password cannot be recovered.');
    }
    setBusy(true);
    try {
      if (mode === 'register') await register(email, password);
      else await login(email, password);
    } catch (err) {
      setError((err as Error).message === 'The operation failed for an operation-specific reason' ? 'Incorrect password' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand"><Logo size={36} /><span>Vellum</span></div>
        <h1>{mode === 'login' ? 'Welcome back' : 'Create your encrypted vault'}</h1>
        <p className="auth-sub">
          {mode === 'login'
            ? 'Your notes are decrypted on this device. Your password is never sent to the server.'
            : 'Private notes, encrypted on your device before they sync. Not even the server can read them.'}
        </p>
        <form onSubmit={submit} className="auth-form">
          <label htmlFor="email">Email</label>
          <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
            autoComplete="username" autoFocus required placeholder="you@example.com" />
          <label htmlFor="pw">Password</label>
          <PasswordInput id="pw" value={password} onChange={setPassword} placeholder={mode === 'register' ? 'A long passphrase' : 'Your password'}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
          {mode === 'register' && (
            <>
              <div className="strength" data-score={password ? strength.score : -1}>
                <div className="strength-bar"><span /><span /><span /><span /><span /></div>
                <span>{password ? strength.label : 'Use 4+ random words, or 14+ mixed characters'}</span>
              </div>
              <label htmlFor="pw2">Confirm password</label>
              <PasswordInput id="pw2" value={confirm} onChange={setConfirm} placeholder="Repeat password" autoComplete="new-password" />
              <label className="check">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                <span>I understand that if I forget my password, <strong>my notes cannot be recovered</strong>.</span>
              </label>
            </>
          )}
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-lg" disabled={busy}>
            {busy ? <><Loader2 size={16} className="spin" /> {mode === 'login' ? 'Decrypting…' : 'Generating keys…'}</> : mode === 'login' ? 'Sign in' : 'Create vault'}
          </button>
        </form>
        {(registrationOpen || mode === 'register') && (
          <p className="auth-switch">
            {mode === 'login' ? 'New here?' : 'Already have a vault?'}{' '}
            <button className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
              {mode === 'login' ? 'Create an account' : 'Sign in'}
            </button>
          </p>
        )}
        <ul className="auth-points">
          <li><ShieldCheck size={15} /> AES-256-GCM end-to-end encryption</li>
          <li><KeyRound size={15} /> Zero-knowledge: 600k-round PBKDF2 key derivation</li>
          <li><Lock size={15} /> Works offline, self-hostable, open format</li>
        </ul>
      </div>
    </div>
  );
}

export function LockScreen() {
  const account = useStore((s) => s.account);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await unlock(password);
    } catch (err) {
      setError((err as Error).message || 'Incorrect password');
      setPassword('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth-page">
      <div className="auth-card lock-card">
        <div className="lock-icon"><Lock size={26} /></div>
        <h1>Vault locked</h1>
        <p className="auth-sub">{account?.email}</p>
        <form onSubmit={submit} className="auth-form">
          <PasswordInput id="unlock" value={password} onChange={setPassword} placeholder="Password" autoComplete="current-password" autoFocus />
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-lg" disabled={busy || !password}>
            {busy ? <><Loader2 size={16} className="spin" /> Unlocking…</> : 'Unlock'}
          </button>
        </form>
        <p className="auth-switch">
          <button className="link" onClick={() => { if (confirm('Sign out and remove local data from this device? Unsynced changes will be lost.')) void logout(true); }}>
            Sign out of this device
          </button>
        </p>
      </div>
    </div>
  );
}
