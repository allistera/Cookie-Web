import { describe, expect, it } from 'vitest'

import {
  MAX_QUERY_LENGTH,
  filterQueryTerms,
  parseTaskFilterQuery,
  projectsForTerm,
  taskMatchesQuery,
} from '../taskFilterQuery'

// The parser cases are the Worker's own (cookie-web-tasks
// test/taskFilterQuery.test.js): the two parsers must agree on every one.

const TODAY = '2026-10-14'
const WORK = '22222222-2222-4222-8222-222222222222'
const CLIENTS = '33333333-3333-4333-8333-333333333333'
const ACME = '44444444-4444-4444-8444-444444444444'
const HOME = '55555555-5555-4555-8555-555555555555'
const PROJECTS = [
  { id: ACME, name: 'Acme', parentId: CLIENTS },
  { id: CLIENTS, name: 'Clients', parentId: WORK },
  { id: WORK, name: 'Work', parentId: null },
  { id: HOME, name: 'Home  Renovation', parentId: null },
]

function ast(query) {
  const parsed = parseTaskFilterQuery(query)
  if ('error' in parsed) throw new Error(parsed.error)
  return parsed.ast
}

// The tree without the terms' places in the text.
function withoutSpans(node) {
  if (node.type === 'and' || node.type === 'or') {
    return { type: node.type, left: withoutSpans(node.left), right: withoutSpans(node.right) }
  }
  if (node.type === 'not') return { type: 'not', node: withoutSpans(node.node) }
  const term = { ...node }
  delete term.start
  delete term.end
  return term
}

function matches(query, item) {
  return taskMatchesQuery(
    ast(query),
    { kind: 'task', priority: 4, labels: [], projectId: null, parentId: null, ...item },
    TODAY,
    PROJECTS,
  )
}

