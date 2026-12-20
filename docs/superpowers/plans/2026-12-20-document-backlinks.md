# Document backlinks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `[[` autocomplete in documents that inserts links to documents, emails, tasks and calendar events, plus "Linked from" / "Mentioned in" backlink lists on every target.

**Architecture:** Links are plain `<a href>` anchors with in-app relative URLs. `cookie-web-tasks` parses them out of `blocks` on every document write into a `document_links` table and serves two read endpoints. Cookie-Web adds the trigger + popup in the Editor.js editor, chip styling/click handling, and a shared lazily loaded `DocumentMentions` panel mounted in four places.

**Tech Stack:** Vue 3 + Pinia + Editor.js + Vitest + Playwright (Cookie-Web); Cloudflare Workers + postgres.js + Vitest (Cookie-Worker); Blume MDX (Cookie-Docs).

**Spec:** `docs/superpowers/specs/2026-12-20-document-backlinks-design.md` (Cookie-Web). Read it before any task.

## Global Constraints

- Link hrefs, exactly: `/documents/<uuid>`, `/inbox?open=<uuid>`, `/tasks?task=<id>`, `/calendar?date=<YYYY-MM-DD>&event=<id>`. Ids in query params are written with `encodeURIComponent`.
- Accepted ids: documents and emails are UUIDs; task and event ids (after decoding) are 1–512 chars with no whitespace, control chars, `/`, `\`, `<`, `>`, `"`, `'`, `` ` ``.
- Event links point at **one occurrence**: `event` is the occurrence id exactly as `/calendar-events` returns it; `date` is its date.
- Autocomplete: opens at `[[` + ≥ 2 chars; ≤ 8 results; search uses `mode=keyword`; debounce 150 ms; events from today −90 to +90 days.
- Link index cap: 500 links per document; self-links dropped.
- New Web UI (popup, mentions panel) is loaded with `defineAsyncComponent` / dynamic `import()`; no new feature logic in Pinia stores (bundle budget is measured on Vercel, which adds ~3 KB).
- No empty states for Mentioned in / Linked from: render nothing when the list is empty or the request fails.
- Copy: section headings exactly **"Linked from"** (documents) and **"Mentioned in"** (emails, tasks, events). Deleted-chip toast: **"This item no longer exists"**.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. This machine has no git identity: commit with `git -c user.name="Allister Antosik" -c user.email="allistera@gmail.com" commit …`.
- Branches: `feature/document-backlinks` in Cookie-Web, Cookie-Worker and Cookie-Docs.

## Shared API contract (Worker produces, Web consumes)

Both on `TASKS_API_URL`, bearer auth like every other `cookie-web-tasks` route:

- `GET /documents/links?type=<document|email|task|event>&id=<id>` → `200 { mentions: [{ documentId: string, title: string, emoji: string, updatedAt: string }] }`, newest `updatedAt` first, max 50, the owner's own documents only. Unknown `type` or missing `id` → 400.
- `GET /documents/links?document=<uuid>` → `200 { links: [{ type, id, date: string|null, exists: boolean, projectId: string|null }] }`. `projectId` is the task's current project (null = Inbox) for tasks, null otherwise. Document not owned → 404.

## Review Focus

1. **Hostile hrefs pasted into a document** (`//evil.com/documents/…`, `/documents/x/../../`, `javascript:` hidden behind entities, `/tasks?task=a&next=https://…`) must be dropped by the Worker sanitiser and never parsed as Cookie links. → tests in Task W1.
2. **Editing a document offline then reconnecting** must still index its links (the outbox replays through the same PATCH). → covered because indexing is inside `updateDocument`; test in Task W2 asserts index rows after a PATCH whose `expectedUpdatedAt` path is taken.
3. **The linked item is deleted** (document, email, task, Cookie event): chip greys and click shows the toast rather than navigating to a blank view. → tests in Task W3 (exists=false) and Task B2.
4. **Typing `[[` inside a code block, table, kanban or Excalidraw block** must not open the popup. → test in Task B1.
5. **Stale responses while typing fast** (`[[me` → `[[mee`) must never show results for an older query, and Esc mid-request must not reopen the popup. → test in Task B1.

