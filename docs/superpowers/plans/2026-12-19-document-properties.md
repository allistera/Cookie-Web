# Document Properties Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Properties panel under every document's title (tags, background colour, custom fields), with an icon and colour per tag.

**Architecture:** Two columns on `documents` (`color`, `properties` jsonb) and one `document_tag_styles` table. Properties and colour travel the existing document PATCH and the existing content save queue, so debounce, offline outbox and the conflict check apply unchanged. Tag styles are workspace metadata, served by the metadata read and saved by a `kind: 'tag'` PATCH.

**Tech Stack:** Cookie-Worker (Cloudflare Workers, postgres.js, vitest, zod in cookie-mcp), Cookie-Web (Vue 3 `<script setup>`, Pinia, vitest, Playwright), Cookie-Docs (MDX).

**Spec:** `docs/superpowers/specs/2026-12-19-document-properties-design.md` (this repo).

## Global Constraints

- Branch `document-properties` in each of Cookie-Worker, Cookie-Web and Cookie-Docs, cut from `origin/main`.
- Commits use `git -c user.name="Allister Antosik" -c user.email=<the repo's usual author email>`; this machine has no git identity configured.
- Property limits, verbatim from the spec: at most 30 properties; `id` 1 to 64 characters of `[A-Za-z0-9_-]`, unique in the document; `name` trimmed, at most 60 characters, empty allowed; `text` at most 2000 characters; `number` finite or null; `date` `YYYY-MM-DD` or null; `checkbox` boolean; `list` at most 20 strings of at most 100 characters.
- A colour is `#rrggbb`, lowercase, or null. Web offers `LABEL_PALETTE` (`src/lib/labelPalette.js`) plus none.
- A tag icon follows the document icon rule: an emoji or `ms:<name>` (`cleanEmoji` in the Worker).
- The Worker ships before the Web: migration, then manual deploys of `cookie-web-tasks` and `cookie-mcp`.
- Cookie-Web treats a missing `color`, `properties` or `tagStyles` as none.
- Cookie-Web: keep feature logic out of the stores (the entry bundle budget); measure the bundle the Vercel way before pushing.
- Cookie-Web e2e is slow locally: run only the targeted spec; CI runs the rest.
- Not built: search or filter by property, type changes, templates, revision history, exports, drag to reorder, Cookie-iOS.

## Review Focus

1. **A document saved before this feature, or an older Worker's answer, has no `properties`, `color` or `tagStyles`.** The panel shows Tags and Background only and nothing throws. Test in Task 7 (store) and Task 8 (panel).
2. **A half-typed value: `-`, `1e`, or a cleared number or date field.** The value becomes null, never `NaN` or `''`, so the save is not refused. Test in Task 6.
3. **A save refused or made offline while properties are pending.** The pending properties stay queued (refused) or reach the outbox (offline) and are not dropped by a later title or body edit. Test in Task 7.
4. **Switching documents with the panel open.** The panel shows the new document's properties and an edit is saved against the document it was made on. Test in Task 8.
5. **Reaching a limit: the 31st property, the 21st list item, a 61-character name.** The control stops accepting input and says why; no save is sent that the Worker would refuse. Test in Task 8.

---

## Part A: Cookie-Worker

### Task 1: Migration

**Files:**

- Create: `migrations/0136_document_properties.sql`

**Interfaces:**

- Produces: `documents.color text NULL`, `documents.properties jsonb NOT NULL DEFAULT '[]'`, table `document_tag_styles (user_id uuid, tag text, icon text, color text, updated_at timestamptz)`.

- [ ] **Step 1: Write the migration**, wrapped in column-0 `BEGIN;` / `COMMIT;`:
  - `ALTER TABLE public.documents ADD COLUMN color text, ADD COLUMN properties jsonb NOT NULL DEFAULT '[]'::jsonb`, with `CHECK (color IS NULL OR color ~ '^#[0-9a-f]{6}$')` and `CHECK (jsonb_typeof(properties) = 'array' AND jsonb_array_length(properties) <= 30)`.
  - `CREATE TABLE public.document_tag_styles`: `user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`, `tag text NOT NULL`, `icon text`, `color text` with the same colour check, `updated_at timestamptz NOT NULL DEFAULT now()`, `PRIMARY KEY (user_id, tag)`, `CHECK (icon IS NOT NULL OR color IS NOT NULL)`. Enable row-level security; `REVOKE ALL PRIVILEGES ... FROM anon, authenticated`.
  - Replace the `documents_workspace_revision` trigger so `UPDATE OF` also lists `color, properties`; add `document_tag_styles_workspace_revision AFTER INSERT OR UPDATE OR DELETE ON public.document_tag_styles` calling `public.bump_document_workspace_revision()`.
