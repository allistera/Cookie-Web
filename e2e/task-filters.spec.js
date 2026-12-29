import { openTools, expect, test } from './workerFixtures.js'

// The tasks Worker fixture (scripts/localApi/plugin.js) keeps projects,
// tasks and the saved-filter document per session, so the filter made here
// survives a reload the way the real one does.
const api = '/__e2e__/tasks-api'

test('Saved filters gather matching tasks across projects and can be edited, renamed and deleted', async ({
  page,
}) => {
  const { project: work } = await (
    await page.request.post(`${api}/projects`, { data: { name: 'Work', parentId: null } })
  ).json()
  for (const task of [
    { content: 'Urgent in Work', projectId: work.id, priority: 1 },
    { content: 'Urgent in Inbox', projectId: null, priority: 1 },
    { content: 'Later in Inbox', projectId: null, priority: 4 },
  ]) {
    await page.request.post(`${api}/task-items`, { data: task })
  }

  await page.goto('/tasks?project=inbox')
  await openTools(page)
  await expect(page.locator('.tasks-favorites-nav')).toContainText('No favourites yet')

  await page.getByRole('button', { name: 'New filter', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'New filter' })
  await expect(editor.getByLabel('Filter name')).toBeFocused()
  await editor.getByLabel('Filter name').fill('Urgent')
  // A new filter starts as a query; this one is built from rules.
  await editor.getByRole('radio', { name: 'Rules' }).click()
  await editor.getByLabel('Rule 1 field').selectOption('priority')
  await editor.getByLabel('Rule 1 priority').selectOption({ label: 'Priority 1' })
  await editor.getByRole('button', { name: 'Save filter' }).click()

  await expect(editor).toBeHidden()
  await expect(page).toHaveURL(/project=filter(?:%3A|:)/)
  await expect(page.getByRole('heading', { level: 1, name: 'Urgent' })).toBeVisible()
  await expect(page.locator('.tasks-filter-chip')).toHaveText([/Priority is\s+P1/])
  await expect(page.locator('.task-content')).toHaveText(['Urgent in Work', 'Urgent in Inbox'])
  await expect(page.locator('.task-home')).toHaveText(['Work', 'Inbox'])
  await expect(page.locator('.add-task-btn')).toHaveCount(0)
  const row = page.locator('.tasks-favorites-nav .filter-item')
  await expect(row).toHaveCount(1)
  await expect(row).toHaveClass(/active/)

  // Exclude the Work project: only the Inbox task is left.
  await page.getByRole('button', { name: 'Edit filter', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit filter' })
  await edit.getByRole('button', { name: 'Add rule' }).click()
  await edit.getByLabel('Rule 2 field').selectOption('project')
  await edit.getByLabel('Rule 2 includes or excludes').selectOption({ label: 'is not' })
  await edit.getByLabel('Rule 2 project').selectOption({ label: 'Work' })
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeHidden()
  await expect(page.locator('.tasks-filter-chip')).toHaveText([
    /Priority is\s+P1/,
    /Project is not\s+Work/,
  ])
  await expect(page.locator('.task-content')).toHaveText(['Urgent in Inbox'])

  // Rename in place from the sidebar; the definition is on the server, so
  // a reload shows the new name.
  await row.dblclick()
  await page.getByLabel('Rename Urgent').fill('Urgent inbox')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Urgent inbox' })).toBeVisible()
  await page.reload()
  await openTools(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Urgent inbox' })).toBeVisible()
  await expect(page.locator('.task-content')).toHaveText(['Urgent in Inbox'])

  // Delete leaves the view, and Undo brings the filter back.
  await row.hover()
  await row.getByRole('button', { name: 'Delete filter Urgent inbox' }).click()
  await expect(page).toHaveURL(/project=inbox/)
  await expect(page.locator('.tasks-favorites-nav')).toContainText('No favourites yet')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.tasks-favorites-nav .filter-item .nav-text')).toHaveText([
    'Urgent inbox',
  ])
})

test('A filter written as a query lists what it fits, sub-tasks included, and says what is wrong with one that cannot be read', async ({
  page,
}) => {
  const post = async (path, data) => (await page.request.post(`${api}/${path}`, { data })).json()
  const { project: work } = await post('projects', { name: 'Work', parentId: null })
  const { project: clients } = await post('projects', { name: 'Clients', parentId: work.id })
  const { item: plan } = await post('task-items', {
    content: 'Plan the launch',
    projectId: clients.id,
    priority: 1,
  })
  for (const task of [
    { content: 'Book the venue', parentId: plan.id },
    { content: 'Send invoices', projectId: work.id, priority: 2, labels: ['waiting'] },
    { content: 'Urgent at home', projectId: null, priority: 1 },
  ]) {
    await post('task-items', task)
  }

  await page.goto('/tasks?project=inbox')
  await openTools(page)
  await page.getByRole('button', { name: 'New filter', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'New filter' })
  await expect(editor.getByRole('radio', { name: 'Query' })).toBeChecked()
  await editor.getByLabel('Filter name').fill('Work, not waiting')
  const save = editor.getByRole('button', { name: 'Save filter' })

  // A query that cannot be read is explained under the field, and not saved.
  const query = editor.getByLabel('Filter query')
  await query.fill('(##Work & !%waiting')
  await expect(editor.getByRole('alert')).toHaveText('A “(” is never closed.')
  await expect(save).toBeDisabled()
  await query.fill('##Wrok')
  await expect(editor.locator('.task-filter-query-hint')).toHaveText('No project is called “Wrok”.')

  // Work and the project beneath it, without what is waiting on someone:
  // the parent task and, as a row of its own, its sub-task.
  await query.fill('##Work & !%waiting')
  await expect(editor.getByRole('alert')).toHaveCount(0)
  await save.click()

  await expect(editor).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: 'Work, not waiting' })).toBeVisible()
  await expect(page.locator('.tasks-filter-query')).toHaveText('##Work & !%waiting')
  await expect(page.locator('.task-content')).toHaveText(['Plan the launch', 'Book the venue'])

  // Narrowed to sub-tasks alone; the saved query is what a reload shows.
  await page.getByRole('button', { name: 'Edit filter', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit filter' })
  await expect(edit.getByLabel('Filter query')).toHaveValue('##Work & !%waiting')
  await edit.getByLabel('Filter query').fill('(subtask | search: invoices) & ##Work')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeHidden()
  await expect(page.locator('.task-content')).toHaveText(['Book the venue', 'Send invoices'])
  await page.reload()
  await expect(page.locator('.tasks-filter-query')).toHaveText(
    '(subtask | search: invoices) & ##Work',
  )
  await expect(page.locator('.task-content')).toHaveText(['Book the venue', 'Send invoices'])

  // Completing the sub-task takes its row off the list.
  await page.getByRole('button', { name: 'Complete Book the venue' }).click()
  await expect(page.locator('.task-content')).toHaveText(['Send invoices'])
})