describe('parseTaskFilterQuery', () => {
  it.each([
    ['p1', { type: 'priority', value: 1 }],
    ['P4', { type: 'priority', value: 4 }],
    ['no priority', { type: 'priority', value: 4 }],
    ['today', { type: 'due', value: 'today' }],
    ['Tomorrow', { type: 'due', value: 'tomorrow' }],
    ['overdue', { type: 'due', value: 'overdue' }],
    ['od', { type: 'due', value: 'overdue' }],
    ['no date', { type: 'due', value: 'none' }],
    ['No   Due Date', { type: 'due', value: 'none' }],
    ['7 days', { type: 'days', count: 7 }],
    ['next 1 day', { type: 'days', count: 1 }],
    ['due before: 2026-12-24', { type: 'date', op: 'before', date: '2026-12-24' }],
    ['due after:tomorrow', { type: 'date', op: 'after', date: 'tomorrow' }],
    ['due: yesterday', { type: 'date', op: 'on', date: 'yesterday' }],
    ['date: 2028-02-29', { type: 'date', op: 'on', date: '2028-02-29' }],
    ['recurring', { type: 'recurring' }],
    ['subtask', { type: 'subtask' }],
    ['no label', { type: 'nolabel' }],
    ['#Work', { type: 'project', name: 'Work', deep: false }],
    ['##Home  Renovation', { type: 'project', name: 'Home Renovation', deep: true }],
    ['%Errand', { type: 'label', name: 'errand' }],
    ['@errand', { type: 'label', name: 'errand' }],
    ['search: Buy milk', { type: 'search', text: 'Buy milk' }],
    ['Search:milk', { type: 'search', text: 'milk' }],
  ])('reads the term %s', (query, term) => {
    expect(withoutSpans(ast(query))).toEqual(term)
  })

  it('binds ! tighter than &, and & tighter than |', () => {
    expect(withoutSpans(ast('p1 | today & !%waiting'))).toEqual({
      type: 'or',
      left: { type: 'priority', value: 1 },
      right: {
        type: 'and',
        left: { type: 'due', value: 'today' },
        right: { type: 'not', node: { type: 'label', name: 'waiting' } },
      },
    })
  })

  it('lets parentheses regroup, and ! take a whole group', () => {
    expect(withoutSpans(ast('!(p1 | overdue) & ##Work'))).toEqual({
      type: 'and',
      left: {
        type: 'not',
        node: {
          type: 'or',
          left: { type: 'priority', value: 1 },
          right: { type: 'due', value: 'overdue' },
        },
      },
      right: { type: 'project', name: 'Work', deep: true },
    })
  })

  it('joins a run of the same operator left to right', () => {
    expect(withoutSpans(ast('p1 & p2 & p3'))).toEqual({
      type: 'and',
      left: {
        type: 'and',
        left: { type: 'priority', value: 1 },
        right: { type: 'priority', value: 2 },
      },
      right: { type: 'priority', value: 3 },
    })
  })

  it('takes a backslashed operator, and parentheses that pair up, as part of a term', () => {
    expect(withoutSpans(ast('#R\\&D | search: call (mum) | (search: a\\) b)'))).toEqual({
      type: 'or',
      left: {
        type: 'or',
        left: { type: 'project', name: 'R&D', deep: false },
        right: { type: 'search', text: 'call (mum)' },
      },
      right: { type: 'search', text: 'a) b' },
    })
  })

  it('records where each term sits in the text', () => {
    const query = ' ( p1 |  %errand ) & search: milk '
    expect(filterQueryTerms(ast(query)).map((term) => query.slice(term.start, term.end))).toEqual([
      'p1',
      '%errand',
      'search: milk',
    ])
  })

  it.each([
    ['', 'Write a filter query.'],
    ['   ', 'Write a filter query.'],
    [null, 'Write a filter query.'],
    ['p5', '“p5” is not a filter term.'],
    ['urgent', '“urgent” is not a filter term.'],
    ['p1 p2', '“p1 p2” is not a filter term.'],
    ['p1 &', 'The query stops where a term should follow.'],
    ['& p1', 'A term should come before “&”.'],
    ['p1 | | p2', 'A term should come before “|”.'],
    ['()', 'A term should come before “)”.'],
    ['(p1 | p2', 'A “(” is never closed.'],
    ['p1)', 'A “)” has no “(” to close.'],
    ['0 days', '“0 days” needs a number of days from 1 to 365.'],
    ['next 400 days', '“next 400 days” needs a number of days from 1 to 365.'],
    [
      'due before: Friday',
      '“due before: Friday” needs a date written YYYY-MM-DD, or today, tomorrow or yesterday.',
    ],
    [
      'due: 2026-02-30',
      '“due: 2026-02-30” needs a date written YYYY-MM-DD, or today, tomorrow or yesterday.',
    ],
    ['#', 'Name a project after #, as in #Work or ##Work.'],
    ['###Work', 'Name a project after #, as in #Work or ##Work.'],
    ['%', 'Name a label after %, as in %errand: 1–40 characters without spaces, @ or #.'],
    ['%two words', 'Name a label after %, as in %errand: 1–40 characters without spaces, @ or #.'],
    ['search:', 'Say what to look for after search:, as in search: milk.'],
    [`search: ${'x'.repeat(101)}`, 'Search for at most 100 characters.'],
    ['p1 &'.repeat(200), `Keep a filter query to ${MAX_QUERY_LENGTH} characters.`],
    [Array.from({ length: 41 }, () => 'p1').join('|'), 'Use at most 40 terms in a query.'],
    [`${'('.repeat(25)}p1${')'.repeat(25)}`, 'This query is nested too deeply.'],
    [`${'!'.repeat(25)}p1`, 'This query is nested too deeply.'],
  ])('refuses %j', (query, error) => {
    expect(parseTaskFilterQuery(query)).toEqual({ error })
  })
})

