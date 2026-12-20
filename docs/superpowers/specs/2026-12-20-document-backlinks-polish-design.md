# Document backlinks polish

Status: approved 2026-12-20. Follow-up to `2026-12-20-document-backlinks-design.md`.

## Intent

Clear the small issues left from the first release of document backlinks.

## Changes

1. **Grey style after undo/redo/restore (Web).** Re-apply `cookie-link-missing` to chips whose target is gone whenever the editor's blocks are re-rendered (undo, redo, history restore). This stays in the lazy link chunk (`documentLinkStatus.js` / `DocumentLinks.vue`), not in `DocumentEditor.vue`.
2. **Double-click (Web).** A plain single click on a chip still opens the item, after a ~250 ms delay. A second click in that window cancels opening, so double-click selects text for editing. Cmd/Ctrl/middle click open immediately, as before. Deleted chips toast immediately.
3. **Popup follows the page (Web).** The `[[` popup repositions to the caret on scroll (any scroll container, capture phase) and window resize, and closes if the caret scrolls out of view.
4. **Skip unchanged link sets (Worker).** `replaceDocumentLinks` compares the new link set with the stored rows and does nothing when they're equal (same type/id/date set). Otherwise it applies the change (delete+insert as today, or a minimal diff — builder's call).
5. **Icons on older engines (Web).** Each chip `::before` gets a plain `content: '📄';` line before the `content: '📄' / '';` alt-text line.

Not changed: a link to a deleted (trashed) email keeps counting as deleted — Cookie has no Trash and `/inbox?open=` can't open a deleted message.

## Approaches

For item 2, plain clicks placing the caret with Cmd/Ctrl-click to open (Google Docs-style) was considered and rejected: it changes the approved "clicking the chip opens the item". The delayed single click keeps it.

## Constraints

- Cookie-Web bundle budgets (measured the Vercel way): DocumentEditor 1,003,242 / 1,003,500. No new code in `DocumentEditor.vue`'s static graph.
- Before pushing Cookie-Web run `npm run format:check && npm run lint && npm run knip && npm run test:coverage && npm run build` and the e2e spec `e2e/document-backlinks.spec.js`.
- Worker: `npm test`, lint, typecheck.
