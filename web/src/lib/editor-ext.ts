import { syntaxTree } from '@codemirror/language';
import { type Extension, type Range, EditorSelection } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { get } from '../store';
import { dirname, noteTitle, parseWikiTarget, resolveLink, basename, type Attachment } from './model';
import { linkIndex, tagCounts } from './derived';
import { attachmentUrl } from './vault';

export const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.75em', fontWeight: '700', lineHeight: '1.3' },
  { tag: t.heading2, fontSize: '1.45em', fontWeight: '700', lineHeight: '1.35' },
  { tag: t.heading3, fontSize: '1.22em', fontWeight: '650' },
  { tag: t.heading4, fontSize: '1.08em', fontWeight: '650' },
  { tag: [t.heading5, t.heading6], fontWeight: '650' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--text-faint)' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--text-faint)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.9em', color: 'var(--code-text)' },
  { tag: t.quote, color: 'var(--text-muted)' },
  { tag: t.processingInstruction, color: 'var(--text-faint)' },
  { tag: t.contentSeparator, color: 'var(--text-faint)' },
  { tag: t.list, color: 'var(--text)' },
  { tag: t.meta, color: 'var(--text-faint)' },
  // code block languages
  { tag: t.keyword, color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: t.comment, color: 'var(--text-faint)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-fn)' },
  { tag: [t.typeName, t.className], color: 'var(--syn-type)' },
  { tag: t.propertyName, color: 'var(--syn-prop)' },
]);

// ------------------------------------------------------------ widgets

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked && o.pos === this.pos; }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task';
    box.checked = this.checked;
    box.setAttribute('aria-label', this.checked ? 'Mark incomplete' : 'Mark complete');
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      const text = view.state.doc.sliceString(this.pos, this.pos + 3);
      const next = /\[[xX]\]/.test(text) ? '[ ]' : '[x]';
      view.dispatch({ changes: { from: this.pos, to: this.pos + 3, insert: next } });
    });
    return box;
  }
  ignoreEvent() { return false; }
}

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const d = document.createElement('span'); d.className = 'cm-bullet'; d.textContent = '•'; return d; }
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const d = document.createElement('span'); d.className = 'cm-hr'; return d; }
}

class ImageWidget extends WidgetType {
  constructor(readonly target: string) { super(); }
  eq(o: ImageWidget) { return o.target === this.target; }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-embed';
    const hit = resolveLink(this.target, linkIndex());
    if (hit?.type === 'attachment' && hit.mime.startsWith('image/')) {
      const img = document.createElement('img');
      img.alt = basename(hit.path);
      void attachmentUrl(hit as Attachment).then((u) => { if (u) img.src = u; });
      wrap.appendChild(img);
    } else {
      wrap.textContent = hit ? `📎 ${basename(hit.path)}` : `Missing: ${this.target}`;
      wrap.classList.add('cm-embed-missing');
    }
    return wrap;
  }
}

// ------------------------------------------------------------ live preview

const hide = Decoration.replace({});

