import { randomUUID } from 'node:crypto'
import { expect, test } from './workerFixtures.js'
import { savedBlocks } from './documentSaves.js'
import { FIXTURE_SCRATCHPAD_DOCUMENT_ID as DOC } from '../scripts/localApi/fixtures/documents.js'
import { TASKS_API_URL } from '../src/lib/apiWorkers.js'

const api = '/__e2e__/tasks-api'
const isSave = (request) =>
  request.method() === 'PATCH' && request.url() === TASKS_API_URL + '/documents'
const waitForSave = (page, text) =>
  page.waitForResponse(
    (response) =>
      isSave(response.request()) && response.ok() && response.request().postData().includes(text),
  )
const detail = async (page, id) =>
  (await (await page.request.get(api + '/task-items?view=detail&id=' + id)).json()).item

async function setup(page, blocks) {
  const saved = await page.request.patch(api + '/documents', {
    data: { id: DOC, title: 'Launch notes', blocks },
  })
  await expect(saved).toBeOK()
  const { project } = await (
    await page.request.post(api + '/projects', { data: { name: 'Spring launch', parentId: null } })
  ).json()
  return project
}

test('Insert a live project, switch to a saved filter and complete a task without editing the note', async ({
  page,
}) => {
  const project = await setup(page, [{ type: 'paragraph', data: { text: '' } }])
  const filter = { id: randomUUID(), name: 'Urgent', query: 'p1' }
  await expect(
    await page.request.put(api + '/task-filters', { data: { revision: 0, filters: [filter] } }),
  ).toBeOK()
  const add = async (content, projectId, priority) =>
    (
      await (
        await page.request.post(api + '/task-items', { data: { content, projectId, priority } })
      ).json()
    ).item
  await add('Sign off the new cover', project.id, 1)
  await add('Book the studio', project.id, 4)
  const inbox = await add('Send the invitation', null, 1)
  await page.goto('/documents/' + DOC)
  const paragraph = page.locator('.ce-paragraph').first()
  await paragraph.click()
  await paragraph.pressSequentially('/')
  await page
    .locator('.ce-popover--opened .ce-popover-item')
    .filter({ hasText: 'Live task list' })
    .click()
  const list = page.getByRole('region', { name: 'Live task list' })
  const picker = list.getByLabel('Task list source')
  const projectSave = waitForSave(page, project.id)
  await picker.selectOption({ label: project.name })
  await expect(list).toContainText('Book the studio')
  await expect(list).not.toContainText('Send the invitation')
  const blocks = savedBlocks((await projectSave).request())
  expect(blocks.find((row) => row.type === 'taskList').data).toEqual({
    source: project.id,
    label: project.name,
  })
  await page.reload()
  await expect(picker).toHaveValue(project.id)
  await expect(list).toContainText('Sign off the new cover')
  const filterSave = waitForSave(page, 'filter:' + filter.id)
  await picker.selectOption({ label: filter.name })
  await expect(list).toContainText('Send the invitation')
  await expect(list).not.toContainText('Book the studio')
  await filterSave
  await page.reload()
  let saves = 0
  page.on('request', (req) => {
    if (isSave(req)) saves++
  })
  await expect(picker).toHaveValue('filter:' + filter.id)
  await expect(list).toContainText('Sign off the new cover')
  const tick = list.getByRole('checkbox', { name: 'Complete Send the invitation' })
  await tick.click()
  await expect(tick).toHaveCount(0)
  expect((await detail(page, inbox.id)).completedAt).toBeTruthy()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(tick).toBeVisible()
  expect((await detail(page, inbox.id)).completedAt).toBeNull()
  // Longer than Editor.js's change batch and the document save debounce.
  // eslint-disable-next-line playwright/no-wait-for-timeout
  await page.waitForTimeout(1700)
  expect(saves).toBe(0)
})

test('Turn a nested checklist item into a task, keep its formatting and tick from either view', async ({
  page,
}) => {
  const check = (content, items = []) => ({ content, meta: { checked: false }, items })
  const project = await setup(page, [
    {
      type: 'list',
      data: {
        style: 'checklist',
        meta: {},
        items: [check('Press kit', [check('Approve <b>photos</b>')]), check('Pack samples')],
      },
    },
    { type: 'taskList', data: { source: 'inbox', label: 'Inbox' } },
  ])
  await page.goto('/documents/' + DOC)
  const list = page.getByRole('region', { name: 'Live task list' })
  const projectSave = waitForSave(page, project.id)
  await list.getByLabel('Task list source').selectOption({ label: project.name })
  await projectSave
  const convert = page.getByRole('button', { name: 'Turn into task: Approve photos' })
  await convert.click()
  const dialog = page.getByRole('dialog', { name: 'Turn into task' })
  await expect(dialog.getByLabel('Task name')).toHaveValue('Approve photos')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await convert.click()
  await dialog.getByLabel('Project').selectOption({ label: project.name })
  const saved = waitForSave(page, 'Open task')
  await dialog.getByRole('button', { name: 'Add task' }).click()
  const link = page.locator('.cdx-list__item-content').getByRole('link', { name: 'Open task' })
  await expect(link).toBeVisible()
  const id = (await link.getAttribute('href')).split('task=')[1]
  expect((await detail(page, id)).sourceDocument.id).toBe(DOC)
  await expect(list).toContainText('Approve photos')
  await saved
  await page.reload()
  await expect(convert).toHaveCount(0)
  await expect(page.locator('.cdx-list__item-content b')).toHaveText('photos')
  const checkTask = page.getByRole('checkbox', { name: 'Approve photos', exact: true })
  await expect(checkTask).toBeEnabled()
  await list.getByRole('checkbox', { name: 'Complete Approve photos' }).click()
  await expect(checkTask).toBeChecked()
  await expect(list).toContainText('No open tasks')
  await checkTask.click()
  await expect(checkTask).not.toBeChecked()
  await expect(list).toContainText('Approve photos')
  expect((await detail(page, id)).completedAt).toBeNull()
  await expect(page.getByRole('button', { name: 'Turn into task: Pack samples' })).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(new RegExp('task=' + id))
})

test('Two live blocks follow the same recurring task without changing the note or losing the next occurrence', async ({
  page,
}) => {
  const list = { type: 'taskList', data: { source: 'inbox', label: 'Inbox' } }
  await setup(page, [list, { type: 'paragraph', data: { text: 'Logistics' } }, list])
  const { item } = await (
    await page.request.post(api + '/task-items', {
      data: {
        content: 'Water the plants',
        projectId: null,
        recurrence: 'every day',
        dueDate: '2099-01-08',
        today: '2099-01-08',
      },
    })
  ).json()
  await page.goto('/documents/' + DOC)
  const lists = page.getByRole('region', { name: 'Live task list' })
  await expect(lists).toHaveCount(2)
  await expect(lists.last()).toContainText('8 Jan')
  await lists.first().getByRole('checkbox', { name: 'Complete Water the plants' }).press('Space')
  await expect(lists.first()).toContainText('9 Jan')
  await expect(lists.last()).toContainText('9 Jan')
  expect(await detail(page, item.id)).toMatchObject({ dueDate: '2099-01-09', completedAt: null })
  await lists.last().getByRole('link', { name: 'Water the plants' }).click()
  await expect(page).toHaveURL(new RegExp('task=' + item.id))
})
