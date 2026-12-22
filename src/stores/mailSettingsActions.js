import { convertEmojiToEmoticons } from '../features/mail/emoticons'
import { sanitizeEmailHtml } from '../features/mail/sanitizeEmailHtml'
import { sanitizeStoredSnippets } from '../features/mail/snippets'
// Optional mail settings and contact suggestions load only when requested.
import {
  AI_API_URL,
  RECEIPTS_API_URL,
  EMAILS_API_URL,
  LABELS_API_URL,
  TASKS_API_URL,
  MESSAGES_API_URL,
  NOTIFICATIONS_API_URL,
  SEND_API_URL,
} from '../lib/apiWorkers'
import { parseEnrichmentSettings } from '../features/mail/enrichmentSettings'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'

const STALE = Symbol('stale')
const contactRequests = new WeakMap()

// Signs and sends one request for the account `generation` belongs to.
// Resolves to STALE, without sending or after discarding the answer, once a
// different account is signed in; for the account still signed in, an HTTP
// failure throws jsonRequest's error (status, body, userMessage).
async function accountRequest(store, generation, url, { body, ...options } = {}) {
  const headers = await store.authHeaders(
    body === undefined ? {} : { 'Content-Type': 'application/json' },
  )
  if (generation !== store.composeGeneration) return STALE
  try {
    const data = await jsonRequest(url, { ...UNTRACKED, ...options, body, headers })
    return generation === store.composeGeneration ? data : STALE
  } catch (error) {
    if (generation !== store.composeGeneration) return STALE
    throw error
  }
}

async function loadContactDirectory(store, generation) {
  try {
    // The browser HTTP cache must never carry contacts across accounts.
    const data = await accountRequest(store, generation, `${MESSAGES_API_URL}/messages/contacts`, {
      cache: 'no-store',
    })
    if (data === STALE || !Array.isArray(data?.contacts)) return
    store.contacts = data.contacts
    store.contactsLoaded = true
  } catch (error) {
    if (generation !== store.composeGeneration) return
    console.error('Failed to load contacts:', error)
  }
}

const pendingRuleUpdates = new Map()
const latestRuleSeq = new Map()
let ruleUpdateSeq = 0
const pendingLabelAutoApply = new Map()
const latestLabelAutoApplySeq = new Map()
let labelAutoApplySeq = 0

function serializeById(map, id, run) {
  const chained = (map.get(id) ?? Promise.resolve()).catch(() => {}).then(run)
  map.set(id, chained)
  chained
    .finally(() => {
      if (map.get(id) === chained) map.delete(id)
    })
    .catch(() => {})
  return chained
}

function allMailLists(store) {
  return [
    store.traditionalEmails,
    store.starredEmails,
    store.labelEmails,
    store.sentEmails,
    store.spamEmails,
    store.screeningEmails,
    store.blockedEmails,
    store.snoozedEmails,
    store.doneEmails,
  ]
}

