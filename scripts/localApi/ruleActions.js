// Rule actions for the stand-in labels API. A trimmed copy of the Worker's
// shared/ruleActions.js: the same limits and the same 400 messages, so the
// e2e tests hit the errors the real API returns.

const ACTION_TYPES = [
  'apply_label',
  'mark_done',
  'star',
  'set_category',
  'snooze',
  'set_expiry',
  'create_task',
  'send_push',
]
const EXPIRY_TYPES = ['code', 'promotion', 'other']
const TASK_DUE = ['today', 'none']
const FORBIDDEN_PAIRS = [
  ['mark_done', 'snooze'],
  ['mark_done', 'send_push'],
  ['snooze', 'send_push'],
  ['star', 'set_expiry'],
  ['snooze', 'set_expiry'],
]

const idLike = (value) => Boolean(value) && String(value) === value

function normalizeAction(item) {
  if (!item || Array.isArray(item) || Object(item) !== item) return null
  switch (item.type) {
    case 'apply_label':
      return idLike(item.label_id) ? { type: item.type, label_id: item.label_id } : null
    case 'set_category':
      return idLike(item.category_id) ? { type: item.type, category_id: item.category_id } : null
    case 'snooze':
      return Number.isInteger(item.days) && item.days >= 1 && item.days <= 30
        ? { type: item.type, days: item.days }
        : null
    case 'set_expiry':
      return EXPIRY_TYPES.includes(item.expiry_type)
        ? { type: item.type, expiry_type: item.expiry_type }
        : null
    case 'create_task':
      return TASK_DUE.includes(item.task_due) ? { type: item.type, task_due: item.task_due } : null
    case 'mark_done':
    case 'star':
    case 'send_push':
      return { type: item.type }
    default:
      return null
  }
}

function normalizeActions(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 10) return null
  const actions = input.map(normalizeAction)
  if (actions.includes(null)) return null
  const types = actions.map((action) => action.type)
  for (const type of ACTION_TYPES) {
    if (type !== 'apply_label' && types.filter((t) => t === type).length > 1) return null
  }
  const labelIds = actions.filter((a) => a.type === 'apply_label').map((a) => a.label_id)
  if (new Set(labelIds).size !== labelIds.length) return null
  return actions
}

/**
 * Validates a request's actions. Returns {actions} or {status, error}.
 * `known` holds the label and category ids the user owns.
 */
export function parseActions(input, known) {
  const actions = normalizeActions(input)
  if (!actions) {
    // Each action is checked alone first, so a duplicate or other forbidden
    // combination of valid actions gets its own message, as in the Worker.
    const eachValid =
      Array.isArray(input) &&
      input.length >= 1 &&
      input.length <= 10 &&
      input.every((item) => normalizeActions([item]))
    return {
      status: 400,
      error: eachValid ? 'Those actions cannot be combined' : 'A rule needs 1-10 valid actions',
    }
  }
  const types = actions.map((action) => action.type)
  if (FORBIDDEN_PAIRS.some(([a, b]) => types.includes(a) && types.includes(b))) {
    return { status: 400, error: 'Those actions cannot be combined' }
  }
  return unownedError(actions, known) ?? { actions }
}

/** The 400 for an action naming a label or category the user does not own. */
export function unownedError(actions, known) {
  const owned = actions.every((action) =>
    action.type === 'apply_label'
      ? known.labelIds.has(action.label_id)
      : action.type === 'set_category'
        ? known.categoryIds.has(action.category_id)
        : true,
  )
  return owned ? null : { status: 400, error: 'Unknown label or category' }
}

/** The legacy action/label_id columns, mirrored from the actions. */
export function legacyColumns(actions) {
  const first = actions.find((action) => action.type === 'apply_label')
  return {
    action: actions.some((action) => action.type === 'mark_done') ? 'mark_done' : 'apply_label',
    label_id: first?.label_id ?? null,
  }
}

/** Actions for an older client's action/label_id pair. */
export function actionsFromLegacy(action, labelId) {
  const actions = []
  if (labelId && (action === 'apply_label' || action === 'mark_done')) {
    actions.push({ type: 'apply_label', label_id: labelId })
  }
  if (action === 'mark_done') actions.push({ type: 'mark_done' })
  return actions
}

/**
 * The time zone exactly as sent, or null when it is not an IANA name. Offsets
 * such as +05:30 are refused: Intl accepts them, but they are not names.
 */
export function validTimeZone(value) {
  if (String(value) !== value || /^[+-]/.test(value)) return null
  if (!value || value.length > 100) return null
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value })
    return value
  } catch {
    return null
  }
}
