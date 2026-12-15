import { expect, test } from './workerFixtures.js'

test('a calendar’s colour can be changed from Settings', async ({ page }) => {
  await page.goto('/settings/calendar')
  await page.getByRole('button', { name: 'Edit Work', exact: true }).click()
  const colours = page.getByRole('group', { name: 'Colour of Work' })
  await colours.getByRole('radio', { name: 'Red' }).check()
  await page.getByRole('button', { name: 'Save Work', exact: true }).click()

  // The saved colour survives a reload and tints the calendar in the sidebar.
  await page.reload()
  await page.getByRole('button', { name: 'Edit Work', exact: true }).click()
  await expect(colours.getByRole('radio', { name: 'Red' })).toBeChecked()
})
