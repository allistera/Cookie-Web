import { cleanAction, ruleActions } from '../../lib/ruleActions'
import {
  cronTrigger,
  eventTriggerLabel,
  isEventTrigger,
  localTimeZone,
  scheduleText,
} from './automationJobs'
import { parseSchedule } from './humanSchedule'

export function jobTrigger(job, jobs) {
  const { trigger } = job
  if (isEventTrigger(trigger))
    return eventTriggerLabel(trigger, jobs).replace(' labeled “', ' labelled “')
  const zone = trigger?.timeZone
  const when = scheduleText(trigger) || 'On a schedule'
  return zone && zone !== localTimeZone() ? when + ' (' + zone + ')' : when
}

const fields = {
  subject: 'the subject',
  body: 'the message',
  from: 'the sender',
  to: 'the recipient',
}
const operators = {
  contains: 'contains',
  equals: 'is',
  starts_with: 'starts with',
  ends_with: 'ends with',
}

export function mailTrigger(rule) {
  if (rule.kind === 'ai') return 'When an email matches “' + rule.prompt + '”'
  const conditions = rule.conditions.map(({ field, operator, value }) =>
    [fields[field] || field, operators[operator] || operator, '“' + value + '”'].join(' '),
  )
  return 'When ' + conditions.join(rule.match_type === 'any' ? ' or ' : ' and ')
}

function actionText(action, { labels, categories }) {
  switch (action.type) {
    case 'apply_label': {
      const label = labels.find((item) => item.id === action.label_id)
      return label ? 'Add the label “' + label.name + '”' : 'Add a label'
    }
    case 'mark_done':
      return 'Mark as read and archive'
    case 'star':
      return 'Star the email'
    case 'set_category': {
      const category = categories.find((item) => item.id === action.category_id)
      return category ? 'File in ' + category.name : 'Set a category'
    }
    case 'snooze':
      return 'Snooze for ' + action.days + (action.days === 1 ? ' day' : ' days')
    case 'set_expiry':
      return 'Use the expiry for ' + action.expiry_type.replaceAll('_', ' ')
    case 'create_task':
      return action.task_due === 'today'
        ? 'Create a task due today'
        : 'Create a task without a due date'
    case 'send_push':
      return 'Send a push notification'
    default:
      return action.type
  }
}

export function mailResult(rule, lookups) {
  return ruleActions(rule)
    .map((action) => actionText(action, lookups))
    .join(' · ')
}

// Review and save exactly the same fields, including legacy drafts with a single action.
export function mailDraft(draft) {
  const actions = ruleActions(draft).map(cleanAction)
  const { kind, prompt, conditions, match_type } = draft
  if (!actions.length || (kind === 'ai' ? !prompt?.trim() : !conditions.length)) {
    throw new Error('Describe what should happen and which messages it applies to.')
  }
  const match = kind === 'ai' ? { prompt } : { conditions, match_type }
  return { name: draft.name?.trim() || null, kind, ...match, actions }
}

// Only split a recognised schedule from the instruction. Keep commas in the
// instruction and in lists of days or times.
export function scheduledDraft(text) {
  for (const separator of [...text.matchAll(/,\s*|\n+|\s+then\s+/gi)].reverse()) {
    const { expression, problem } = parseSchedule(text.slice(0, separator.index))
    if (!expression || problem) continue
    const instruction = text.slice(separator.index + separator[0].length).trim()
    if (instruction) return jobDraft(cronTrigger(expression), instruction)
  }
  if (/^(every|daily|weekly|monthly|weekdays?|weekends?|hourly)\b/i.test(text)) {
    throw new Error('Start with a schedule, then add a comma and say what to do.')
  }
  return null
}

export function jobDraft(trigger, instruction) {
  return { name: instruction.slice(0, 120), instruction, trigger, useCookieMcp: true }
}