- [ ] **Step 2: Apply it to a scratch Postgres** (Docker, `postgres:17`) after creating minimal `users`, `documents` (with the columns the trigger names), `document_folders`, `document_workspace_revisions`, the `anon`/`authenticated` roles and the 0086 function. Expected: applies cleanly; an update of `color` and an insert into `document_tag_styles` each raise the user's revision by one; a colour of `red` is refused.
- [ ] **Step 3: Commit.**

### Task 2: Property and colour validation

**Files:**

- Create: `workers/cookie-web-tasks/src/documentProperties.js`
- Test: `workers/cookie-web-tasks/test/documentProperties.test.js`

**Interfaces:**

- Produces: `normalizeDocumentProperties(value: any): object[] | null` (null means invalid) and `normalizeDocumentColor(value: any): string | null | undefined` (null clears, undefined means invalid).

- [ ] **Step 1: Write the failing tests.** `normalizeDocumentProperties`:
  - returns `[]` for `[]`; null for a non-array, for 31 items, for a duplicate `id`, for an `id` of `''` or `'a b'`, for an unknown `type`, for a non-object item.
  - trims `name`; accepts `''`; null for 61 characters or a non-string.
  - per type: `text` keeps a string, null for 2001 characters or a number; `number` keeps `1.5` and `null`, null (invalid) for `NaN`, `Infinity`, `'3'`; `date` keeps `'2026-12-24'` and `null`, invalid for `'2026-13-01'`, `'2026-02-30'`, `'24/12/2026'`; `checkbox` keeps booleans only; `list` keeps `['a', 'b']`, trims items, invalid for 21 items, an empty item, a 101-character item, a non-string item.
  - returns only `{ id, name, type, value }`, dropping extra keys.
    `normalizeDocumentColor`: `null` → `null`; `' #1A73E8 '` → `'#1a73e8'`; `'red'`, `'#fff'`, `42`, `undefined` → `undefined`.
- [ ] **Step 2: Run** `npx vitest run workers/cookie-web-tasks/test/documentProperties.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** both functions; limits as exported constants.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 3: `color` and `properties` on `/documents`

**Files:**

- Modify: `workers/cookie-web-tasks/src/documents.js`, `workers/cookie-web-tasks/src/documentPages.js`
- Test: `workers/cookie-web-tasks/test/documents.test.js`, `workers/cookie-web-tasks/test/documentPages.test.js`

**Interfaces:**

- Consumes: Task 2's two functions.
- Produces: every document row carries `color`; the single read (`?id=`), create and update responses also carry `properties`. `PATCH /documents` accepts `color` and `properties`.

- [ ] **Step 1: Write the failing tests** in `documents.test.js`:
  - the workspace, search and single selects contain `d.color`; only the single select and the create and update `RETURNING` contain `d.properties`.
  - `PATCH { id, properties: [valid] }` saves through `sql.json` and returns 200; `PATCH { id, properties: 'x' }` → 400 `properties must be an array of valid document properties`, no query.
  - `PATCH { id, color: '#1A73E8' }` stores `#1a73e8`; `{ color: null }` stores null; `{ color: 'red' }` → 400 `color must be a hex colour such as #1a73e8 or null`.
  - a properties-only or colour-only patch takes no `FOR UPDATE` read (it touches neither title, blocks nor folder).
    In `documentPages.test.js`: the page select contains `color`.
- [ ] **Step 2: Run both test files.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Add `d.color` to `fetchWorkspace`, `fetchSearchDocuments`, `fetchDocument`, the create and update `RETURNING` and `getDocumentPage`; add `d.properties` to `fetchDocument` and the create and update `RETURNING`. In `updateDocument`, validate the two fields beside `tags` and add them to `updates` (`sql.json` for properties).
- [ ] **Step 4: Run** `npx vitest run workers/cookie-web-tasks`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 4: Tag styles

**Files:**

- Create: `workers/cookie-web-tasks/src/documentTagStyles.js`
- Modify: `workers/cookie-web-tasks/src/worker.js` (dispatch), `workers/cookie-web-tasks/src/documentPages.js`
- Test: `workers/cookie-web-tasks/test/documentTagStyles.test.js`, `workers/cookie-web-tasks/test/documentPages.test.js`

