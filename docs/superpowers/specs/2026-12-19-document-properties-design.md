# Document properties design

Date: 2026-12-19

## Goal

Give every document a Properties panel under its title: tags, a background
colour and custom fields the user adds, edited in place. A note then carries
structured details and is recognisable at a glance, the way properties work in
Obsidian or Notion. Tags gain an icon and a colour of their own.

The reference screenshots the request pointed at could not be opened from this
machine. The design below is the one approved in conversation on 2026-12-19;
match the screenshots if they arrive.

## What the user sees

```
[icon]  Quarterly plan
▾ Properties
  # Tags         [● project ×] [★ urgent ×]  #tag…
  ◐ Background   ○ ● ● ● ● ● ● ● ●
  T Owner        Sam
  ☐ Reviewed     [x]
  ▦ Due          2026-12-24
  + Add property
```

- The panel sits between the title row and the body and replaces today's tag
  strip. It collapses to its heading; the choice is remembered on the device.
- **Tags** is always the first row. Each chip shows the tag's icon and colour.
  The chip opens a small menu: change icon, change colour, remove from this
  document. A tag's icon and colour are set once and apply wherever that tag
  appears, including the sidebar's Tags list.
- **Background** is always the second row: "none" plus the eight colours task
  labels already use. The colour tints the note's header (title and panel) and
  the note's entry in the documents browser. It is mixed into the theme's own
  surface colour, so it reads in light and dark.
- **Custom properties** come after. "Add property" offers text, number, date,
  checkbox and list. Each row has an editable name, a value editor for its
  type, and a menu with move up, move down and delete.
- The note icon picker stays beside the title, unchanged.
- The compact editor (dock windows) shows no panel, as it shows no tags today.

## Non-goals

- Filtering, sorting or searching documents by property. Property values are
  not added to the search index.
- Changing a property's type after it is made (delete and add again).
- Property templates, or properties on document templates.
- Properties in revision history, or in Markdown, HTML and PDF exports.
- Drag to reorder. Move up and move down do it, and work from the keyboard.
- Icons or colours for folders beyond what they have today.
- Cookie-iOS. The new fields are additive, so it keeps working untouched.

## Anti-goals

- A property edit must never lose or overwrite body text. Properties travel
  the same save path as the title and tags, with the same conflict check.
- The panel must not slow opening a note: no extra request to show it.

## Approaches

1. **Columns on the document row** (chosen). `documents.color` and
   `documents.properties` (jsonb, an ordered array), plus a small
   `document_tag_styles` table. Properties save through the existing document
   PATCH, so debounce, offline outbox and the "updated elsewhere" check apply
   with no new machinery.
2. **A properties block inside the body.** No schema change, but the panel
   would be an Editor.js block: movable, deletable, exported as body text, and
   absent from list rows, so the browser could not tint a note.
3. **Separate property tables** (definitions and values). Suits a
   database-style view with shared columns across notes, which is a non-goal
   here; it costs joins and a second save path for nothing the user sees.

The user approved the design as stated and left the how to the builder; 1 is
the builder's call.

## Data model (Cookie-Worker, one migration)

- `documents.color text NULL`: a hex colour such as `#1a73e8`, validated the
  way task label colours are. NULL is no background.
- `documents.properties jsonb NOT NULL DEFAULT '[]'`: an ordered array of
  `{ id, name, type, value }`.
  - `id`: client-made, 1 to 64 characters of `[A-Za-z0-9_-]`, unique within
    the document. It keeps a row's identity across renames and reorders.
  - `name`: trimmed, at most 60 characters. Empty is allowed (a row being
    named); the panel shows a placeholder.
  - `type` and `value`: `text` (string, at most 2000 characters), `number`
    (finite number or null), `date` (`YYYY-MM-DD` or null), `checkbox`
    (boolean), `list` (at most 20 strings of at most 100 characters).
  - At most 30 properties. Anything else is a 400, never stored.
- `document_tag_styles (user_id, tag, icon, color, updated_at)`, primary key
  `(user_id, tag)`, row-level security on and privileges revoked like the
  other document tables. `icon` follows the document icon rule (an emoji or
  `ms:<name>`); `color` follows the rule above. A style outlives the last
  document carrying its tag, so reusing the tag brings its look back.
- The workspace revision trigger also fires on `color` and `properties`, and
  on any change to `document_tag_styles`, so other tabs revalidate.

## Worker API (cookie-web-tasks, `/documents`)

- Every document row returned (workspace, page, search, single, create,
  update) carries `color`. The single-document read, create and update also
  carry `properties`; list rows do not.
- `PATCH /documents` accepts `color` (hex or null) and `properties` (the whole
  array, replaced).
- `PATCH /documents` with `kind: 'tag'` and `{ name, icon?, color? }` sets a
  tag's style. Both null removes the row. Returns `{ tag }`.
- `GET /documents?view=meta` adds `tagStyles: [{ name, icon, color }]`. `tags`
  keeps its `{ name, count }` shape.
- cookie-mcp: `cookie_get_document` returns `color` and `properties`;
  `cookie_update_document` accepts them.

## Web (Cookie-Web)

- `src/lib/documentProperties.js`: the property types, limits, and pure
  helpers (add, rename, set value, move, remove, normalise). Mirrored in the
  Worker like `documentTags.js`.
- `src/components/DocumentProperties.vue`: the panel. `DocumentEditor.vue`
  renders it in place of the tag strip and hands edits to the existing
  `onSave`.
- `properties` and `color` join `title`, `blocks`, `tags` and `emoji` in the
  content save queue (`src/lib/documentSaves.js`).
- The documents store keeps tag styles from the metadata read and saves a
  style change optimistically.
- `DocumentsBrowser.vue` tints a coloured note's entry; `DocumentsSidebar.vue`
  shows a tag's icon and colour in place of the `#`.
- The stand-in API used by local runs and browser tests
  (`scripts/localApi/plugin.js`) learns the same fields.

## Rollout

The Worker ships first: migration, then a manual deploy of cookie-web-tasks
and cookie-mcp, checked with real traffic. An older Worker answers a
properties-only save with "Nothing to update", so Cookie-Web merges after.
Cookie-Web treats a missing `color`, `properties` or `tagStyles` as none.

## Testing

- Worker: unit tests for the property and colour validation, the tag style
  route and the metadata shape. The migration is applied to a scratch Postgres
  by hand; a database-backed test would need its own CI service for three
  statements (builder's call).
- Web: unit tests for the helpers, the panel, the save queue and the store; a
  browser test that adds a property, picks a background and styles a tag, then
  reloads and finds them.

## Left to the builder

Exact spacing, icons for each property type, the tint strength, and whether
the browser shows the tint as a wash or a colour bar.
