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
  const labelId = actions.find((action) => action.type === 'apply_label')?.label_id
  const label = labels.find((item) => item.id === labelId)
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
      alreadyApplied: label
        ? (state.messageLabels.get(email.id) ?? email.labels).some(
            (item) => item.name === label.name,
          )
        : state.archived.has(email.id) && !email.is_unread,
    }))
  const start = Number(draft.after ?? 0)
  return {
    total: results.length,
    affected: results.filter((mail) => !mail.alreadyApplied).length,
    matches: results.slice(start, start + 20),
    nextCursor: start + 20 < results.length ? String(start + 20) : null,
  }
}