describe('projectsForTerm', () => {
  it('finds a project by name, case and spacing aside', () => {
    expect(projectsForTerm({ name: 'home renovation', deep: false }, PROJECTS)).toEqual({
      inbox: false,
      ids: [HOME],
    })
  })

  it('keeps to the named project for # and reaches every level beneath it for ##', () => {
    expect(projectsForTerm({ name: 'Work', deep: false }, PROJECTS).ids).toEqual([WORK])
    expect(projectsForTerm({ name: 'Work', deep: true }, PROJECTS).ids.sort()).toEqual(
      [WORK, CLIENTS, ACME].sort(),
    )
  })

  it('takes every project of a shared name', () => {
    const twins = [...PROJECTS, { id: 'other', name: 'work', parentId: HOME }]
    expect(projectsForTerm({ name: 'Work', deep: false }, twins).ids).toEqual([WORK, 'other'])
  })

  it('reads Inbox as the tasks with no project, and an unknown name as none', () => {
    expect(projectsForTerm({ name: 'Inbox', deep: true }, PROJECTS)).toEqual({
      inbox: true,
      ids: [],
    })
    expect(projectsForTerm({ name: 'Nowhere', deep: true }, PROJECTS)).toEqual({
      inbox: false,
      ids: [],
    })
  })
})

describe('taskMatchesQuery', () => {
  it.each([
    ['p1', { priority: 1 }, true],
    ['p1', { priority: 2 }, false],
    ['p4', {}, true],
    ['no priority', { priority: undefined }, true],
    ['today', { dueDate: TODAY }, true],
    ['today', { dueDate: '2026-10-15' }, false],
    ['tomorrow', { dueDate: '2026-10-15' }, true],
    ['overdue', { dueDate: '2026-10-13' }, true],
    ['overdue', { dueDate: TODAY }, false],
    ['overdue', { dueDate: null }, false],
    ['!overdue', { dueDate: null }, true],
    ['no date', { dueDate: null }, true],
    ['no date', { dueDate: TODAY }, false],
    ['7 days', { dueDate: TODAY }, true],
    ['7 days', { dueDate: '2026-10-20' }, true],
    ['7 days', { dueDate: '2026-10-21' }, false],
    ['7 days', { dueDate: '2026-10-13' }, false],
    ['next 7 days', { dueDate: null }, false],
    ['due before: 2026-11-01', { dueDate: '2026-10-31' }, true],
    ['due before: 2026-11-01', { dueDate: '2026-11-01' }, false],
    ['due before: today', { dueDate: '2026-10-13' }, true],
    ['due after: tomorrow', { dueDate: '2026-10-16' }, true],
    ['due after: tomorrow', { dueDate: '2026-10-15' }, false],
    ['due: yesterday', { dueDate: '2026-10-13' }, true],
    ['date: 2026-10-14', { dueDate: TODAY }, true],
    ['due after: 2026-01-01', { dueDate: null }, false],
    ['recurring', { recurrence: 'every day' }, true],
    ['recurring', { recurrence: null }, false],
    ['subtask', { parentId: 't0' }, true],
    ['subtask', {}, false],
    ['%errand', { labels: ['errand', 'home'] }, true],
    ['@errand', { labels: ['home'] }, false],
    ['no label', {}, true],
    ['no label', { labels: ['home'] }, false],
    ['search: MILK', { content: 'Buy oat milk' }, true],
    ['search: milk', { content: 'Buy bread' }, false],
    ['#Work', { projectId: WORK }, true],
    ['#Work', { projectId: CLIENTS }, false],
    ['##Work', { projectId: ACME }, true],
    ['##Work', { projectId: HOME }, false],
    ['##Work', {}, false],
    ['#home renovation', { projectId: HOME }, true],
    ['#Inbox', {}, true],
    ['##Inbox', { projectId: WORK }, false],
    ['!#Work', {}, true],
    ['#Nowhere', { projectId: WORK }, false],
  ])('%s against %j is %s', (query, item, expected) => {
    expect(matches(query, item)).toBe(expected)
  })

  it('follows the grouping of the query', () => {
    const query = '(p1 | overdue) & ##Work & !%waiting'
    expect(matches(query, { priority: 1, projectId: ACME })).toBe(true)
    expect(matches(query, { dueDate: '2026-10-01', projectId: WORK })).toBe(true)
    expect(matches(query, { priority: 1, projectId: WORK, labels: ['waiting'] })).toBe(false)
    expect(matches(query, { priority: 1, projectId: HOME })).toBe(false)
    expect(matches(query, { priority: 2, projectId: WORK })).toBe(false)
    // Without the parentheses & binds first: p1 alone is enough.
    expect(matches('p1 | overdue & ##Work', { priority: 1, projectId: HOME })).toBe(true)
  })
})
