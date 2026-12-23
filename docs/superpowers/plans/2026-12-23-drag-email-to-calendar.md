# Drag an Email onto a Calendar Time Slot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dragging an inbox row onto the calendar rail's day timeline creates a 30-minute event at that time, linked to the email, with an Undo toast.

**Architecture:** HTML5 drag and drop. `EmailRow` sets a custom MIME type and a module-level "email being dragged" ref; `CalendarRail`'s timeline accepts only that type, draws a snapped preview, and on drop files the event through the calendar store, which now returns the created event so Undo can delete it.

**Tech Stack:** Vue 3 `<script setup>`, Pinia, Vitest + @vue/test-utils, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-23-drag-email-to-calendar-design.md`

## Global Constraints

- MIME type: `application/x-cookie-email`; payload JSON `{ "id": "<message id>", "subject": "<subject>" }`.
- Event: 30 minutes, start snapped down to the quarter hour, latest start `23:30`, on the rail's selected day, default calendar, `timeZone: browserTimeZone()`, `repeat: 'none'`.
- Title: the subject trimmed, or `(no subject)`.
- Description: `From email: <title>\n<origin>/inbox?open=<encodeURIComponent(id)>`.
- Toast copy: `Added "<title>" at <TIME_FMT start>` with action `{ label: 'Undo', run }`; failure `Couldn't add the email to your calendar.` (`error`); no writable calendar `Add a calendar you can edit first.` (`error`); undo failure `Couldn't remove the event.` (`error`).
- Before pushing: `npm run format:check`, `npm run lint`, `npm run knip`, `npm run test:coverage`, `npm run build`, and the Vercel-style bundle measure (memory: cookie-web-bundle-budget-vercel-measure).

## Review Focus

1. A non-email drag (a file, selected text, a someday task) over the rail: no preview, drop ignored, nothing filed. → Task 3 test `ignores drags that are not emails`.
2. Dropping in the last half hour of the day: starts at 23:30, not 23:45. → Task 1 test `dropMinute clamps to 23:30`.
3. An email with an empty or whitespace subject: title `(no subject)`. → Task 1 test `emailEventFields names a subjectless email`.
4. The rail showing another day than today: the event lands on the shown day. → Task 3 test `files the event on the day the rail shows`.
5. Undo when the delete fails: error toast, no unhandled rejection. → Task 3 test `undo that fails says so`.

---

### Task 1: Drag payload and event fields

**Files:**

- Create: `src/features/calendar/emailDrag.js`
- Test: `src/features/calendar/__tests__/emailDrag.spec.js`
- Modify: `src/composables/useCalendars.js`, `src/views/CalendarView.vue`

**Interfaces:**

- Produces:
  - `EMAIL_DRAG_TYPE: string`
  - `draggedEmail: Ref<{id: string, subject: string} | null>` (module-level)
  - `startEmailDrag(dataTransfer, email: {id, subject})` sets the MIME data, `effectAllowed = 'copy'`, and `draggedEmail`.
  - `endEmailDrag()` clears `draggedEmail`.
  - `isEmailDrag(dataTransfer): boolean` (checks `types` only, readable during dragover).
  - `readEmailDrag(dataTransfer): {id, subject} | null` (bad JSON or missing id → null).
  - `dropMinute(offsetY: number, hourHeight: number): number`
  - `emailEventFields({ email, date, minute, calendar, timeZone, origin }): object` → `{ title, date, start: 'HH:MM', duration: 30, location: '', description, calendar, repeat: 'none', repeatUntil: null, repeatDays: null, timeZone }`
  - In `useCalendars.js`: `export function newEventCalendarId(preferredId, writableCalendars): string | undefined` — the body of CalendarView's `defaultCalendarId()` (chosen if writable, else `Personal`, else first). CalendarView calls it.

- [ ] **Step 1: Write the failing tests** — `dropMinute(0,48) === 0`, `dropMinute(47,48) === 45`, `dropMinute(48*14+30, 48) === 14*60+30`, `dropMinute 23:50 → 23*60+30` ("clamps to 23:30"), `dropMinute(-5,48) === 0`; `emailEventFields` for `{id:'m 1', subject:'  Q3 plan '}` at `2026-12-23`, minute `870` gives title `Q3 plan`, start `14:30`, duration 30, description `From email: Q3 plan\nhttps://x.test/inbox?open=m%201`; `{subject:'  '}` gives title `(no subject)`; `readEmailDrag` returns null for `not json` and for `{}`; a round trip through a fake `dataTransfer` (`{types:[], setData, getData}`) and `isEmailDrag` true only when the type is present; `newEventCalendarId('b', [{id:'a',name:'Work'},{id:'b'}]) === 'b'`, `('gone', [{id:'a'},{id:'p',name:'Personal'}]) === 'p'`, `(null, []) === undefined`.
- [ ] **Step 2: Run** `npx vitest run src/features/calendar/__tests__/emailDrag.spec.js` — FAIL (module missing).
- [ ] **Step 3: Implement** the module and `newEventCalendarId`; replace CalendarView's `defaultCalendarId` body with `return newEventCalendarId(preferredCalendarId.value, writableCalendars.value)`.
- [ ] **Step 4: Run** the spec plus `npx vitest run src/views` — PASS.
- [ ] **Step 5: Commit** `Add the email drag payload and dropped-event fields`.

