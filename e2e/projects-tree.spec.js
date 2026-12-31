import { expect, test } from './workerFixtures.js'
import { CALENDAR_API_URL, TASKS_API_URL } from '../src/lib/apiWorkers.js'

test.use({ timezoneId: 'UTC' })

const ids = {
  work: '11111111-1111-4111-8111-111111111111',
  admin: '11111111-1111-4111-8111-111111111112',
  rel: '11111111-1111-4111-8111-111111111113',
  home: '11111111-1111-4111-8111-111111111114',
  ins: '11111111-1111-4111-8111-111111111115',
  timesheet: '22222222-2222-4222-8222-222222222201',
  missingDays: '22222222-2222-4222-8222-222222222202',
  abhishek: '22222222-2222-4222-8222-222222222203',
  janReview: '22222222-2222-4222-8222-222222222204',
  metrics: '22222222-2222-4222-8222-222222222205',
  summary: '22222222-2222-4222-8222-222222222206',
  policy: '22222222-2222-4222-8222-222222222207',
}

function seedFixture() {
  const projects = [
    { id: ids.work, parentId: null, name: 'Work', position: 1000 },
    { id: ids.admin, parentId: ids.work, name: 'Admin', position: 1000 },
    { id: ids.rel, parentId: ids.work, name: 'Platform reliability', position: 2000 },
    { id: ids.home, parentId: null, name: 'Home', position: 2000 },
    { id: ids.ins, parentId: ids.home, name: 'House insurance', position: 1000 },
  ]
  const tasks = [
    {
      id: ids.timesheet,
      kind: 'task',
      projectId: ids.admin,
      parentId: null,
      content: 'Submit December timesheet',
      dueDate: '2026-07-16',
      position: 1000,
      completedAt: null,
      createdAt: '2026-07-10T09:00:00Z',
    },
    {
      id: ids.missingDays,
      kind: 'task',
      projectId: ids.admin,
      parentId: ids.timesheet,
      content: 'Add the missing days',
      dueDate: null,
      position: 1000,
      completedAt: null,
      createdAt: '2026-07-10T09:01:00Z',
    },
    {
      id: ids.abhishek,
      kind: 'task',
      projectId: ids.admin,
      parentId: ids.timesheet,
      content: 'Ask Abhishek to approve it',
      dueDate: null,
      position: 2000,
      completedAt: null,
      createdAt: '2026-07-10T09:02:00Z',
    },
    {
      id: ids.janReview,
      kind: 'task',
      projectId: ids.rel,
      parentId: null,
      content: 'Prepare the January review',
      dueDate: null,
      position: 1000,
      completedAt: null,
      createdAt: '2026-07-10T09:03:00Z',
    },
    {
      id: ids.metrics,
      kind: 'task',
      projectId: ids.rel,
      parentId: ids.janReview,
      content: 'Gather metrics',
      dueDate: null,
      position: 1000,
      completedAt: '2026-07-13T12:00:00Z',
      createdAt: '2026-07-10T09:04:00Z',
    },
    {
      id: ids.summary,
      kind: 'task',
      projectId: ids.rel,
      parentId: ids.janReview,
      content: 'Draft summary',
      dueDate: null,
      position: 2000,
      completedAt: null,
      createdAt: '2026-07-10T09:05:00Z',
    },
    {
      id: ids.policy,
      kind: 'task',
      projectId: ids.ins,
      parentId: null,
      content: 'Renew policy',
      dueDate: null,
      position: 1000,
      completedAt: '2026-07-11T10:00:00Z',
      createdAt: '2026-07-10T09:06:00Z',
    },
  ]
  return { projects, tasks }
}

