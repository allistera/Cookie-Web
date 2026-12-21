// Extensions spelled out: the e2e fixture (scripts/localApi/plugin.js)
// imports this module into Vite's config, which resolves imports natively.
import {
  filterQueryTerms,
  parseTaskFilterQuery,
  projectsForTerm,
  taskMatchesQuery,
} from './taskFilterQuery.js'
import { normalizeLabelName } from './taskLabels.js'
import { PRIORITIES, priorityOf } from './taskPriority.js'

// Saved task filters, each listing the tasks it fits across every project.
// A filter is written one of two ways: as a set of rules on due date,
// project, priority and labels, matched as all or any, each rule negatable
// ({ match, rules }); or as a query ({ query }) in the language of
// taskFilterQuery.js — `(p1 | overdue) & ##Work & !%waiting` — which also
// reaches sub-tasks, repeats and the task's name. The Worker
// (cookie-web-tasks/taskFilters.js) stores them and runs them in SQL; this
// mirrors it one for one so the list on screen can tell whether an edited
// task still belongs on it without asking the server, and so the editor can
// offer exactly what the server will accept.

export const MAX_FILTER_RULES = 10

export const FILTER_FIELDS = [
  { value: 'due', label: 'Due' },
  { value: 'project', label: 'Project' },
  { value: 'priority', label: 'Priority' },
  { value: 'label', label: 'Label' },
]

export const DUE_OPTIONS = [
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Today' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'week', label: 'In the next 7 days' },
  { value: 'any', label: 'Any date' },
  { value: 'none', label: 'No date' },
]

// What the editor shows beside the query field: each kind of term once, in
// the order someone would reach for them.
export const QUERY_SYNTAX = [
  { syntax: '&  |  !  ( )', meaning: 'and, or, not, grouping' },
  { syntax: 'p1 … p4', meaning: 'priority' },
  { syntax: 'today, tomorrow, overdue', meaning: 'due then' },
  { syntax: 'no date', meaning: 'no due date' },
  { syntax: '7 days', meaning: 'due in the next 7 days' },
  { syntax: 'due before: 2026-12-24', meaning: 'or due after:, due:' },
  { syntax: '#Work', meaning: 'in that project' },
  { syntax: '##Work', meaning: 'and its sub-projects' },
  { syntax: '%label', meaning: 'has the label' },
  { syntax: 'no label', meaning: 'has no labels' },
  { syntax: 'subtask', meaning: 'is a sub-task' },
  { syntax: 'recurring', meaning: 'repeats' },
  { syntax: 'search: milk', meaning: 'name contains the text' },
]

// Whether a filter (stored, or an editor draft, which says so itself with
// `kind`) is written as a query rather than as rules.
export function isQueryFilter(filter) {
  if (filter?.kind) return filter.kind === 'query'
  return filter?.query !== undefined && filter.query !== null
}

// Parsing is asked for once per row of a list, so the last few queries keep
// their trees.
const parsedQueries = new Map()

function parsedQuery(query) {
  if (!parsedQueries.has(query)) {
    if (parsedQueries.size >= 20) parsedQueries.clear()
    parsedQueries.set(query, parseTaskFilterQuery(query))
  }
  return parsedQueries.get(query)
}

// What is wrong with a query, as a sentence, or '' when it can be saved.
export function queryError(query) {
  return parsedQuery(String(query ?? '').trim()).error ?? ''
}

// Things a well-formed query names that do not exist (yet): it can be
// saved, and would simply list nothing for them, so these are hints rather
// than errors. Pass the loaded projects and labels; either left out is not
// checked.
export function queryHints(query, { projects = null, labels = null } = {}) {
  const { ast } = parsedQuery(String(query ?? '').trim())
  if (!ast) return []
  const hints = new Set()
  for (const term of filterQueryTerms(ast)) {
    if (term.type === 'project' && projects) {
      const { inbox, ids } = projectsForTerm(term, projects)
      if (!inbox && !ids.length) hints.add(`No project is called “${term.name}”.`)
    }
    if (term.type === 'label' && labels && !labels.some((label) => label.name === term.name)) {
      hints.add(`No label is called “${term.name}”.`)
    }
  }
  return [...hints]
}

export function isFilterProject(project) {
  return String(project ?? '').startsWith('filter:')
}

export function filterIdOf(project) {
  return isFilterProject(project) ? String(project).slice('filter:'.length) : ''
}

