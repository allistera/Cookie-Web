import { randomUUID } from 'node:crypto'
import { isHabitDue } from '../../src/features/tasks/habits.js'
import { addDays, dateFromIso } from '../../src/features/tasks/taskSchedule.js'

export function taskHabitResponse(state, method, [, id, action], body, reply) {
  const habits = (state.taskHabits ??= [])
  if (method === 'GET') return reply({ habits })
  const habit = habits.find((entry) => entry.id === id)
  const invalid = (error) => reply({ error }, 400)
  if (id && !habit) return reply({ error: 'Habit not found.' }, 404)
  if (habit && habit.revision !== body.revision)
    return reply({ error: 'This habit changed. Refresh habits and try again.' }, 409)
  if (method === 'DELETE' && habit) {
    habits.splice(habits.indexOf(habit), 1)
    return reply({ ok: true })
  }
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: body.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  if (method === 'PUT' && habit && action === 'completion') {
    const { date, completed } = body
    if (
      !dateFromIso(date) ||
      date > today ||
      !isHabitDue(habit.schedules, date) ||
      ![true, false].includes(completed)
    )
      return invalid('Choose a scheduled day up to today.')
    const days = new Set(habit.completions)
    if (completed) days.add(date)
    else days.delete(date)
    habit.completions = [...days].sort()
    return reply({ habit })
  }
  const name = body.name?.trim()
  if (!name || name.length > 100 || !body.days?.length)
    return invalid('Enter a habit name and choose days.')
  const rule = { from: today, days: [...body.days].sort(), paused: body.paused ?? false }
  if (method === 'POST' && !id) {
    rule.from = body.startDate ?? today
    if (!dateFromIso(rule.from) || rule.from > today)
      return invalid('Choose a start date of today or earlier.')
    const created = { id: randomUUID(), name, revision: 1, schedules: [rule], completions: [] }
    habits.push(created)
    return reply({ habit: created }, 201)
  }
  if (method === 'PATCH' && habit) {
    if (habit.schedules[0].from > today) return invalid('Cannot edit a schedule before it starts.')
    const last = habit.completions.at(-1)
    if (last >= today) rule.from = addDays(last, 1)
    const history = habit.schedules.filter((entry) => entry.from < rule.from)
    const previous = history.at(-1)
    if (previous?.paused !== rule.paused || previous.days.join() !== rule.days.join())
      history.push(rule)
    Object.assign(habit, { name, schedules: history, revision: habit.revision + 1 })
    return reply({ habit })
  }
  return reply({ error: 'Method not allowed' }, 405)
}
