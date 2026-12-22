import { expect, test } from './workerFixtures.js'
import { TASKS_API_URL } from '../src/lib/apiWorkers.js'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const field = (parent, name) => parent.getByLabel(name, { exact: true })

test('reuse a nested process in a project and Inbox, then edit and delete only its template', async ({
  page,
}) => {
  const result = await page.request.post('/__e2e__/tasks-api/projects', {
    data: { name: 'Website' },
  })
  const { project } = await result.json()
  await page.goto('/tasks?project=inbox')
  const dialog = page.locator('dialog.templates')
  await button(page, 'Templates').click()
  await button(dialog, 'New template').click()
  await field(dialog, 'Template name').fill('Monthly report')
  await field(dialog, 'Task 1').fill('Write report')
  await button(dialog, 'Add subtask to task 1').click()
  await field(dialog, 'Subtask 2').fill('Check figures')
  await button(dialog, 'Add task').click()
  await field(dialog, 'Task 3').fill('Send report')
  await button(dialog, 'Details for task 3').click()
  await field(dialog, 'Description').fill('Include a summary')
  await field(dialog, 'Days after start').fill('2')
  await field(dialog, 'Labels').fill('accounts')
  await dialog.getByRole('combobox', { name: 'Priority' }).selectOption({ label: 'Priority 1' })
  await button(dialog, 'Save template').click()
  await expect(dialog.getByRole('heading', { name: 'Monthly report' })).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Destination' }).selectOption({ label: 'Website' })
  await field(dialog, 'Start date').fill('2028-02-28')
  await expect(dialog.getByText('2028-03-01')).toBeVisible()
  await button(dialog, 'Create 3 tasks').click()
  await expect(page).toHaveURL(new RegExp('project=' + project.id))
  await expect(page.locator('.task-content')).toHaveText(['Write report', 'Send report'])
  await page.reload()
  await button(page, 'Templates').click()
  await dialog.getByRole('button', { name: /Monthly report/ }).click()
  await expect(dialog.getByRole('combobox', { name: 'Destination' })).toHaveValue(project.id)
  await button(dialog, 'Edit').click()
  await field(dialog, 'Task 1').fill('Prepare report')
  await button(dialog, 'Save template').click()
  await dialog.getByRole('combobox', { name: 'Destination' }).selectOption({ label: 'Inbox' })
  await button(dialog, 'Create 3 tasks').click()
  await expect(page.locator('.task-content')).toHaveText(['Prepare report', 'Send report'])
  await button(page, 'Templates').click()
  await dialog.getByRole('button', { name: /Monthly report/ }).click()
  await button(dialog, 'Delete').click()
  await button(dialog, 'Delete template').click()
  await expect(dialog.getByText('Save a process you repeat')).toBeVisible()
  await button(dialog, 'Close templates').click()
  await page.reload()
  await expect(page.locator('.task-content')).toHaveText(['Prepare report', 'Send report'])
  await page.goto('/tasks?project=' + project.id)
  await expect(page.locator('.task-content')).toHaveText(['Write report', 'Send report'])
  await page.getByText('Write report', { exact: true }).click()
  await expect(page.getByText('Check figures', { exact: true }).first()).toBeVisible()
})

test('save selected tasks with their children, keep the draft after a failure, and copy it', async ({
  page,
}) => {
  async function add(data) {
    const response = await page.request.post('/__e2e__/tasks-api/task-items', { data })
    return (await response.json()).item
  }
  const task = await add({ content: 'Plan holiday' })
  await add({ content: 'Reserve seats', parentId: task.id })
  await add({ content: 'Pack bags' })
  await page.goto('/tasks?project=inbox')
  const dialog = page.locator('dialog.templates')
  await button(page, 'Select all').click()
  await button(page.getByRole('toolbar', { name: 'Selected tasks' }), 'Save as template').click()
  await expect(field(dialog, 'Subtask 2')).toHaveValue('Reserve seats')
  await expect(field(dialog, 'Task 3')).toHaveValue('Pack bags')
  await field(dialog, 'Template name').fill('Travel')
  await page.route(
    TASKS_API_URL + '/task-templates',
    (route) => route.fulfill({ status: 503, json: { error: 'Please retry.' } }),
    { times: 1 },
  )
  await button(dialog, 'Save template').click()
  await expect(dialog.getByRole('alert')).toHaveText('Please retry.')
  await expect(field(dialog, 'Template name')).toHaveValue('Travel')
  await button(dialog, 'Save template').click()
  await button(dialog, 'Create 3 tasks').click()
  await expect(page.locator('.task-content')).toHaveText([
    'Plan holiday',
    'Pack bags',
    'Plan holiday',
    'Pack bags',
  ])
  await expect(page.getByRole('toolbar', { name: 'Selected tasks' })).toHaveCount(0)
})

test('on a narrow screen, Enter adds a sibling and moving a task carries its children', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/tasks?project=inbox')
  const dialog = page.locator('dialog.templates')
  await button(page, 'Templates').click()
  await button(dialog, 'New template').click()
  await field(dialog, 'Template name').fill('Opening')
  await field(dialog, 'Task 1').fill('Open shop')
  await button(dialog, 'Add subtask to task 1').click()
  await field(dialog, 'Subtask 2').fill('Turn on lights')
  await field(dialog, 'Subtask 2').press('Enter')
  await expect(field(dialog, 'Subtask 3')).toBeFocused()
  await field(dialog, 'Subtask 3').fill('Unlock doors')
  await button(dialog, 'Add task').click()
  await field(dialog, 'Task 4').fill('Pick up keys')
  await button(dialog, 'Details for task 4').click()
  await button(dialog, 'Move up').click()
  await expect(field(dialog, 'Task 1')).toHaveValue('Pick up keys')
  await expect(field(dialog, 'Subtask 3')).toHaveValue('Turn on lights')
  await expect(field(dialog, 'Subtask 4')).toHaveValue('Unlock doors')
  expect(await dialog.locator('form').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await button(dialog, 'Save template').click()
  await expect(dialog.getByRole('listitem').locator('strong')).toHaveText([
    'Pick up keys',
    'Open shop',
    'Turn on lights',
    'Unlock doors',
  ])
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.task-content')).toHaveCount(0)
})