function activeLines(view: EditorView): Set<number> {
  const out = new Set<number>();
  if (!view.hasFocus) return out;
  for (const r of view.state.selection.ranges) {
    const a = view.state.doc.lineAt(r.from).number;
    const b = view.state.doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out;
}

function build(view: EditorView, live: boolean): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const doc = view.state.doc;
  const active = activeLines(view);
  const isActive = (pos: number) => active.has(doc.lineAt(pos).number);
  const tree = syntaxTree(view.state);

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter: (node) => {
        const name = node.name;
        if (name === 'FencedCode' || name === 'CodeBlock') {
          for (let p = node.from; p <= node.to;) {
            const line = doc.lineAt(p);
            decos.push(Decoration.line({ class: 'cm-codeblock' }).range(line.from));
            p = line.to + 1;
          }
          return false;
        }
        if (name === 'Blockquote') {
          const first = doc.lineAt(node.from);
          const callout = /^>\s*\[!(\w+)\]/.exec(first.text);
          for (let p = node.from; p <= node.to;) {
            const line = doc.lineAt(p);
            const cls = callout ? `cm-blockquote cm-callout cm-callout-${callout[1].toLowerCase()}${line.from === first.from ? ' cm-callout-head' : ''}` : 'cm-blockquote';
            decos.push(Decoration.line({ class: cls }).range(line.from));
            p = line.to + 1;
          }
          if (callout && live && !isActive(first.from)) {
            const i = first.text.indexOf('[!');
            const j = first.text.indexOf(']', i) + 1;
            const end = first.text[j] === ' ' ? j + 1 : j;
            decos.push(hide.range(first.from + i, first.from + end));
          }
        }
        if (/^ATXHeading\d$/.test(name)) {
          decos.push(Decoration.line({ class: `cm-h cm-h${name.slice(-1)}` }).range(doc.lineAt(node.from).from));
        }
        if (name === 'TaskMarker') {
          const sel = view.state.selection.main;
          if (!(live && sel.from <= node.to && sel.to >= node.from && view.hasFocus)) {
            const checked = /x/i.test(doc.sliceString(node.from, node.to));
            decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(node.from, node.to));
            if (checked) {
              const line = doc.lineAt(node.from);
              if (node.to < line.to) decos.push(Decoration.mark({ class: 'cm-task-done' }).range(node.to, line.to));
            }
          }
          return;
        }
        if (!live) return;
        if (isActive(node.from)) return;
        if (name === 'HeaderMark') {
          const line = doc.lineAt(node.from);
          const end = Math.min(line.to, node.to + 1);
          if (node.from === line.from) decos.push(hide.range(node.from, end));
        } else if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
          decos.push(hide.range(node.from, node.to));
        } else if (name === 'CodeMark' && node.node.parent?.name === 'InlineCode') {
          decos.push(hide.range(node.from, node.to));
        } else if (name === 'QuoteMark') {
          const end = doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
          decos.push(hide.range(node.from, end));
        } else if (name === 'ListMark' && node.node.parent?.parent?.name === 'BulletList') {
          const next = node.node.nextSibling;
          if (next?.name === 'Task') decos.push(hide.range(node.from, Math.min(node.to + 1, next.from)));
          else decos.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
        } else if (name === 'HorizontalRule') {
          decos.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
        } else if (name === 'Link' || name === 'Image') {
          const n = node.node;
          const url = n.getChild('URL');
          const marks = n.getChildren('LinkMark');
          if (marks.length >= 2 && name === 'Link' && url) {
            decos.push(hide.range(marks[0].from, marks[0].to));
            decos.push(hide.range(marks[1].from, n.to));
            if (url) decos.push(Decoration.mark({ class: 'cm-extlink', attributes: { 'data-href': doc.sliceString(url.from, url.to) } }).range(marks[0].to, marks[1].from));
          }
          return false;
        }
      },
    });

    const text = doc.sliceString(from, to);
    // #tags
    for (const m of text.matchAll(/(^|[\s(])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu)) {
      const start = from + m.index! + m[1].length;
      const end = start + 1 + m[2].length;
      const nodeName = tree.resolveInner(start, 1).name;
      if (/Code|Comment|HeaderMark|URL/.test(nodeName)) continue;
      decos.push(Decoration.mark({ class: 'cm-tag', attributes: { 'data-tag': m[2].toLowerCase() } }).range(start, end));
    }
    // [[wikilinks]] and ![[embeds]]
    for (const m of text.matchAll(/(!?)\[\[([^\]\n]+?)\]\]/g)) {
      const start = from + m.index!;
      const end = start + m[0].length;
      const inner = tree.resolveInner(start + 1, 1).name;
      if (/Code|Comment/.test(inner)) continue;
      const link = parseWikiTarget(m[2], m[1] === '!');
      const isLineActive = isActive(start);
      if (live && !isLineActive && link.embed) {
        decos.push(Decoration.replace({ widget: new ImageWidget(link.target) }).range(start, end));
        continue;
      }
      const resolved = !!resolveLink(link.target, linkIndex());
      decos.push(Decoration.mark({
        class: 'cm-wikilink' + (resolved ? '' : ' cm-unresolved'),
        attributes: { 'data-target': link.target, ...(link.heading ? { 'data-heading': link.heading } : {}) },
      }).range(start, end));
      if (live && !isLineActive) {
        const openLen = m[1].length + 2;
        decos.push(hide.range(start, start + openLen));
        if (link.alias) decos.push(hide.range(start + openLen, start + openLen + m[2].indexOf('|') + 1));
        decos.push(hide.range(end - 2, end));
      }
    }
  }
  return Decoration.set(decos, true);
}