**Interfaces:**

- Consumes: `normalizeDocumentTag` (`documentTags.js`), `cleanEmoji` (`documents.js`), `normalizeDocumentColor` (Task 2).
- Produces: `updateTagStyle(sql, userId: string, body: any): Promise<Response>`, reached by `PATCH /documents` with `kind: 'tag'`; answers `{ tag: { name, icon, color } }`. `GET /documents?view=meta` adds `tagStyles: [{ name, icon, color }]`, ordered by name.

- [ ] **Step 1: Write the failing tests.**
  - `updateTagStyle`: `{ name: '#Project', color: '#1A73E8' }` upserts tag `project`, colour `#1a73e8`, and returns `{ tag: { name: 'project', icon: null, color: '#1a73e8' } }` from the row the query returns; `{ name: 'project', icon: 'ms:star' }` leaves the stored colour alone (the statement keeps the existing column when its key is absent); `{ name: 'project', icon: null, color: null }` deletes the row and returns nulls; an invalid name → 400 `name must be a valid document tag`; an invalid icon or colour → 400; neither `icon` nor `color` present → 400 `Nothing to update`; every statement is scoped by `user_id`.
  - metadata: the response includes `tagStyles` read inside the same snapshot; the existing exact-shape tests gain the extra result set.
- [ ] **Step 2: Run the two test files.** Expected: FAIL.
- [ ] **Step 3: Implement.** One upsert whose `ON CONFLICT ... DO UPDATE` keeps a column whose key was absent, then a delete of the row when both columns end null, in one transaction. In `worker.js`, send a PATCH whose body has `kind === 'tag'` to `updateTagStyle` before `updateDocument`. In `getDocumentMetadata`, read `SELECT tag AS name, icon, color FROM document_tag_styles WHERE user_id = … ORDER BY tag`.
- [ ] **Step 4: Run** `npx vitest run workers/cookie-web-tasks`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 5: cookie-mcp

**Files:**

- Modify: `workers/cookie-mcp/src/tools/documents.js`
- Test: `workers/cookie-mcp/test/tools-documents.test.js`

**Interfaces:**

- Consumes: Task 3's wire shape.
- Produces: `cookie_get_document` output gains `color: string | null` and `properties: { id, name, type, value }[]` (`[]` when the Worker sends none); `cookie_update_document` input gains optional `color` (hex or null) and `properties` (at most 30).

- [ ] **Step 1: Write the failing tests:** get returns both fields; update forwards `properties` and `color: null` in the PATCH body; an update with only `color: null` is not "Pass at least one field to change".
- [ ] **Step 2: Run** `npx vitest run workers/cookie-mcp/test/tools-documents.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema and pass-through; say in the update description that `properties` replaces the whole list.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, `npm run lint`, `npm run knip`, `npm run format:check`. Expected: all pass.
- [ ] **Step 5: Commit, push, open the PR.** After checks: merge (admin bypass), watch the Migrate Database run, deploy `cookie-web-tasks` and `cookie-mcp` with the Deploy workflow one at a time, and check each with real traffic (a metadata read answers with `tagStyles`).

## Part B: Cookie-Web

### Task 6: Property helpers

**Files:**

- Create: `src/lib/documentProperties.js`
- Test: `src/lib/__tests__/documentProperties.spec.js`

**Interfaces:**

- Produces:
  - `PROPERTY_TYPES: { type, label, icon }[]` in the order text, number, date, checkbox, list (labels `Text`, `Number`, `Date`, `Checkbox`, `List`).
  - `MAX_DOCUMENT_PROPERTIES = 30`, `MAX_PROPERTY_NAME_LENGTH = 60`, `MAX_PROPERTY_TEXT_LENGTH = 2000`, `MAX_PROPERTY_LIST_ITEMS = 20`, `MAX_PROPERTY_LIST_ITEM_LENGTH = 100`.
  - `createProperty(type: string): { id, name: '', type, value }` with value `''`, `null`, `null`, `false`, `[]` by type and an `id` from `crypto.randomUUID()`.
  - `propertyValueFromInput(type: string, raw: string | boolean): any`.
  - `moveProperty(list: object[], id: string, delta: -1 | 1): object[]` (a new array; unchanged order at either end).
  - `readDocumentProperties(doc: object | null): object[]` (a deep copy; `[]` when missing or not an array).

- [ ] **Step 1: Write the failing tests:** `createProperty` defaults and distinct ids; `propertyValueFromInput('number', x)` is `1.5` for `'1.5'` and null for `''`, `'-'`, `'1e'`, `'abc'`; `('date', '')` is null and `('date', '2026-12-24')` is kept; `('checkbox', true)` is `true`; `('text', s)` is cut to 2000 characters; `moveProperty` up, down and at both ends; `readDocumentProperties` for `null`, `{}`, `{ properties: 'x' }` and a real list (the copy does not alias the input).
- [ ] **Step 2: Run** `npx vitest run src/lib/__tests__/documentProperties.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 7: Save queue, tag styles in the store, stand-in API

