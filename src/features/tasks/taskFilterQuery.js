// The query language a saved task filter can be written in, instead of a
// list of rules: terms joined with & (and), | (or) and ! (not), grouped with
// parentheses.
//
//   p1 … p4, no priority        priority (no priority is p4)
//   today, tomorrow, overdue    due date against the caller's own day (od = overdue)
//   no date                     no due date
//   7 days, next 7 days         due today or in the days after, 7 days in all
//   due before: 2026-12-24      also due after:, due: (on that day); a date is
//                               YYYY-MM-DD, today, tomorrow or yesterday
//   recurring                   repeats
//   subtask                     is a sub-task
//   blocked                     waits on a task that is not done
//   blocking                    a task that is not done waits on it
//   #Work                       in the project named Work
//   ##Work                      in Work or any project beneath it
//   %errand                     has the label (@errand reads the same)
//   no label                    has no labels
//   search: milk                the task's name contains the text
//
// ! binds tighter than &, which binds tighter than |. A term runs to the next
// operator, so a project name may hold spaces; a backslash takes the next
// character literally (#R\&D), and parentheses that pair up inside a term
// belong to it (search: call (mum)). #Inbox and ##Inbox are the tasks with no
// project.
//
// This is the Worker's parser (cookie-web-tasks/src/taskFilterQuery.js, which
// turns a query into SQL) mirrored term for term, so the editor refuses
// exactly what the server would and the list on screen can tell whether an
// edited task still belongs. Keep the two alike. Extensions are spelled out
// because the e2e fixture imports this module into Vite's config.

import { priorityOf } from './taskPriority.js'

