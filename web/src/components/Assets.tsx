import { useEffect, useMemo, useState } from 'react';
import {
  X, ImageOff, EyeOff, Eye, Trash2, Copy, CornerDownLeft, RotateCcw, Paperclip, FileText, Image as ImageIcon, Check,
} from 'lucide-react';
import { set, useStore } from '../store';
import { basename, dirname, noteTitle, type Attachment, type Item } from '../lib/model';
import { attachmentUrl } from '../lib/vault';
import { copyEmbed, hiddenAttachments, insertIntoNote, isUsed, markOrphansSeen, setKeep, unusedAttachments } from '../lib/assets';
import { deletePermanently, emptyTrash, restoreItem, trashItems } from '../lib/actions';
import { confirmDialog } from './overlays';

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const TRASH_DAYS = 30;

function Thumb({ a }: { a: Attachment }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (a.mime.startsWith('image/')) void attachmentUrl(a).then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [a.blobId, a.mime]);
  if (url) return <img className="asset-thumb" src={url} alt="" />;
  return <div className="asset-thumb icon">{a.mime.startsWith('image/') ? <ImageIcon size={20} /> : <Paperclip size={20} />}</div>;
}

type Tab = 'unused' | 'hidden' | 'trash';

export function AssetsDialog() {
  const tab = useStore((s) => s.assets);
  const items = useStore((s) => s.items);
  const trash = useStore((s) => s.trash);
  const hasNote = useStore((s) => !!s.activeId && s.items[s.activeId]?.type === 'note');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const tick = useMinuteTick();
  useEffect(() => setSelected(new Set()), [tab]);
  useEffect(() => { if (tab === 'unused') void markOrphansSeen(); }, [tab]);

  const rows: Item[] = useMemo(() => {
    void items; void tick;
    if (tab === 'unused') return unusedAttachments();
    if (tab === 'hidden') return hiddenAttachments();
    return Object.values(trash).sort((a, b) => ((b as Attachment).trashed ?? 0) - ((a as Attachment).trashed ?? 0));
  }, [tab, items, trash, tick]);
  if (!tab) return null;

  const close = () => set({ assets: null });
  const counts = { unused: unusedAttachments().length, hidden: hiddenAttachments().length, trash: Object.keys(trash).length };
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const chosen = rows.filter((r) => selected.has(r.id));
  const totalSize = rows.reduce((n, r) => n + (r.type === 'attachment' ? r.size : 0), 0);

  const permanent = async (list: Item[]) => {
    if (!list.length) return;
    const ok = await confirmDialog(
      list.length === 1 ? `Permanently delete “${label(list[0])}”?` : `Permanently delete ${list.length} items?`,
      'This removes them from every device and from the server. It cannot be undone.',
      { danger: true, confirmLabel: 'Delete permanently' },
    );
    if (!ok) return;
    for (const it of list) await deletePermanently(it);
    setSelected(new Set());
  };

  const tabs: [Tab, React.ReactNode, string][] = [
    ['unused', <ImageOff size={15} />, 'Unused'], ['hidden', <EyeOff size={15} />, 'Hidden'], ['trash', <Trash2 size={15} />, 'Trash'],
  ];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="modal assets" role="dialog" aria-modal="true" aria-label="Attachments and trash">
        <header className="assets-head">
          <div className="assets-tabs" role="tablist">
            {tabs.map(([k, ic, name]) => (
              <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => set({ assets: k })}>
                {ic}<span>{name}</span>{counts[k] > 0 && <span className="count">{counts[k]}</span>}
              </button>
            ))}
          </div>
          <button className="icon-btn" aria-label="Close" onClick={close}><X size={18} /></button>
        </header>
        <p className="assets-hint">
          {tab === 'unused' && 'Attachments no note links to. Insert them somewhere, hide the ones you want to keep, or move them to the trash.'}
          {tab === 'hidden' && 'Attachments you chose to keep. They never show up as unused.'}
          {tab === 'trash' && `Deleted notes and attachments. They are removed for good ${TRASH_DAYS} days after deletion.`}
        </p>
        {rows.length > 0 && (
          <div className="assets-bulk">
            <label className="check small"><input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} /> Select all</label>
            <span className="muted">{rows.length} item{rows.length === 1 ? '' : 's'}{totalSize ? ` · ${fmtBytes(totalSize)}` : ''}</span>
            <span className="grow" />
            {chosen.length > 0 && tab === 'unused' && <>
              <button className="btn btn-sm" onClick={() => { chosen.forEach((r) => setKeep(r as Attachment, true)); setSelected(new Set()); }}><EyeOff size={14} /> Hide {chosen.length}</button>
              <button className="btn btn-sm" onClick={() => { chosen.forEach((r) => trashItems(r)); setSelected(new Set()); }}><Trash2 size={14} /> Trash {chosen.length}</button>
            </>}
            {chosen.length > 0 && tab === 'hidden' && (
              <button className="btn btn-sm" onClick={() => { chosen.forEach((r) => setKeep(r as Attachment, false)); setSelected(new Set()); }}><Eye size={14} /> Unhide {chosen.length}</button>
            )}
            {chosen.length > 0 && tab === 'trash' && <>
              <button className="btn btn-sm" onClick={() => { chosen.forEach((r) => restoreItem(r)); setSelected(new Set()); }}><RotateCcw size={14} /> Restore {chosen.length}</button>
              <button className="btn btn-sm btn-danger" onClick={() => void permanent(chosen)}>Delete {chosen.length}</button>
            </>}
            {chosen.length === 0 && tab === 'trash' && (
              <button className="btn btn-sm btn-danger" onClick={async () => {
                if (await confirmDialog('Empty trash?', `Permanently delete all ${rows.length} items in the trash. This cannot be undone.`, { danger: true, confirmLabel: 'Empty trash' })) await emptyTrash();
              }}>Empty trash</button>
            )}
          </div>
        )}
        <div className="assets-list">
          {rows.length === 0 && (
            <div className="assets-empty">
              <Check size={22} />
              <p>{tab === 'unused' ? 'No unused attachments. Everything is in use.' : tab === 'hidden' ? 'No hidden attachments.' : 'Trash is empty.'}</p>
            </div>
          )}
          {rows.map((r) => (
            <div key={r.id} className={`asset-row ${selected.has(r.id) ? 'selected' : ''}`}>
              <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${label(r)}`} />
              {r.type === 'attachment' ? <Thumb a={r} /> : <div className="asset-thumb icon"><FileText size={20} /></div>}
              <div className="asset-info">
                <div className="asset-name" title={r.path}>{label(r)}</div>
                <div className="asset-meta">
                  {dirname(r.path) && <span>{dirname(r.path)}</span>}
                  {r.type === 'attachment' && <span>{fmtBytes(r.size)}</span>}
                  {tab === 'trash' && r.type !== 'folder' && r.trashed
                    ? <span>deleted {fmtDate(r.trashed)} · {Math.max(0, TRASH_DAYS - Math.floor((Date.now() - r.trashed) / 86400_000))} days left</span>
                    : <span>added {fmtDate(r.created)}</span>}
                  {tab === 'hidden' && r.type === 'attachment' && isUsed(r) && <span className="in-use">in use</span>}
                </div>
              </div>
              <div className="asset-actions">
                {tab !== 'trash' && r.type === 'attachment' && <>
                  <button className="btn btn-sm" disabled={!hasNote} title={hasNote ? 'Insert into the open note' : 'Open a note first'} onClick={() => insertIntoNote(r)}><CornerDownLeft size={14} /><span>Insert</span></button>
                  <button className="icon-btn" title="Copy embed code" aria-label="Copy embed code" onClick={() => void copyEmbed(r)}><Copy size={15} /></button>
                  {tab === 'unused'
                    ? <button className="icon-btn" title="Hide (keep this file)" aria-label="Hide" onClick={() => setKeep(r, true)}><EyeOff size={15} /></button>
                    : <button className="icon-btn" title="Unhide" aria-label="Unhide" onClick={() => setKeep(r, false)}><Eye size={15} /></button>}
                  <button className="icon-btn danger" title="Move to trash" aria-label="Move to trash" onClick={() => trashItems(r)}><Trash2 size={15} /></button>
                </>}
                {tab === 'trash' && <>
                  <button className="btn btn-sm" onClick={() => restoreItem(r)}><RotateCcw size={14} /><span>Restore</span></button>
                  <button className="icon-btn danger" title="Delete permanently" aria-label="Delete permanently" onClick={() => void permanent([r])}><Trash2 size={15} /></button>
                </>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const label = (i: Item) => (i.type === 'note' ? noteTitle(i.path) : basename(i.path));

/** One-time nudge pointing at the ribbon/header button when new orphans are found. */
export function OrphanNotice() {
  const n = useStore((s) => s.orphanNotice);
  if (!n) return null;
  return (
    <div className="orphan-notice" role="status">
      <div className="orphan-notice-text">
        <strong>{n === 1 ? 'New unused attachment' : `${n} new unused attachments`}</strong>
        <span>No note links to {n === 1 ? 'it' : 'them'}. Review to keep or delete.</span>
      </div>
      <div className="orphan-notice-actions">
        <button className="btn btn-sm" onClick={() => void markOrphansSeen()}>Dismiss</button>
        <button className="btn btn-sm btn-primary" onClick={() => set({ assets: 'unused' })}>Review</button>
      </div>
    </div>
  );
}

/** Live count for the badge. */
/** Re-render every minute so attachments leaving the 5-minute grace period show up. */
function useMinuteTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 60_000); return () => clearInterval(t); }, []);
  return tick;
}

export function useUnusedCount() {
  const items = useStore((s) => s.items);
  const synced = useStore((s) => s.synced);
  const tick = useMinuteTick();
  return useMemo(() => { void items; void tick; return synced ? unusedAttachments().length : 0; }, [items, synced, tick]);
}