**Files:**

- Modify: `src/lib/documentSaves.js`, `src/stores/documents.js`, `scripts/localApi/plugin.js`, `scripts/localApi/fixtures/documents.js`
- Create: `src/lib/documentTagStyles.js`
- Test: `src/stores/__tests__/documents.spec.js`, `src/stores/__tests__/offline.spec.js`, `src/lib/__tests__/documentTagStyles.spec.js`

**Interfaces:**

- Produces:
  - `scheduleContentSave(id, { properties?, color? })`: both fields are content fields; `color` is also written to the list row at once, like `emoji`.
  - store state `tagStyles: Record<string, { icon: string | null, color: string | null }>`, filled from `metadata.tagStyles` on both workspace paths (paged and whole) and kept in the offline workspace snapshot.
  - store action `setTagStyle(name: string, patch: { icon?: string | null, color?: string | null }): Promise<void>`, a one-line delegate to `saveTagStyle(store, name, patch)` in `src/lib/documentTagStyles.js`: optimistic, sends `PATCH { kind: 'tag', name, ...patch }`, puts the previous style back and notifies `Failed to update the tag.` on failure, and drops the entry when both end null.
  - stand-in API: document rows carry `color` and `properties`; PATCH accepts both; `kind: 'tag'` PATCH and `tagStyles` on the workspace answer.

- [ ] **Step 1: Write the failing tests.**
  - `documents.spec.js`: a `properties` save and a `color` save coalesce with a title save into one PATCH; `color` reaches the list row before the request resolves; a refused save keeps `properties` pending, and a later title edit sends both (Review Focus 3); a workspace answer without `tagStyles` leaves `tagStyles` `{}` and an opened document without `properties` or `color` loads (Review Focus 1); `tagStyles` is read from a whole-workspace answer too.
  - `offline.spec.js`: a `properties` edit made offline lands in the outbox payload, and after replay the cached document holds it (Review Focus 3).
  - `documentTagStyles.spec.js`: the optimistic set, the PATCH body, the rollback and notice on failure, and removal when both are null.
- [ ] **Step 2: Run the three files.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Add the two fields to `CONTENT_FIELDS`; write `row.color` in `scheduleContentSave`; read and cache `tagStyles`; add `saveTagStyle` and the delegate; teach the stand-in API.
- [ ] **Step 4: Run** `npx vitest run src/stores src/lib`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 8: The panel

**Files:**

- Create: `src/components/DocumentProperties.vue`, `src/components/DocumentTagChip.vue`, `src/components/ColorSwatches.vue`
- Modify: `src/components/DocumentEditor.vue`, `src/lib/iconFont.js` (only if a glyph is missing; then `npm run fetch:icon-font` and bump the revision in `public/sw.js`)
- Test: `src/components/__tests__/DocumentProperties.spec.js`, `src/components/__tests__/DocumentEditor.spec.js`

**Interfaces:**

- Consumes: Task 6's helpers; Task 7's `tagStyles` and `setTagStyle`; `EmojiPicker` (`icons` prop, `select` event); `DocumentIcon`; `LABEL_PALETTE`; `normalizeDocumentTag`, `MAX_DOCUMENT_TAGS`.
- Produces:
  - `ColorSwatches`: props `modelValue: string | null`, `label: string`; emits `update:modelValue`. A radio group: "None" then the eight palette colours, each named.
  - `DocumentTagChip`: props `tag: string`, `tagStyle: { icon, color } | undefined`; emits `remove`, `style({ icon?, color? })`. The chip shows the icon (or `#`) and name tinted by the colour; a menu button opens icon picker, swatches and "Remove from this document".
  - `DocumentProperties`: props `tags: string[]`, `color: string | null`, `properties: object[]`, `tagStyles: object`; emits `update:tags`, `update:color`, `update:properties`, `tag-style({ name, icon?, color? })`. Collapse state in `localStorage` under `cookie:documents:properties-collapsed`.
  - `DocumentEditor`: seeds local `properties` and `color` where it seeds `tags`; saves through `props.onSave({ id: props.doc.id, … })`; wraps the title row and the panel in `.document-header`, tinted from the colour; the tag strip and its styles are removed.

