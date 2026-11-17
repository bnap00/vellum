// Promise-based dialogs, context menus and toasts.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { useStore } from '../store';

interface Dialog {
  kind: 'prompt' | 'confirm';
  title: string;
  message?: ReactNode;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
  danger?: boolean;
  password?: boolean;
  resolve: (v: string | boolean | null) => void;
}
export interface MenuItem { label: string; icon?: ReactNode; onClick: () => void; danger?: boolean; divider?: boolean }

const useOverlay = create<{ dialog: Dialog | null; menu: { x: number; y: number; items: MenuItem[] } | null }>(() => ({ dialog: null, menu: null }));

export function promptText(title: string, value = '', opts: Partial<Dialog> = {}): Promise<string | null> {
  return new Promise((resolve) => useOverlay.setState({ dialog: { kind: 'prompt', title, value, ...opts, resolve: resolve as Dialog['resolve'] } }));
}
export function confirmDialog(title: string, message?: ReactNode, opts: Partial<Dialog> = {}): Promise<boolean> {
  return new Promise((resolve) => useOverlay.setState({ dialog: { kind: 'confirm', title, message, ...opts, resolve: (v) => resolve(!!v) } }));
}
export function openMenu(e: { clientX: number; clientY: number } | DOMRect, items: MenuItem[]) {
  const x = 'clientX' in e ? e.clientX : e.left;
  const y = 'clientY' in e ? e.clientY : e.bottom + 4;
  useOverlay.setState({ menu: { x, y, items } });
}

function DialogView({ d }: { d: Dialog }) {
  const [value, setValue] = useState(d.value ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    if (el) {
      el.focus();
      const dot = (d.value ?? '').lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 && !d.password ? dot : el.value.length);
    }
  }, [d]);
  const close = (v: string | boolean | null) => { useOverlay.setState({ dialog: null }); d.resolve(v); };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close(null)}>
      <form
        className="modal dialog"
        role="dialog"
        aria-modal="true"
        aria-label={d.title}
        onSubmit={(e) => { e.preventDefault(); close(d.kind === 'prompt' ? value : true); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } }}
      >
        <h2>{d.title}</h2>
        {d.message && <div className="dialog-msg">{d.message}</div>}
        {d.kind === 'prompt' && (
          <input ref={input} className="input" type={d.password ? 'password' : 'text'} value={value} placeholder={d.placeholder}
            onChange={(e) => setValue(e.target.value)} autoComplete={d.password ? 'current-password' : 'off'} />
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
          <button type="submit" className={`btn ${d.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus={d.kind === 'confirm'}>
            {d.confirmLabel ?? (d.kind === 'prompt' ? 'Save' : 'Confirm')}
          </button>
        </div>
      </form>
    </div>
  );
}

function MenuView({ m }: { m: { x: number; y: number; items: MenuItem[] } }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: m.x, y: m.y });
  useEffect(() => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(m.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(m.y, innerHeight - r.height - 8)) });
    el.querySelector<HTMLButtonElement>('button')?.focus();
    const close = (e: Event) => { if (!el.contains(e.target as Node)) useOverlay.setState({ menu: null }); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useOverlay.setState({ menu: null });
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const btns = [...el.querySelectorAll('button')];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus();
      }
    };
    setTimeout(() => { addEventListener('pointerdown', close); addEventListener('keydown', key); });
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', key); };
  }, [m]);
  return (
    <div className="menu" ref={ref} role="menu" style={{ left: pos.x, top: pos.y }}>
      {m.items.map((it, i) => (
        <div key={i}>
          {it.divider && <div className="menu-divider" />}
          <button role="menuitem" className={it.danger ? 'danger' : ''} onClick={() => { useOverlay.setState({ menu: null }); it.onClick(); }}>
            {it.icon}<span>{it.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}

export function Overlays() {
  const { dialog, menu } = useOverlay();
  const toast = useStore((s) => s.toast);
  return (
    <>
      {dialog && <DialogView d={dialog} />}
      {menu && <MenuView m={menu} />}
      {toast && <div key={toast.id} className={`toast ${toast.kind === 'error' ? 'toast-error' : ''}`} role="status">{toast.text}</div>}
    </>
  );
}
