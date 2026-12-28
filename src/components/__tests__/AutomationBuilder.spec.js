import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import AutomationBuilder from '../AutomationBuilder.vue'
import { defaultWorkflow } from '../../features/automations/automationBuilder'

function mountBuilder() {
  const model = ref(defaultWorkflow())
  const wrapper = mount({
    components: { AutomationBuilder },
    setup: () => ({ model }),
    template: '<AutomationBuilder v-model="model" time-zone="Europe/London" />',
  })
  return { wrapper, model }
}

describe('AutomationBuilder', () => {
  it('renders trigger, conditions, actions, and live preview', () => {
    const { wrapper } = mountBuilder()
    expect(wrapper.find('[aria-label="Trigger"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Conditions"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Actions"]').exists()).toBe(true)
    expect(wrapper.get('.builder-preview-cron').text()).toBe('0 9 * * *')
    expect(wrapper.get('.builder-preview-text').text()).toBe('Move every overdue task to today.')
  })

  it('adds conditions with match mode toggle and reorders actions', async () => {
    const { wrapper, model } = mountBuilder()
    await wrapper.get('[aria-label="Trigger type"]').setValue('weekdays')
    expect(wrapper.get('.builder-preview-cron').text()).toBe('0 9 * * 1-5')

    await wrapper.find('.builder-node-conditions .builder-add-btn').trigger('click')
    expect(wrapper.find('.builder-match-toggle').exists()).toBe(false)
    await wrapper.find('.builder-node-conditions .builder-add-btn').trigger('click')
    expect(wrapper.find('.builder-match-toggle').exists()).toBe(true)
    await wrapper
      .findAll('.builder-match-btn')
      .find((btn) => btn.text().includes('OR'))
      .trigger('click')
    expect(model.value.matchMode).toBe('any')
    expect(wrapper.get('.builder-preview-text').text()).toContain('ANY of these conditions')

    await wrapper.find('.builder-node-actions .builder-add-btn').trigger('click')
    expect(model.value.actions).toHaveLength(2)
    await wrapper.get('[aria-label="Move action 2 up"]').trigger('click')
    expect(model.value.actions[0].type).toBe('create_task')
    expect(model.value.actions[1].type).toBe('reschedule_overdue')

    await wrapper.get('[aria-label="Remove action 1"]').trigger('click')
    expect(model.value.actions).toHaveLength(1)
    expect(wrapper.get('[aria-label="Remove action 1"]').attributes('disabled')).toBeDefined()
  })

  it('supports configuring an email_received event trigger', async () => {
    const { wrapper, model } = mountBuilder()
    await wrapper.get('[aria-label="Trigger type"]').setValue('email_received')
    await wrapper.get('[aria-label="Trigger sender filter"]').setValue('supplier@example.com')
    await wrapper.get('[aria-label="Trigger subject filter"]').setValue('Invoice')
    expect(model.value.trigger.type).toBe('email_received')
    expect(wrapper.get('.builder-preview-cron').text()).toBe('event: email_received')
    expect(wrapper.text()).toContain(
      'When an email arrives from “supplier@example.com” mentioning “Invoice”',
    )
  })

  it('configures invoice amount threshold, high-priority task, and otherwise branch', async () => {
    const { wrapper } = mountBuilder()
    await wrapper.find('.builder-node-conditions .builder-add-btn').trigger('click')
    await wrapper.get('[aria-label="Condition type"]').setValue('amount_threshold')
    await wrapper.get('[aria-label="Amount threshold"]').setValue('500')
    await wrapper.get('[aria-label="Action 1 type"]').setValue('create_task')
    await wrapper.get('[aria-label="Task title"]').setValue('Review invoice')
    await wrapper.get('[aria-label="Task priority"]').setValue('high')
    await wrapper.find('.builder-node-else .builder-add-btn').trigger('click')

    const preview = wrapper.get('.builder-preview-text').text()
    expect(preview).toContain('IF the invoice or total amount exceeds £500:')
    expect(preview).toContain(
      'Create a high-priority task (priority 2) titled “Review invoice” due today.',
    )
    expect(preview).toContain('OTHERWISE:')
    expect(preview).toContain('Mark matching emails done.')
  })

  it('configures a chained automation trigger selecting a previous automation', async () => {
    const wrapper = mount(AutomationBuilder, {
      props: {
        modelValue: defaultWorkflow(),
        timeZone: 'Europe/London',
        automations: [{ id: 'auto-1', name: 'Extract supplier invoice' }],
        'onUpdate:modelValue': (next) => wrapper.setProps({ modelValue: next }),
      },
    })
    await wrapper.get('[aria-label="Trigger type"]').setValue('automation_succeeded')
    await wrapper.get('[aria-label="Run after automation"]').setValue('auto-1')

    expect(wrapper.get('.builder-preview-cron').text()).toBe('event: automation_succeeded')
    expect(wrapper.text()).toContain('After “Extract supplier invoice” succeeds')
  })

  it('compiles a human-readable custom schedule in the visual builder', async () => {
    const { wrapper } = mountBuilder()
    await wrapper.get('[aria-label="Trigger type"]').setValue('custom')
    await wrapper.get('[aria-label="Custom schedule"]').setValue('every weekday at 8am')

    expect(wrapper.get('.builder-preview-cron').text()).toBe('0 8 * * 1-5')
    expect(wrapper.text()).toContain('Weekdays at 08:00')
  })
})
