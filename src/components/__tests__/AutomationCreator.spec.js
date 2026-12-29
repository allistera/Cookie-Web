import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AutomationCreator from '../AutomationCreator.vue'
import { useAutomationsStore } from '../../stores/automations'
import { useInboxStore } from '../../stores/inbox'

let inbox, jobs, wrapper

beforeEach(() => {
  setActivePinia(createPinia())
  inbox = useInboxStore()
  jobs = useAutomationsStore()
  vi.spyOn(inbox, 'requestAiRuleDraft').mockResolvedValue(null)
  vi.spyOn(inbox, 'createRule').mockResolvedValue({ id: 'saved' })
  vi.spyOn(jobs, 'create').mockResolvedValue({ id: 'saved' })
  wrapper = mount(AutomationCreator, { global: { stubs: { RouterLink: true } } })
})

async function preview(text) {
  await wrapper.get('textarea').setValue(text)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}

describe('creating automations', () => {
  it('never drafts or saves an email rule from the automation form', async () => {
    await preview('Label my booking messages and make a task')
    expect(wrapper.text()).toContain('Start with a schedule or choose a trigger.')
    expect(wrapper.find('.review').exists()).toBe(false)
    expect(inbox.requestAiRuleDraft).not.toHaveBeenCalled()
    expect(inbox.createRule).not.toHaveBeenCalled()
    expect(jobs.create).not.toHaveBeenCalled()
  })

  it('reviews a schedule, allows editing and cancelling and respects optional Cookie access', async () => {
    const text = 'Every weekday at 9am, Review my tasks, then list deadlines'
    await preview(text)
    expect(wrapper.text()).toContain('Weekdays at 09:00')
    expect(wrapper.text()).toContain('Review my tasks, then list deadlines')
    expect(wrapper.get('input').element.checked).toBe(true)
    await wrapper.findAll('button')[1].trigger('click')
    expect(wrapper.get('textarea').element.value).toBe(text)
    await preview(text)
    await wrapper.findAll('button')[2].trigger('click')
    expect(wrapper.get('textarea').element.value).toBe('')
    await preview(text)
    await wrapper.get('input').setValue(false)
    expect(jobs.create).not.toHaveBeenCalled()
    await wrapper.get('.primary').trigger('click')
    expect(jobs.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        instruction: 'Review my tasks, then list deadlines',
        trigger: expect.objectContaining({ type: 'cron', expression: '0 9 * * 1-5' }),
        useCookieMcp: false,
      }),
    )
    expect(inbox.requestAiRuleDraft).not.toHaveBeenCalled()
  })

  it('does not guess the time or substitute an email rule for an invalid schedule', async () => {
    await preview('Every minute, check my tasks')
    expect(wrapper.get('[role=alert]').text()).toContain('schedule')
    expect(inbox.requestAiRuleDraft).not.toHaveBeenCalled()
    expect(jobs.create).not.toHaveBeenCalled()
  })

  it('requires an explicit email trigger preview and saves a personal automation', async () => {
    await preview('When a reservation arrives, add it to the calendar')
    expect(wrapper.find('.review').exists()).toBe(false)
    await wrapper.get('.problem button').trigger('click')
    expect(wrapper.text()).toContain('Every new email that passes screening')
    expect(wrapper.text()).toContain('When a reservation arrives, add it to the calendar')
    expect(jobs.create).not.toHaveBeenCalled()
    await wrapper.get('.primary').trigger('click')
    expect(inbox.createRule).not.toHaveBeenCalled()
    expect(jobs.create).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: expect.objectContaining({ event: 'email_received' }) }),
    )
  })

  it('prevents duplicate confirmation and keeps a failed save available to retry', async () => {
    let finish
    jobs.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await preview('Every day at 10am, Review my notes')
    await wrapper.get('.primary').trigger('click')
    expect(wrapper.get('.primary').element.disabled).toBe(true)
    finish(null)
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Couldn’t save')
    await wrapper.get('.primary').trigger('click')
    await flushPromises()
    expect(jobs.create).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.review').exists()).toBe(false)
  })
})
