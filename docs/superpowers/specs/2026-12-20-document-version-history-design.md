# Document version history

Status: approved 2026-12-20.

## Intent and why

Let the owner get back to an earlier state of a document after a bad edit, a lost paragraph or an AI change they regret, and see what changed. Today a document is a single row that every autosave overwrites; the only way back is undo, which dies with the tab.

## Goals

- Browse a document's past versions in a **Version history** panel.
- See any version read-only, with what changed against the current document highlighted (added / removed / changed).
- Compare any two versions with each other.
- Restore a version, safely: restoring is itself undoable.
- Name a version ("Before rewrite") so it is kept for good.

## Non-goals

- Tags and custom properties are not versioned. Only title, emoji, background colour and blocks are.
- No versions for templates or the Daily note template.
- No collaborative/multi-user attribution beyond the source of a change.
- No inner diff of spreadsheets, drawings, images or other rich blocks. They show as "changed".

## Anti-goals

- History must never lose the user's _current_ work. Restore always saves the current state first.
- It must not make normal typing slower. Autosave must not do measurable extra work per keystroke-save.
- Storage must not grow without bound.

## Design as decided

### When a version is saved (server-side, in cookie-web-tasks)

A version is a snapshot of the document's **previous** state, taken inside the same transaction that overwrites it, when:

1. **A session ended.** A blocks/title/emoji/colour write arrives and the document's last content write (`documents.updated_at`, or a dedicated `content_updated_at` if updated_at moves for other reasons) is ≥ 10 minutes ago. The state being overwritten is the end of the previous editing session. This covers "stopped editing for 10 minutes" and "closed the document" with no client timers.
2. **A different kind of writer is about to change it.** An AI proposal being accepted, a write from the Cookie connector (MCP), or a restore. The state before such a write is always snapshotted, whatever the gap.
3. **The user names a version.** "Name current version" snapshots the current state with that name.

Each version records the **source** of the edits that produced it: `you`, `ai`, `connector` or `restore`. It comes from a `documents` column holding the source of the latest content write. Consecutive identical snapshots are skipped.

### Retention (pruned on insert, per document, same transaction)

- Keep every version younger than 30 days.
- 30 days to 1 year old: keep only the latest version of each calendar day (UTC).
- Older than 1 year: delete.
- Named versions are never pruned.

### Restore

Restore snapshots the current state (case 2, its own source), then writes the version's title, emoji, colour and blocks through the normal update path: `normalizeBlocks`, search fields, link index (`replaceDocumentLinks`), workspace revision bump. The latest-write source becomes `restore`. The open editor first flushes any pending autosave, then reloads the restored content.

### Version history panel (Cookie-Web)

- Opened from the document's ⋯ menu ("Version history").
- A side panel lists "Current version" at the top, then versions newest first. Each row shows its date and time, the source ("You", "AI suggestion", "Cookie connector", "Restored") and its name if it has one.
- Selecting a version shows it read-only in place of the editor. Blocks added since are highlighted, removed ones struck through, and text blocks get a word-level inline diff. Rich blocks show "Changed" or "Unchanged".
- "Compare with…" picks a second version to diff against instead of the current document.
- Buttons: **Restore this version** (confirm dialog), **Name this version**, **Close**.
- The panel and diff code are lazy-loaded, so the editor chunk doesn't grow beyond the menu entry.

### API (cookie-web-tasks)

- `GET /documents/versions?document=<id>`: the list, no blocks.
- `GET /documents/versions?id=<versionId>`: one version with blocks.
- `POST /documents/versions` `{ document, name }`: name the current state.
- `PATCH /documents/versions` `{ id, name }`: rename, or clear the name.
- `POST /documents/versions/restore` `{ id }`: restore.

All are scoped to the signed-in user.

## Constraints

- Postgres 17 (Supabase). Migrations apply on push to Cookie-Worker main (`migrate.yml`). Worker deploys are manual (workflow_dispatch). Deploy order: migration → `cookie-web-tasks` → Cookie-Web.
- `MAX_BLOCKS_BYTES` is 4 MiB per document.
- Cookie-Web bundle budgets are measured the Vercel way. DocumentEditor is 1,003,242 / 1,003,500, so almost all new code must be lazy.
- Cookie-Web CI runs format:check, lint, knip (incl. --production), the full test:coverage suite and build. Cookie-Worker CI runs lint, typecheck, tests and format:check.
- Cookie-Docs documents both components and the data model.

## Approaches considered

- **When to save versions:** we considered (a) server-side snapshots of the previous state at session boundaries and before AI, connector or restore writes, (b) the client saving a version on a timer or on close, and (c) every save. (a) was chosen: (b) misses closed tabs and connector writes, and (c) is too much data.
- **Retention:** we considered 30 days of sessions then daily for a year, the last 100 versions, and keeping everything. The user picked 30 days then daily for a year.

## Left to the builder

- Exact table shape and indexes, and whether to add `content_updated_at`.
- How AI-proposal and connector writes identify themselves to the update path. Find the existing writers.
- Diff algorithm and library. It must be small and lazy.
- Exact layout of the panel within existing design tokens.
