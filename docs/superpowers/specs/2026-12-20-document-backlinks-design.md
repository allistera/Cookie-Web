# Document backlinks: `[[` links to documents, emails, tasks and events

Status: design, approved in conversation 2026-12-20.

## Intent

A note in Cookie is usually *about* other things in Cookie: a meeting note is
about a calendar event, the email thread that set it up and the tasks that
came out of it. Today a document can't point at any of them. This feature
lets the writer type `[[`, pick the thing, and get a link they can click; and
lets every linked thing show which documents mention it, so you can jump
both ways.

## Goals

- In a document, typing `[[` followed by at least 2 characters opens an
  autocomplete at the caret listing matching **documents, emails, tasks and
  calendar events**.
- Choosing an entry replaces `[[query` with a link chip carrying the item's
  title. Clicking the chip opens the item.
- **Backlinks, both directions:**
  - a document shows **Linked from**: other documents that link to it;
  - an email (in the reader), a task (in the task panel) and an event (in the
    event dialog) show **Mentioned in**: the documents that link to it.
- A link whose target was deleted keeps its text but renders greyed out.

## Non-goals

- `[[` anywhere other than a document's paragraphs, headings and list items:
  not in email compose, task descriptions, code blocks, tables, kanban or
  Excalidraw blocks.
- Cookie-iOS and Cookie-Desktop UI. Links stored in a document are ordinary
  `<a href>` elements, so other clients show them as plain links; they get no
  chip styling or Mentioned in sections.
- Keeping chip text in sync when the target is renamed. The chip keeps the
  title it was inserted with (Mentioned in lists use live document titles).
- Creating a new document from `[[` when nothing matches.
- Links in the Cookie MCP / AI document tools beyond what falls out naturally
  (they write blocks through the same Worker, so their links get indexed).

## Anti-goals

- An autocomplete that is slow or spends AI money per keystroke. The lookup
  must use keyword search, not semantic search.
- Losing or corrupting existing document content. The link format must
  survive the existing sanitiser (`sanitizeEditorBlocks`, which allows only
  `<a href>` among link markup) and the Worker's own sanitiser
  (`cookie-web-tasks/src/inlineHtml.js`), with the save/offline/conflict
  path unchanged.
- Blowing the Cookie-Web bundle budget: the autocomplete and backlink panels
  are lazily loaded chunks, and feature logic stays out of Pinia stores.

## Constraints found in the code

- The document editor is Editor.js (`src/components/DocumentEditor.vue`);
  inline text is HTML in block data. `sanitizeEditorBlocks`
  (`src/lib/documentExport.js`) strips every attribute except `href`, so the
  link type has to be carried by the URL itself, not by data attributes or
  classes.
- Combined search (`cookie-web-search`, `GET /search?scope=all`) already
  covers mail, documents and open tasks and accepts `mode=keyword`.
- Calendar events are not in search. Events are Cookie rows, live Google
  Calendar events, subscribed feeds and expanded recurring occurrences, all
  merged by `cookie-web-calendar`'s range list endpoint.
- Deep links that open an item already exist: `/documents/:id`,
  `/tasks?project=<p>&task=<id>`, `/inbox?open=<message id>` (rehydrates a
  message not in the list), and `/calendar?date=<YYYY-MM-DD>&event=<id>`.
- The Worker sanitises every `blocks` write (`normalizeBlocks` →
  `sanitizeDocumentBlocks` in `cookie-web-tasks/src/inlineHtml.js`). Its
  `safeHref` keeps only `http`, `https` and `mailto` hrefs and **drops
  relative URLs**, so it must be taught the four in-app link shapes (below).
- Event ids already encode occurrences: a recurring occurrence is
  `${event.id}:${date}` (`cookie-web-calendar/src/recurrence.js`), a day of
  a multi-day Google event is `${id}@${day}` (`googleCalendar.js`).
- `/tasks?task=` only opens a task when the matching `project` is also
  loaded (`SearchResultsView.vue`).
- Every write to `documents.blocks` goes through `cookie-web-tasks`
  (`workers/cookie-web-tasks/src/documents.js`; the MCP and AI tools call it).
