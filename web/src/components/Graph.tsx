import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Crosshair } from 'lucide-react';
import { set, useStore } from '../store';
import { linkGraph, noteMeta } from '../lib/derived';
import { noteTitle, type Note } from '../lib/model';
import { openNote } from '../lib/actions';

interface N { id: string; label: string; x: number; y: number; vx: number; vy: number; deg: number; fixed?: boolean; tags: string[] }

/** Force-directed graph on canvas (no dependencies). */
export function Graph() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const items = useStore((s) => s.items);
  const activeId = useStore((s) => s.activeId);
  const [showOrphans, setShowOrphans] = useState(true);
  const [filter, setFilter] = useState('');
  const resetView = useRef<() => void>(() => {});

  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext('2d')!;
    const g = linkGraph();
    const notes = Object.values(items).filter((i): i is Note => i.type === 'note');
    const nodes = new Map<string, N>();
    const edges: [N, N][] = [];
    const f = filter.trim().toLowerCase();
    const R = Math.sqrt(notes.length) * 30 + 50;
    for (const n of notes) {
      if (f && !n.path.toLowerCase().includes(f) && !noteMeta(n.id, n.content).tags.some((t) => t.includes(f.replace(/^#/, '')))) continue;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * R;
      nodes.set(n.id, { id: n.id, label: noteTitle(n.path), x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0, deg: 0, tags: noteMeta(n.id, n.content).tags });
    }
    for (const [from, tos] of g) {
      const a = nodes.get(from);
      if (!a) continue;
      for (const to of tos) {
        const b = nodes.get(to);
        if (b) { edges.push([a, b]); a.deg++; b.deg++; }
      }
    }
    if (!showOrphans) for (const [id, n] of nodes) if (n.deg === 0 && id !== activeId) nodes.delete(id);
    const list = [...nodes.values()];

    const style = getComputedStyle(document.documentElement);
    const col = (v: string) => style.getPropertyValue(v).trim();
    const colors = { node: col('--text-muted'), accent: col('--accent'), edge: col('--border-strong'), text: col('--text'), bg: col('--bg') };

    let w = 0, h = 0, dpr = 1;
    let scale = 1, ox = 0, oy = 0;
    let hover: N | null = null;
    let drag: N | null = null;
    let panning: { x: number; y: number; ox: number; oy: number } | null = null;
    let alpha = 1;
    let raf = 0;
    let moved = false;
    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = w * dpr; cv.height = h * dpr;
      alpha = Math.max(alpha, 0.1);
    };
    resize();
    const ro = new ResizeObserver(() => { resize(); kick(); });
    ro.observe(cv);

    const toWorld = (sx: number, sy: number) => ({ x: (sx - w / 2 - ox) / scale, y: (sy - h / 2 - oy) / scale });
    const hit = (sx: number, sy: number) => {
      const p = toWorld(sx, sy);
      let best: N | null = null;
      let bd = Infinity;
      for (const n of list) {
        const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
        const r = radius(n) + 4 / scale;
        if (d < r * r && d < bd) { best = n; bd = d; }
      }
      return best;
    };
    const radius = (n: N) => 3.5 + Math.sqrt(n.deg) * 2;

    const step = () => {
      const k = 0.08 * alpha;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        for (let j = i + 1; j < list.length; j++) {
          const b = list[j];
          let dx = a.x - b.x, dy = a.y - b.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) { dx = Math.random(); dy = Math.random(); d2 = 1; }
          if (d2 > 160000) continue;
          const force = 900 / d2;
          const d = Math.sqrt(d2);
          a.vx += (dx / d) * force * k; a.vy += (dy / d) * force * k;
          b.vx -= (dx / d) * force * k; b.vy -= (dy / d) * force * k;
        }
        a.vx -= a.x * 0.004 * alpha; a.vy -= a.y * 0.004 * alpha;
      }
      for (const [a, b] of edges) {
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - 70) * 0.02 * alpha;
        a.vx += (dx / d) * f; a.vy += (dy / d) * f;
        b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
      for (const n of list) {
        if (n === drag) { n.vx = n.vy = 0; continue; }
        n.vx *= 0.6; n.vy *= 0.6;
        n.x += n.vx; n.y += n.vy;
      }
      alpha *= 0.985;
    };

    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.translate(w / 2 + ox, h / 2 + oy);
      ctx.scale(scale, scale);
      const focus = hover ?? null;
      const neighbors = new Set<string>();
      if (focus) for (const [a, b] of edges) { if (a === focus) neighbors.add(b.id); if (b === focus) neighbors.add(a.id); }
      ctx.lineWidth = 1 / scale;
      for (const [a, b] of edges) {
        const on = focus && (a === focus || b === focus);
        ctx.strokeStyle = on ? colors.accent : colors.edge;
        ctx.globalAlpha = focus && !on ? 0.25 : on ? 0.9 : 0.6;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      for (const n of list) {
        const isActive = n.id === activeId;
        const on = !focus || n === focus || neighbors.has(n.id);
        ctx.globalAlpha = on ? 1 : 0.25;
        ctx.fillStyle = isActive || n === focus ? colors.accent : colors.node;
        ctx.beginPath(); ctx.arc(n.x, n.y, radius(n), 0, Math.PI * 2); ctx.fill();
        if (isActive) { ctx.strokeStyle = colors.accent; ctx.lineWidth = 2 / scale; ctx.beginPath(); ctx.arc(n.x, n.y, radius(n) + 3, 0, Math.PI * 2); ctx.stroke(); }
      }
      const showLabels = scale > 0.7 || list.length < 60;
      ctx.font = `${12 / Math.max(scale, 0.8)}px var(--font-ui, system-ui)`;
      ctx.textAlign = 'center';
      for (const n of list) {
        const on = n === focus || neighbors.has(n.id) || n.id === activeId;
        if (!showLabels && !on) continue;
        ctx.globalAlpha = focus && !on ? 0.2 : on ? 1 : 0.75;
        ctx.fillStyle = colors.text;
        ctx.fillText(n.label.length > 32 ? n.label.slice(0, 30) + '…' : n.label, n.x, n.y + radius(n) + 13 / Math.max(scale, 0.8));
      }
      ctx.globalAlpha = 1;
    };

    const loop = () => {
      if (alpha > 0.005) step();
      draw();
      raf = alpha > 0.005 || drag || panning ? requestAnimationFrame(loop) : 0;
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };
    // Pre-settle a bit so it doesn't explode on open.
    for (let i = 0; i < 120; i++) step();
    const fit = () => {
      if (!list.length) return;
      const xs = list.map((n) => n.x), ys = list.map((n) => n.y);
      const bw = Math.max(...xs) - Math.min(...xs) + 120, bh = Math.max(...ys) - Math.min(...ys) + 120;
      scale = Math.min(1.4, Math.max(0.2, Math.min(w / bw, h / bh)));
      ox = -((Math.max(...xs) + Math.min(...xs)) / 2) * scale;
      oy = -((Math.max(...ys) + Math.min(...ys)) / 2) * scale;
    };
    fit();
    resetView.current = () => { fit(); kick(); };
    kick();

    const pos = (e: PointerEvent | WheelEvent) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; scale: number } | null = null;
    const down = (e: PointerEvent) => {
      cv.setPointerCapture(e.pointerId);
      const p = pos(e);
      pointers.set(e.pointerId, p);
      moved = false;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), scale };
        drag = null; panning = null;
        return;
      }
      const n = hit(p.x, p.y);
      if (n) { drag = n; alpha = Math.max(alpha, 0.3); } else panning = { x: p.x, y: p.y, ox, oy };
      kick();
    };
    const move = (e: PointerEvent) => {
      const p = pos(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        scale = Math.min(4, Math.max(0.15, pinch.scale * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d)));
        kick();
        return;
      }
      if (drag) { const wp = toWorld(p.x, p.y); drag.x = wp.x; drag.y = wp.y; moved = true; alpha = Math.max(alpha, 0.3); kick(); }
      else if (panning) { ox = panning.ox + p.x - panning.x; oy = panning.oy + p.y - panning.y; moved = moved || Math.abs(p.x - panning.x) + Math.abs(p.y - panning.y) > 3; kick(); }
      else {
        const n = hit(p.x, p.y);
        if (n !== hover) { hover = n; cv.style.cursor = n ? 'pointer' : 'grab'; kick(); }
      }
    };
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      const p = pos(e);
      if (drag && !moved) openNote(drag.id);
      else if (!drag && !moved && e.pointerType !== 'mouse') { const n = hit(p.x, p.y); if (n) openNote(n.id); }
      drag = null; panning = null;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = pos(e);
      const before = toWorld(p.x, p.y);
      scale = Math.min(4, Math.max(0.15, scale * Math.exp(-e.deltaY * 0.0015)));
      ox = p.x - w / 2 - before.x * scale;
      oy = p.y - h / 2 - before.y * scale;
      kick();
    };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      cv.removeEventListener('pointerdown', down);
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerup', up);
      cv.removeEventListener('pointercancel', up);
      cv.removeEventListener('wheel', wheel);
    };
  }, [items, activeId, showOrphans, filter]);

  return (
    <section className="graph-pane" aria-label="Graph view">
      <header className="note-header">
        <button className="icon-btn" aria-label="Close graph" onClick={() => set({ view: 'note', mobilePane: useStore.getState().activeId ? 'note' : 'list' })}><ArrowLeft size={18} /></button>
        <div className="crumbs"><span className="crumb current">Graph view</span></div>
        <input className="input graph-filter" placeholder="Filter by path or #tag" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter graph" />
        <label className="check small"><input type="checkbox" checked={showOrphans} onChange={(e) => setShowOrphans(e.target.checked)} /> Orphans</label>
        <button className="icon-btn" aria-label="Reset view" title="Reset view" onClick={() => resetView.current()}><Crosshair size={17} /></button>
      </header>
      <canvas ref={canvas} className="graph-canvas" />
    </section>
  );
}