async function mountTreeRoutes(page, state, events = []) {
  await page.route(CALENDAR_API_URL + '/calendars*', (route) =>
    route.fulfill({
      json: { defaultCalendarId: 'personal', calendars: [{ id: 'personal', name: 'Personal' }] },
    }),
  )
  await page.route(CALENDAR_API_URL + '/calendar-events?*', (route) =>
    route.fulfill({ json: { events } }),
  )
  await page.route(TASKS_API_URL + '/projects**', async (route) => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({ json: { projects: state.projects } })
    const body = req.postDataJSON()
    if (req.url().endsWith('/reorder')) {
      const slots = body.ids.map((_, i) => (i + 1) * 1000)
      body.ids.forEach((id, i) => {
        const p = state.projects.find((row) => row.id === id)
        if (p) p.position = slots[i]
      })
      state.projects.sort((a, b) => a.position - b.position)
      return route.fulfill({ json: { projects: state.projects } })
    }
    if (req.method() === 'PATCH') {
      const project = state.projects.find((row) => row.id === body.id)
      if (Object.hasOwn(body, 'parentId')) project.parentId = body.parentId
      if (Object.hasOwn(body, 'name')) project.name = body.name
      return route.fulfill({ json: { project } })
    }
    const created = {
      id: '33333333-3333-4333-8333-' + String(state.projects.length + 1).padStart(12, '0'),
      parentId: body.parentId ?? null,
      name: body.name,
      position: (state.projects.length + 1) * 1000,
    }
    state.projects.push(created)
    return route.fulfill({ status: 201, json: { project: created } })
  })
  await page.route(TASKS_API_URL + '/task-items**', async (route) => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({ json: { items: state.tasks } })
    const body = req.postDataJSON()
    if (req.url().endsWith('/batch-complete')) {
      const stamp = body.completed ? '2026-07-14T11:00:00Z' : null
      const set = new Set(body.ids)
      for (const task of state.tasks) if (set.has(task.id)) task.completedAt = stamp
      return route.fulfill({
        json: { items: body.ids.map((id) => ({ id, completedAt: stamp })) },
      })
    }
    if (req.url().endsWith('/reorder')) {
      body.ids.forEach((id, idx) => {
        const task = state.tasks.find((row) => row.id === id)
        if (task) task.position = (idx + 1) * 1000
      })
      return route.fulfill({ json: { items: [] } })
    }
    if (req.method() === 'POST') {
      const parent = body.parentId ? state.tasks.find((t) => t.id === body.parentId) : null
      const item = {
        id: '44444444-4444-4444-8444-' + String(state.tasks.length + 1).padStart(12, '0'),
        kind: 'task',
        projectId: parent ? parent.projectId : (body.projectId ?? null),
        parentId: body.parentId ?? null,
        content: body.content,
        dueDate: body.dueDate ?? null,
        position: (state.tasks.length + 1) * 1000,
        completedAt: null,
        createdAt: '2026-07-14T10:30:00Z',
      }
      state.tasks.push(item)
      return route.fulfill({ status: 201, json: { item } })
    }
    if (req.method() === 'PATCH') {
      const item = state.tasks.find((row) => row.id === body.id)
      const wasCompleted = Boolean(item.completedAt)
      if (Object.hasOwn(body, 'dueDate')) item.dueDate = body.dueDate
      if (Object.hasOwn(body, 'parentId')) item.parentId = body.parentId
      if (Object.hasOwn(body, 'projectId')) item.projectId = body.projectId
      let changedIds
      if (Object.hasOwn(body, 'completed')) {
        item.completedAt = body.completed ? '2026-07-14T11:00:00Z' : null
        if (body.cascade) {
          changedIds = []
          if (body.completed) {
            if (!wasCompleted) changedIds.push(item.id)
            const queue = [item.id]
            for (let i = 0; i < queue.length; i++) {
              for (const row of state.tasks) {
                if (row.parentId === queue[i]) {
                  queue.push(row.id)
                  if (!row.completedAt) {
                    row.completedAt = item.completedAt
                    changedIds.push(row.id)
                  }
                }
              }
            }
          } else {
            if (wasCompleted) changedIds.push(item.id)
            let pId = item.parentId
            while (pId) {
              const parent = state.tasks.find((row) => row.id === pId)
              if (!parent) break
              if (parent.completedAt) {
                parent.completedAt = null
                changedIds.push(parent.id)
              }
              pId = parent.parentId
            }
          }
        }
      }
      return route.fulfill({ json: changedIds ? { item, changedIds } : { item } })
    }
    return route.fulfill({ json: { ok: true } })
  })
}