- Next migration number in Cookie-Worker: `0137`.

## Approaches

**Where the link index lives.**

1. *Server-side link table, rebuilt on every document save* — **chosen.**
   `cookie-web-tasks` parses a document's links whenever it writes `blocks`
   and replaces that document's rows in a `document_links` table, in the same
   transaction. "Who mentions X?" is one indexed query. Correct for every
   writer and every client. Cost: a migration and a parser in the Worker.
2. *Browser scans documents.* Rejected: list endpoints never load blocks, and
   it degrades with document count.
3. *Query the search index for the link URL.* Rejected: approximate, lags
   behind saves, and Meilisearch tokenisation of URLs is unreliable.

(Within approach 1, a Postgres trigger parsing `blocks::text` with regex was
considered to catch any writer; rejected because all writers already go
through one Worker, and a JS parser is testable and shareable with the
client. Builder's call if this turns out wrong.)

**How events are found for the dropdown.**

1. *Title match over a date window from the existing range endpoint* —
   **chosen.** On the first `[[` of an editing session, fetch events from 90
   days back to 90 days ahead (one request, cached for the session) and match
   titles in the browser. Covers Cookie, Google, feeds and recurring events.
2. *New server-side event search.* Rejected: would only see Cookie's own
   `calendar_events` rows, not Google or feed events.

## Design

### Link format (stored)

A link is a plain anchor whose `href` is the item's in-app URL, with the
title as its text:

| Type     | href                                             |
|----------|--------------------------------------------------|
| document | `/documents/<id>`                                |
| email    | `/inbox?open=<message id>`                       |
| task     | `/tasks?task=<task id>`                          |
| event    | `/calendar?date=<YYYY-MM-DD>&event=<event id>`   |

**Events link to one occurrence** (decided with the owner 2026-12-20): the
`event` param is the occurrence id exactly as the calendar list returns it,
and `date` is that occurrence's date. Mentioned in shows on that occurrence
only, not on the rest of the series.

**Task links carry only the task id**, so moving the task between projects
does not break them. On click, the client looks up the task's current
project and navigates to `/tasks?project=<current>&task=<id>`.

**Worker sanitiser:** `safeHref` additionally accepts a relative href only
if it matches exactly one of the four shapes above, with ids restricted to
the characters the real ids use (uuid / Google / occurrence-id charset) and
`date` to `YYYY-MM-DD`. Anything else relative is still dropped. Tested
with hostile inputs (`//evil.com`, `/documents/x?y=javascript:`, encoded
slashes, entity-encoded variants). One shared parser recognises these hrefs and returns
`{ type, id, date? }`; it exists in Cookie-Web (`src/lib/documentLinks.js`)
and Cookie-Worker (shared or in `cookie-web-tasks`), with matching tests.
External `http(s)` links are untouched and not part of the feature.

### Autocomplete (Cookie-Web)

- Trigger: in a paragraph, header or list item, the text before the caret
  matches `[[` + 2 or more characters with no `]]` and no line break in
  between. Below 2 characters nothing is fetched.
- Lookup, debounced ~150 ms, stale responses dropped:
  - `GET /search?q=<query>&scope=all&mode=keyword&limit=8` for documents,
    emails and tasks; the current document is excluded;
  - events matched in the browser from the session's cached window
    (case-insensitive substring on title, nearest to today first).
- Popup anchored at the caret: up to 8 rows grouped Documents / Emails /
  Tasks / Events, each with a type icon, title, and a hint (email: sender ·
  date; task: project; event: date · time). Loading and "No matches" states.
- Keys: ↑/↓ move, Enter or Tab inserts, Esc closes and leaves the typed text.
  Typing `]]` closes it. Clicking a row inserts.
- Insert: replaces `[[query` with the anchor plus a trailing space, caret
  after it, then triggers the editor's normal change → save path.
- The popup is its own lazily loaded chunk.

### Chips and clicking

- In the editor, anchors whose href the parser recognises get chip styling
  (CSS on `a[href^="/documents/"]` etc. inside the editor holder) with a
  type icon.
- Click (without modifier) on a chip → `router.push(href)`. Modifier-click
  opens a new tab. External links behave as today.
- Greyed-out when deleted: on document load the client requests the
  document's outgoing links with existence flags (below) and adds a
  deleted style to chips whose target is gone. Clicking a deleted chip shows
  "This item no longer exists" instead of navigating. Google/feed events
  can't be checked cheaply and are always treated as existing.

### Server (Cookie-Worker)

- Migration `0137_document_links.sql`:
  `document_links(user_id uuid FK users ON DELETE CASCADE,
  source_document_id uuid FK documents ON DELETE CASCADE,
  target_type text CHECK IN ('document','email','task','event'),
  target_id text, target_date text NULL, created_at timestamptz)`,
  where for events `target_id` is the occurrence id and `target_date` its
  date (null for other types); unique on
  `(source_document_id, target_type, target_id)`,
  index on `(user_id, target_type, target_id)`, RLS on and privileges
  revoked like the other tables.
- `cookie-web-tasks`: every path that writes `blocks` (create, update,
  duplicate/template, daily-note seed, conflict copy) recomputes the
  document's links from the new blocks and replaces its rows in the same
  transaction. Self-links are dropped. Capped at a sane maximum per
  document (e.g. 500).
- Endpoints on `cookie-web-tasks` (exact routes to fit its existing
  `/documents` style, builder's call):
  - **Mentions of a target:** `type`, `id` (for events, the occurrence id
    the dialog was opened on; exact match) →
    `[{ documentId, title, emoji, updatedAt }]`, newest first, owner-scoped.
  - **Outgoing links of a document, with existence:** →
    `[{ type, id, date, exists }]`, existence checked against `documents`,
    `messages`, `tasks` and Cookie `calendar_events` for the same user (for
    an event, the base Cookie id is taken from the occurrence id; Google and
    feed events report `exists: true`).
- Backfill: none needed (no document contains these links yet), but the
  migration or a script can reindex from existing blocks for safety.

### Backlink sections (Cookie-Web)

All are lazily loaded, fetch on open, and render nothing when there are no
mentions (no empty-state clutter):

- **Document:** "Linked from" list at the bottom of the document editor.
- **Email reader:** "Mentioned in" for the open message (and any other
  message in the thread), near the attachments area.
- **Task detail panel:** "Mentioned in" section.
- **Event dialog (existing event):** "Mentioned in" for that occurrence.

Each row: document emoji + title; click opens the document.

### Exports

Markdown/HTML/PDF export turn internal links into their plain title text
(the relative URLs mean nothing outside Cookie). External links unchanged.

## Calls made by Claude (owner to check)

- Server-side link table rebuilt in `cookie-web-tasks` on every blocks
  write, rather than a Postgres trigger or a browser scan.
- Events found for `[[` from a ±90-day window, matched in the browser.
- Relative in-app hrefs, allowed narrowly in the Worker sanitiser, rather
  than absolute app URLs (keeps content independent of the app's domain and
  preview builds).
- Chip text frozen at insert time; exports turn in-app links into plain text.
- No empty "Mentioned in" sections; up to 8 autocomplete results.

## Testing

- Unit: the href parser (both repos), the trigger detection, the
  link-extraction from blocks, the insert/replace of `[[query`.
- Worker: index rebuild on each write path, cascade on delete, owner
  scoping of both endpoints, existence flags.
- Playwright (targeted spec): type `[[me`, see grouped results, pick one,
  chip appears and saves; open the target and see Mentioned in.

## Left to the builder

- Exact endpoint paths and response field names.
- Popup positioning details and icon choice (reuse existing document /
  mail / task / calendar icons).
- Whether the parser lives in Cookie-Worker `shared/` or in the tasks Worker.
- How the click handler finds a task's current project (an existing task
  lookup endpoint, or the search hit's projectId at insert time as a
  fallback hint).
- Docs: a page in Cookie-Docs describing `[[` links and Mentioned in.
