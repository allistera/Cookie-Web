# A Habits page in Tasks

Approved 2026-12-24.

## Why

Give habits one home where all of them are managed, and keep Today to the day.

## What the user does

- Opens **Habits** in the Tasks sidebar, below Upcoming. Tasks cannot be
  dropped on it.
- Sees every habit in three groups: Due today, Not today and Paused, with the
  day's progress and an **Add habit** button. A group with nothing in it is
  left out. With no habits at all, a line invites them to add one.
- Selects a habit for the existing dialog: calendar, streaks, edit, pause and
  delete.
- On Today, sees only the habits due that day, with their check-in circles and
  a **Manage habits** link. With none due, the section is not there.

A habit checked in and then paused is still due today: its pause starts
tomorrow. It moves to Paused then.

## Non-goals

Changes to the Tasks Worker, saved habits, or the habit dialog.

## Approaches

1. **A route of its own, `/tasks/habits` (picked).** The page loads no tasks
   and the task toolbar stays out of it.
2. `/tasks?project=habits`, like Today and Upcoming. TasksView reads every
   `project` as a task list to load, so it would need exceptions throughout.

For Today, showing nothing (check-ins move away from the day's tasks) and
showing everything as before (two places to manage habits) were turned down.

## How

`TaskHabits.vue` keeps loading, saving and check-ins for both places; its
`manage` prop picks the full page. `habitGroups` in `features/tasks/habits.js`
sorts the habits.
