import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import ChecklistTasks from '../ChecklistTasks.vue'
import { useTaskItemsStore } from '../../stores/taskItems'

let wrapper
let holder
let tasks
let request

// Only the item's contenteditable is serialised. The checkbox and the
// runtime controls must remain siblings of that element.
function append(html) {
  const item = document.createElement('li')
  item.className = 'cdx-list__item'
  item.innerHTML =
    '<div class="cdx-list__checkbox"></div><div class="cdx-list__item-content" contenteditable="true"></div>'
  const content = item.lastElementChild
  content.innerHTML = html
  holder.append(item)
  return content
}

async function render() {
  wrapper = mount(ChecklistTasks, { props: { holder, documentId: 'note' } })
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  tasks = useTaskItemsStore()
  request = vi.spyOn(tasks, 'request')
  holder = document.createElement('ul')
  document.body.append(holder)
})

afterEach(() => {
  wrapper?.unmount()
  holder.remove()
  vi.restoreAllMocks()
})

it('leaves scheduled events, blank items and task mentions alone', async () => {
  append('10:30 Call bank').classList.add('is-schedule-line')
  const blank = append(' ')
  const mention = append('See <a href="/tasks?task=link">call notes</a>')
  await render()
  expect(request).not.toHaveBeenCalled()
  expect(holder.querySelectorAll('button')).toHaveLength(1)
  expect(mention.innerHTML).toBe('See <a href="/tasks?task=link">call notes</a>')
  expect(mention.parentElement.querySelector('button').title).toBe('Turn into task')
  blank.textContent = 'Send photos'
  wrapper.vm.scan()
  await flushPromises()
  expect(holder.querySelectorAll('button')).toHaveLength(2)
  expect(blank.innerHTML).toBe('Send photos')
  wrapper.unmount()
  wrapper = null
  expect(holder.querySelector('.checklist-control')).toBeNull()
})

it('requires the task to name this document, even for an identical Open task link', async () => {
  append('A copy <a href="/tasks?task=existing">Open task</a>')
  request.mockResolvedValue({ item: { id: 'existing', sourceDocument: { id: 'another' } } })
  await render()
  expect(request).toHaveBeenCalledOnce()
  expect(holder.querySelector('[role=checkbox]')).toBeNull()
  expect(wrapper.emitted('changed')).toBeUndefined()
})

it('retries a failed lookup and restores an ordinary checklist item when its link is removed', async () => {
  const content = append('Send photos <a href="/tasks?task=photos">Open task</a>')
  const task = { id: 'photos', sourceDocument: { id: 'note' }, completedAt: '2026-10-19' }
  request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ item: task })
  await render()
  holder.querySelector('[title="Retry loading task"]').click()
  await flushPromises()
  expect(holder.querySelector('[role=checkbox]').getAttribute('aria-checked')).toBe('true')
  content.querySelector('a').remove()
  wrapper.vm.scan()
  await flushPromises()
  expect(holder.querySelector('[role=checkbox]')).toBeNull()
  expect(holder.querySelector('button').title).toBe('Turn into task')
  tasks.invalidateHistory()
  await flushPromises()
  expect(request).toHaveBeenCalledTimes(2)
  expect(wrapper.emitted('changed')).toBeUndefined()
})