- [ ] **Step 1: Write the failing tests** for `DocumentProperties`:
  - with `properties: []`, `color: null`, `tagStyles: {}` it renders the Tags and Background rows and "Add property", and nothing else (Review Focus 1).
  - "Add property" then "Number" emits `update:properties` with one `number` property; typing `-` in it emits value null (Review Focus 2).
  - renaming, toggling a checkbox, adding and removing a list item, "Move up", "Move down" and "Delete" each emit the expected list.
  - with 30 properties "Add property" is disabled and the panel says `Documents can have up to 30 properties.`; with 20 list items the list input is disabled; the name input has `maxlength="60"` (Review Focus 5).
  - adding tag `#Work` emits `update:tags` with `work`; an invalid tag notifies the existing message and emits nothing; a chip's "Remove from this document" emits the list without it; choosing a swatch in a chip emits `tag-style` with the tag's name.
  - choosing a Background swatch emits `update:color`; "None" emits null.
  - the heading button toggles the rows and writes the choice to `localStorage`.
    For `DocumentEditor`: the compact editor renders no panel; a property edit calls `onSave` with the open document's id and the list; after the `doc` prop changes to another document the panel shows that document's properties and an edit carries the new id (Review Focus 4); a coloured document's header carries the tint variable.
- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/DocumentProperties.spec.js src/components/__tests__/DocumentEditor.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the three components and wire the editor. Rows are a two-column grid (name, value) with a row menu; every input is labelled; the tint is `color-mix(in srgb, var(--doc-tint) 12%, transparent)` so it reads in light and dark.
- [ ] **Step 4: Run** `npx vitest run src/components` and `npm run lint`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 9: Browser tint, sidebar tags, browser test

**Files:**

- Modify: `src/components/DocumentsBrowser.vue`, `src/components/DocumentsSidebar.vue`
- Create: `e2e/document-properties.spec.js`
- Test: `src/components/__tests__/DocumentsBrowser.spec.js`, `src/components/__tests__/DocumentsSidebar.spec.js`

**Interfaces:**

- Consumes: `row.color`; store `tagStyles`.

- [ ] **Step 1: Write the failing tests:** a document entry with a colour carries the tint (class `tinted` and `--doc-tint`), one without does not, in grid and list; a sidebar tag with a style shows its icon in its colour, one without shows `#`.
- [ ] **Step 2: Run the two spec files.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Write `e2e/document-properties.spec.js`:** open a fixture document; add a Text property named `Owner` with value `Sam`; pick a Background colour; give a tag a colour; wait for "All changes saved"; reload; expect the property, the tinted header and the tag's colour in the sidebar.
- [ ] **Step 5: Run** `npx vitest run`, `npm run lint`, `npm run knip`, `npm run format:check`, `npx playwright test --project=chromium e2e/document-properties.spec.js e2e/documents.spec.js`, then a production build measured the Vercel way against the bundle budgets. Expected: all pass; move a budget only with its reason written beside it.
- [ ] **Step 6: Look at it.** Run the app against the stand-in API and screenshot the panel in light and dark, expanded and collapsed, with and without a colour. Fix what looks wrong.
- [ ] **Step 7: Commit, push, open the PR** once the Worker is deployed. After checks: merge (admin bypass) and watch the Vercel deploy.

## Part C: Cookie-Docs

### Task 10: Documentation

**Files:**

- Modify: `docs/03-data-model.mdx`, `docs/02-components/01-cookie-web.mdx`, `docs/02-components/02-cookie-worker.mdx`, `ideas.md`

- [ ] **Step 1:** Describe the two columns and the tag styles table in the data model; the panel in the Cookie-Web page; the `/documents` fields, the `kind: 'tag'` PATCH and the MCP fields in the Cookie-Worker page. Remove the Properties line from `ideas.md`.
- [ ] **Step 2: Run** the docs build and format check. Expected: pass.
- [ ] **Step 3: Commit, push, open the PR; merge after checks.**
