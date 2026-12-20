# Document Version History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Server-side snapshots of a document's previous title, emoji, colour and blocks at session boundaries, before AI, connector and restore writes, and on request, with a lazy-loaded Version history panel in Cookie-Web to browse, diff, name and restore them.

**Architecture:** Cookie-Worker adds `document_versions` (migration 0139) plus `documents.content_updated_at` / `documents.content_source`. `updateDocument` decides inside its existing `FOR UPDATE` transaction whether to copy the row into `document_versions` (an `INSERT … SELECT` from `documents`, so blocks never travel back over the wire), prunes that document's versions in the same transaction, and five endpoints under `/documents/versions` serve the panel. Restore re-enters `updateDocument` with source `restore`. Cookie-Web mounts a `defineAsyncComponent` panel and read-only diff view from `DocumentsView.vue` (not `DocumentEditor.vue`), with an own-LCS word diff in a lazy `src/lib` module; the only change in the editor's static graph is passing `source: 'ai'` through the save queue.

**Tech Stack:** Cloudflare Workers + postgres.js on Postgres 17 (Supabase), vitest (mock-SQL and DB-backed suites); Vue 3 + Pinia + Vite, vitest + @vue/test-utils, Playwright with the `scripts/localApi` fixture server; Cookie-Docs (Blume MDX).

**Spec:** `docs/superpowers/specs/2026-12-20-document-version-history-design.md` (Cookie-Web-tint). It is binding. Read it before any task.

## Global Constraints

- Postgres 17 (Supabase). Migrations apply on push to Cookie-Worker main (`migrate.yml`). Worker deploys are manual (workflow_dispatch). Deploy order: migration → `cookie-web-tasks` → Cookie-Web.
- `MAX_BLOCKS_BYTES` is 4 MiB per document.
- Session boundary: a content write arriving when the last content write is **≥ 10 minutes** ago snapshots the previous state.
- AI proposal accepted, Cookie connector (MCP) write, and restore **always** snapshot the previous state, whatever the gap.
- Sources: `you`, `ai`, `connector`, `restore`. Labels: "You", "AI suggestion", "Cookie connector", "Restored".
- Consecutive identical snapshots are skipped.
- Retention, pruned on insert, per document, same transaction: keep every version younger than **30 days**; 30 days to **1 year** old keep only the latest version of each calendar day (**UTC**); older than 1 year delete. **Named versions are never pruned.**
- Only title, emoji, background colour (`color`) and blocks are versioned. Not tags, properties, star or folder. No versions for templates or the Daily note template.
- Restore snapshots the current state first, then writes through the normal update path: `normalizeBlocks`, search fields (`content_text`), link index (`replaceDocumentLinks`), workspace revision bump. Latest-write source becomes `restore`. The open editor flushes any pending autosave first, then reloads the restored content.
- API (all scoped to the signed-in user): `GET /documents/versions?document=<id>`, `GET /documents/versions?id=<versionId>`, `POST /documents/versions {document, name}`, `PATCH /documents/versions {id, name}`, `POST /documents/versions/restore {id}`.
- Panel and diff code are lazy-loaded; DocumentEditor's static graph is **1,003,242 / 1,003,500** bytes measured the Vercel way. Almost all new code must be lazy.
- Rich blocks (spreadsheets, drawings, images, boards, …) get no inner diff: "Changed" or "Unchanged".
- Pre-push, Cookie-Web: `npm run format:check && npm run lint && npm run knip && npm run test:coverage && npm run build`. Cookie-Worker: `npm test && npm run lint && npm run typecheck && npm run format:check` (CI also runs `npm run knip` and `npm run types -- --all --check`; run them too).

## Review Focus

1. A save rejected by the `updatedAt` guard (409) must leave no version row behind: the capture runs before the UPDATE, so the transaction must roll back when the UPDATE matches nothing (Task K2).
2. Restore while an autosave is pending, failed or in conflict must not overwrite the user's typing: flush first, refuse with a message if the flush fails, and the pre-restore state must appear in the list afterwards (Task W4, e2e in W5).
3. An image that only an old version still references must not be deleted by object cleanup, or restoring it shows a broken image (Task K1: `document_image_references` trigger on versions).
4. A large document (thousands of blocks, a 5,000-word paragraph) must not freeze the tab while diffing: word and block LCS have a cell cap with a coarse fallback (Task W2).
5. Another user's version or document id gets 404 on every endpoint (list, get, name, rename, restore), never a 200 or a leak of a title (Task K3, K4).

## Decisions settled here ("builder's call" where the spec left it open)

- **Who writes documents and how each identifies itself** (found by searching both repos):
  - The editor's autosave: `PATCH /documents` from `src/lib/documentSaves.js` → source `you` (default).
  - AI proposals: the ai Worker never writes documents. Cookie-Web applies a proposal itself (`applyAiProposal` in `DocumentsView.vue`, `createAiDocument` in the store, and Meeting Follow-through's `addDecisionsToNotes`) through the same `PATCH /documents`. **Smallest change:** an optional body field `source: 'ai'` set by those three callers. Lives in Cookie-Web (this repo). Follow-through decisions counting as `ai` is a builder's call.
  - Cookie connector: `cookie-mcp` (`workers/cookie-mcp/src/tools/documents.js`) calls `PATCH /documents` over the `TASKS` service binding's `Internal` entrypoint, and Automations reuse the same tool catalog. Every such request already runs inside `runAsInternalCaller`, so the tasks Worker tells them apart with `internalCaller()` from `shared/internal-identity.js`. **No change in cookie-mcp**, and a browser cannot spoof it. Automation-run writes are labelled "Cookie connector" (builder's call).
  - `body.source` accepts only `'you'` or `'ai'` (anything else → 400 `source must be 'you' or 'ai'`); `internalCaller()` wins over the body.
