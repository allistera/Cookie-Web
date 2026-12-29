import { scheduleChoices } from '../../utils/schedule'
import { mapEmailRow } from '../../stores/mailboxModel'

const NOTIFICATION_ACTION_TYPES = new Set(['open', 'done', 'snooze', 'reply'])

/** @internal */
export function isValidNotificationAction(action) {
  return NOTIFICATION_ACTION_TYPES.has(action)
}

/** @internal */
export function defaultNotificationSnoozeChoice(now = new Date()) {
  return scheduleChoices(now)[0] ?? null
}

async function resolveEmail(store, messageId) {
  const existing = store.emailById?.(messageId)
  if (existing) return { email: existing, loaded: true }

  const generation = store.composeGeneration
  if (store.isInboxLoaded && !store.activeSearchQuery && store.refreshInbox) {
    try {
      await store.refreshInbox()
    } catch {
      // Fall through to the direct id lookup below.
    }
    if (generation !== store.composeGeneration) return null
    const refreshed = store.emailById?.(messageId)
    if (refreshed) return { email: refreshed, loaded: true }
  }

  try {
    const [{ loadListedEmails }, headers] = await Promise.all([
      import('./assistantChat'),
      store.authHeaders(),
    ])
    if (generation !== store.composeGeneration) return null
    const [row] = await loadListedEmails([messageId], headers)
    if (generation !== store.composeGeneration || row?.id !== messageId) return null
    return { email: mapEmailRow(row), loaded: false }
  } catch {
    return null
  }
}

export async function runEmailNotificationAction({
  action,
  messageId,
  store,
  router,
  appBus,
  now = new Date(),
}) {
  const id = String(messageId ?? '').trim()
  if (!isValidNotificationAction(action) || !id) {
    return false
  }
  if (!store?.userId) return false

  if (action === 'open' || action === 'reply') {
    const query = action === 'reply' ? { open: id, action: 'reply' } : { open: id }
    if (appBus) appBus.emailOpenRequests += 1
    await router?.push({ path: '/inbox', query })
    return true
  }

  const generation = store.composeGeneration
  const resolved = await resolveEmail(store, id)
  if (generation !== store.composeGeneration) return false
  if (!resolved) {
    store.notify?.('Could not find that email.', 'error')
    return false
  }
  const { email, loaded } = resolved

  if (action === 'done') {
    if (!email.isArchived) {
      store.archiveEmail(email)
      if (!loaded) void store.loadInboxState?.({ force: true })
    }
    return true
  }

  if (action === 'snooze') {
    const choice = defaultNotificationSnoozeChoice(now)
    if (!choice) return false
    const { scheduleEmail } = await import('../../stores/snoozeActions')
    const ok = await scheduleEmail(store, email, choice.date.toISOString(), choice.label)
    if (ok && !loaded) void store.loadInboxState?.({ force: true })
    return ok
  }

  return false
}