---

## Lanes (parallel execution)

- **Lane W (Cookie-Worker):** W1 → W2 → W3.
- **Lane E (Cookie-Web editor, main worktree):** A1 → B1 → B2.
- **Lane M (Cookie-Web mentions, separate git worktree of `feature/document-backlinks`):** M1. Independent of A1; it uses only the API contract above. Merged into lane E's branch before B2's DocumentEditor mount.
- **Lane D (Cookie-Docs):** D1, any time.
- **Final:** F1 (e2e + whole-branch review) after all lanes.

---

### Task W1: Link parser and sanitiser allowlist (Cookie-Worker)

**Files:**

- Create: `shared/documentLinks.js`, `shared/documentLinks.test.js`
- Modify: `workers/cookie-web-tasks/src/inlineHtml.js` (`safeHref`)
- Test: `workers/cookie-web-tasks/test/inlineHtml.test.js`

**Interfaces:**

- Produces: `parseCookieLink(href: string): { type: 'document'|'email'|'task'|'event', id: string, date: string|null } | null`; `extractDocumentLinks(blocks: unknown[]): Array<{ type, id, date }>` (deduped on type+id, order of first appearance, capped at 500); `MAX_DOCUMENT_LINKS = 500`.

- [ ] **Step 1: Write failing tests** in `shared/documentLinks.test.js`:
  - `parseCookieLink('/documents/<uuid>')` → `{ type:'document', id, date:null }`; same for `/inbox?open=<uuid>`, `/tasks?task=abc123`, `/calendar?date=2026-12-18&event=google%3Awork%3Aabc%402026-12-18` (decoded id `google:work:abc@2026-12-18`, date `2026-12-18`).
  - returns `null` for: `https://x.com/documents/<uuid>`, `//evil.com/documents/<uuid>`, `/documents/not-a-uuid`, `/documents/<uuid>/extra`, `/tasks?task=`, `/tasks?task=a&next=https://evil`, `/calendar?event=x` (no date), `/calendar?date=2026-13-40&event=x`, `/tasks?task=a%2Fb`, `/inbox?open=<uuid>#x`.
  - `extractDocumentLinks` reads anchors from `paragraph.text`, `header.text` and nested `list` `items[].content` (List v2, items may nest), ignores `code`/`table`/`kanban`/`excalidraw` blocks, dedupes, caps at 500.
- [ ] **Step 2:** `npx vitest run shared/documentLinks.test.js` → FAIL (module missing).
- [ ] **Step 3: Implement** `shared/documentLinks.js`. Parse with a strict regex per shape (no `URL` constructor with a base: that is what lets `//evil.com` through); query params must be exactly the listed keys in the listed order. Anchor extraction uses a regex over `href="…"` with entity decoding consistent with `inlineHtml.js`'s `decodeEntities` (export it if needed).
- [ ] **Step 4:** tests pass.
- [ ] **Step 5: Sanitiser.** Add failing tests in `inlineHtml.test.js`: each valid shape survives `sanitizeInlineHtml` unchanged (with `&amp;` in the event href), and each Review-Focus-1 hostile input is reduced to a bare `<a>`. Then change `safeHref` to return the cleaned href when `parseCookieLink(clean) !== null`, before the scheme check. Run `npx vitest run workers/cookie-web-tasks/test/inlineHtml.test.js` → PASS.
- [ ] **Step 6:** `npm run lint && npm run typecheck`; commit "Allow Cookie in-app links in document HTML".

### Task W2: `document_links` table and indexing on every blocks write

**Files:**

- Create: `migrations/0137_document_links.sql`, `workers/cookie-web-tasks/src/documentLinkIndex.js`
- Modify: `workers/cookie-web-tasks/src/documents.js` (every path that writes `blocks`: `createDocument`, both `normalizeBlocks` sites in `updateDocument`, and any duplicate/template/conflict-copy/daily-note path that inserts blocks — grep `blocks` in `documents.js` and `dailyNoteSeed.js`)
- Test: `workers/cookie-web-tasks/test/documentLinkIndex.test.js`, additions to `test/documents.test.js`