export function livePreview(live: () => boolean): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = build(view, live()); }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || u.transactions.some((tr) => tr.reconfigured)) {
          this.decorations = build(u.view, live());
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

// ------------------------------------------------------------ completion

export function wikiCompletion(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/!?\[\[[^\]\n]*$/);
  if (!m) return null;
  const from = m.from + m.text.indexOf('[[') + 2;
  const items = Object.values(get().items).filter((i) => i.type !== 'folder');
  const names = new Map<string, number>();
  for (const i of items) {
    const n = i.type === 'note' ? noteTitle(i.path) : basename(i.path);
    names.set(n.toLowerCase(), (names.get(n.toLowerCase()) ?? 0) + 1);
  }
  const activeId = get().activeId;
  return {
    from,
    validFor: /^[^\]|#\n]*$/,
    options: items.filter((i) => i.id !== activeId).map((i) => {
      const name = i.type === 'note' ? noteTitle(i.path) : basename(i.path);
      const ambiguous = (names.get(name.toLowerCase()) ?? 0) > 1;
      const insert = ambiguous ? i.path.replace(/\.md$/i, '') : name;
      return {
        label: name,
        detail: dirname(i.path) || undefined,
        type: i.type === 'note' ? 'text' : 'variable',
        boost: i.type === 'note' ? 1 : 0,
        apply: (view: EditorView, _c: unknown, f: number, t: number) => {
          const hasClose = view.state.doc.sliceString(t, t + 2) === ']]';
          view.dispatch({
            changes: { from: f, to: t, insert: insert + (hasClose ? '' : ']]') },
            selection: EditorSelection.cursor(f + insert.length + 2),
          });
        },
      };
    }),
  };
}

export function tagCompletion(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/(?:^|\s)#[\p{L}\p{N}_\-/]*$/u);
  if (!m) return null;
  const hashAt = m.from + m.text.indexOf('#');
  const line = ctx.state.doc.lineAt(hashAt);
  if (hashAt === line.from && /^#+\s?$/.test(ctx.state.doc.sliceString(line.from, ctx.pos))) {
    // Looks like the start of a heading — only suggest once a letter is typed.
    if (ctx.pos - hashAt < 2) return null;
  }
  const counts = tagCounts();
  if (!counts.size) return null;
  return {
    from: hashAt + 1,
    validFor: /^[\p{L}\p{N}_\-/]*$/u,
    options: [...counts].map(([label, n]) => ({ label, detail: String(n), type: 'keyword' })),
  };
}

// ------------------------------------------------------------ formatting commands

export function wrapSelection(view: EditorView, before: string, after = before) {
  const changes = view.state.changeByRange((r) => {
    const outer = view.state.sliceDoc(r.from - before.length, r.to + after.length);
    if (outer.startsWith(before) && outer.endsWith(after) && outer.length >= before.length + after.length) {
      return {
        changes: [{ from: r.from - before.length, to: r.from }, { from: r.to, to: r.to + after.length }],
        range: EditorSelection.range(r.from - before.length, r.to - before.length),
      };
    }
    return {
      changes: [{ from: r.from, insert: before }, { from: r.to, insert: after }],
      range: EditorSelection.range(r.from + before.length, r.to + before.length),
    };
  });
  view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
  view.focus();
  return true;
}

export function toggleLinePrefix(view: EditorView, prefix: string) {
  const { state } = view;
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) lines.add(l);
  }
  const changes = [];
  const strip = /^(#{1,6} |- \[[ xX]\] |- |\d+\. |> )/;
  for (const n of lines) {
    const line = state.doc.line(n);
    const m = strip.exec(line.text);
    if (m && m[0] === prefix) changes.push({ from: line.from, to: line.from + m[0].length });
    else changes.push({ from: line.from, to: line.from + (m ? m[0].length : 0), insert: prefix });
  }
  view.dispatch({ changes, userEvent: 'input' });
  view.focus();
  return true;
}

export function insertText(view: EditorView, text: string, cursorOffset = text.length) {
  const r = view.state.selection.main;
  view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: { anchor: r.from + cursorOffset }, userEvent: 'input' });
  view.focus();
  return true;
}

export function toggleTask(view: EditorView) {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const m = /^(\s*[-*+] )\[([ xX])\]/.exec(line.text);
  if (m) {
    const pos = line.from + m[1].length + 1;
    view.dispatch({ changes: { from: pos, to: pos + 1, insert: m[2] === ' ' ? 'x' : ' ' } });
  } else {
    const lm = /^(\s*)([-*+] )?/.exec(line.text)!;
    view.dispatch({ changes: { from: line.from + lm[1].length, to: line.from + lm[0].length, insert: '- [ ] ' } });
  }
  return true;
}
