export const WELCOME_NOTES = [
  {
    path: 'Welcome.md',
    content: `Your notes are **end-to-end encrypted**. They are encrypted on this device before they are synced, so the server only stores ciphertext. Nobody but you can read them, including whoever runs the server.

> [!warning] Keep your password safe
> Vellum never sees your password, so it **cannot be reset**. If you lose it, your notes are gone. Use **Settings → Export** for an offline backup.

## The basics
- Write in **Markdown**. Switch between *edit*, *preview* and *split* with \`Ctrl/⌘ E\`.
- Link notes with double brackets, like [[Getting started]]. Type \`[[\` to get suggestions.
- Tag notes with hashtags, like #ideas or #projects/vellum.
- Paste or drag an image into a note to attach it. Attachments are encrypted too.
- See how your notes connect in the **graph view**.

## Keyboard
| Action | Shortcut |
| --- | --- |
| Quick switcher | \`Ctrl/⌘ O\` |
| Command palette | \`Ctrl/⌘ P\` |
| New note | \`Ctrl/⌘ Alt N\` |
| Today's daily note | \`Ctrl/⌘ Alt D\` |
| Toggle preview | \`Ctrl/⌘ E\` |
| Search all notes | \`Ctrl/⌘ Shift F\` |
| Lock vault | \`Ctrl/⌘ Shift L\` |
`,
  },
  {
    path: 'Getting started.md',
    content: `This note links back to [[Welcome]]. Open the **backlinks** panel on the right to see it.

## Tasks
- [x] Create an encrypted vault
- [ ] Write your first note
- [ ] Try the graph view
- [ ] Install Vellum as an app (browser menu → *Install*)

## Folders
Drag notes onto folders in the sidebar, or use the \`⋯\` menu to move them. Renaming a note updates every \`[[link]]\` that points to it.

#guide
`,
  },
];
