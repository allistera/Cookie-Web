import { describe, expect, it } from 'vitest'
import {
  buildProjectTree,
  canMoveProject,
  canMoveTask,
  cascadeCompleteIds,
  cascadeReopenIds,
  loadExpandedState,
  plannedLabel,
  projectDestinations,
  projectKey,
  saveExpandedState,
  taskKey,
} from '../projectTree'

const today = '2026-07-14'

describe('projectTree', () => {
  const projects = [
    { id: 'work', parentId: null, name: 'Work', position: 1000 },
    { id: 'admin', parentId: 'work', name: 'Admin', position: 1000 },
    { id: 'rel', parentId: 'work', name: 'Platform reliability', position: 2000 },
    { id: 'home', parentId: null, name: 'Home', position: 2000 },
    { id: 'ins', parentId: 'home', name: 'House insurance', position: 1000 },
  ]
  const tasks = [
    {
      id: 't1',
      projectId: 'admin',
      parentId: null,
      content: 'Submit December timesheet',
      dueDate: '2026-07-16',
      position: 1,
      completedAt: null,
    },
    {
      id: 't1a',
      projectId: 'admin',
      parentId: 't1',
      content: 'Add the missing days',
      dueDate: null,
      position: 1,
      completedAt: null,
    },
    {
      id: 't1b',
      projectId: 'admin',
      parentId: 't1',
      content: 'Ask Abhishek to approve it',
      dueDate: null,
      position: 2,
      completedAt: null,
    },
    {
      id: 't2',
      projectId: 'rel',
      parentId: null,
      content: 'Prepare the January review',
      dueDate: null,
      position: 1,
      completedAt: null,
    },
    {
      id: 't2a',
      projectId: 'rel',
      parentId: 't2',
      content: 'Gather metrics',
      dueDate: null,
      position: 1,
      completedAt: '2026-07-13T10:00:00Z',
    },
    {
      id: 't2b',
      projectId: 'rel',
      parentId: 't2',
      content: 'Draft summary',
      dueDate: null,
      position: 2,
      completedAt: null,
    },
    {
      id: 't3',
      projectId: 'ins',
      parentId: null,
      content: 'Renew policy',
      dueDate: null,
      position: 1,
      completedAt: '2026-07-10T10:00:00Z',
    },
  ]

  it('builds a nested space/project/task/subtask tree with recursive counts and due labels', () => {
    const expandedState = { expanded: new Set([taskKey('t1')]), collapsed: new Set() }
    const plannedByTaskId = new Map([['t1', { date: '2026-07-15', start: '10:00' }]])
    const tree = buildProjectTree({ projects, tasks, expandedState, plannedByTaskId, today })

    expect(tree.rows.map((r) => [r.level, r.name, r.metaLabel])).toEqual([
      [1, 'Work', ''],
      [2, 'Admin', '0 of 3 done'],
      [3, 'Submit December timesheet', 'Due Thursday'],
      [4, 'Add the missing days', ''],
      [4, 'Ask Abhishek to approve it', ''],
      [2, 'Platform reliability', '1 of 3 done'],
      [3, 'Prepare the January review', '1 of 2 done'],
      [1, 'Home', ''],
      [2, 'House insurance', '1 of 1 done'],
    ])
    expect(tree.rowsByKey.get(taskKey('t1')).path).toBe('Work / Admin')
    expect(tree.rowsByKey.get(taskKey('t1a')).path).toBe('Work / Admin / Submit December timesheet')
    expect(plannedLabel(tree.rowsByKey.get(taskKey('t1')).planned, today)).toBe(
      'Planned for Wednesday at 10:00',
    )
    expect(tree.projectProgress.get('work')).toEqual({ done: 1, total: 6 })
  })

  it('hides completed tasks while keeping recursive progress accurate', () => {
    const expandedState = {
      expanded: new Set([taskKey('t2'), projectKey('ins')]),
      collapsed: new Set(),
    }
    const tree = buildProjectTree({ projects, tasks, expandedState, hideCompleted: true, today })
    expect(tree.rowsByKey.has(taskKey('t2a'))).toBe(false)
    expect(tree.rowsByKey.has(taskKey('t2b'))).toBe(true)
    expect(tree.rowsByKey.get(taskKey('t2')).metaLabel).toBe('1 of 2 done')
    expect(tree.rowsByKey.get(projectKey('rel')).metaLabel).toBe('1 of 3 done')
  })

  it('computes exact cascade complete and reopen ids without touching unchanged rows', () => {
    expect(cascadeCompleteIds(tasks, 't2')).toEqual(['t2', 't2b'])
    const closedParent = tasks.map((t) =>
      t.id === 't2' ? { ...t, completedAt: '2026-07-14T09:00:00Z' } : t,
    )
    expect(cascadeReopenIds(closedParent, 't2a')).toEqual(['t2a', 't2'])
  })

  it('prevents moving projects or tasks into themselves or descendants', () => {
    const projectsById = new Map(projects.map((p) => [p.id, p]))
    const tasksById = new Map(tasks.map((t) => [t.id, t]))
    expect(canMoveProject(projectsById, 'work', 'work')).toBe(false)
    expect(canMoveProject(projectsById, 'work', 'admin')).toBe(false)
    expect(canMoveProject(projectsById, 'admin', 'home')).toBe(true)
    expect(canMoveTask(tasksById, 't1', 't1')).toBe(false)
    expect(canMoveTask(tasksById, 't1', 't1a')).toBe(false)
    expect(canMoveTask(tasksById, 't1a', 't2')).toBe(true)
    expect(projectDestinations(projects, { excludeProjectId: 'work' })).toEqual([
      { id: 'work', label: 'Work', disabled: true },
      { id: 'admin', label: 'Work / Admin', disabled: true },
      { id: 'rel', label: 'Work / Platform reliability', disabled: true },
      { id: 'home', label: 'Home', disabled: false },
      { id: 'ins', label: 'Home / House insurance', disabled: false },
    ])
  })

  it('persists expanded and collapsed choices and stays fast with 1,200 tasks', () => {
    const key = 'cookie-test-tree-expanded'
    saveExpandedState(key, { expanded: new Set(['task:t1']), collapsed: new Set(['project:work']) })
    const loaded = loadExpandedState(key)
    expect([...loaded.expanded]).toEqual(['task:t1'])
    expect([...loaded.collapsed]).toEqual(['project:work'])
    localStorage.removeItem(key)

    const many = Array.from({ length: 1200 }, (_, i) => ({
      id: `m-${i}`,
      projectId: i % 2 === 0 ? 'admin' : 'rel',
      parentId: i > 0 && i % 5 === 0 ? `m-${i - 1}` : null,
      content: `Task ${i}`,
      dueDate: i % 4 === 0 ? '2026-07-20' : null,
      position: i,
      completedAt: i % 7 === 0 ? '2026-07-12T00:00:00Z' : null,
    }))
    const start = performance.now()
    const tree = buildProjectTree({ projects, tasks: many, today })
    expect(performance.now() - start).toBeLessThan(200)
    expect(tree.rows.length).toBeGreaterThan(900)
  })
})