export const MAX_QUERY_LENGTH = 500
const MAX_TERMS = 40
const MAX_DEPTH = 20
const MAX_DAYS = 365
const MAX_SEARCH_LENGTH = 100
const LABEL_RE = /^[^\s@#]{1,40}$/u
const DATE_WORDS = ['today', 'tomorrow', 'yesterday']

class QueryError extends Error {}

function collapse(text) {
  return text.trim().replace(/\s+/gu, ' ')
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

/**
 * What one term means, or a QueryError saying why it means nothing.
 */
function readTerm(raw) {
  const text = collapse(raw)
  const lower = text.toLowerCase()

  const priority = /^p([1-4])$/.exec(lower)
  if (priority) return { type: 'priority', value: Number(priority[1]) }
  if (lower === 'no priority') return { type: 'priority', value: 4 }

  if (lower === 'today' || lower === 'tomorrow' || lower === 'overdue') {
    return { type: 'due', value: lower }
  }
  if (lower === 'od') return { type: 'due', value: 'overdue' }
  if (lower === 'no date' || lower === 'no due date') return { type: 'due', value: 'none' }

  const days = /^(?:next )?(\d+) days?$/.exec(lower)
  if (days) {
    const count = Number(days[1])
    if (count < 1 || count > MAX_DAYS) {
      throw new QueryError(`“${text}” needs a number of days from 1 to ${MAX_DAYS}.`)
    }
    return { type: 'days', count }
  }

  const dated = /^(due before|due after|due|date) ?: ?(.*)$/.exec(lower)
  if (dated) {
    const date = dated[2]
    if (!DATE_WORDS.includes(date) && !isCalendarDate(date)) {
      throw new QueryError(
        `“${text}” needs a date written YYYY-MM-DD, or today, tomorrow or yesterday.`,
      )
    }
    const op = dated[1] === 'due before' ? 'before' : dated[1] === 'due after' ? 'after' : 'on'
    return { type: 'date', op, date }
  }

  if (lower === 'recurring') return { type: 'recurring' }
  if (lower === 'subtask') return { type: 'subtask' }
  if (lower === 'blocked') return { type: 'blocked' }
  if (lower === 'blocking') return { type: 'blocking' }
  if (lower === 'no label' || lower === 'no labels') return { type: 'nolabel' }

  if (text.startsWith('#')) {
    const deep = text.startsWith('##')
    const name = collapse(text.slice(deep ? 2 : 1))
    if (!name || name.startsWith('#')) {
      throw new QueryError('Name a project after #, as in #Work or ##Work.')
    }
    return { type: 'project', name, deep }
  }

  if (text.startsWith('%') || text.startsWith('@')) {
    const name = lower.slice(1).trim()
    if (!LABEL_RE.test(name)) {
      throw new QueryError(
        `Name a label after ${text[0]}, as in ${text[0]}errand: 1–40 characters without spaces, @ or #.`,
      )
    }
    return { type: 'label', name }
  }

  const search = /^search ?:(.*)$/iu.exec(text)
  if (search) {
    const wanted = search[1].trim()
    if (!wanted) throw new QueryError('Say what to look for after search:, as in search: milk.')
    if (wanted.length > MAX_SEARCH_LENGTH) {
      throw new QueryError(`Search for at most ${MAX_SEARCH_LENGTH} characters.`)
    }
    return { type: 'search', text: wanted }
  }

  throw new QueryError(`“${text}” is not a filter term.`)
}

/**
 * Parses a filter query. Resolves to its tree, or to a sentence saying what
 * is wrong with it, fit to show beside the field it was typed in.
 */
export function parseTaskFilterQuery(source) {
  // The Worker checks the type of what a request sent; here the query is
  // always the text of a field or of a stored filter.
  const input = String(source ?? '')
  if (!input.trim()) return { error: 'Write a filter query.' }
  if (input.length > MAX_QUERY_LENGTH) {
    return { error: `Keep a filter query to ${MAX_QUERY_LENGTH} characters.` }
  }
  let at = 0
  let terms = 0

  const skipSpace = () => {
    while (at < input.length && /\s/u.test(input[at])) at += 1
  }

  const term = () => {
    const start = at
    let raw = ''
    let open = 0
    while (at < input.length) {
      const char = input[at]
      if (char === '\\' && at + 1 < input.length) {
        raw += input[at + 1]
        at += 2
        continue
      }
      if (char === '&' || char === '|') break
      if (char === '(') open += 1
      if (char === ')') {
        if (!open) break
        open -= 1
      }
      raw += char
      at += 1
    }
    let end = at
    while (end > start && /\s/u.test(input[end - 1]) && input[end - 2] !== '\\') end -= 1
    terms += 1
    if (terms > MAX_TERMS) throw new QueryError(`Use at most ${MAX_TERMS} terms in a query.`)
    return { ...readTerm(raw), start, end }
  }

  const unary = (depth) => {
    if (depth > MAX_DEPTH) throw new QueryError('This query is nested too deeply.')
    skipSpace()
    const char = input[at]
    if (char === undefined) throw new QueryError('The query stops where a term should follow.')
    if (char === '!') {
      at += 1
      return { type: 'not', node: unary(depth + 1) }
    }
    if (char === '(') {
      at += 1
      const inner = or(depth + 1)
      skipSpace()
      if (input[at] !== ')') throw new QueryError('A “(” is never closed.')
      at += 1
      return inner
    }
    if (char === '&' || char === '|' || char === ')') {
      throw new QueryError(`A term should come before “${char}”.`)
    }
    return term()
  }

  const and = (depth) => {
    let left = unary(depth)
    for (skipSpace(); input[at] === '&'; skipSpace()) {
      at += 1
      left = { type: 'and', left, right: unary(depth) }
    }
    return left
  }

  const or = (depth) => {
    let left = and(depth)
    for (skipSpace(); input[at] === '|'; skipSpace()) {
      at += 1
      left = { type: 'or', left, right: and(depth) }
    }
    return left
  }

  try {
    const ast = or(0)
    skipSpace()
    if (at < input.length) {
      throw new QueryError(
        input[at] === ')'
          ? 'A “)” has no “(” to close.'
          : `Join terms with & or |, not “${input[at]}”.`,
      )
    }
    return { ast }
  } catch (error) {
    if (error instanceof QueryError) return { error: error.message }
    throw error
  }
}

/**
 * Every term of a parsed query, in the order written.
 */
export function filterQueryTerms(node) {
  if (node.type === 'and' || node.type === 'or') {
    return [...filterQueryTerms(node.left), ...filterQueryTerms(node.right)]
  }
  if (node.type === 'not') return filterQueryTerms(node.node)
  return [node]
}

/**
 * The projects a #name or ##name term stands for: whether it takes in the
 * Inbox (tasks with no project), and the ids of every project of that name
 * (case and spacing aside) with, for ##, all the projects beneath them.
 */
export function projectsForTerm(term, projects) {
  const wanted = collapse(term.name).toLowerCase()
  const ids = new Set(
    projects
      .filter((project) => collapse(String(project.name ?? '')).toLowerCase() === wanted)
      .map((project) => project.id),
  )
  if (term.deep) {
    // Parents before children is not promised, so sweep until nothing joins.
    for (let grew = true; grew;) {
      grew = false
      for (const project of projects) {
        if (project.parentId && ids.has(project.parentId) && !ids.has(project.id)) {
          ids.add(project.id)
          grew = true
        }
      }
    }
  }
  return { inbox: wanted === 'inbox', ids: [...ids] }
}

// --- Matching ---

// YYYY-MM-DD moved by `days`, in UTC so no zone can shift the day.
function shiftDate(date, days) {
  const [year, month, day] = String(date)
    .split('-')
    .map((part) => Number(part))
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

function resolveDate(value, today) {
  if (value === 'today') return today
  if (value === 'tomorrow') return shiftDate(today, 1)
  if (value === 'yesterday') return shiftDate(today, -1)
  return value
}

function termMatches(term, item, today, projects) {
  const due = item.dueDate || null
  switch (term.type) {
    case 'priority':
      return priorityOf(item) === term.value
    case 'due':
      if (term.value === 'overdue') return Boolean(due) && due < today
      if (term.value === 'today') return due === today
      if (term.value === 'tomorrow') return due === shiftDate(today, 1)
      return !due
    case 'days':
      return Boolean(due) && due >= today && due < shiftDate(today, term.count)
    case 'date': {
      const day = resolveDate(term.date, today)
      if (!due) return false
      if (term.op === 'before') return due < day
      if (term.op === 'after') return due > day
      return due === day
    }
    case 'project': {
      const { inbox, ids } = projectsForTerm(term, projects)
      return item.projectId ? ids.includes(item.projectId) : inbox
    }
    case 'label':
      return Boolean(item.labels?.includes(term.name))
    case 'nolabel':
      return !item.labels?.length
    case 'recurring':
      return Boolean(item.recurrence)
    case 'subtask':
      return Boolean(item.parentId)
    case 'blocked':
      return Boolean(item.blockedBy?.length)
    case 'blocking':
      return Boolean(item.isBlocking)
    case 'search':
      return String(item.content ?? '')
        .toLowerCase()
        .includes(term.text.toLowerCase())
    default:
      return false
  }
}

// Whether a task fits a parsed query on the given calendar date. `projects`
// are the loaded project rows, which # terms are read against.
export function taskMatchesQuery(node, item, today, projects = []) {
  if (node.type === 'and') {
    return (
      taskMatchesQuery(node.left, item, today, projects) &&
      taskMatchesQuery(node.right, item, today, projects)
    )
  }
  if (node.type === 'or') {
    return (
      taskMatchesQuery(node.left, item, today, projects) ||
      taskMatchesQuery(node.right, item, today, projects)
    )
  }
  if (node.type === 'not') return !taskMatchesQuery(node.node, item, today, projects)
  return termMatches(node, item, today, projects)
}