**Interfaces:**

- Consumes: `extractDocumentLinks` (W1).
- Produces: `replaceDocumentLinks(sql, userId: string, documentId: string, blocks: unknown[]): Promise<void>` — deletes the document's rows and inserts the new set, dropping self-links. Callers run it inside the same `sql.begin` transaction as the blocks write (open one where there isn't).

- [ ] **Step 1: Migration** `0137_document_links.sql`, in the style of `0036_documents.sql` (BEGIN/COMMIT, RLS on, revoke from anon/authenticated):
      `document_links(user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, source_document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE, target_type text NOT NULL CHECK (target_type IN ('document','email','task','event')), target_id text NOT NULL, target_date text CHECK (target_date IS NULL OR target_date ~ '^\d{4}-\d{2}-\d{2}$'), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (source_document_id, target_type, target_id))`; index `document_links_target_idx ON (user_id, target_type, target_id)`. Run the migrations test suite in `migrations/__tests__`.
- [ ] **Step 2: Failing tests** (use `test/helpers.js`'s fake `sql` the way `documents.test.js` does): creating a document whose blocks contain two links writes two rows; PATCHing blocks to one link leaves one row; PATCHing with no `blocks` field leaves rows untouched; a self-link is not stored; 600 links store 500; a PATCH through the `expectedUpdatedAt` conflict-checked path also reindexes.
- [ ] **Step 3: Implement** `replaceDocumentLinks` and call it from each write path.
- [ ] **Step 4:** `npx vitest run workers/cookie-web-tasks` → PASS; lint + typecheck; commit "Index document links on save".

### Task W3: Read endpoints

**Files:**

- Create: `workers/cookie-web-tasks/src/documentLinksApi.js`
- Modify: `workers/cookie-web-tasks/src/worker.js` (route `documents/links` before the `segments.length > 1` 404)
- Test: `workers/cookie-web-tasks/test/documentLinksApi.test.js`, `test/worker.test.js` routing case if one exists

**Interfaces:**

- Produces: the two endpoints in **Shared API contract**: `getDocumentMentions(sql, userId, url): Promise<Response>`, `getDocumentOutgoingLinks(sql, userId, url): Promise<Response>`.

- [ ] **Step 1: Failing tests:** mentions owner-scoped (another user's links never appear), newest first, max 50, 400 on bad `type`/missing `id`; event mentions match the exact occurrence id only; outgoing links: `exists` false for a deleted document / message / task item / Cookie event, `true` for `google:`-prefixed and feed event ids, Cookie occurrence id `<uuid>:<date>` checks the base uuid, task `projectId` from `task_items`; 404 for a document the user doesn't own; non-GET → 405.
- [ ] **Step 2: Implement.** Existence: `documents` (id), `messages` (id), `task_items` (id → also `project_id`), `calendar_events` (base uuid before `:`). One query per type with `= ANY(...)`.
- [ ] **Step 3:** tests, lint, typecheck pass; commit "Serve document mentions and outgoing links".
- [ ] **Step 4:** push branch, open PR "Document backlinks: link index and endpoints".

### Task A1: Web link library and exports (Cookie-Web)

**Files:**

- Create: `src/lib/documentLinks.js`, `src/lib/__tests__/documentLinks.spec.js`
- Modify: `src/lib/documentExport.js` (Markdown/HTML/PDF conversion)

**Interfaces:**

- Produces: `parseCookieLink(href)` (same contract and test vectors as W1 — copy the W1 vectors); `cookieLinkHref({ type, id, date }): string`; `cookieLinkType(anchor: Element): string|null`; `LINK_TYPES = ['document','email','task','event']`.

- [ ] **Step 1:** Failing tests: W1's parse vectors; `cookieLinkHref` round-trips through `parseCookieLink` for all four types including an id containing `:`, `@`, `#`; export of a paragraph `Met <a href="/tasks?task=1">Ship it</a>` gives Markdown `Met Ship it` and HTML without the anchor, while `<a href="https://x.com">x</a>` stays a link.
- [ ] **Step 2:** `npx vitest run src/lib/__tests__/documentLinks.spec.js` → FAIL.
- [ ] **Step 3:** Implement; in `documentExport.js` unwrap anchors whose href parses, before the existing conversion.
- [ ] **Step 4:** tests pass, `npm run lint`; commit "Add Cookie link parsing and plain-text export".

### Task B1: `[[` trigger, popup and insertion

**Files:**

- Create: `src/lib/linkAutocomplete.js` (pure: trigger detection, result merge, insertion), `src/lib/__tests__/linkAutocomplete.spec.js`, `src/components/LinkAutocomplete.vue`, `src/lib/linkSuggestions.js` (fetchers: search + events window)
- Modify: `src/components/DocumentEditor.vue` (keydown/input listeners on the holder; async popup)

**Interfaces:**

- Consumes: `cookieLinkHref` (A1); `SEARCH_API_URL`, `authHeaders`; `calendarEventsUrl(from, to)` from `src/composables/useCalendars.js`.
- Produces: `detectLinkTrigger(textBeforeCaret: string): { query: string, start: number } | null`; `mergeSuggestions({ search, events, query, excludeDocumentId }): Suggestion[]` where `Suggestion = { type, id, date: string|null, title, hint, projectId: string|null }`, grouped document → email → task → event, ≤ 8 total; `createLinkSuggester({ excludeDocumentId }) → { query(q): Promise<Suggestion[]>, dispose() }` (debounce 150 ms, aborts superseded fetches, events fetched once per suggester for today −90 … +90 days, title substring match, nearest-to-today first); `insertCookieLink(range: Range, trigger, suggestion): void` (replaces `[[query` with `<a href>title</a>` + a space, caret after).

- [ ] **Step 1: Failing tests** (`linkAutocomplete.spec.js`): `detectLinkTrigger('see [[me')` → `{ query:'me', start:4 }`; `'[[m'` → null; `'[[me]]'` → null; `'[[a\nb'` → null; last `[[` wins in `'[[x]] and [[pro'`; `mergeSuggestions` grouping/order/cap/excludes current document and maps search rows (email: `subject`, hint `from_name · date`; task: `content`, `projectId`); suggester drops a slow `'me'` response that resolves after `'mee'`, and `dispose()` mid-request yields no results; Esc closing is component-level (Step 4).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement the lib files.
- [ ] **Step 4: Component + wiring.** `LinkAutocomplete.vue` (props: `items`, `loading`, `anchorRect`; emits `pick`, `close`; ↑/↓, Enter/Tab, Esc; groups with headings Documents/Emails/Tasks/Events and existing type icons; "No matches" when not loading and empty). In `DocumentEditor.vue`, listen on the holder for `input`/`keydown` only when the caret is inside a `.ce-paragraph`, `.ce-header` or a List v2 item's content element — never inside code/table/kanban/excalidraw/toc tool roots. After insertion, call the editor's existing change path (`onBlocksChanged`). Popup loaded with `defineAsyncComponent`. Component test in `src/components/__tests__/LinkAutocomplete.spec.js`: keys and emitted events; Esc emits `close`.
- [ ] **Step 5:** `npm run test:unit -- --run src/lib src/components/__tests__/LinkAutocomplete.spec.js`, `npm run lint`, `npm run build`; commit "Add [[ link autocomplete to documents".

### Task B2: Chips, click navigation, deleted state, Linked from mount

**Files:**

- Create: `src/lib/documentLinkStatus.js`, `src/lib/__tests__/documentLinkStatus.spec.js`
- Modify: `src/components/DocumentEditor.vue` (chip CSS, click handler, status fetch on load, mount `DocumentMentions` from M1 at the bottom with `type="document"`), `src/lib/documentExport.js` only if A1 left a gap

**Interfaces:**

- Consumes: `parseCookieLink` (A1); `GET /documents/links?document=` (contract); `DocumentMentions` (M1).
- Produces: `fetchOutgoingLinks(documentId): Promise<Map<string, { exists: boolean, projectId: string|null }>>` keyed `${type}:${id}`; `cookieLinkRoute(parsed, status): string|object|null` (task → `{ path:'/tasks', query:{ project: projectId ?? 'inbox', task } }`; null when `exists === false`).

- [ ] **Step 1: Failing tests:** `cookieLinkRoute` for each type; task uses current `projectId`; deleted → null; `fetchOutgoingLinks` returns an empty map on failure (chips then behave as existing).
- [ ] **Step 2:** implement. In the editor: chips styled via `a[href^="/documents/"]`, `a[href^="/inbox?open="]`, `a[href^="/tasks?task="]`, `a[href^="/calendar?date="]` inside the holder, with a type icon via `::before`; deleted chips get a `data-link-missing` attribute set at runtime only (never saved: strip it in the save path or apply it as a class on a wrapper-free basis — must not appear in persisted blocks; add a test). Plain click → `router.push(cookieLinkRoute(...))`; deleted → `notify('This item no longer exists')`; Ctrl/Cmd/middle click → open in a new tab. Status refetched on document open, not on every keystroke.
- [ ] **Step 3:** unit tests, lint, build; commit "Style and open document link chips".

### Task M1: `DocumentMentions` panel in reader, task panel and event dialog (worktree)

**Files:**

- Create: `src/components/DocumentMentions.vue`, `src/lib/documentMentions.js`, `src/lib/__tests__/documentMentions.spec.js`, `src/components/__tests__/DocumentMentions.spec.js`
- Modify: `src/components/ThreadMessage.vue` (or the reader part of `TraditionalInboxView.vue` near `MessageAttachments`), `src/components/TaskDetailPanel.vue`, `src/views/CalendarView.vue` (existing-event dialog only)

**Interfaces:**

- Consumes: `GET /documents/links?type=&id=` (contract).
- Produces: `fetchMentions(type, id): Promise<Array<{ documentId, title, emoji, updatedAt }>>` (returns `[]` on any failure, aborts on unmount); `<DocumentMentions :type :id :heading>` — heading defaults to "Mentioned in"; renders nothing when empty; each row is emoji + title, click → `/documents/<id>`.

- [ ] **Step 1: Failing tests:** `fetchMentions` builds the URL with `encodeURIComponent`, returns `[]` on 500/network error; component renders nothing for `[]`, renders heading + rows otherwise, row click pushes `/documents/<id>`, refetches when `id` changes.
- [ ] **Step 2:** implement; mount each with `defineAsyncComponent`. Email reader: one panel per open message with `type="email"` and the message id. Task panel: `type="task"`, task item id. Event dialog: `type="event"`, the occurrence id the dialog was opened on (none for a new event).
- [ ] **Step 3:** unit tests, lint, build; commit "Show Mentioned in on emails, tasks and events".

### Task D1: Cookie-Docs page

**Files:** Modify `docs/02-components/01-cookie-web.mdx` (Documents section) and `docs/02-components/02-cookie-worker.mdx` (cookie-web-tasks endpoints, `document_links`); `docs/03-data-model.mdx` (new table).

- [ ] **Step 1:** describe `[[` links, chips, Linked from / Mentioned in, the four href shapes, the two endpoints and the table. `npm run format:check && npm run build` → PASS. Commit "Document backlinks".

### Task F1: End-to-end and branch review

**Files:** Create `e2e/document-backlinks.spec.js` (use the stand-in API pattern the other specs use).

- [ ] **Step 1:** spec: open a document, type `[[pr`, see grouped results from the stand-in search + events, Enter inserts a chip, save PATCH body contains `/tasks?task=`; open a stand-in task and see "Mentioned in" with the document; deleted target chip shows the toast. Run only this spec locally (`npx playwright test e2e/document-backlinks.spec.js --project=chromium`).
- [ ] **Step 2:** whole-branch review of Cookie-Web and Cookie-Worker diffs; then PRs, checks, merge and deploy per the project's usual flow (Worker deploy is manual, one worker first with real traffic: `cookie-web-tasks` only, plus migration 0137 before it).
