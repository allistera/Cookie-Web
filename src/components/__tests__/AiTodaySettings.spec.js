import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AiTodaySettings from '../AiTodaySettings.vue'
import { defaultEnrichmentSettings } from '../../lib/enrichmentSettings'
import { useInboxStore } from '../../stores/inbox'
import { setAuth0Client } from '../../auth0-client'

const defaults = {
  model: defaultEnrichmentSettings.model,
  schedule: {
    ...defaultEnrichmentSettings.schedule,
    days: [...defaultEnrichmentSettings.schedule.days],
  },
}

// The note links to Automations; a plain anchor stands in for the router.
const mountSettings = () =>
  mount(AiTodaySettings, {
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
  })

describe('AI Today settings', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client(null)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ enrichmentSettings: defaults }),
      }),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('loads the saved model and saves a new one with the stored schedule unchanged', async () => {
    const wrapper = mountSettings()
    await flushPromises()

    expect(wrapper.get('[aria-label="AI Today model"]').element.value).toBe('gpt-6-luna')
    await wrapper.get('[aria-label="AI Today model"]').setValue('gpt-6.1-terra')
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ enrichmentSettings: { ...defaults, model: 'gpt-6.1-terra' } }),
    })
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    // The Worker validates the whole object, so the schedule goes back as it was.
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({
      enrichmentSettings: { ...defaults, model: 'gpt-6.1-terra' },
    })
    expect(useInboxStore().enrichmentSettings.model).toBe('gpt-6.1-terra')
  })

  it('offers no schedule controls and says the schedule is set in Automations', async () => {
    const wrapper = mountSettings()
    await flushPromises()

    expect(wrapper.find('[aria-label="Run automatically"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Schedule start time"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Schedule interval"]').exists()).toBe(false)
    const note = wrapper.get('.ai-today-schedule-note')
    expect(note.text()).toBe(
      'The schedule is set in Automations, as the AI Today Refresh automation.',
    )
    expect(note.get('a').attributes('href')).toBe('/automations')
  })

  it('saves nothing until the model changes', async () => {
    const wrapper = mountSettings()
    await flushPromises()

    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    await wrapper.get('[aria-label="AI Today model"]').setValue('gpt-6.1-terra')
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(false)
  })

  it('shows the default model when the saved one has been retired', async () => {
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ enrichmentSettings: { ...defaults, model: 'gpt-5-nano' } }),
    })
    const wrapper = mountSettings()
    await flushPromises()

    expect(wrapper.get('[aria-label="AI Today model"]').element.value).toBe('gpt-6-luna')
  })

  it('keeps an edited draft after a failed save', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    await wrapper.get('[aria-label="AI Today model"]').setValue('gpt-6.1-terra')
    fetch.mockResolvedValueOnce({ ok: false, status: 500 })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
    expect(wrapper.get('[aria-label="AI Today model"]').element.value).toBe('gpt-6.1-terra')
    expect(useInboxStore().enrichmentSettings.model).toBe('gpt-6-luna')
  })

  it('disables editing after a failed load and supports retry', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 500 })
    const wrapper = mountSettings()
    await flushPromises()
    expect(wrapper.get('.ai-today-settings > fieldset').element.disabled).toBe(true)
    await wrapper.get('[data-testid="retry-ai-today-settings"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.ai-today-settings > fieldset').element.disabled).toBe(false)
  })
})