export function filterRoute(filter) {
  return { path: '/tasks', query: { project: `filter:${filter.id}` } }
}

// YYYY-MM-DD moved by `days`, in UTC so no zone can shift the day.
export function addDays(date, days) {
  const [year, month, day] = String(date)
    .split('-')
    .map((part) => Number(part))
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

// The value a rule starts with when its field is chosen: something that is
// always a legal choice, so a fresh rule is never half-made.
export function defaultRuleValue(field, { labels = [] } = {}) {
  if (field === 'project') return 'inbox'
  if (field === 'priority') return 1
  if (field === 'label') return labels[0]?.name ?? ''
  return 'today'
}

export function newFilterRule(field = 'due', options = {}) {
  return { field, value: defaultRuleValue(field, options), negate: false }
}

// Why a draft cannot be saved yet, or '' when it can. The server checks the
// same things again (and more); this keeps the Save button honest.
export function filterDraftError(draft) {
  if (!String(draft?.name ?? '').trim()) return 'Give the filter a name.'
  if (isQueryFilter(draft)) return queryError(draft.query)
  const rules = Array.isArray(draft?.rules) ? draft.rules : []
  if (!rules.length) return 'Add at least one rule.'
  if (rules.length > MAX_FILTER_RULES) return `Use at most ${MAX_FILTER_RULES} rules.`
  for (const rule of rules) {
    if (rule.field === 'label' && !normalizeLabelName(rule.value)) {
      return 'Choose a label for every label rule.'
    }
    if (rule.field === 'project' && !rule.value) return 'Choose a project for every project rule.'
  }
  return ''
}

function ruleMatches(item, rule, today) {
  if (rule.field === 'due') {
    const due = item.dueDate || null
    switch (rule.value) {
      case 'overdue':
        return Boolean(due) && due < today
      case 'today':
        return due === today
      case 'tomorrow':
        return due === addDays(today, 1)
      case 'week':
        return Boolean(due) && due >= today && due < addDays(today, 7)
      case 'none':
        return !due
      case 'any':
        return Boolean(due)
      default:
        return false
    }
  }
  if (rule.field === 'project') {
    return rule.value === 'inbox' ? !item.projectId : item.projectId === rule.value
  }
  if (rule.field === 'priority') return priorityOf(item) === Number(rule.value)
  if (rule.field === 'label') return Boolean(item.labels?.includes(rule.value))
  return false
}

// Whether a task fits the filter on the given calendar date. A divider is
// never a result, whatever the rules; nor is anything from a filter with no
// rules or an unreadable query, which the server refuses to store anyway.
// A query's # terms are read against `projects`, the loaded project rows;
// without them (null) a query naming a project cannot be judged, and the
// task is kept rather than guessed away.
export function taskMatchesFilter(item, filter, today, { projects = null } = {}) {
  if (isQueryFilter(filter)) {
    const { ast } = parsedQuery(String(filter.query ?? '').trim())
    if (!ast || item?.kind === 'divider') return false
    if (!projects && filterQueryTerms(ast).some((term) => term.type === 'project')) return true
    return taskMatchesQuery(ast, item, today, projects ?? [])
  }
  const rules = Array.isArray(filter?.rules) ? filter.rules : []
  if (!rules.length || item?.kind === 'divider') return false
  const results = rules.map((rule) => ruleMatches(item, rule, today) !== Boolean(rule.negate))
  return filter.match === 'any' ? results.some(Boolean) : results.every(Boolean)
}

// One rule in words, for the chips under a filter's title: the field, then
// the value as the sidebar names it. `projects` are the loaded rows; a
// project they no longer know is said to be deleted rather than hidden.
export function describeRule(rule, { projects = [] } = {}) {
  let value
  if (rule.field === 'due') {
    value = DUE_OPTIONS.find((option) => option.value === rule.value)?.label ?? String(rule.value)
  } else if (rule.field === 'project') {
    value =
      rule.value === 'inbox'
        ? 'Inbox'
        : (projects.find((project) => project.id === rule.value)?.name ?? 'Deleted project')
  } else if (rule.field === 'priority') {
    value = PRIORITIES.find((priority) => priority.value === Number(rule.value))?.short ?? 'P4'
  } else {
    value = `@${rule.value}`
  }
  const field = FILTER_FIELDS.find((option) => option.value === rule.field)?.label ?? rule.field
  return { field, value, negate: Boolean(rule.negate) }
}
