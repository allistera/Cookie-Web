// What a mail rule does: the action types, the combinations the labels API
// accepts (Cookie-Worker shared/ruleActions.js, mirrored by the stand-in
// scripts/localApi/ruleActions.js), and the short summaries the rules list
// and the rule simulator show.

import { EMAILS_API_URL } from './apiWorkers'
import { jsonRequest, UNTRACKED } from './jsonRequest'

/** In add-menu order. */
export const ACTION_TYPES = [
  { type: 'apply_label', label: 'Add tag' },
  { type: 'mark_done', label: 'Mark done' },
  { type: 'star', label: 'Star' },
  { type: 'set_category', label: 'Set category' },
  { type: 'snooze', label: 'Snooze' },
  { type: 'set_expiry', label: 'Set expiry' },
  { type: 'create_task', label: 'Create task' },
  { type: 'send_push', label: 'Send push' },
]

export const EXPIRY_TYPES = [
  { id: 'code', name: 'Code' },
  { id: 'promotion', name: 'Promotion' },
  { id: 'other', name: 'Other' },
]

const MAX_ACTIONS = 10
const FORBIDDEN_PAIRS = [
  ['mark_done', 'snooze'],
  ['mark_done', 'send_push'],
  ['snooze', 'send_push'],
  ['star', 'set_expiry'],
  ['snooze', 'set_expiry'],
]

/**
 * The browser's time zone for a rule's snooze and tasks, or UTC when the
 * labels API would refuse it: the same check as the Worker's, a name
 * Intl.DateTimeFormat accepts that is not a UTC offset.
 */
export function ruleTimeZone() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (typeof timeZone !== 'string' || !timeZone || timeZone.length > 100) return 'UTC'
  if (/^[+-]/.test(timeZone)) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone })
    return timeZone
  } catch {
    return 'UTC'
  }
}

/** A new action as the add menu creates it; a tag or category is still to pick. */
export function newAction(type) {
  if (type === 'apply_label') return { type, label_id: '' }
  if (type === 'set_category') return { type, category_id: '' }
  if (type === 'snooze') return { type, days: 1 }
  if (type === 'set_expiry') return { type, expiry_type: 'promotion' }
  if (type === 'create_task') return { type, task_due: 'today' }
  return { type }
}

/** Only the keys the API takes for the action's type. */
export function cleanAction(action) {
  const { type } = action
  if (type === 'apply_label') return { type, label_id: action.label_id }
  if (type === 'set_category') return { type, category_id: action.category_id }
  if (type === 'snooze') return { type, days: action.days }
  if (type === 'set_expiry') return { type, expiry_type: action.expiry_type }
  if (type === 'create_task') return { type, task_due: action.task_due }
  return { type }
}

/**
 * The types the add menu can offer next, so that the list stays valid:
 * under 10 actions, one of each type but tags, a tag left to pick, a
 * category to pick, and no forbidden pair. `combinationHidden` says whether
 * a forbidden pair hid any of them.
 */
export function offeredActions(actions, { labels, categories }) {
  const present = new Set(actions.map((action) => action.type))
  if (actions.length >= MAX_ACTIONS) return { types: [], combinationHidden: false }
  let combinationHidden = false
  const types = ACTION_TYPES.map(({ type }) => type).filter((type) => {
    if (type === 'apply_label') {
      const tags = actions.filter((action) => action.type === 'apply_label').length
      if (tags >= labels.length) return false
    } else if (present.has(type)) return false
    if (type === 'set_category' && !categories.length) return false
    const clash = FORBIDDEN_PAIRS.some(
      ([a, b]) => (a === type && present.has(b)) || (b === type && present.has(a)),
    )
    if (clash) combinationHidden = true
    return !clash
  })
  return { types, combinationHidden }
}

/**
 * A rule's actions. A rule saved before actions existed (from a stand-in or
 * an API before the deploy) has none, so they come from its legacy
 * action/label_id, as the Worker's actionsFromLegacy does.
 */
export function ruleActions(rule) {
  if (rule.actions?.length) return rule.actions
  const actions = []
  if (rule.label_id && (rule.action === 'apply_label' || rule.action === 'mark_done')) {
    actions.push({ type: 'apply_label', label_id: rule.label_id })
  }
  if (rule.action === 'mark_done') actions.push({ type: 'mark_done' })
  return actions
}

function actionSummary(action, { labels, categories }) {
  switch (action.type) {
    case 'apply_label':
      return `Tag ${labels.find((label) => label.id === action.label_id)?.name || 'Unknown label'}`
    case 'mark_done':
      return 'Done'
    case 'star':
      return 'Star'
    case 'set_category':
      return `Category ${
        categories.find((category) => category.id === action.category_id)?.name ||
        'Unknown category'
      }`
    case 'snooze':
      return `Snooze ${action.days}d`
    case 'set_expiry':
      return `Expire as ${action.expiry_type}`
    case 'create_task':
      return 'Task'
    case 'send_push':
      return 'Push'
    default:
      return action.type
  }
}

/** "Tag Receipts", "Star", "Push" and so on, one per action. */
export function actionSummaries(actions, lookups) {
  return actions.map((action) => actionSummary(action, lookups))
}

/**
 * The owner's Email expiry settings ({code: {enabled, days}, ...}), read from
 * the same endpoint as Settings → Email expiry, or null when they cannot be
 * had (a failure, or another account signed in meanwhile).
 */
export async function loadExpirySettings(store) {
  const generation = store.composeGeneration
  try {
    const headers = await store.authHeaders()
    if (generation !== store.composeGeneration) return null
    const data = await jsonRequest(`${EMAILS_API_URL}/emails/expiry`, { ...UNTRACKED, headers })
    if (generation !== store.composeGeneration) return null
    const known = EXPIRY_TYPES.every(({ id }) =>
      [true, false].includes(data?.expiry?.[id]?.enabled),
    )
    return known ? data.expiry : null
  } catch {
    return null
  }
}
