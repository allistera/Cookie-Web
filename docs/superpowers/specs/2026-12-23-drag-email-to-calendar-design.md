# Drag an email onto a calendar time slot

Approved 2026-12-23.

## Why

Time-blocking: setting aside a slot to deal with an email, so it shows as busy
time against the day (and in Daily Capacity) and other people see you as busy.

## What the user does

- Drag any email row in the inbox list (mouse drag; touch is out of scope).
- Drop it on the calendar rail's day timeline, open beside Mail.
- While dragging over the timeline, a 30-minute block snapped to the quarter
  hour follows the pointer, labelled with the email's subject.
- The drop creates an event at once: default calendar, title = the subject
  (or "(no subject)"), 30 minutes, description linking back to the email
  (`/inbox?open=<id>`), the browser's time zone.
- The event is linked to the email (as "Add to calendar" does), so the reader
  shows "Go to event" for it.
- A toast: "Added '<subject>' at 2:30 PM" with Undo (deletes the event).
  Edit is reached through the rail's existing event details ("Open in
  Calendar") rather than a second toast button: a toast carries one action.
- Busy slots accept drops; the overlap shows as usual.
- One email per drag. The email isn't moved, archived or snoozed.

## Non-goals

Dropping on the full Calendar page, multi-select drags, touch, tasks instead
of events, dropping onto the all-day row or the mini month.

## Approaches

1. **HTML5 drag and drop with a custom MIME type (picked).** The row sets
   `application/x-cookie-email` with `{id, subject}`; the rail timeline
   accepts only that type. Matches the existing someday-task drag onto the
   Calendar grid (useCalendarDrag), needs no shared state between the inbox
   and the rail, and other apps can't drop junk on the rail.
2. Pointer-event drag with a shared store. Works on touch, but needs a drag
   ghost, hit-testing and a store both sides read; out of proportion for a
   mouse-only scope.
3. A "Block time" button on the row that opens a time picker. Not drag.

## Builder's calls

- Snap: drop minute = floor(offsetY / HOUR_HEIGHT * 60 / 15) * 15, clamped to
  23:30 so the block ends by midnight.
- No writable calendar: toast "Add a calendar you can edit first." and do
  nothing.
- Create failure: error toast "Couldn't add the email to your calendar.".
- The rail reloads its day after a create or undo.
