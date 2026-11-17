import { useEffect, useRef } from 'react';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView, keymap, drawSelection, highlightActiveLine, lineNumbers, placeholder, dropCursor, rectangularSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, indentOnInput, bracketMatching } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { mdHighlight, livePreview, wikiCompletion, tagCompletion, wrapSelection, toggleTask, insertText } from '../lib/editor-ext';
import { addAttachment } from '../lib/vault';
import { editorRef } from '../lib/editor-ref';
import { followLink } from '../lib/actions';
import { get, set, toast, useStore } from '../store';
import type { Note } from '../lib/model';

interface Props {
  note: Note;
  onChange: (content: string) => void;
  onView?: (view: EditorView | null) => void;
}

const lineNumbersComp = new Compartment();
const spellComp = new Compartment();

async function attachFiles(view: EditorView, files: File[], pos: number) {
  const links: string[] = [];
  for (const f of files) {
    try {
      const a = await addAttachment(f);
      const name = a.path.split('/').pop()!;
      links.push(a.mime.startsWith('image/') ? `![[${name}]]` : `[[${name}]]`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }
  if (links.length) {
    const text = links.join('\n');
    view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } });
  }
}

export function Editor({ note, onChange, onView }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lastEmitted = useRef(note.content);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const settings = useStore((s) => s.settings);
  const focusLine = useStore((s) => s.focusLine);

  // Create the view once per note id.
  useEffect(() => {
    const s = get().settings;
    const state = EditorState.create({
      doc: note.content,
      extensions: [
        lineNumbersComp.of(s.lineNumbers ? lineNumbers() : []),
        spellComp.of(EditorView.contentAttributes.of({ spellcheck: String(s.spellcheck), autocorrect: 'on', autocapitalize: 'sentences' })),
        history(),
        drawSelection(),
        dropCursor(),
        rectangularSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        EditorView.lineWrapping,
        markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true }),
        syntaxHighlighting(mdHighlight),
        livePreview(() => true),
        placeholder('Start writing…  Type [[ to link a note, # for tags.'),
        autocompletion({ override: [wikiCompletion, tagCompletion], icons: false, activateOnTyping: true }),
        keymap.of([
          { key: 'Mod-b', run: (v) => wrapSelection(v, '**') },
          { key: 'Mod-i', run: (v) => wrapSelection(v, '*') },
          { key: 'Mod-Shift-x', run: (v) => wrapSelection(v, '~~') },
          { key: 'Mod-`', run: (v) => wrapSelection(v, '`') },
          { key: 'Mod-k', run: (v) => wrapSelection(v, '[[', ']]') },
          { key: 'Mod-Enter', run: toggleTask },
          { key: 'Mod-Shift-h', run: (v) => wrapSelection(v, '==') },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const text = u.state.doc.toString();
            lastEmitted.current = text;
            onChangeRef.current(text);
          }
        }),
        EditorView.domEventHandlers({
          mousedown(e, v) {
            const tagEl = (e.target as HTMLElement).closest('.cm-tag') as HTMLElement | null;
            if (tagEl && (e.metaKey || e.ctrlKey || !v.hasFocus)) {
              e.preventDefault();
              set({ sideTab: 'search', searchQuery: `tag:${tagEl.dataset.tag}`, sidebarOpen: true, mobilePane: 'list' });
              return true;
            }
            const el = (e.target as HTMLElement).closest('.cm-wikilink, .cm-extlink') as HTMLElement | null;
            if (!el) return false;
            const pos = v.posAtDOM(el);
            const line = v.state.doc.lineAt(pos).number;
            const cursorLine = v.state.doc.lineAt(v.state.selection.main.head).number;
            const rendered = !v.hasFocus || line !== cursorLine;
            if (!(e.metaKey || e.ctrlKey || rendered)) return false;
            e.preventDefault();
            if (el.dataset.href) window.open(el.dataset.href, '_blank', 'noopener,noreferrer');
            else void followLink(el.dataset.target!, el.dataset.heading);
            return true;
          },
          paste(e, v) {
            const files = [...(e.clipboardData?.files ?? [])];
            if (!files.length) return false;
            e.preventDefault();
            void attachFiles(v, files, v.state.selection.main.head);
            return true;
          },
          drop(e, v) {
            const files = [...(e.dataTransfer?.files ?? [])];
            if (!files.length) return false;
            e.preventDefault();
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
            void attachFiles(v, files, pos);
            return true;
          },
        }),
      ],
    });
    const v = new EditorView({ state, parent: host.current! });
    view.current = v;
    editorRef.view = v;
    editorRef.noteId = note.id;
    lastEmitted.current = note.content;
    onView?.(v);
    if (!note.content.trim() || Date.now() - note.created < 3000) {
      v.focus();
      v.dispatch({ selection: { anchor: v.state.doc.length } });
    }
    return () => {
      onView?.(null);
      if (editorRef.view === v) { editorRef.view = null; editorRef.noteId = null; }
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id]);

  // External content changes (sync from another device, link rewrites).
  useEffect(() => {
    const v = view.current;
    if (!v || note.content === lastEmitted.current) return;
    const cur = v.state.doc.toString();
    if (cur === note.content) return;
    const head = Math.min(v.state.selection.main.head, note.content.length);
    lastEmitted.current = note.content;
    v.dispatch({ changes: { from: 0, to: cur.length, insert: note.content }, selection: { anchor: head } });
  }, [note.content]);

  useEffect(() => {
    view.current?.dispatch({
      effects: [
        lineNumbersComp.reconfigure(settings.lineNumbers ? lineNumbers() : []),
        spellComp.reconfigure(EditorView.contentAttributes.of({ spellcheck: String(settings.spellcheck), autocorrect: 'on', autocapitalize: 'sentences' })),
      ],
    });
  }, [settings.lineNumbers, settings.spellcheck]);

  useEffect(() => {
    const v = view.current;
    if (!v || !focusLine || focusLine.id !== note.id) return;
    const line = v.state.doc.line(Math.min(focusLine.line + 1, v.state.doc.lines));
    v.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 40 }) });
    v.focus();
  }, [focusLine, note.id]);

  return <div className="editor-host" ref={host} />;
}

export { insertText };
