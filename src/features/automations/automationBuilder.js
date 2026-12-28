// Visual Automation Builder model: compiles structured Trigger → Conditions →
// Actions steps into the exact cron expression and plain-language AI Task
// (`instruction`) that cookie-web-automations stores and executes durably.

import {
  chainTrigger,
  cronLabel,
  eventTrigger,
  eventTriggerLabel,
  normalizeExpression,
} from './automationJobs'
import { parseSchedule } from './humanSchedule'

export const MAX_INSTRUCTION_LENGTH = 2000

const WEEKDAYS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 0, label: 'Sun' },
]

export { WEEKDAYS }

export const TRIGGER_TYPES = [
  { type: 'email_received', label: 'When an email arrives', icon: 'mail' },
  { type: 'automation_succeeded', label: 'When another automation finishes', icon: 'bolt' },
  { type: 'daily', label: 'Every day', icon: 'schedule' },
  { type: 'weekdays', label: 'Weekdays (Mon–Fri)', icon: 'calendar_month' },
  { type: 'weekly', label: 'Specific days', icon: 'calendar_month' },
  { type: 'hourly', label: 'Every N hours', icon: 'schedule' },
  { type: 'monthly', label: 'Monthly', icon: 'calendar_month' },
  { type: 'custom', label: 'Custom schedule', icon: 'bolt' },
]

export const AMOUNT_OPERATORS = [
  { value: 'gt', label: 'exceeds' },
  { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is under' },
  { value: 'lte', label: 'is at most' },
  { value: 'eq', label: 'equals' },
]

export const AMOUNT_CURRENCIES = [
  { value: 'GBP', symbol: '£', label: '£ (GBP)' },
  { value: 'USD', symbol: '$', label: '$ (USD)' },
  { value: 'EUR', symbol: '€', label: '€ (EUR)' },
]

export const TASK_PRIORITIES = [
  { value: 'normal', label: 'Normal priority', text: '', code: null },
  { value: 'high', label: 'High priority', text: 'high-priority', code: 2 },
  { value: 'urgent', label: 'Urgent', text: 'urgent', code: 1 },
  { value: 'low', label: 'Low priority', text: 'low-priority', code: 4 },
]

export const CONDITION_TYPES = [
  {
    type: 'amount_threshold',
    label: 'Invoice / amount',
    icon: 'filter_alt',
    needsValue: true,
    valueType: 'amount',
  },
  {
    type: 'email_from',
    label: 'Email is from',
    icon: 'mail',
    needsValue: true,
    placeholder: 'sender@example.com or name',
  },
  {
    type: 'email_subject',
    label: 'Email subject contains',
    icon: 'mail',
    needsValue: true,
    placeholder: 'Invoice',
  },
  {
    type: 'email_label',
    label: 'Email has label',
    icon: 'label',
    needsValue: true,
    placeholder: 'Receipts',
  },
  { type: 'email_starred', label: 'Email is starred', icon: 'star', needsValue: false },
  { type: 'email_important', label: 'Sender is marked important', icon: 'mail', needsValue: false },
  { type: 'task_overdue', label: 'There are overdue tasks', icon: 'task_alt', needsValue: false },
  { type: 'task_due_today', label: 'Tasks are due today', icon: 'task_alt', needsValue: false },
  {
    type: 'calendar_upcoming',
    label: 'Event starts in the next',
    icon: 'calendar_month',
    needsValue: true,
    valueType: 'hours',
  },
  {
    type: 'custom',
    label: 'Custom condition',
    icon: 'filter_alt',
    needsValue: true,
    placeholder: 'Describe when to proceed',
  },
]

export const ACTION_TYPES = [
  { type: 'create_task', label: 'Create a task', icon: 'task_alt' },
  { type: 'reschedule_overdue', label: 'Move overdue tasks to today', icon: 'task_alt' },
  { type: 'create_document', label: 'Create a document', icon: 'description' },
  { type: 'archive_email', label: 'Mark matching emails done', icon: 'check_circle' },
  { type: 'label_email', label: 'Add label to matching emails', icon: 'label' },
  { type: 'create_event', label: 'Create a calendar event', icon: 'calendar_month' },
  { type: 'send_notification', label: 'Send a notification', icon: 'notifications' },
  { type: 'sync_todoist', label: 'Sync Todoist with Cookie', icon: 'sync' },
  { type: 'rebuild_ai_today', label: 'Rebuild AI Today', icon: 'auto_awesome' },
  { type: 'custom', label: 'Custom step', icon: 'edit_note' },
]

let nextId = 1
function stepId(prefix) {
  nextId += 1
  return `${prefix}-${nextId}`
}

function defaultTrigger() {
  return {
    type: 'daily',
    time: '09:00',
    days: [1, 2, 3, 4, 5],
    intervalHours: 1,
    startHour: 9,
    endHour: 17,
    dayOfMonth: 1,
    minute: 0,
    weekdaysOnly: false,
    expression: '0 9 * * *',
    from: '',
    subject: '',
    label: '',
    sourceAutomationId: '',
  }
}

export function newCondition(type = 'email_from') {
  return {
    id: stepId('cond'),
    type,
    value: type === 'calendar_upcoming' ? '2' : type === 'amount_threshold' ? '500' : '',
    operator: 'gt',
    currency: 'GBP',
  }
}

export function newAction(type = 'create_task') {
  return {
    id: stepId('act'),
    type,
    value: '',
    detail: '',
    due: 'today',
    priority: 'normal',
  }
}

export function defaultWorkflow() {
  return {
    trigger: defaultTrigger(),
    matchMode: 'all',
    conditions: [],
    actions: [newAction('reschedule_overdue')],
    elseActions: [],
  }
}

function parseTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim())
  if (!match) return { hour: 9, minute: 0 }
  const hour = Math.min(23, Math.max(0, Number(match[1])))
  const minute = Math.min(59, Math.max(0, Number(match[2])))
  return { hour, minute }
}

