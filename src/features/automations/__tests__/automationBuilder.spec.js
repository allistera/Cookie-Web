import { describe, expect, it } from 'vitest'
import {
  compileWorkflow,
  defaultWorkflow,
  newAction,
  newCondition,
  suggestWorkflowName,
  triggerToCron,
} from '../automationBuilder'

describe('automationBuilder', () => {
  it('compiles trigger schedules to valid single-minute cron expressions', () => {
    expect(triggerToCron({ type: 'daily', time: '07:30' })).toBe('30 7 * * *')
    expect(triggerToCron({ type: 'weekdays', time: '09:15' })).toBe('15 9 * * 1-5')
    expect(triggerToCron({ type: 'weekly', time: '18:00', days: [5, 1, 1] })).toBe('0 18 * * 1,5')
    expect(
      triggerToCron({
        type: 'hourly',
        minute: 10,
        intervalHours: 2,
        startHour: 9,
        endHour: 17,
        weekdaysOnly: true,
      }),
    ).toBe('10 9-17/2 * * 1-5')
    expect(triggerToCron({ type: 'monthly', time: '08:00', dayOfMonth: 15 })).toBe('0 8 15 * *')
    expect(triggerToCron({ type: 'custom', expression: '  0  12  * * 3 ' })).toBe('0 12 * * 3')
  })

  it('compiles conditions and multiple actions into structured instructions', () => {
    const workflow = {
      trigger: {
        type: 'hourly',
        minute: 0,
        intervalHours: 1,
        startHour: 9,
        endHour: 17,
        weekdaysOnly: true,
      },
      matchMode: 'all',
      conditions: [
        { ...newCondition('email_from'), value: 'billing@acme.example' },
        { ...newCondition('email_subject'), value: 'Invoice' },
      ],
      actions: [
        { ...newAction('label_email'), value: 'Receipts' },
        { ...newAction('create_task'), value: 'Pay invoice', due: 'today' },
        { ...newAction('archive_email') },
      ],
    }

    const compiled = compileWorkflow(workflow)
    expect(compiled.expression).toBe('0 9-17 * * 1-5')
    expect(compiled.instruction).toContain('Only proceed if ALL of these conditions are true:')
    expect(compiled.instruction).toContain('billing@acme.example')
    expect(compiled.instruction).toContain('Invoice')
    expect(compiled.instruction).toContain('1. Add the label “Receipts” to matching emails.')
    expect(compiled.instruction).toContain('2. Create a task titled “Pay invoice” due today.')
    expect(compiled.instruction).toContain('3. Mark matching emails done.')
    expect(compiled.hasActions).toBe(true)
    expect(compiled.tooLong).toBe(false)
  })

  it('supports matchMode "any" and detects overly long instructions', () => {
    const compiled = compileWorkflow({
      trigger: { type: 'daily', time: '09:00' },
      matchMode: 'any',
      conditions: [newCondition('email_starred'), newCondition('email_important')],
      actions: [{ ...newAction('custom'), value: 'x'.repeat(2050) }],
    })
    expect(compiled.instruction).toContain('ANY of these conditions')
    expect(compiled.tooLong).toBe(true)
  })

  it('provides a sensible default workflow and suggested name', () => {
    const workflow = defaultWorkflow()
    expect(compileWorkflow(workflow).expression).toBe('0 9 * * *')
    expect(compileWorkflow(workflow).instruction).toBe('Move every overdue task to today.')
    expect(suggestWorkflowName(workflow)).toBe('Move overdue tasks to today')
  })
})