test('Projects tree supports hierarchy, keyboard navigation, persistence, panel/sheet, cascade undo, and Week sync', async ({
  page,
  baseURL,
}, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-07-14T10:24:00Z'))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = seedFixture()
  const events = [
    {
      id: 'ev1',
      title: 'Submit December timesheet',
      date: '2026-07-15',
      start: '10:00',
      duration: 45,
      calendar: 'personal',
      description: new URL('/tasks?task=' + ids.timesheet, baseURL).href,
    },
  ]
  await mountTreeRoutes(page, state, events)

  // Open via Search -> Go to -> Projects
  await page.goto('/plan')
  await expect(page.getByRole('navigation', { name: 'Plan views' }).getByRole('link')).toHaveText([
    'Week',
    'Projects',
  ])
  // Undated tasks do NOT appear in Week's "Tasks without a time"
  await expect(page.getByText('Prepare the January review')).toHaveCount(0)

  await page.locator('.search-trigger').click()
  await page
    .getByRole('dialog', { name: 'Find or create anything' })
    .getByRole('button', { name: 'Projects' })
    .click()
  await expect(page).toHaveURL(/\/plan\/projects$/)
  await expect(
    page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Plan' }),
  ).toHaveAttribute('aria-current', 'page')

  const tree = page.getByRole('tree', { name: 'Projects' })
  await expect(tree).toBeVisible()
  const timesheetRow = tree.getByRole('treeitem', { name: /Submit December timesheet/ })
  await expect(timesheetRow).toContainText('Due Thursday')
  await expect(tree.getByRole('treeitem', { name: /Admin/ })).toContainText('0 of 3 done')
  await expect(tree.getByRole('treeitem', { name: /Platform reliability/ })).toContainText(
    '1 of 3 done',
  )
  await expect(tree.getByRole('treeitem', { name: /Prepare the January review/ })).toContainText(
    '1 of 2 done',
  )

  // Keyboard navigation: focus timesheet, expand with ArrowRight, verify level & persistence
  await timesheetRow.focus()
  await page.keyboard.press('ArrowRight')
  await expect(timesheetRow).toHaveAttribute('aria-expanded', 'true')
  const missingDaysRow = tree.getByRole('treeitem', { name: /Add the missing days/ })
  await expect(missingDaysRow).toHaveAttribute('aria-level', '4')

  await page.keyboard.press('Enter')
  const panel = page.getByRole('complementary')
  await expect(panel).toContainText('Work / Admin')
  await expect(panel).toContainText('Due Thursday. Planned for Wednesday at 10:00. 0 of 2 done.')
  await expect(panel.getByRole('button', { name: 'See in week' })).toBeVisible()
  await testInfo.attach('projects-1440', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })

  // Reload remembers expanded branches
  await page.reload()
  await expect(tree.getByRole('treeitem', { name: /Submit December timesheet/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(tree.getByRole('treeitem', { name: /Add the missing days/ })).toBeVisible()

  // Completing parent completes open subtasks; Undo restores ONLY what changed
  const reviewRow = tree.getByRole('treeitem', { name: /Prepare the January review/ })
  await reviewRow.click()
  await page.getByRole('button', { name: 'Mark as done', exact: true }).click()
  await expect(tree.getByRole('treeitem', { name: /Platform reliability/ })).toContainText(
    '3 of 3 done',
  )
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(tree.getByRole('treeitem', { name: /Platform reliability/ })).toContainText(
    '1 of 3 done',
  )
  // Reopening a completed subtask reopens its completed parent
  await reviewRow.focus()
  await page.keyboard.press('ArrowRight')
  await reviewRow.click()
  await page.getByRole('button', { name: 'Mark as done', exact: true }).click()
  await expect(tree.getByRole('treeitem', { name: /Platform reliability/ })).toContainText(
    '3 of 3 done',
  )
  const summaryRow = tree.getByRole('treeitem', { name: /Draft summary/ })
  await summaryRow.click()
  await page.getByRole('button', { name: 'Mark as open', exact: true }).click()
  await expect(tree.getByRole('treeitem', { name: /Platform reliability/ })).toContainText(
    '1 of 3 done',
  )

  // Setting a due date on an undated task makes it appear immediately in Week
  await reviewRow.click()
  await page.getByLabel('Due date').fill('2026-07-17')
  await expect(reviewRow).toContainText('Due Friday')
  await page
    .getByRole('navigation', { name: 'Plan views' })
    .getByRole('link', { name: 'Week' })
    .click()
  await expect(page.locator('.tasks')).toContainText('Prepare the January review')

  // Return to Projects, move via Project menu, and check narrow sheet
  await page
    .getByRole('navigation', { name: 'Plan views' })
    .getByRole('link', { name: 'Projects' })
    .click()
  await page.setViewportSize({ width: 375, height: 812 })
  await tree.getByRole('treeitem', { name: /Prepare the January review/ }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible()
  await sheet.getByLabel('Project').selectOption(ids.admin)
  await expect(sheet).toContainText('Work / Admin')
  await sheet.getByLabel('Add a subtask').fill('Double check numbers')
  await sheet.getByRole('button', { name: 'Add', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(tree.getByRole('treeitem', { name: /Double check numbers/ })).toBeVisible()
})

test('Projects stays fast with 1,000+ tasks and handles empty and error states', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-07-14T10:24:00Z'))
  let mode = 'error'
  const manyTasks = Array.from({ length: 1050 }, (_, i) => ({
    id: `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`,
    kind: 'task',
    projectId: ids.work,
    parentId: null,
    content: `Scale task ${i + 1}`,
    dueDate: null,
    position: (i + 1) * 10,
    completedAt: null,
    createdAt: '2026-07-14T10:00:00Z',
  }))
  await page.route(CALENDAR_API_URL + '/calendars*', (route) =>
    route.fulfill({ json: { defaultCalendarId: 'personal', calendars: [] } }),
  )
  await page.route(CALENDAR_API_URL + '/calendar-events?*', (route) =>
    route.fulfill({ json: { events: [] } }),
  )
  await page.route(TASKS_API_URL + '/projects**', (route) => {
    if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Down' } })
    if (mode === 'empty') return route.fulfill({ json: { projects: [] } })
    return route.fulfill({
      json: { projects: [{ id: ids.work, parentId: null, name: 'Work', position: 1000 }] },
    })
  })
  await page.route(TASKS_API_URL + '/task-items**', (route) => {
    if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Down' } })
    if (mode === 'empty') return route.fulfill({ json: { items: [] } })
    return route.fulfill({ json: { items: manyTasks } })
  })

  await page.goto('/plan/projects')
  await expect(page.locator('.projects-main [role="alert"]')).toContainText(
    'Couldn’t load projects and tasks.',
  )

  mode = 'empty'
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('No projects or tasks yet.')).toBeVisible()

  mode = 'scale'
  await page.reload()
  const tree = page.getByRole('tree', { name: 'Projects' })
  await expect(tree.getByRole('treeitem', { name: /Scale task 1\b/ })).toBeVisible()
  // Virtualized: renders a small window of DOM nodes out of 1,051 tree rows.
  const rendered = await tree.getByRole('treeitem').count()
  expect(rendered).toBeGreaterThan(5)
  expect(rendered).toBeLessThan(120)
})