/**
 * Compiles a visual trigger config into a 5-field cron expression accepted by
 * cookie-web-automations (single minute field).
 * @internal
 */
export function triggerToCron(trigger) {
  if (!trigger) return '0 9 * * *'
  const { hour, minute } = parseTime(trigger.time)
  switch (trigger.type) {
    case 'daily':
      return `${minute} ${hour} * * *`
    case 'weekdays':
      return `${minute} ${hour} * * 1-5`
    case 'weekly': {
      const days = [
        ...new Set((trigger.days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
      ].sort((a, b) => a - b)
      return `${minute} ${hour} * * ${days.length ? days.join(',') : '1'}`
    }
    case 'hourly': {
      const m = Math.min(59, Math.max(0, Math.round(Number(trigger.minute) || 0)))
      const interval = Math.min(12, Math.max(1, Math.round(Number(trigger.intervalHours) || 1)))
      const start = Math.min(23, Math.max(0, Math.round(Number(trigger.startHour ?? 0) || 0)))
      const end = Math.min(23, Math.max(start, Math.round(Number(trigger.endHour ?? 23) || 0)))
      const hourField =
        interval === 1
          ? start === 0 && end === 23
            ? '*'
            : `${start}-${end}`
          : `${start}-${end}/${interval}`
      const dow = trigger.weekdaysOnly ? '1-5' : '*'
      return `${m} ${hourField} * * ${dow}`
    }
    case 'monthly': {
      const dom = Math.min(31, Math.max(1, Math.round(Number(trigger.dayOfMonth) || 1)))
      return `${minute} ${hour} ${dom} * *`
    }
    case 'custom': {
      const parsed = parseSchedule(trigger.expression)
      return parsed.expression || normalizeExpression(trigger.expression) || '0 9 * * *'
    }
    default:
      return `${minute} ${hour} * * *`
  }
}

function describeCondition(condition) {
  const value = String(condition?.value ?? '').trim()
  switch (condition?.type) {
    case 'amount_threshold': {
      const op =
        AMOUNT_OPERATORS.find((item) => item.value === condition.operator)?.label ?? 'exceeds'
      const symbol =
        AMOUNT_CURRENCIES.find((item) => item.value === condition.currency)?.symbol ?? '£'
      const amount = Number(value)
      if (!value || !Number.isFinite(amount) || amount < 0) {
        return `the invoice or total amount ${op} the specified threshold`
      }
      return `the invoice or total amount ${op} ${symbol}${value}`
    }
    case 'email_from':
      return value ? `an email arrived from “${value}”` : 'a matching email arrived from a sender'
    case 'email_subject':
      return value ? `an email’s subject contains “${value}”` : 'an email has a matching subject'
    case 'email_label':
      return value ? `an email has the label “${value}”` : 'an email has a label'
    case 'email_starred':
      return 'an email is starred'
    case 'email_important':
      return 'an email arrived from a sender marked as important'
    case 'task_overdue':
      return 'there are overdue open tasks'
    case 'task_due_today':
      return 'there are open tasks due today'
    case 'calendar_upcoming': {
      const hours = Math.min(48, Math.max(1, Math.round(Number(value) || 2)))
      return `a calendar event starts in the next ${hours} ${hours === 1 ? 'hour' : 'hours'}`
    }
    case 'custom':
      return value || ''
    default:
      return ''
  }
}

function describeAction(action) {
  const value = String(action?.value ?? '').trim()
  const detail = String(action?.detail ?? '').trim()
  switch (action?.type) {
    case 'create_task': {
      const priority = TASK_PRIORITIES.find((item) => item.value === action.priority)
      const noun = priority?.text ? `${priority.text} task (priority ${priority.code})` : 'task'
      const article = priority?.value === 'urgent' ? 'an' : 'a'
      const due =
        action.due === 'today' ? ' due today' : action.due === 'tomorrow' ? ' due tomorrow' : ''
      const base = value
        ? `Create ${article} ${noun} titled “${value}”${due}`
        : `Create ${article} ${noun}${due}`
      return detail ? `${base} with details: ${detail}.` : `${base}.`
    }
    case 'reschedule_overdue':
      return 'Move every overdue task to today.'
    case 'create_document': {
      const base = value ? `Create a document titled “${value}”` : 'Create a document'
      return detail ? `${base}: ${detail}` : `${base} summarizing the matching items.`
    }
    case 'archive_email':
      return 'Mark matching emails done.'
    case 'label_email':
      return value ? `Add the label “${value}” to matching emails.` : 'Label matching emails.'
    case 'create_event': {
      const base = value ? `Create a calendar event titled “${value}”` : 'Create a calendar event'
      return detail ? `${base} (${detail}).` : `${base} in a free block today.`
    }
    case 'send_notification':
      return value
        ? `Send a push notification: “${value}”.`
        : 'Send a push notification with a short summary.'
    case 'sync_todoist':
      return 'Sync my Todoist account with Cookie.'
    case 'rebuild_ai_today':
      return 'Rebuild AI Today.'
    case 'custom':
      return value ? (/[.!?]$/.test(value) ? value : `${value}.`) : ''
    default:
      return ''
  }
}

/**
 * Compiles the full visual workflow into `{ expression, instruction, scheduleLabel, tooLong }`.
 */
export function compileWorkflow(workflow, timeZone, automations = []) {
  const trigger = workflow?.trigger
  const isEmailEvent = trigger?.type === 'email_received'
  const isChain = trigger?.type === 'automation_succeeded'
  const isEvent = isEmailEvent || isChain
  let builtTrigger = null
  if (isChain) {
    const chainInput = { sourceAutomationId: trigger?.sourceAutomationId ?? '' }
    if (timeZone) chainInput.timeZone = timeZone
    builtTrigger = chainTrigger(chainInput)
  } else if (isEmailEvent) {
    const eventInput = {
      event: 'email_received',
      from: trigger?.from,
      subject: trigger?.subject,
      label: trigger?.label,
    }
    if (timeZone) eventInput.timeZone = timeZone
    builtTrigger = eventTrigger(eventInput)
  }
  const expression = isEvent ? '' : triggerToCron(trigger)
  const conditionLines = (workflow?.conditions ?? []).map(describeCondition).filter(Boolean)
  const actionLines = (workflow?.actions ?? []).map(describeAction).filter(Boolean)
  const elseLines = conditionLines.length
    ? (workflow?.elseActions ?? []).map(describeAction).filter(Boolean)
    : []

  const formatSteps = (lines) =>
    lines.length === 1 ? [lines[0]] : lines.map((line, index) => `${index + 1}. ${line}`)

  const parts = []
  if (conditionLines.length && elseLines.length) {
    if (conditionLines.length === 1) {
      parts.push(`IF ${conditionLines[0]}:`)
    } else {
      const joiner = workflow?.matchMode === 'any' ? 'ANY' : 'ALL'
      parts.push(`IF ${joiner} of these conditions are true:`)
      for (const line of conditionLines) parts.push(`- ${line}`)
      parts.push('THEN:')
    }
    parts.push(...formatSteps(actionLines))
    parts.push('OTHERWISE:')
    parts.push(...formatSteps(elseLines))
  } else {
    if (conditionLines.length === 1) {
      parts.push(`Only proceed if ${conditionLines[0]}.`)
    } else if (conditionLines.length > 1) {
      const joiner = workflow?.matchMode === 'any' ? 'ANY' : 'ALL'
      parts.push(`Only proceed if ${joiner} of these conditions are true:`)
      for (const line of conditionLines) parts.push(`- ${line}`)
    }

    if (actionLines.length === 1) {
      parts.push(actionLines[0])
    } else if (actionLines.length > 1) {
      parts.push('Then perform these actions in order:')
      parts.push(...formatSteps(actionLines))
    }
  }

  const instruction = parts.join('\n').trim()
  return {
    trigger: builtTrigger,
    isEvent,
    isChain,
    expression,
    instruction,
    scheduleLabel: isEvent ? eventTriggerLabel(builtTrigger, automations) : cronLabel(expression),
    tooLong: instruction.length > MAX_INSTRUCTION_LENGTH,
    hasActions: actionLines.length > 0,
  }
}

/**
 * Attempts a best-effort suggestion for a default automation name when the
 * user has not typed one yet.
 */
export function suggestWorkflowName(workflow) {
  const actions = workflow?.actions ?? []
  const first = actions[0]
  if (!first) return ''
  const meta = ACTION_TYPES.find((item) => item.type === first.type)
  if (!meta) return ''
  const value = String(first.value ?? '').trim()
  if (value && first.type !== 'custom') return `${meta.label}: ${value}`.slice(0, 120)
  return meta.label
}