### Task 2: Inbox rows are draggable; createEvent returns the event

**Files:**

- Modify: `src/components/EmailRow.vue`, `src/stores/calendar.js`
- Test: `src/components/__tests__/EmailRow.spec.js`, `src/stores/__tests__/calendar.spec.js`

**Interfaces:**

- Consumes: `startEmailDrag`, `endEmailDrag` (Task 1).
- Produces: `calendar.createEvent(fields, opts): Promise<object | null>` — the created event from the response body (`{ event }`), or `null` when the body has none or the op went stale. The editor ignores the value; `sourceMessageId` linking is unchanged.

- [ ] **Step 1: Write the failing tests** — EmailRow: the `.ni-row` has `draggable="true"`; a `dragstart` with a fake dataTransfer stores `application/x-cookie-email` = `{"id":"<id>","subject":"<subject>"}` and sets `draggedEmail`; `dragend` clears it. Store: `createEvent` resolves to `{ id: 'e1', ... }` when the POST answers `{ event: { id: 'e1' } }`, and still records the email link when `sourceMessageId` is given.
- [ ] **Step 2: Run** both specs — FAIL.
- [ ] **Step 3: Implement** — row: `draggable="true"`, `@dragstart="startEmailDrag($event.dataTransfer, email)"`, `@dragend="endEmailDrag"`. Store: always parse the body; return `created ?? null`.
- [ ] **Step 4: Run** both specs — PASS.
- [ ] **Step 5: Commit** `Let inbox rows be dragged, and return the created calendar event`.

### Task 3: The rail timeline takes the drop

**Files:**

- Modify: `src/components/CalendarRail.vue`
- Test: `src/components/__tests__/CalendarRail.spec.js`

**Interfaces:**

- Consumes: Task 1 (`isEmailDrag`, `readEmailDrag`, `draggedEmail`, `dropMinute`, `emailEventFields`, `newEventCalendarId`), Task 2 (`createEvent` returning the event), `useCalendarStore().deleteEvent(id)`, the rail's `writableCalendars`/`defaultCalendarId` from `useCalendars`, `loadDay()`, `TIME_FMT`, `HOUR_HEIGHT`.
- Produces: on `.cr-timeline-body`: `@dragover` (only when `isEmailDrag`: `preventDefault`, `dropEffect='copy'`, set `dropPreview = { minute }` from `event.offsetY` relative to the body via `getBoundingClientRect`), `@dragleave` (clears when leaving the body), `@drop`. Preview element `.cr-drop-preview` (`aria-hidden`, top/height from minute and 30 min, text = `draggedEmail.subject || '(no subject)'`).

- [ ] **Step 1: Write the failing tests** (dispatch `dragover`/`drop` with a fake dataTransfer and `clientY`; stub `getBoundingClientRect` top 0):
  - `files a 30-minute event at the dropped time`: drop at `clientY = 14.5 * 48` → POST to `/calendar-events` with `date` = rail day, `start: '14:30'`, `duration: 30`, default calendar, the email's title; toast `Added "Q3 plan" at 2:30 PM` with an Undo action; the day reloads; `rememberedEmailCalendarEvent('m1')` is set.
  - `shows a preview while dragging over the timeline`: after dragover, `.cr-drop-preview` shows the subject; after dragleave it's gone.
  - `ignores drags that are not emails`: types `['Files']` → no preventDefault, no preview, drop files nothing.
  - `files the event on the day the rail shows`: rail with `date` prop `2026-11-05` → POST `date: '2026-11-05'`.
  - `undo deletes the event`: run the toast action → DELETE `{ id: 'e1' }`, day reloads.
  - `undo that fails says so`: DELETE 500 → toast `Couldn't remove the event.`.
  - `says so when the event can't be filed`: POST 500 → toast `Couldn't add the email to your calendar.`.
  - `asks for a writable calendar first`: no writable calendars → toast `Add a calendar you can edit first.`, no POST.
- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/CalendarRail.spec.js` — new tests FAIL.
- [ ] **Step 3: Implement** in CalendarRail.vue; style `.cr-drop-preview` like `.cr-event` with a dashed outline in the accent colour, `pointer-events: none`.
- [ ] **Step 4: Run** the spec — PASS.
- [ ] **Step 5: Commit** `Drop an email on the calendar sidebar to block time for it`.

### Task 4: End to end, docs, ship

**Files:**

- Modify: `e2e/calendar-rail.spec.js`; Cookie-Docs `docs/02-components/01-cookie-web.mdx` (calendar sidebar section).

- [ ] **Step 1: Write the e2e test** `an email dragged onto the calendar sidebar becomes an event at that time`: open the rail in the inbox, `dragTo` the first row onto `.cr-timeline-body` at a known position, expect the toast `Added "…" at …`, the event in the rail, Undo removes it.
- [ ] **Step 2: Run** `npx playwright test --project=chromium e2e/calendar-rail.spec.js` — PASS.
- [ ] **Step 3: Full checks** (Global Constraints list) — all clean, bundle under budget.
- [ ] **Step 4: PR** for Cookie-Web, then Cookie-Docs; merge each with `gh pr merge --squash --admin --delete-branch` once checks finish and review comments are answered.