export const mailSettingsActions = {
  async loadReadReceipts(emails) {
    if (!emails.length) return
    const generation = this.composeGeneration
    try {
      const ids = emails.map((email) => email.id).join(',')
      const data = await accountRequest(this, generation, `${RECEIPTS_API_URL}/read-receipts`, {
        params: { messageIds: ids },
      })
      if (data === STALE) return
      const { receipts } = data
      const byMessage = new Map(receipts.map((receipt) => [receipt.message_id, receipt]))
      for (const email of emails) {
        const receipt = byMessage.get(email.id)
        email.readAt = receipt?.first_opened_at ?? null
        email.readCount = receipt?.open_count ?? 0
      }
    } catch (error) {
      // Receipt status is advisory; never make Sent unusable when it fails.
      console.error('Failed to load read receipts:', error)
    }
  },
  // Answers a calendar invitation: the send Worker mails the organiser a
  // calendar reply and puts the event on, or takes it off, the calendar. The
  // answer is then written into every cached message that carries the same
  // invitation (the original and its updates). Resolves to { ok, error };
  // `error` is the Worker's own explanation when it gave one.
  async respondToInvitation(invitationId, response) {
    const generation = this.composeGeneration
    const failed = (error) => ({
      ok: false,
      error: error || 'The reply could not be sent. Try again.',
    })
    try {
      const result = await accountRequest(
        this,
        generation,
        `${SEND_API_URL}/send/invitation-reply`,
        {
          method: 'POST',
          body: {
            invitationId,
            response,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          },
        },
      )
      if (result === STALE) return failed('')
      const { invitation } = result
      for (const [messageId, body] of this.messageBodies) {
        if (body.calendarInvitation?.id !== invitationId) continue
        this.replaceMessageBody(messageId, {
          calendarInvitation: {
            ...body.calendarInvitation,
            response: invitation?.response ?? response,
            responded_at: invitation?.responded_at ?? null,
            event: invitation?.event ?? null,
          },
        })
      }
      return { ok: true, error: '' }
    } catch (error) {
      if (error.status) return failed(String(error.body?.error ?? ''))
      return failed('The reply could not be sent. Check your connection and try again.')
    }
  },
  // Saves an attachment under the name it was sent with. The bytes come
  // through the Worker rather than from a signed Blob URL: Blob pathnames are
  // anonymous (…/<hash>/1) and a browser ignores `download` on a cross-origin
  // link, so a direct link saved every file as "1" with no extension.
  async downloadAttachment(attachment) {
    if (!attachment?.id || !attachment.downloadable) return false
    const generation = this.composeGeneration
    try {
      const blob = await accountRequest(
        this,
        generation,
        `${MESSAGES_API_URL}/messages/attachment-content`,
        { params: { id: attachment.id }, responseType: 'blob' },
      )
      if (blob === STALE) return false

      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = attachment.filename || 'attachment'
      link.rel = 'noopener'
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to download attachment:', error)
      this.notify('Failed to download attachment.', 'error')
      return false
    }
  },

  async requestAiReply({ instruction, replyToMessageId, to, subject, existingText }) {
    const generation = this.composeGeneration
    const data = await accountRequest(this, generation, `${AI_API_URL}/compose`, {
      method: 'POST',
      signal: AbortSignal.timeout(25_000),
      body: {
        instruction,
        tone: 'Reply in kind, without a quote or signature.',
        replyToMessageId,
        to,
        subject,
        existingText,
      },
    })
    if (data === STALE) throw new Error('The signed-in account changed')
    const { draft } = data
    const text = draft.text.trim()
    if (!text || text.length > 10_000) throw new Error('AI returned an invalid reply')
    return convertEmojiToEmoticons(text)
  },

  async postImportance(email, body) {
    const generation = this.composeGeneration
    const data = await accountRequest(this, generation, `${MESSAGES_API_URL}/messages`, {
      method: 'POST',
      body: { id: email.id, ...body },
    })
    return data === STALE ? false : data
  },

  async setMessageCategory(email, category) {
    const generation = this.composeGeneration
    if (!email) return false
    const categoryId = category?.id ?? null
    if ((email.category?.id ?? null) === categoryId) return true
    try {
      const data = await accountRequest(this, generation, `${MESSAGES_API_URL}/messages`, {
        method: 'POST',
        body: { id: email.id, action: 'set_category', category_id: categoryId },
      })
      if (data === STALE) return false
      const { category: assignedCategory } = data
      for (const list of [
        this.traditionalEmails,
        this.starredEmails,
        this.labelEmails,
        this.sentEmails,
        this.spamEmails,
        this.snoozedEmails,
        this.doneEmails,
      ]) {
        const cached = list.find((item) => item.id === email.id)
        if (cached) cached.category = assignedCategory ?? null
      }
      email.category = assignedCategory ?? null
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to update message category:', error)
      this.notify('Failed to update category.', 'error')
      return false
    }
  },

  async updateCategory(category, { name, description }) {
    const generation = this.composeGeneration
    const nextName = name.trim()
    const nextDescription = description.trim()
    if (!nextName) return false
    if (nextName === category.name && nextDescription === (category.description || '')) return true
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/categories`, {
        method: 'PATCH',
        body: { id: category.id, name: nextName, description: nextDescription },
      }).catch((error) => {
        if (error.status !== 409) throw error
        this.notify('A category with that name already exists.', 'error')
        return STALE
      })
      if (data === STALE) return false
      const { category: updatedCategory } = data
      Object.assign(category, updatedCategory)
      this.categories.sort((a, b) => a.name.localeCompare(b.name))
      for (const list of [
        this.traditionalEmails,
        this.starredEmails,
        this.labelEmails,
        this.sentEmails,
        this.spamEmails,
        this.snoozedEmails,
        this.doneEmails,
      ]) {
        for (const email of list) {
          if (email.category?.id === category.id) Object.assign(email.category, updatedCategory)
        }
      }
      this.notify('Category updated.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to update category:', error)
      this.notify('Failed to update category.', 'error')
      return false
    }
  },

  async setCategoryNotifications(category, enabled) {
    const generation = this.composeGeneration
    if (!category) return false
    if (this.categoryNotificationSavingIds.has(category.id)) return false
    this.categoryNotificationSavingIds.add(category.id)
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/categories`, {
        method: 'PATCH',
        body: { id: category.id, notifications_enabled: enabled },
      })
      if (data === STALE) return false
      const { category: updatedCategory } = data
      Object.assign(category, updatedCategory)
      this.notify(enabled ? 'Category notifications enabled.' : 'Category notifications disabled.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to update category notifications:', error)
      this.notify('Failed to update category notifications.', 'error')
      return false
    } finally {
      if (generation === this.composeGeneration)
        this.categoryNotificationSavingIds.delete(category.id)
    }
  },

  async saveComposePreferences({
    signatureHtml = this.signatureHtml,
    snippets = this.snippets,
  } = {}) {
    if (!this.composeOwnerSub || !this.composePreferencesLoaded)
      throw new Error('Composer preferences must be loaded before saving')
    if (this.composePreferencesSaving) throw new Error('Composer preferences are already saving')
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    const next = {
      revision: this.composePreferencesRevision,
      signatureHtml: sanitizeEmailHtml(signatureHtml),
      snippets: sanitizeStoredSnippets(snippets),
    }
    if (next.snippets.length !== snippets.length) {
      this.composePreferencesError =
        'A snippet is empty, duplicated, or exceeds the 50-snippet limit.'
      return false
    }
    this.composePreferencesSaving = true
    this.composePreferencesError = ''
    this.composePreferencesConflict = false
    try {
      const payload = await accountRequest(
        this,
        generation,
        `${EMAILS_API_URL}/emails/compose-preferences`,
        { method: 'PUT', body: next },
      ).catch((error) => {
        if (error.status !== 409 || owner !== this.composeOwnerSub) throw error
        this.applyComposePreferences(error.body?.current)
        this.composePreferencesConflict = true
        this.composePreferencesError =
          'These preferences changed in another session. Review the latest version before saving again.'
        return STALE
      })
      if (payload === STALE || owner !== this.composeOwnerSub) return false
      this.applyComposePreferences(payload)
      return true
    } catch (error) {
      if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return false
      this.composePreferencesError =
        'Could not save composer preferences. Your edit is still here; please try again.'
      console.error('Failed to save compose preferences:', error)
      return false
    } finally {
      if (owner === this.composeOwnerSub && generation === this.composeGeneration)
        this.composePreferencesSaving = false
    }
  },

  async loadRules() {
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels/rules`)
      if (data === STALE) return
      this.rules = data.rules
    } catch (error) {
      if (generation !== this.composeGeneration) return
      console.error('Failed to load rules:', error)
      this.notify('Failed to load tag rules.', 'error')
    }
  },

  async previewRule(draft, after, signal) {
    const url =
      draft.kind === 'ai' ? `${AI_API_URL}/rule-preview` : `${LABELS_API_URL}/labels/rules/preview`
    const data = await accountRequest(this, this.composeGeneration, url, {
      method: 'POST',
      body: { ...draft, after },
      signal,
    })
    return data === STALE ? null : data
  },

  async createRule(newRule) {
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels/rules`, {
        method: 'POST',
        body: { ...newRule, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      })
      if (data === STALE) return false
      const { rule } = data
      this.rules = [...this.rules, rule]
      this.notify('Rule created.')
      return rule
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to create rule:', error)
      this.notify('Failed to create rule.', 'error')
      return null
    }
  },

  async deleteRule(id) {
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels/rules`, {
        method: 'DELETE',
        body: { id },
        responseType: 'none',
      })
      if (data === STALE) return false
      this.rules = this.rules.filter((rule) => rule.id !== id)
      this.notify('Rule deleted.')
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to delete rule:', error)
      this.notify('Failed to delete rule.', 'error')
    }
  },

  async requestAiRuleDraft(instruction) {
    const generation = this.composeGeneration
    const data = await accountRequest(this, generation, `${AI_API_URL}/rule-draft`, {
      method: 'POST',
      body: { instruction: instruction.trim() },
    }).catch((error) => {
      if (!error.status) throw error
      throw new Error(error.userMessage || 'AI rule generation failed. Please try again.')
    })
    if (data === STALE) return false
    if (
      !data.draft ||
      !['conditions', 'ai'].includes(data.draft.kind) ||
      !Array.isArray(data.draft.conditions)
    ) {
      throw new Error('AI returned an invalid rule. Please try again.')
    }
    return data.draft
  },

  async requestAiSnippet(instruction) {
    const prompt = instruction.trim()
    if (!prompt || !this.composeOwnerSub) return null
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${AI_API_URL}/compose`, {
        method: 'POST',
        body: { mode: 'snippet', instruction: prompt },
      })
      return data !== STALE && owner === this.composeOwnerSub ? data.snippet : null
    } catch (error) {
      if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return null
      console.error('AI snippet generation failed:', error)
      this.notify('AI snippet generation failed. Please try again.', 'error')
      return null
    }
  },

  async loadInterests() {
    if (this.interestsLoaded) return
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${TASKS_API_URL}/tasks/interests`)
      if (data === STALE || this.interestsLoaded) return
      const { interests, personaliseGithub } = data
      this.interests = interests
      this.personaliseGithub = personaliseGithub === true
      this.interestsLoaded = true
    } catch (error) {
      if (generation !== this.composeGeneration) return
      console.error('Failed to load interests:', error)
    }
  },

  async saveInterests(interests, personaliseGithub = this.personaliseGithub) {
    const generation = this.composeGeneration
    const saved = await accountRequest(this, generation, `${TASKS_API_URL}/tasks/interests`, {
      method: 'PUT',
      body: { interests, personaliseGithub },
    })
    if (saved === STALE) return false
    this.interests = saved.interests
    this.personaliseGithub = saved.personaliseGithub === true
    this.interestsLoaded = true
    return this.interests
  },

  async loadEnrichmentSettings() {
    if (this.enrichmentSettingsLoaded) return
    const generation = this.composeGeneration
    const data = await accountRequest(
      this,
      generation,
      `${TASKS_API_URL}/tasks/enrichment-settings`,
    )
    if (data === STALE || this.enrichmentSettingsLoaded) return
    const saved = parseEnrichmentSettings(data)
    this.enrichmentSettings = saved
    this.enrichmentSettingsLoaded = true
  },

  async saveEnrichmentSettings(enrichmentSettings) {
    const generation = this.composeGeneration
    const data = await accountRequest(
      this,
      generation,
      `${TASKS_API_URL}/tasks/enrichment-settings`,
      { method: 'PUT', body: { enrichmentSettings } },
    )
    if (data === STALE) return false
    const saved = parseEnrichmentSettings(data)
    this.enrichmentSettings = saved
    this.enrichmentSettingsLoaded = true
    return this.enrichmentSettings
  },

  async loadSpamRetention() {
    if (this.spamRetentionLoaded) return
    const generation = this.composeGeneration
    try {
      const payload = await accountRequest(
        this,
        generation,
        `${EMAILS_API_URL}/emails/spam-retention`,
      )
      if (payload === STALE) return
      // A save that completed while this was in flight is newer than
      // whatever the server had when it answered.
      if (this.spamRetentionLoaded) return
      this.applySpamRetention(payload)
    } catch (error) {
      if (generation !== this.composeGeneration) return
      console.error('Failed to load spam retention:', error)
    }
  },

  async saveSpamRetention(days) {
    const generation = this.composeGeneration
    const saved = await accountRequest(
      this,
      generation,
      `${EMAILS_API_URL}/emails/spam-retention`,
      {
        method: 'PUT',
        body: { spamRetentionDays: days },
      },
    )
    if (saved === STALE) return false
    this.applySpamRetention(saved)
    return this.spamRetentionDays
  },

  async loadReminders() {
    const data = await accountRequest(
      this,
      this.composeGeneration,
      `${NOTIFICATIONS_API_URL}/reminders`,
      { cache: 'no-store' },
    )
    return data === STALE ? null : data
  },

  async saveReminders(body) {
    const data = await accountRequest(
      this,
      this.composeGeneration,
      `${NOTIFICATIONS_API_URL}/reminders`,
      { method: 'PUT', body },
    )
    return data === STALE ? null : data
  },

  async loadNtfySubscription() {
    const generation = this.composeGeneration
    const subscription = await accountRequest(this, generation, `${NOTIFICATIONS_API_URL}/ntfy`, {
      cache: 'no-store',
    })
    if (subscription === STALE) return null
    // Always an object: a paused subscription keeps its server and topic so
    // the phone stays subscribed, and a user who never set ntfy up still gets
    // the deployment's default server to prefill the form with.
    this.ntfySubscription = subscription
    return this.ntfySubscription
  },

  // { serverUrl, topic, accessToken? }: a token left out keeps the stored
  // one, null removes it. Saving also turns delivery on.
  async saveNtfySubscription(input) {
    const generation = this.composeGeneration
    const subscription = await accountRequest(this, generation, `${NOTIFICATIONS_API_URL}/ntfy`, {
      method: 'PUT',
      body: input,
    }).catch((error) => {
      // The Worker's `error` is a code the settings page words itself.
      if (error.status)
        Object.assign(error, { code: error.body?.error, detail: error.body?.message })
      throw error
    })
    if (subscription === STALE) return false
    this.ntfySubscription = subscription
    return this.ntfySubscription
  },

  async disableNtfySubscription() {
    const generation = this.composeGeneration
    const data = await accountRequest(this, generation, `${NOTIFICATIONS_API_URL}/ntfy`, {
      method: 'DELETE',
      responseType: 'none',
    })
    if (data === STALE) return false
    if (this.ntfySubscription) {
      this.ntfySubscription = { ...this.ntfySubscription, enabled: false }
    }
  },

  async sendNtfyTest() {
    const generation = this.composeGeneration
    const result = await accountRequest(this, generation, `${NOTIFICATIONS_API_URL}/ntfy/test`, {
      method: 'POST',
    }).catch((error) => {
      if (error.status) {
        Object.assign(error, {
          code: error.body?.error,
          retryAfterSeconds: error.body?.retryAfterSeconds,
        })
      }
      throw error
    })
    return result === STALE ? false : result
  },

  async loadContacts() {
    if (this.contactsLoaded) return
    const generation = this.composeGeneration
    // Expanding a thread or opening The Feed can mount several readers at once.
    const pending = contactRequests.get(this)
    if (pending && pending.generation === generation) return pending.promise
    const promise = loadContactDirectory(this, generation)
    contactRequests.set(this, { generation, promise })
    try {
      await promise
    } finally {
      if (contactRequests.get(this)?.promise === promise) contactRequests.delete(this)
    }
  },
  async createCategory({ name, color, description }) {
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/categories`, {
        method: 'POST',
        body: { name, color, description },
      }).catch((error) => {
        if (error.status !== 409) throw error
        this.notify('A category with that name already exists.', 'error')
        return STALE
      })
      if (data === STALE) return false
      const { category } = data
      this.categories = [...this.categories, category].sort((a, b) => a.name.localeCompare(b.name))
      this.notify('Category created.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to create category:', error)
      this.notify('Failed to create category.', 'error')
      return false
    }
  },
  async deleteCategory(id) {
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/categories`, {
        method: 'DELETE',
        body: { id },
        responseType: 'none',
      })
      if (data === STALE) return false
      this.categories = this.categories.filter((category) => category.id !== id)
      for (const list of allMailLists(this)) {
        for (const email of list) {
          if (email.category?.id === id) email.category = null
        }
      }
      this.notify('Category deleted.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to delete category:', error)
      this.notify('Failed to delete category.', 'error')
      return false
    }
  },
  async createLabel({ name, color, description }) {
    const generation = this.composeGeneration
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels`, {
        method: 'POST',
        body: { name, color, description },
      }).catch((error) => {
        if (error.status !== 409) throw error
        this.notify('A label with that name already exists.', 'error')
        return STALE
      })
      if (data === STALE) return false
      const { label } = data
      this.labels = [...this.labels, label].sort((a, b) => a.name.localeCompare(b.name))
      this.notify('Label created.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to create label:', error)
      this.notify('Failed to create label.', 'error')
      return false
    }
  },
  async deleteLabel(id) {
    const generation = this.composeGeneration
    const deleted = this.labels.find((label) => label.id === id)
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels`, {
        method: 'DELETE',
        body: { id },
        responseType: 'none',
      })
      if (data === STALE) return false
      this.labels = this.labels.filter((label) => label.id !== id)
      if (deleted?.name) {
        for (const list of allMailLists(this)) {
          for (const email of list) {
            if (email.labels?.some((item) => item.name === deleted.name)) {
              email.labels = email.labels.filter((item) => item.name !== deleted.name)
            }
          }
        }
      }
      this.notify('Label deleted.')
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to delete label:', error)
      this.notify('Failed to delete label.', 'error')
    }
  },
  async renameLabel(label, name) {
    const generation = this.composeGeneration
    const nextName = name.trim()
    if (!nextName || nextName === label.name) return nextName === label.name

    const previousName = label.name
    try {
      const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels`, {
        method: 'PATCH',
        body: { id: label.id, name: nextName },
      }).catch((error) => {
        if (error.status !== 409) throw error
        this.notify('A label with that name already exists.', 'error')
        return STALE
      })
      if (data === STALE) return false
      const { label: updatedLabel } = data
      Object.assign(label, updatedLabel)
      this.labels.sort((a, b) => a.name.localeCompare(b.name))
      if (this.labelFolderName === previousName) this.labelFolderName = updatedLabel.name
      for (const list of allMailLists(this)) {
        for (const email of list) {
          for (const messageLabel of email.labels || []) {
            if (messageLabel.name === previousName) messageLabel.name = updatedLabel.name
          }
        }
      }

      this.notify('Label renamed.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to rename label:', error)
      this.notify('Failed to rename label.', 'error')
      return false
    }
  },
  async updateRule(rule, changes) {
    const generation = this.composeGeneration
    const seq = ++ruleUpdateSeq
    latestRuleSeq.set(rule.id, seq)
    const previous = { ...rule }
    Object.assign(rule, changes)
    return serializeById(pendingRuleUpdates, rule.id, async () => {
      if (generation !== this.composeGeneration) return false
      try {
        const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels/rules`, {
          method: 'PATCH',
          body: {
            id: rule.id,
            ...changes,
            // Snooze and tasks follow the rule's time zone, so it travels
            // with the actions; a plain enable/disable toggle stays small.
            ...(changes.actions && {
              time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            }),
          },
        })
        if (data === STALE) return false
        const { rule: updatedRule } = data
        if (latestRuleSeq.get(rule.id) === seq) Object.assign(rule, updatedRule)
        return true
      } catch (error) {
        if (generation !== this.composeGeneration) return false
        if (latestRuleSeq.get(rule.id) === seq) Object.assign(rule, previous)
        console.error('Failed to update rule:', error)
        this.notify('Failed to update rule.', 'error')
        return false
      }
    })
  },
  async setLabelAutoApply(label, autoApply) {
    const generation = this.composeGeneration
    const seq = ++labelAutoApplySeq
    latestLabelAutoApplySeq.set(label.id, seq)
    const previous = label.auto_apply
    label.auto_apply = autoApply
    return serializeById(pendingLabelAutoApply, label.id, async () => {
      if (generation !== this.composeGeneration) return false
      try {
        const data = await accountRequest(this, generation, `${LABELS_API_URL}/labels`, {
          method: 'PATCH',
          body: { id: label.id, auto_apply: autoApply },
          responseType: 'none',
        })
        if (data === STALE) return false
      } catch (error) {
        if (generation !== this.composeGeneration) return false
        if (latestLabelAutoApplySeq.get(label.id) === seq) label.auto_apply = previous
        console.error('Failed to update label auto-tagging:', error)
        this.notify('Failed to update auto-tagging.', 'error')
      }
    })
  },
}