- **`content_updated_at`: yes.** `documents.updated_at` moves on every PATCH, including star, tags, folder moves and properties (`updateDocument` always sets `updated_at = now()`). Add `content_updated_at timestamptz` (nullable, existing rows stay NULL, read as `COALESCE(content_updated_at, updated_at)`, default `now()` for new rows) and `content_source text NOT NULL DEFAULT 'you'`. A _content write_ is any document PATCH that has `title`, `blocks`, `emoji` or `color` in the body.
- **Capture rule** (`shouldCaptureVersion`): capture when `source !== 'you'` **or** the previous `content_source !== 'you'` (a different kind of writer, so the AI's or connector's result is kept as its own version labelled with its source) **or** the session ended (≥ 10 min, computed with the database's `now()`). The version's `source` is the previous `content_source`; its `edited_at` is the previous `COALESCE(content_updated_at, updated_at)`, so the list shows when that state was last edited, not when it was overwritten. Retention also uses `edited_at`.
- **Skipped snapshots:** identical to the latest version (title, emoji, colour, blocks equal in SQL) and a blank previous state (`blocks = '[]'` and `title = ''`; the create-then-PATCH flows of MCP, AI document and Daily note seeding) are not saved (builder's call).
- **Naming the current state** when the latest version is identical and unnamed names that row instead of inserting a duplicate (builder's call). Names are 1–100 characters after `cleanText`; `null` or `''` clears the name.
- **Restore** reuses `updateDocument(sql, userId, {id, title, emoji, color, blocks}, deps, env, {source: 'restore'})`, so `normalizeBlocks`, `content_text`, the Daily note event sync, `replaceDocumentLinks`, Meilisearch sync and the `documents_workspace_revision` trigger (0136 already fires on `title, emoji, blocks, color`) all run unchanged. No `updatedAt` guard: anything a concurrent tab wrote is itself snapshotted first.
- **Diff:** own LCS in `src/lib/documentVersionDiff.js` (no dependency; `package.json` has none and a 0-byte static cost is the point). Block alignment by Editor.js `id`, falling back to `type + JSON(data)` for legacy blocks without ids; word diff on whitespace-split tokens. Always diffs older → newer by `edited_at` ("Current version" is newest).
- **Mounting:** the panel (`DocumentVersionHistory.vue`) and the read-only view (`DocumentVersionView.vue`) are `defineAsyncComponent`s in `DocumentsView.vue`, which already loads `DocumentEditor` lazily, so neither is in the editor's static graph. They import only new modules or modules `DocumentsView` already imports statically (the store, `lib/jsonRequest`, `lib/apiWorkers`, `lib/deepEqual`, `lib/offlineCache`). **Never import a module that today lives only in the editor chunk** (`documentExport.js`, `documentHistory.js`, Editor.js tools): that splits it out and costs the editor ~1 KB. API calls and the restore apply live in lazy `src/lib/documentVersions.js` taking the store as an argument, not in the store.
- **Entry point:** the open document has no ⋯ menu today (its actions are the icon buttons in `.section-actions` of `DocumentsView`'s statusbar). Add a `history` icon button "Version history" there, and a "Version history" item to the document row's ⋯ (`more_vert`) menu in `DocumentsBrowser.vue` that opens `/documents/<id>?history=1`. See the questions file. While a version is shown, the editor stays mounted under `v-show="false"` so its undo stack and pending blocks survive. One side panel at a time (opening history closes Document AI and Follow-through).
- **Confirm dialog:** `window.confirm`, like `lib/documentDeleteConfirmation.js`. Naming uses an inline input in the panel.
- **List size:** no paging; `LIMIT 1000` newest first (retention bounds it, connector-heavy documents might not).

## API JSON shapes (both lanes build against these)

```jsonc
// VersionRow: every response's version object. Blocks only from GET ?id=.
{ "id": "uuid", "document_id": "uuid", "title": "string", "emoji": "string",
  "color": "#1a73e8" | null, "source": "you" | "ai" | "connector" | "restore",
  "name": "string" | null, "edited_at": "ISO timestamp" }

GET  /documents/versions?document=<docId>   200 { "versions": VersionRow[] }      // newest first
                                            404 { "error": "Document not found" }
GET  /documents/versions?id=<versionId>     200 { "version": VersionRow & { "blocks": [] } }
                                            404 { "error": "Version not found" }
     (neither or both params, or a non-uuid) 400 { "error": "Pass document or id" }
POST /documents/versions  { "document": "<docId>", "name": "Before rewrite" }
                                            201 { "version": VersionRow }
                                            400 { "error": "A name of 1 to 100 characters is required" }
                                            404 { "error": "Document not found" }
PATCH /documents/versions { "id": "<versionId>", "name": "New name" | null }
                                            200 { "version": VersionRow }
                                            404 { "error": "Version not found" }
POST /documents/versions/restore { "id": "<versionId>" }
                                            200 { "document": { id, folder_id, title, emoji, starred, tags,
                                                  color, properties, blocks, created_at, updated_at } }
                                            404 { "error": "Version not found" }
PATCH /documents  (existing) gains optional "source": "you" | "ai"   400 { "error": "source must be 'you' or 'ai'" }
```

Methods other than these on `/documents/versions` → 405 with `Allow: GET, POST, PATCH`; on `/documents/versions/restore` → 405 `Allow: POST`.

## Lanes and dependencies

| Lane   | Tasks                            | Repo / branch                                                           |
| ------ | -------------------------------- | ----------------------------------------------------------------------- |
| Worker | K1 → K2 → K3 → K4                | Cookie-Worker, new branch `feature/document-version-history` off `main` |
| Web    | W1, W2 (parallel) → W3 → W4 → W5 | Cookie-Web-tint, branch `feature/document-version-history`              |
| Docs   | D1                               | Cookie-Docs, new branch off `main`                                      |

- The Web lane needs nothing from the Worker lane to build or test: it codes against the shapes above, the localApi stub (W5) and `page.route`. Sending `source` in `PATCH /documents` is safe before the Worker ships (the current Worker ignores unknown keys).
- D1 can be written in parallel; merge it after K4 and W5 are merged so it describes what shipped.
- **Deploy order:** merge Cookie-Worker PR → `migrate.yml` applies 0139 → run the Deploy workflow for `cookie-web-tasks` only → verify with real traffic (open a document, edit, `GET /documents/versions?document=` returns 200; a save still returns 200) → merge Cookie-Web (Vercel ships it) → merge Cookie-Docs. `cookie-mcp` needs no deploy.

---

## Worker lane

### Task K1: Migration 0139 — `document_versions` and content columns

**Files:**

- Create: `migrations/0139_document_versions.sql` (use the next free number if 0139 is taken when you start)
- Create: `migrations/__tests__/document-versions.test.js`
- Modify: `.github/workflows/ci.yml` (one more Postgres service on host port 5440, db `cookie_document_versions_test`, env `DOCUMENT_VERSIONS_TEST_DATABASE_URL`, same shape as the email-expiry one)

**Interfaces:**

- Produces: table `document_versions(id, user_id, document_id, title, emoji, color, blocks, source, name, edited_at, created_at)`; columns `documents.content_updated_at timestamptz NULL DEFAULT now()`, `documents.content_source text NOT NULL DEFAULT 'you'`; `document_image_references.source_kind` accepts `'version'`.

The SQL (the shape is the decision; write it as is):

```sql
BEGIN;
ALTER TABLE public.documents ADD COLUMN content_updated_at timestamptz,
  ADD COLUMN content_source text NOT NULL DEFAULT 'you'
    CONSTRAINT documents_content_source_check CHECK (content_source IN ('you','ai','connector','restore'));
-- Existing rows keep NULL (read as updated_at); only new rows get now().
ALTER TABLE public.documents ALTER COLUMN content_updated_at SET DEFAULT now();

CREATE TABLE public.document_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  title text NOT NULL, emoji text NOT NULL, color text, blocks jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('you','ai','connector','restore')),
  name text CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 100),
  edited_at  timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX document_versions_document_idx
  ON public.document_versions (document_id, edited_at DESC, id DESC);
ALTER TABLE public.document_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.document_versions FROM anon, authenticated;

-- Images referenced only by an old version must survive object cleanup.
ALTER TABLE public.document_image_references
  DROP CONSTRAINT document_image_references_source_kind_check,
  ADD CONSTRAINT document_image_references_source_kind_check
    CHECK (source_kind IN ('document','template','version'));
CREATE TRIGGER document_versions_image_references
  AFTER INSERT OR DELETE ON public.document_versions
  FOR EACH ROW EXECUTE FUNCTION public.track_document_images('version');
COMMIT;
```

Check the real name of the 0103 CHECK constraint with `\d document_image_references` against the test database before relying on `document_image_references_source_kind_check`.

- [ ] **Step 1: Write the failing DB test** in `migrations/__tests__/document-versions.test.js`, modelled on `object-cleanup-migration.test.js` (localhost + `/cookie_document_versions_test` guard, throw in CI without the URL, `describe.skipIf(!databaseUrl)`). Setup: roles, `users`, minimal `documents (id, user_id, title text NOT NULL DEFAULT '', emoji text NOT NULL DEFAULT '🔹', color text, blocks jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now())`, `document_templates` and the other tables 0103 needs, apply 0103 then 0139 with the `BEGIN/COMMIT` strip. Tests:

```js
it('existing documents keep a NULL content_updated_at and source you; new rows get now()', …
  expect(old.content_updated_at).toBeNull(); expect(old.content_source).toBe('you');
  expect(fresh.content_updated_at).not.toBeNull();
it('rejects an unknown source and a 101-character name', …
  await expect(sql`INSERT … source 'bot'`).rejects.toThrow(/check/);
it('an image only an old version references stays referenced after the document drops it', …
  // insert a version whose blocks carry IMAGE_URL, then UPDATE documents SET blocks = '[]'
  expect(await sql`SELECT source_kind FROM document_image_references WHERE pathname = ${PATH}`)
    .toEqual([{ source_kind: 'version' }]);
  expect((await sql`SELECT unreferenced_at FROM document_images WHERE pathname = ${PATH}`)[0].unreferenced_at).toBeNull();
it('deleting the document cascades its versions and unreferences their images', …
  expect(await sql`SELECT count(*)::int AS n FROM document_versions`).toEqual([{ n: 0 }]);
  expect(images[0].unreferenced_at).not.toBeNull();
```

- [ ] **Step 2: Run it to see it fail.** Start a throwaway Postgres 17 on 5440 (`docker run --rm -d -p 5440:5432 -e POSTGRES_PASSWORD=document-versions-test-only -e POSTGRES_DB=cookie_document_versions_test postgres:17`), then `DOCUMENT_VERSIONS_TEST_DATABASE_URL=postgres://postgres:document-versions-test-only@127.0.0.1:5440/cookie_document_versions_test npx vitest run migrations/__tests__/document-versions.test.js`. Expected: FAIL, the migration file does not exist.
- [ ] **Step 3: Write the migration** (SQL above) and the `ci.yml` service + env line.
- [ ] **Step 4: Run the test again.** Expected: PASS. Also `npx vitest run migrations/__tests__/migrate.test.js` (PASS).
- [ ] **Step 5: Commit** `git add migrations/0139_document_versions.sql migrations/__tests__/document-versions.test.js .github/workflows/ci.yml && git commit -m "Document versions table and content write columns"`

### Task K2: Capture versions in the update path

**Files:**

- Create: `workers/cookie-web-tasks/src/documentVersions.js`
- Modify: `workers/cookie-web-tasks/src/documents.js` (`createDocument`, `updateDocument`)
- Test: `workers/cookie-web-tasks/test/documentVersions.test.js` (pure + mock SQL), `workers/cookie-web-tasks/test/documents.test.js` (update the expected call order of existing PATCH tests), `migrations/__tests__/document-versions.test.js` (real SQL for capture and prune)

**Interfaces:**

- Consumes: K1 columns and table.
- Produces (in `documentVersions.js`):
  - `export const VERSION_SOURCES = ['you', 'ai', 'connector', 'restore']`
  - `export function resolveWriteSource(body: any): 'you' | 'ai' | 'connector' | null` — `internalCaller()` → `'connector'`; `body.source` undefined or `'you'` → `'you'`; `'ai'` → `'ai'`; anything else → `null` (caller answers 400).
  - `export function shouldCaptureVersion({ source, previousSource, sessionEnded }: { source: string, previousSource: string, sessionEnded: boolean }): boolean`
  - `export async function captureDocumentVersion(sql, userId: string, documentId: string, { name = null, force = false }: { name?: string | null, force?: boolean } = {}): Promise<{ id: string } | null>` (`force` drops the blank and identical guards; used only for naming) — one `INSERT INTO document_versions (…) SELECT d.user_id, d.id, d.title, d.emoji, d.color, d.blocks, d.content_source, COALESCE(d.content_updated_at, d.updated_at), ${name} FROM documents d WHERE d.id = … AND d.user_id = … AND NOT (d.blocks = '[]'::jsonb AND d.title = '') AND NOT EXISTS (latest version by edited_at DESC, id DESC with equal title, emoji, color IS NOT DISTINCT FROM, blocks) RETURNING id`, then `pruneDocumentVersions` when a row was inserted. Must run inside the caller's transaction, after the row is locked.
  - `export function pruneDocumentVersions(sql, documentId: string): Promise<unknown>` — the SQL below.
- `updateDocument(sql, userId, body, deps, env = {}, options = {})` gains `options.source?: 'restore'`; otherwise the source comes from `resolveWriteSource(body)`.

Prune SQL (decides the retention semantics):

```sql
DELETE FROM document_versions v
USING (
  SELECT id, row_number() OVER (
           PARTITION BY (edited_at AT TIME ZONE 'UTC')::date
           ORDER BY edited_at DESC, id DESC) AS day_rank
  FROM document_versions
  WHERE document_id = ${documentId} AND edited_at < now() - interval '30 days'
) old
WHERE v.id = old.id AND v.name IS NULL
  AND (v.edited_at < now() - interval '1 year' OR old.day_rank > 1)
```

(A named version can be its day's latest; earlier unnamed ones that day are then deleted — builder's call.)

Changes in `updateDocument`'s document branch:

- `const source = options.source ?? resolveWriteSource(body)`; `null` → 400 `source must be 'you' or 'ai'` before any query.
- `touchesContent = title || blocks || emoji || color in body`. The `FOR UPDATE` read now runs when `touchesContent || touchesFolder` and also selects `content_source, (COALESCE(content_updated_at, updated_at) <= now() - interval '10 minutes') AS session_ended`. No extra round trip for an ordinary save.
- When `touchesContent && shouldCaptureVersion(...)`: `captured = await captureDocumentVersion(sql, userId, body.id)` **before** the UPDATE.
- The UPDATE adds `content_source` to `updates` when `touchesContent`, and `content_updated_at = CASE WHEN ${touchesContent} THEN now() ELSE d.content_updated_at END` as a plain parameter (a nested `sql\`\`` fragment would consume a result in the test mock).
- If the UPDATE matched no row and `captured` is set, throw a private `StaleWrite` error so `sql.begin` rolls the version back; catch it outside the transaction and fall through to the existing 409/404 handling.
- `createDocument`'s INSERT sets `content_source` to `internalCaller() ? 'connector' : 'you'`.

- [ ] **Step 1: Write the failing tests.**

`test/documentVersions.test.js`:

```js
it('captures for ai, connector and restore whatever the gap', () => {
  for (const source of ['ai', 'connector', 'restore'])
    expect(shouldCaptureVersion({ source, previousSource: 'you', sessionEnded: false })).toBe(true)
})
it('captures a you write after a different writer, or after a 10-minute gap, and not otherwise', () => {
  expect(shouldCaptureVersion({ source: 'you', previousSource: 'ai', sessionEnded: false })).toBe(
    true,
  )
  expect(shouldCaptureVersion({ source: 'you', previousSource: 'you', sessionEnded: true })).toBe(
    true,
  )
  expect(shouldCaptureVersion({ source: 'you', previousSource: 'you', sessionEnded: false })).toBe(
    false,
  )
})
it('resolves the source: internal caller → connector, body ai → ai, default you, junk → null', async () => {
  expect(resolveWriteSource({})).toBe('you')
  expect(resolveWriteSource({ source: 'ai' })).toBe('ai')
  expect(resolveWriteSource({ source: 'connector' })).toBeNull()
  expect(
    runAsInternalCaller({ userId: USER_ID, email: 'a@b.c' }, () =>
      resolveWriteSource({ source: 'ai' }),
    ),
  ).toBe('connector')
})
```

`test/documents.test.js` (new `describe('version capture')`, mock SQL queue in call order: FOR UPDATE row → [capture INSERT → prune] → UPDATE → …):

```js
it('an ordinary save inside a session adds no query', … previous row { content_source: 'you', session_ended: false }
  expect(texts.some((t) => t.includes('document_versions'))).toBe(false);
it('a save after a 10-minute gap snapshots before the UPDATE and prunes', … session_ended: true
  expect(texts[1]).toContain('INSERT INTO document_versions'); expect(texts[2]).toContain('DELETE FROM document_versions');
  expect(texts[3]).toContain('UPDATE documents');
it('a stale updatedAt rolls the snapshot back and answers 409', … sql.begin mock that records a rollback when the callback throws
  expect(response.status).toBe(409); expect(rolledBack).toBe(true);
it('a tags, star, folder or properties-only save never snapshots and keeps content_source', …
  expect(setCall.text).not.toContain('content_source');
it('an emoji-only or colour-only save is a content write', … expect(setCall.text).toContain('content_source');
it('records source ai from the body and rejects source connector from the body with 400', …
it('a connector write (internal caller) snapshots even inside a session', … runAsInternalCaller(...)
```

`migrations/__tests__/document-versions.test.js` (import `captureDocumentVersion`, `pruneDocumentVersions` from the Worker source, as `private-notes.test.js` imports its handler):

```js
it('skips a snapshot identical to the latest version and a blank document', …
  expect(await captureDocumentVersion(sql, USER, doc)).not.toBeNull();
  expect(await captureDocumentVersion(sql, USER, doc)).toBeNull();   // identical
  expect(await captureDocumentVersion(sql, USER, blankDoc)).toBeNull();
it('uses content_updated_at, or updated_at when NULL, as edited_at, and content_source as source', …
it('prune keeps <30 days, the latest per UTC day to 1 year, named ones always, and drops >1 year', …
  // seed edited_at: now-1d ×2, now-40d at 09:00Z and 23:30Z, the same day 22:00Z named, now-400d, now-400d named
  expect(remaining.map((v) => v.label)).toEqual(['1d-a', '1d-b', '40d-2330', '40d-named', '400d-named']);
it('captures nothing for another user\'s document', … expect(await captureDocumentVersion(sql, OTHER, doc)).toBeNull();
```

- [ ] **Step 2: Run them to see them fail.** `npx vitest run workers/cookie-web-tasks/test/documentVersions.test.js workers/cookie-web-tasks/test/documents.test.js` and the DB suite as in K1. Expected: FAIL (module missing; existing PATCH tests may also fail once the new SELECT columns exist — update their expected call indices, not their intent).
- [ ] **Step 3: Implement** `documentVersions.js` and the `documents.js` changes with the signatures above. Add JSDoc types so `npm run typecheck` passes.
- [ ] **Step 4: Run** the three suites again, then `npm test && npm run lint && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Snapshot a document's previous state at session boundaries and before AI, connector and restore writes"`

### Task K3: Version API and routes

**Files:**

- Modify: `workers/cookie-web-tasks/src/documentVersions.js` (handlers), `workers/cookie-web-tasks/src/worker.js` (routing and its header comment)
- Test: `workers/cookie-web-tasks/test/documentVersions.test.js`, `workers/cookie-web-tasks/test/worker.test.js`

**Interfaces:**

- Consumes: `captureDocumentVersion` (K2), `cleanText` and `validId` (existing).
- Produces:
  - `export async function getDocumentVersions(sql, userId: string, url: URL): Promise<Response>` — `?document=` list (no blocks, `ORDER BY edited_at DESC, id DESC LIMIT 1000`, 404 when the document is not the user's) or `?id=` one version with blocks.
  - `export async function nameDocumentVersion(sql, userId: string, body: any): Promise<Response>` — in `sql.begin`: lock the document `FOR UPDATE` (404 if not the user's); if the latest version equals the current row and is unnamed, `UPDATE … SET name`; else `captureDocumentVersion(sql, userId, body.document, { name })` with `{ name, force: true }`. 201 `{ version }`.
  - `export async function renameDocumentVersion(sql, userId: string, body: any): Promise<Response>` — `null` or `''` clears; 200 `{ version }`.
  - Route in `worker.js`, before the `segments.length > 1` 404 of the `documents` branch: `segments[1] === 'versions'` with length 2 (GET/POST/PATCH) or `segments[2] === 'restore'` with length 3 (POST, Task K4). Bodies through `withJsonBody`.

- [ ] **Step 1: Write the failing tests.**

```js
it('lists a document\'s versions newest first without blocks', … expect(body.versions[0]).not.toHaveProperty('blocks'); expect(text).toContain('ORDER BY v.edited_at DESC');
it('answers 404 for another user\'s document and another user\'s version id', … (queries carry user_id = USER_ID; empty result → 404)
it('returns one version with blocks', … expect(body.version.blocks).toEqual(blocks);
it('400 for neither, both, or a non-uuid param', …
it('names the current state: 201, inserts with the name', … expect(insert.values).toContain('Before rewrite');
it('names the latest identical unnamed version instead of inserting', … expect(texts).toContain(expect.stringContaining('UPDATE document_versions'));
it('rejects an empty or 101-character name with 400 and clears a name with null', …
it('routes GET/POST/PATCH /documents/versions and 405s DELETE with Allow: GET, POST, PATCH', … (worker.test.js)
```

- [ ] **Step 2: Run** `npx vitest run workers/cookie-web-tasks/test/documentVersions.test.js workers/cookie-web-tasks/test/worker.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the handlers and routes. Error copy exactly as in "API JSON shapes".
- [ ] **Step 4: Run** again, then `npm test && npm run lint && npm run typecheck && npm run knip`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Version history endpoints: list, read, name and rename"`

### Task K4: Restore

**Files:**

- Modify: `workers/cookie-web-tasks/src/documentVersions.js`, `workers/cookie-web-tasks/src/worker.js`
- Test: `workers/cookie-web-tasks/test/documentVersions.test.js`

**Interfaces:**

- Consumes: `updateDocument(sql, userId, body, deps, env, { source: 'restore' })` (K2), `normalizeBlocks`.
- Produces: `export async function restoreDocumentVersion(sql, userId: string, body: any, deps, env): Promise<Response>` — reads the version scoped to `user_id` (404 `Version not found`), calls `updateDocument` with `{ id: version.document_id, title, emoji, color, blocks }`, and on 200 answers `{ document: { ...document, blocks: normalizeBlocks(version.blocks) } }`. Routed at `POST /documents/versions/restore` (405 `Allow: POST` otherwise).

- [ ] **Step 1: Write the failing tests.**

```js
it('restore snapshots the current state, then writes title, emoji, colour and blocks with source restore', …
  expect(texts[2]).toContain('INSERT INTO document_versions');           // pre-restore snapshot, no gap needed
  expect(updateCall.values).toContain('restore');
  expect(texts.some((t) => t.includes('document_links'))).toBe(true);    // replaceDocumentLinks ran
  expect(setCall.text).toContain('content_text');
it('returns the restored document with its blocks', … expect(body.document.blocks).toEqual(version.blocks);
it('404 for another user\'s version and for a missing id; 400 for a non-uuid', …
it('does not send an updatedAt guard', … expect(updateCall.values.filter((v) => v === null)).toContain(null) // expectedUpdatedAt null
```

- [ ] **Step 2: Run** `npx vitest run workers/cookie-web-tasks/test/documentVersions.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `restoreDocumentVersion` and its route.
- [ ] **Step 4: Run the Worker pre-push set:** `npm test && npm run lint && npm run typecheck && npm run format:check && npm run knip && npm run types -- --all --check`, plus the K1 DB suite. Expected: all PASS.
- [ ] **Step 5: Commit** `git commit -m "Restore a document version through the normal update path"`, push, open the PR. After merge: confirm `migrate.yml` applied 0139, then Deploy workflow `worker: cookie-web-tasks`, then verify with real traffic (see Deploy order).

---

## Web lane

### Task W1: Versions API client, restore apply, and `source: 'ai'` on AI saves

**Files:**

- Create: `src/lib/documentVersions.js`
- Modify: `src/lib/documentSaves.js` (`scheduleContentSave`), `src/stores/documents.js` (`createAiDocument`'s blocks PATCH), `src/views/DocumentsView.vue` (`applyAiProposal`, `addDecisionsToNotes`)
- Test: `src/lib/__tests__/documentVersions.spec.js`, `src/stores/__tests__/documents.spec.js`, `src/views/__tests__/DocumentsView.spec.js`

**Interfaces:**

- Produces (`src/lib/documentVersions.js`, every function takes the documents store first; requests use `store.authHeaders` + `jsonRequest(\`${TASKS_API_URL}/documents/versions…\`)`):
  - `export const SOURCE_LABELS = { you: 'You', ai: 'AI suggestion', connector: 'Cookie connector', restore: 'Restored' }`
  - `listVersions(store, documentId: string): Promise<VersionRow[]>`
  - `getVersion(store, id: string): Promise<VersionRow & { blocks: any[] }>`
  - `nameCurrentVersion(store, documentId: string, name: string): Promise<VersionRow>`
  - `renameVersion(store, id: string, name: string | null): Promise<VersionRow>`
  - `restoreVersion(store, id: string): Promise<Document>` (the response's `document`, blocks included)
  - `applyRestoredDocument(store, document): Promise<void>` — updates the list row (`Object.assign` + `store.syncDocumentPages(row, previous)`), and when it is the open document sets `store.openDoc = { ...store.openDoc, ...document }`, `store.openBlocksUpdatedAt = document.updated_at`, `store.saveState = 'saved'`, `store.editorRevision++`; then `cacheDocumentUpdate(document.id, document, offlineOwner())`.
- `scheduleContentSave(id, patch)`: when `patch.source === 'ai'`, the queued entry keeps `source: 'ai'` (it then rides in the PATCH body and in an offline outbox payload). Do not add `source` to `CONTENT_FIELDS`.

- [ ] **Step 1: Write the failing tests.**

```js
// documentVersions.spec.js (fetch stubbed)
it('lists versions for a document', … expect(fetch).toHaveBeenCalledWith(`${TASKS_API_URL}/documents/versions?document=${DOC}`, expect.objectContaining({ method: 'GET' }))
it('restores, then reloads the open editor with the restored blocks', …
  await applyRestoredDocument(store, restored)
  expect(store.openDoc.blocks).toEqual(restored.blocks); expect(store.editorRevision).toBe(before + 1);
  expect(store.openBlocksUpdatedAt).toBe(restored.updated_at);
  expect(store.documents.find((d) => d.id === DOC).title).toBe(restored.title);
it('leaves another open document alone', … expect(store.editorRevision).toBe(before);
// documents.spec.js
it('an AI proposal save sends source ai once', … store.scheduleContentSave(DOC, { title, blocks, source: 'ai' }); await store.flushPendingSave()
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toMatchObject({ id: DOC, source: 'ai' });
it('an ordinary save sends no source', … expect(body).not.toHaveProperty('source');
// DocumentsView.spec.js
it('applying an AI proposal saves with source ai', …
```

- [ ] **Step 2: Run** `npx vitest run src/lib/__tests__/documentVersions.spec.js src/stores/__tests__/documents.spec.js src/views/__tests__/DocumentsView.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Mark test-only exports `/** @internal */` (knip `--production`).
- [ ] **Step 4: Run** the specs again, then `npm run lint && npm run knip`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Version history API client; AI proposal saves say source ai"`

### Task W2: Block and word diff

**Files:**

- Create: `src/lib/documentVersionDiff.js`
- Test: `src/lib/__tests__/documentVersionDiff.spec.js`

**Interfaces:**

- Produces:
  - `export const TEXT_BLOCK_TYPES = ['paragraph', 'header', 'list', 'code']` (everything else is a rich block)
  - `export function blockText(block): string` — paragraph/header: inline HTML to text via `DOMParser` `textContent`; list: items flattened depth-first, one per line, checklist items prefixed `☐ ` / `☑ `; code: `data.code`. Do not import `documentExport.js`.
  - `export function wordDiff(before: string, after: string): Array<{ op: 'same' | 'add' | 'del', text: string }>` — tokens from `split(/(\s+)/)`, LCS, adjacent same-op parts merged. If `tokens(before) × tokens(after) > 1_000_000`, return `[{op:'del', text: before}, {op:'add', text: after}]` (empty parts omitted).
  - `export function diffDocuments(before: { title, emoji, color, blocks }, after: { title, emoji, color, blocks }): { title: { before: string, after: string, words: Part[] | null }, emojiChanged: boolean, colorChanged: boolean, blocks: BlockRow[] }` where `BlockRow = { kind: 'added' | 'removed' | 'changed' | 'unchanged', type: string, before?: block, after?: block, words?: Part[] }`. Align by key `block.id ?? \`${type}:${JSON.stringify(data)}\``with LCS (over`4_000_000`cells: align by position). A matched pair is`unchanged`when`deepEqual`, else `changed` (`words`only for text types with the same type). An unmatched`removed`directly followed by an unmatched`added`of the same text type pairs into one`changed` row (builder's call).

- [ ] **Step 1: Write the failing tests.**

```js
expect(wordDiff('the quick fox', 'the slow fox')).toEqual([
  { op: 'same', text: 'the ' }, { op: 'del', text: 'quick' }, { op: 'add', text: 'slow' }, { op: 'same', text: ' fox' }]);
expect(wordDiff('', 'new')).toEqual([{ op: 'add', text: 'new' }]);
it('falls back to whole-text replace past the cell cap, within 200 ms', … 5,000 words each side
  expect(parts).toEqual([{ op: 'del', text: a }, { op: 'add', text: b }]);
it('marks added, removed, changed and unchanged blocks by id', …
  expect(rows.map((r) => r.kind)).toEqual(['unchanged', 'removed', 'changed', 'added']);
it('a changed table, image or drawing is changed with no words', … expect(row).toMatchObject({ kind: 'changed', type: 'table' }); expect(row.words).toBeUndefined();
it('aligns legacy blocks without ids by content', …
it('reports a title word diff and emoji or colour changes', … expect(diff.emojiChanged).toBe(true);
it('strips inline HTML for the text it diffs', … expect(blockText({ type: 'paragraph', data: { text: 'a <b>bold</b> word' } })).toBe('a bold word');
it('flattens nested and checklist list items', …
```

- [ ] **Step 2: Run** `npx vitest run src/lib/__tests__/documentVersionDiff.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement** with typed arrays for the LCS table (`Uint32Array`), backtracking from the end.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Word and block diff for document versions"`

### Task W3: Version history panel and read-only diff view

**Files:**

- Create: `src/components/DocumentVersionHistory.vue`, `src/components/DocumentVersionView.vue`
- Test: `src/components/__tests__/DocumentVersionHistory.spec.js`, `src/components/__tests__/DocumentVersionView.spec.js`

**Interfaces:**

- Consumes: W1 client and `SOURCE_LABELS`, W2 `diffDocuments`, `blockText`.
- `DocumentVersionHistory` props `{ documentId: string, current: { title, emoji, color, blocks, updated_at } }`; emits `view({ older, newer, olderLabel, newerLabel } | null)` (null = back to the editor), `restore(version)`, `name()` (name current, after the parent flushes), `close`. Exposes `reload(): Promise<void>`. Renders an `<aside class="document-versions-panel" aria-label="Version history">` with heading "Version history", a "Current version" row, then one row per version (a button carrying `data-version-id`): date and time (`Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })` of `edited_at`), `SOURCE_LABELS[source]`, and the name when set. Selecting a row fetches it with `getVersion` (cache by id) and emits `view` with that version as `older` and the current document as `newer`. "Compare with…" is a `<select>` of the other rows ("Current version" included); picking one fetches it and emits `view` with the two ordered by `edited_at` (current is newest). Buttons for a selected version: **Restore this version**, **Name this version** (inline input; Enter saves via `renameVersion`, empty clears), **Close**. On "Current version": **Name current version** (inline input; the parent flushes, then `nameCurrentVersion`). Empty list copy: "No earlier versions yet." Errors show inline (`role="alert"`). Layout follows the existing `.document-ai-panel` and `main.css` tokens; z-index only from the scale tokens (`zIndex.spec.js`).
- `DocumentVersionView` props `{ older, newer, olderLabel: string, newerLabel: string }`; read-only (no `contenteditable`). A header "Changes from {olderLabel} to {newerLabel}", the title with its word diff, "Icon changed" / "Background changed" notes, then one element per `BlockRow`: `.version-block-added` (highlighted), `.version-block-removed` (struck through), text `changed` rows with `<ins>` / `<del>` spans, rich rows showing a type label (Table, Drawing, Image, Board, Contents, Divider) and "Changed" or "Unchanged" (and "Added" / "Removed"). Text is rendered as text, never `v-html`.

- [ ] **Step 1: Write the failing tests.**

```js
it('lists Current version first, then versions newest first with source labels and names', …
  expect(rows.map((r) => r.text())).toEqual([expect.stringContaining('Current version'),
    expect.stringMatching(/AI suggestion/), expect.stringMatching(/Before rewrite.*You|You.*Before rewrite/)]);
it('selecting a version emits view with it as older and the current document as newer', …
it('Compare with orders the pair by edited_at', … expect(wrapper.emitted('view').at(-1)[0].older.id).toBe(OLDER);
it('Restore this version emits restore; Name this version renames on Enter', … expect(renameVersion).toHaveBeenCalledWith(store, V1, 'Draft 2');
it('shows the empty state', … expect(wrapper.text()).toContain('No earlier versions yet.');
// View
it('highlights added blocks, strikes removed ones, and diffs words in changed text', …
  expect(wrapper.find('.version-block-removed').text()).toContain('Old paragraph');
  expect(wrapper.find('ins').text()).toBe('slow'); expect(wrapper.find('del').text()).toBe('quick');
it('a changed table shows Changed with no inner diff', … expect(row.text()).toContain('Table'); expect(row.text()).toContain('Changed');
it('renders block HTML as text', … expect(wrapper.find('b').exists()).toBe(false);
```

- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/DocumentVersionHistory.spec.js src/components/__tests__/DocumentVersionView.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement** both components.
- [ ] **Step 4: Run** again, then `npx vitest run src/assets`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Version history panel and read-only diff view"`

### Task W4: Wire the panel into the document view: entry points, name and restore flows

**Files:**

- Modify: `src/views/DocumentsView.vue`, `src/components/DocumentsBrowser.vue`
- Test: `src/views/__tests__/DocumentsView.spec.js`, `src/components/__tests__/DocumentsBrowser.spec.js`

**Interfaces:**

- Consumes: W3 components (only via `defineAsyncComponent(() => import(...))`), W1 `restoreVersion`, `applyRestoredDocument`, `nameCurrentVersion`.
- `DocumentsView` state: `historyOpen: Ref<boolean>`, `versionView: Ref<null | { older, newer, olderLabel, newerLabel }>`. A `history` icon button (aria-label and title "Version history", `aria-expanded`, `aria-controls="document-versions-panel"`) in `.section-actions`. Opening it awaits `flushEditor()` (the existing `editorComponent.flushPendingBlocks` + `store.flushPendingSave`), closes Document AI and Follow-through, and focuses the panel heading. While `versionView` is set, `<DocumentVersionView>` renders in `.editor-with-sidebar` and `<DocumentEditor>` gets `v-show="false"` (stays mounted). Escape and Close return to the editor and focus the button. Changing document (`route.params.id`) closes the panel. `?history=1` on load opens the panel and is removed with `router.replace`.
- `async function restoreFromHistory(version)`: `window.confirm('Restore this version?\n\nThe current document is kept in Version history, so you can go back to it.')` → `if (!(await flushEditor()))` show "Save your current changes before restoring." and stop → `restoreVersion` → `applyRestoredDocument` → `versionView = null` → `panel.reload()`. Errors: "Could not restore this version." Disable the button while running.
- `async function nameCurrent(name)`: `flushEditor()` first (refuse with the same message on failure), then `nameCurrentVersion`, then `panel.reload()`.
- `DocumentsBrowser` document rows: a "Version history" `menuitem` (`data-action="history"`) that routes to `/documents/<id>?history=1`.

- [ ] **Step 1: Write the failing tests.**

```js
it('Version history flushes a pending save before the panel opens', … expect(flushPendingSave).toHaveBeenCalledBefore(panelMounted)
it('restore refuses when the pending save fails, and calls no restore endpoint', …
  store.flushPendingSave = vi.fn().mockResolvedValue(false)
  expect(wrapper.text()).toContain('Save your current changes before restoring.'); expect(restoreVersion).not.toHaveBeenCalled();
it('restore asks for confirmation, then reloads the editor with the restored content', …
  expect(window.confirm).toHaveBeenCalled(); expect(store.editorRevision).toBe(before + 1);
it('a cancelled confirm changes nothing', …
it('viewing a version hides the editor without unmounting it', … expect(editor.isVisible()).toBe(false); expect(editor.exists()).toBe(true);
it('?history=1 opens the panel and drops the query', …
it('opening Version history closes Document AI', …
// DocumentsBrowser.spec.js
it('a document row menu has Version history that opens the document with history=1', … expect(push).toHaveBeenCalledWith(`/documents/${DOC}?history=1`)
```

- [ ] **Step 2: Run** `npx vitest run src/views/__tests__/DocumentsView.spec.js src/components/__tests__/DocumentsBrowser.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Open Version history from the document; name and restore versions"`

### Task W5: Fixture server stub, e2e, and the bundle check

**Files:**

- Modify: `scripts/localApi/plugin.js` (route `segments[1] === 'versions'` inside `handleWorkerDocuments`' caller, before the generic documents handling)
- Create: `e2e/document-version-history.spec.js`
- Modify only if the measured build is over: `scripts/bundleBudget.mjs` (raise the DocumentEditor budget by 1 KB with one sentence in its comment saying why, as the file's history does — builder's call, last resort)

**Interfaces:**

- The stub keeps `state.docVersions = []` and implements the five endpoints with the exact shapes above: `POST` names the current state of `state.documents` (`source: doc.content_source ?? 'you'`, `edited_at: doc.updated_at`); `restore` first pushes a snapshot of the current document (unnamed, its own source), then writes title, emoji, color, blocks, sets `content_source = 'restore'`, bumps `updated_at`, and answers `{ document }` with blocks. The existing `PATCH /documents` stub records `body.source` into `doc.content_source` and does not snapshot (e2e seeds versions through `POST /__e2e__/tasks-api/documents/versions`).

- [ ] **Step 1: Write the failing e2e spec** (`import { expect, test } from './workerFixtures.js'`, seeding like `document-backlinks.spec.js`):

```js
test('a named version shows its diff against the current document and restores', async ({ page }) => {
  // seed: PATCH doc blocks [p1 "Keep this", p2 "the quick fox"]; POST versions { document, name: 'Before rewrite' };
  // PATCH doc blocks [p1 "Keep this", p2 "the slow fox", p3 "New paragraph"]
  await page.goto(`/documents/${DOC}`)
  await page.getByRole('button', { name: 'Version history' }).click()
  await page.getByRole('button', { name: /Before rewrite/ }).click()
  await expect(page.locator('.version-block-added')).toContainText('New paragraph')
  await expect(page.locator('del')).toHaveText('quick')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await expect(page.locator('.codex-editor')).toContainText('the quick fox')
  await expect(page.locator('.codex-editor')).not.toContainText('New paragraph')
  await expect(page.locator('.document-versions-panel [data-version-id]')).toHaveCount(2) // Before rewrite + the pre-restore snapshot
})
test('typing just before restore is kept as a version, not lost', …  // type, open history immediately, restore; the typed text appears in a listed version's view
test('Version history from the documents browser opens the panel', …
```

- [ ] **Step 2: Run** `npx playwright test e2e/document-version-history.spec.js --project=chromium`. Expected: FAIL (no stub).
- [ ] **Step 3: Implement the stub.**
- [ ] **Step 4: Run** the spec again, plus `npx playwright test e2e/documents.spec.js e2e/document-save-conflict.spec.js e2e/meeting-follow-through.spec.js --project=chromium` (AI apply and save flows). Expected: PASS.
- [ ] **Step 5: Measure the editor the Vercel way** (temporary untracked `vite.measure.config.js` with `sentryVitePlugin`, dummy `VITE_SENTRY_DSN`, `VERCEL_ENV=preview`, a 40-character `VERCEL_GIT_COMMIT_SHA`; read `bundle-budgets.json`; delete the config and output). Expected: the DocumentEditor entry ≤ 1,003,500 and the entry ≤ 544,000. Then the Web pre-push set: `npm run format:check && npm run lint && npm run knip && npm run test:coverage && npm run build`. Expected: all PASS.
- [ ] **Step 6: Commit** `git commit -m "Version history e2e and fixture endpoints"`, push, open the PR. Merge only after `cookie-web-tasks` is deployed with K4.

---

## Docs lane

### Task D1: Cookie-Docs

**Files:**

- Modify: `docs/02-components/01-cookie-web.mdx` (new `## Document version history` after `## Document properties`), `docs/02-components/02-cookie-worker.mdx` (the five endpoints, the capture rule and sources, `internalCaller()` → connector, restore through `updateDocument`, retention), `docs/03-data-model.mdx` (a `document_versions` row in the schema table, `0139`, plus the two new `documents` columns and the `version` image reference kind)

- [ ] **Step 1:** Write the sections from this plan's Decisions and API shapes, in the existing tone of the `Document links and backlinks` sections (what the user sees, then how it works).
- [ ] **Step 2:** Run `npm run format:check && npm run build`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Document version history"`; merge after the Worker and Web PRs.

---

## Self-review notes

- Spec coverage: capture cases 1–3 (K2, K3 naming), source column (K1/K2), identical skip (K2), retention (K2 prune SQL), restore path and editor reload (K4, W1, W4), panel rows/labels/read-only diff/compare/buttons (W3), lazy loading (W3/W4 mounting rule, W5 measure), API (K3/K4), docs (D1). Non-goals respected: tags/properties never captured (K2 test), templates untouched (separate table and branch).
- Names used across lanes: `VersionRow`, `edited_at`, `source`, `SOURCE_LABELS`, `captureDocumentVersion(sql, userId, documentId, { name, force })`, `diffDocuments`, `applyRestoredDocument(store, document)`.
