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

  it('compiles an email_received event trigger cleanly', () => {
    const compiled = compileWorkflow(
      {
        trigger: {
          type: 'email_received',
          from: ' billing@supplier.example ',
          subject: 'Invoice',
          label: ' ',
        },
        matchMode: 'all',
        conditions: [],
        actions: [{ ...newAction('create_document'), value: 'Invoice summary' }],
      },
      'Europe/London',
    )
    expect(compiled.isEvent).toBe(true)
    expect(compiled.trigger).toEqual({
      type: 'event',
      event: 'email_received',
      from: 'billing@supplier.example',
      subject: 'Invoice',
      timeZone: 'Europe/London',
    })
    expect(compiled.scheduleLabel).toBe(
      'When an email arrives from “billing@supplier.example” mentioning “Invoice”',
    )
    expect(compiled.expression).toBe('')
  })

  it('compiles amount threshold, task priority, and IF / OTHERWISE branches', () => {
    const compiled = compileWorkflow({
      trigger: { type: 'email_received', from: 'supplier.example', subject: 'Invoice' },
      matchMode: 'all',
      conditions: [
        { ...newCondition('amount_threshold'), operator: 'gt', currency: 'GBP', value: '500' },
      ],
      actions: [
        { ...newAction('create_task'), value: 'Approve invoice', priority: 'high', due: 'today' },
      ],
      elseActions: [{ ...newAction('archive_email') }],
    })
    expect(compiled.instruction).toBe(
      [
        'IF the invoice or total amount exceeds £500:',
        'Create a high-priority task (priority 2) titled “Approve invoice” due today.',
        'OTHERWISE:',
        'Mark matching emails done.',
      ].join('\n'),
    )
  })

  it('provides a sensible default workflow and suggested name', () => {
    const workflow = defaultWorkflow()
    expect(compileWorkflow(workflow).expression).toBe('0 9 * * *')
    expect(compileWorkflow(workflow).instruction).toBe('Move every overdue task to today.')
    expect(suggestWorkflowName(workflow)).toBe('Move overdue tasks to today')
  })

  it('compiles a chained automation_succeeded trigger with source name', () => {
    const compiled = compileWorkflow(
      {
        trigger: { type: 'automation_succeeded', sourceAutomationId: 'auto-1' },
        matchMode: 'all',
        conditions: [],
        actions: [{ ...newAction('send_notification'), value: 'Ready!' }],
      },
      'Europe/London',
      [{ id: 'auto-1', name: 'Extract invoice' }],
    )
    expect(compiled.isEvent).toBe(true)
    expect(compiled.isChain).toBe(true)
    expect(compiled.trigger).toEqual({
      type: 'event',
      event: 'automation_succeeded',
      sourceAutomationId: 'auto-1',
      timeZone: 'Europe/London',
    })
    expect(compiled.scheduleLabel).toBe('After “Extract invoice” succeeds')
    expect(compiled.expression).toBe('')
  })
})
