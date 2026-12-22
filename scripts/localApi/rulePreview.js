import { fixtureEmails } from './fixtures/emails.js'
import { actionsFromLegacy } from './ruleActions.js'

function matches(email, { field, operator, value }) {
  const fields = {
    from: [email.from_name, email.from_address].filter(Boolean).join(' '),
    to: email.recipients.to
      .map(({ name, address }) => [name, address].filter(Boolean).join(' '))
      .join(', '),
    subject: email.subject,
    body: email.body_text,
  }
  const text = fields[field].toLowerCase()
  const needle = value.toLowerCase()
  if (operator === 'equals') return text === needle
  if (operator === 'starts_with') return text.startsWith(needle)
  if (operator === 'ends_with') return text.endsWith(needle)
  return text.includes(needle)
}

export function previewFixtureRule(draft, state, labels) {
  // The preview takes the new actions list or an older client's action/label_id.
  const actions = Array.isArray(draft.actions)
    ? draft.actions
    : actionsFromLegacy(draft.action ?? 'apply_label', draft.label_id ?? null)
  // As the real preview: every label, done, star and category the actions set
  // must already hold; a rule of only snooze, expiry, task or push applies to
  // nothing already.
  const labelNames = actions
    .filter((action) => action.type === 'apply_label')
    .map((action) => labels.find((item) => item.id === action.label_id)?.name)
  const applied = (email) => {
    const checks = []
    const names = (state.messageLabels.get(email.id) ?? email.labels).map((item) => item.name)
    for (const name of labelNames) checks.push(names.includes(name))
    for (const { type, category_id } of actions) {
      if (type === 'mark_done') checks.push(state.archived.has(email.id) && !email.is_unread)
      if (type === 'star') checks.push(state.stars.get(email.id) ?? email.is_starred)
      if (type === 'set_category') {
        const category = state.messageCategories.has(email.id)
          ? state.messageCategories.get(email.id)
          : email.category
        checks.push((category?.id ?? null) === category_id)
      }
    }
    return checks.length > 0 && checks.every(Boolean)
  }
  const expires = actions.some((action) => action.type === 'set_expiry')
  const results = fixtureEmails()
    .filter(
      (email) =>
        (state.screeningStates.get(email.id) ?? email.screening_status) === 'allowed' &&
        email.spam_verdict !== 'spam',
    )
    .filter((email) => {
      const match = (condition) => matches(email, condition)
      return draft.match_type === 'any'
        ? draft.conditions.some(match)
        : draft.conditions.every(match)
    })
    .sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at))
    .map((email) => ({
      ...(expires && { paper_trail: email.labels.some((item) => item.name === 'Paper Trail') }),
      id: email.id,
      sentAt: email.sent_at,
      fromName: email.from_name,
      fromAddress: email.from_address,
      subject: email.subject,
      snippet: email.snippet,
      alreadyApplied: applied(email),
    }))
  const start = Number(draft.after ?? 0)
  return {
    total: results.length,
    affected: results.filter((mail) => !mail.alreadyApplied).length,
    matches: results.slice(start, start + 20),
    nextCursor: start + 20 < results.length ? String(start + 20) : null,
  }
}
