import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AiTaskDialog from '../AiTaskDialog.vue'
import { useTaskItemsStore } from '../../stores/taskItems'

let wrapper
beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  // jsdom does not implement native dialog methods.
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: vi.fn(),
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: vi.fn(),
  })
})
afterEach(() => {
  wrapper?.unmount()
  delete HTMLDialogElement.prototype.showModal
  delete HTMLDialogElement.prototype.close
  vi.useRealTimers()
  vi.restoreAllMocks()
})
function openDialog() {
  wrapper = mount(AiTaskDialog, { global: { stubs: { teleport: true } } })
}

describe('AI task hint', () => {
  it('disappears after five seconds and returns when reopened', async () => {
    openDialog()
    await vi.advanceTimersByTimeAsync(4999)
    expect(wrapper.get('#ai-task-status').text()).toContain('Describe a task.')
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.find('#ai-task-status').exists()).toBe(false)
    expect(wrapper.get('input').attributes('aria-describedby')).toBeUndefined()
    wrapper.unmount()
    openDialog()
    expect(wrapper.get('#ai-task-status').text()).toContain('Describe a task.')
  })

  it('offers subtasks inside the prompt and preserves the choice on failure', async () => {
    const generate = vi
      .spyOn(useTaskItemsStore(), 'generateItem')
      .mockRejectedValue(new Error('Failed'))
    openDialog()
    const checkbox = wrapper.get('.ai-task-prompt input[type="checkbox"]')
    expect(checkbox.element.checked).toBe(true)
    await checkbox.setValue(false)
    await wrapper.get('[aria-label="Describe your task"]').setValue('  Buy milk  ')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(generate).toHaveBeenCalledWith('Buy milk', false)
    expect(checkbox.element.checked).toBe(false)
    expect(wrapper.get('[role="alert"]').exists()).toBe(true)
  })

  it('keeps creation progress and errors visible after the hint expires', async () => {
    let rejectCreation
    vi.spyOn(useTaskItemsStore(), 'generateItem').mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          rejectCreation = reject
        }),
    )
    openDialog()
    await wrapper.get('input').setValue('Plan a trip')
    await wrapper.get('form').trigger('submit')
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrapper.get('#ai-task-status').text()).toContain('Creating your task')
    rejectCreation(new Error('Failed'))
    await flushPromises()
    expect(wrapper.find('#ai-task-status').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not create your task')
  })

  it('disables the input and animates dots while creating, then re-enables it', async () => {
    let resolveCreation
    vi.spyOn(useTaskItemsStore(), 'generateItem').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreation = resolve
        }),
    )
    openDialog()
    await wrapper.get('input').setValue('Plan a trip')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input[type=checkbox]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('#ai-task-status').text()).toContain('Creating your task and subtasks...')
    expect(wrapper.findAll('.ai-task-dots span')).toHaveLength(3)
    resolveCreation({ id: 1 })
    await flushPromises()
    expect(wrapper.get('input').attributes('disabled')).toBeUndefined()
  })

  it('keeps the Manual link visible after the hint expires and emits manual on click', async () => {
    openDialog()
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrapper.find('#ai-task-status').exists()).toBe(false)
    const manual = wrapper.get('button.ai-task-manual')
    expect(manual.text()).toBe('Manual')
    await manual.trigger('click')
    expect(wrapper.emitted('manual')).toHaveLength(1)
  })

  it('disables the Manual link while creating', async () => {
    let resolveCreation
    vi.spyOn(useTaskItemsStore(), 'generateItem').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreation = resolve
        }),
    )
    openDialog()
    await wrapper.get('input').setValue('Plan a trip')
    await wrapper.get('form').trigger('submit')
    const manual = wrapper.get('button.ai-task-manual')
    expect(manual.attributes('disabled')).toBeDefined()
    await manual.trigger('click')
    expect(wrapper.emitted('manual')).toBeUndefined()
    resolveCreation({ id: 1 })
    await flushPromises()
    expect(wrapper.get('button.ai-task-manual').attributes('disabled')).toBeUndefined()
  })
})
