import type { EditorView } from '@codemirror/view';

/** The editor of the currently open note, if one is mounted (used by "insert into note"). */
export const editorRef: { view: EditorView | null; noteId: string | null } = { view: null, noteId: null };
