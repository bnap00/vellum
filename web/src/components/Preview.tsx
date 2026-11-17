import { useEffect, useMemo, useRef } from 'react';
import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { linkIndex } from '../lib/derived';
import { basename, parseWikiTarget, resolveLink, slugify, type Attachment, type Note } from '../lib/model';
import { attachmentUrl } from '../lib/vault';
import { followLink, setActiveContent } from '../lib/actions';
import { set, useStore } from '../store';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const wikilink: TokenizerAndRendererExtension = {
  name: 'wikilink',
  level: 'inline',
  start: (src) => src.match(/!?\[\[/)?.index,
  tokenizer(src) {
    const m = /^(!?)\[\[([^\]\n]+?)\]\]/.exec(src);
    if (m) return { type: 'wikilink', raw: m[0], embed: m[1] === '!', inner: m[2] };
    return undefined;
  },
  renderer(tok) {
    const link = parseWikiTarget((tok as unknown as { inner: string }).inner, (tok as unknown as { embed: boolean }).embed);
    const hit = resolveLink(link.target, linkIndex());
    if (link.embed && hit?.type === 'attachment') {
      if (hit.mime.startsWith('image/')) return `<img class="embed-img" data-embed="${esc(hit.id)}" alt="${esc(link.alias ?? basename(hit.path))}">`;
      return `<a href="#" class="wikilink attachment" data-target="${esc(link.target)}">📎 ${esc(basename(hit.path))}</a>`;
    }
    const label = link.alias ?? (link.heading ? `${link.target} › ${link.heading}` : link.target);
    const cls = hit ? 'wikilink' : 'wikilink unresolved';
    return `<a href="#" class="${cls}" data-target="${esc(link.target)}"${link.heading ? ` data-heading="${esc(link.heading)}"` : ''}>${esc(label)}</a>`;
  },
};

const hashtag: TokenizerAndRendererExtension = {
  name: 'hashtag',
  level: 'inline',
  start(src) {
    const m = /(^|\s)#[\p{L}_\-/]/u.exec(src);
    return m ? m.index + m[1].length : undefined;
  },
  tokenizer(src) {
    const m = /^#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/u.exec(src);
    if (m) return { type: 'hashtag', raw: m[0], tag: m[1] };
    return undefined;
  },
  renderer(tok) {
    const tag = (tok as unknown as { tag: string }).tag;
    return `<a href="#" class="tag" data-tag="${esc(tag.toLowerCase())}">#${esc(tag)}</a>`;
  },
};

const highlight: TokenizerAndRendererExtension = {
  name: 'highlight',
  level: 'inline',
  start: (src) => src.indexOf('==') >= 0 ? src.indexOf('==') : undefined,
  tokenizer(src) {
    const m = /^==([^=\n]+)==/.exec(src);
    if (m) return { type: 'highlight', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
    return undefined;
  },
  renderer(tok) {
    return `<mark>${this.parser.parseInline((tok as Tokens.Generic).tokens ?? [])}</mark>`;
  },
};

const md = new Marked({ gfm: true, breaks: false });
md.use({
  extensions: [wikilink, hashtag, highlight],
  renderer: {
    heading({ tokens, depth, text }) {
      return `<h${depth} id="${esc(slugify(text))}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
  },
});

function renderMarkdown(src: string): string {
  let body = src;
  let front = '';
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (fm) {
    body = src.slice(fm[0].length);
    const rows = fm[1].split('\n').filter((l) => l.includes(':')).map((l) => {
      const i = l.indexOf(':');
      return `<tr><th>${esc(l.slice(0, i).trim())}</th><td>${esc(l.slice(i + 1).trim())}</td></tr>`;
    });
    if (rows.length) front = `<table class="properties">${rows.join('')}</table>`;
  }
  const html = front + (md.parse(body, { async: false }) as string);
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'form', 'iframe'] });
}

const CALLOUT_ICONS: Record<string, string> = {
  note: 'ℹ️', info: 'ℹ️', tip: '💡', hint: '💡', important: '❗', warning: '⚠️', caution: '⚠️', danger: '⛔', error: '⛔',
  success: '✅', check: '✅', question: '❓', faq: '❓', quote: '❝', example: '📋', todo: '☑️', abstract: '📄', summary: '📄', bug: '🐞',
};

export function Preview({ note }: { note: Note }) {
  const ref = useRef<HTMLDivElement>(null);
  const items = useStore((s) => s.items);
  const html = useMemo(() => renderMarkdown(note.content), [note.content, items]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    // Callouts: > [!type] Title
    root.querySelectorAll('blockquote').forEach((bq) => {
      const first = bq.querySelector('p');
      const m = first && /^\[!(\w+)\]([+-]?)\s*([^\n]*)/.exec(first.innerHTML);
      if (!m || !first) return;
      const type = m[1].toLowerCase();
      bq.classList.add('callout', `callout-${type}`);
      const title = document.createElement('div');
      title.className = 'callout-title';
      title.innerHTML = `<span>${CALLOUT_ICONS[type] ?? 'ℹ️'}</span> ${m[3] ? m[3].split('\n')[0] : type[0].toUpperCase() + type.slice(1)}`;
      first.innerHTML = first.innerHTML.replace(/^\[!\w+\][+-]?[^\n]*\n?/, '');
      if (!first.innerHTML.trim()) first.remove();
      bq.prepend(title);
    });
    // Tasks
    root.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb, i) => {
      cb.disabled = false;
      cb.dataset.task = String(i);
      cb.closest('li')?.classList.add('task');
      if (cb.checked) cb.closest('li')?.classList.add('done');
    });
    // External links: open safely; remote images blocked for privacy.
    root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
      if (/^https?:/i.test(a.getAttribute('href') ?? '')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    });
    root.querySelectorAll<HTMLImageElement>('img:not([data-embed])').forEach((img) => {
      const src = img.getAttribute('src') ?? '';
      if (/^https?:/i.test(src)) {
        const a = document.createElement('a');
        a.href = src; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.className = 'blocked-img';
        a.textContent = `🛡 Remote image blocked for privacy — ${img.alt || new URL(src).hostname}`;
        img.replaceWith(a);
      }
    });
    // Encrypted embeds
    root.querySelectorAll<HTMLImageElement>('img[data-embed]').forEach((img) => {
      const a = useStore.getState().items[img.dataset.embed!] as Attachment | undefined;
      if (a) void attachmentUrl(a).then((u) => { if (u) img.src = u; });
    });
  }, [html]);

  const onClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    const wl = el.closest('a.wikilink') as HTMLElement | null;
    if (wl) { e.preventDefault(); void followLink(wl.dataset.target!, wl.dataset.heading); return; }
    const tag = el.closest('a.tag') as HTMLElement | null;
    if (tag) { e.preventDefault(); set({ sideTab: 'search', searchQuery: `tag:${tag.dataset.tag}`, sidebarOpen: true, mobilePane: 'list' }); return; }
    const a = el.closest('a[href^="#"]') as HTMLAnchorElement | null;
    if (a && a.getAttribute('href')!.length > 1) {
      e.preventDefault();
      ref.current?.querySelector(`[id="${CSS.escape(a.getAttribute('href')!.slice(1))}"]`)?.scrollIntoView({ behavior: 'smooth' });
    }
    if (el instanceof HTMLInputElement && el.dataset.task) {
      const idx = Number(el.dataset.task);
      let n = -1;
      const next = note.content.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/gm, (m, pre: string, mark: string) => {
        n++;
        return n === idx ? `${pre}[${mark === ' ' ? 'x' : ' '}]` : m;
      });
      setActiveContent(note, next);
    }
  };

  return (
    <div className="preview markdown-body" ref={ref} onClick={onClick}>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
