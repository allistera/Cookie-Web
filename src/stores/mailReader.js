import { MESSAGES_API_URL, AI_API_URL } from '../lib/apiWorkers'
import { mapEmailRow } from './mailboxModel'
import { markRaw } from 'vue'
import { startTiming } from '../lib/performance'
import { invokeMailSettings } from '../lib/lazyMailSettings'
import { isWithheld } from './messageUpdates'

// Bounds on the in-memory caches below, so a long-lived tab reading many
// emails or asking many questions doesn't grow these without limit.
const MAX_CACHED_MESSAGE_BODIES = 100
const MAX_CACHED_SUMMARIES = 100

function cacheSet(map, key, value, maxSize) {
  map.delete(key)
  map.set(key, value)
  if (map.size > maxSize) {
    map.delete(map.keys().next().value)
  }
}

// In-flight body fetches by message id. Lives outside the store because
// promises don't belong in reactive state; entries remove themselves on
// settle, so the map only ever holds requests that are actually in flight.
const pendingBodyFetches = new Map()
const pendingInviteFetches = new Map()

export const mailReader = {
  async setThreadMuted(id, muted) {
    const body = this.messageBodies.get(id)
    if (!body?.threadId || this.mutingThreadIds.has(body.threadId)) return
    const generation = this.composeGeneration
    const threadId = body.threadId
    this.mutingThreadIds.add(threadId)
    try {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== this.composeGeneration) return
      const response = await fetch(`${MESSAGES_API_URL}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id, action: muted ? 'mute_thread' : 'unmute_thread' }),
      })
      if (generation !== this.composeGeneration) return
      if (!response.ok) throw new Error(`Thread mute responded ${response.status}`)
      const { thread } = await response.json()
      if (generation !== this.composeGeneration) return
      if (thread?.id !== threadId || ![true, false].includes(thread.is_muted)) {
        throw new Error('Invalid thread mute response')
      }
      for (const [cachedId, cached] of this.messageBodies.entries()) {
        if (cached.threadId === threadId)
          this.replaceMessageBody(cachedId, { threadMuted: thread.is_muted })
      }
      this.notify(thread.is_muted ? 'Thread muted. Replies will be silent.' : 'Thread unmuted.')
    } catch (error) {
      if (generation !== this.composeGeneration) return
      console.error('Failed to update thread mute:', error)
      this.notify('Could not change thread notifications. Please try again.', 'error')
    } finally {
      if (generation === this.composeGeneration) this.mutingThreadIds.delete(threadId)
    }
  },

  openReader(email, { linked = false } = {}) {
    // A linked conversation can be sent, archived or beyond the loaded page.
    // Keep it available to the reader without seeding the inbox list.
    this.linkedEmail = linked ? email : null
    this.setUnread(email, false)
    this.openEmailId = email.id
    this.fetchMessageBody(email.id).then(() => this.ensureThreadSummary(email))
  },

  // Opens an email row surfaced by the combined /search results page (see
  // views/SearchResultsView.vue). There is no per-email route — the reader
  // is keyed off traditionalEmails + openEmailId — so this mirrors clicking
  // a row in the loaded inbox: splice the row into traditionalEmails if it
  // isn't already there (TraditionalInboxView's filteredEmails-presence
  // watch would otherwise close the reader the moment the list next
  // recomputes), then open it exactly like any other row. A search result
  // that is starred, sent, or otherwise excluded from the default inbox
  // view will still open once but can be closed by an unrelated list
  // refresh — a known gap in the absence of a real per-email route.
  openEmailFromSearch(row) {
    const existing = this.traditionalEmails.find((e) => e.id === row.id)
    if (existing) {
      this.openReader(existing)
      return
    }
    const email = mapEmailRow(row)
    this.traditionalEmails.unshift(email)
    this.openReader(email)
  },

  // Fetches a message's full body on demand and caches it by id. Returns the
  // cached { html, text } (html is the raw, still-untrusted body_html — the
  // reader sanitizes it before rendering). Successful fetches are cached so
  // reopening doesn't refetch; failures are not cached so a later open can
  // retry. Never throws — the reader falls back to the list's body_text.
  // Swaps a cached body for a copy with `patch` applied. Cached bodies are
  // raw (see fetchMessageBodyUncached), so mutating one in place would not
  // notify the getters; replacing the Map entry does.
  replaceMessageBody(id, patch) {
    const cached = this.messageBodies.get(id)
    if (!cached) return null
    const next = markRaw({ ...cached, ...patch })
    this.messageBodies.set(id, next)
    return next
  },

  async fetchMessageBody(id) {
    if (!id) return null
    if (this.messageBodies.has(id)) {
      const cached = this.messageBodies.get(id)
      // An invitation can be revised, cancelled or answered elsewhere
      // between reads, so its state is asked for again on each open.
      if (cached.calendarInvitePending || cached.calendarInvitation) {
        void this.fetchCalendarInvite(id)
      }
      // A reply, a note or a settings change moves or lifts the delete date.
      if (cached.expiryType) void this.refetchMessageBody(id)
      return cached
    }
    return this.refetchMessageBody(id)
  },

  // Fetches a message body over whatever is cached for it. The cached entry
  // stays in place until the new body replaces it, so a background refresh
  // (a realtime ping, a stale thread summary) never drops the reader back
  // to its spinner and repaints the same body. Both openReader and the
  // view's openEmailId watcher request the body in the same tick, and the
  // cache only fills on resolve — share the in-flight request instead of
  // fetching the heaviest payload twice.
  async refetchMessageBody(id) {
    if (!id) return null
    const pending = pendingBodyFetches.get(id)
    if (pending) return pending
    const request = this.fetchMessageBodyUncached(id).finally(() => {
      if (pendingBodyFetches.get(id) === request) pendingBodyFetches.delete(id)
    })
    pendingBodyFetches.set(id, request)
    return request
  },

  async fetchMessageBodyUncached(id) {
    const generation = this.composeGeneration
    const queueGeneration = this.senderQueueGeneration
    // Only flag loading when there is nothing to show yet — cache hits
    // return early in fetchMessageBody so reopening a message never spins,
    // and a refetch over a cached body keeps painting that body meanwhile.
    if (!this.messageBodies.has(id)) this.bodyLoadingId = id
    const completeTiming = startTiming('message-body')
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
        return null
      const response = await fetch(
        `${MESSAGES_API_URL}/messages?id=${encodeURIComponent(id)}&calendar=deferred`,
        {
          headers,
        },
      )
      if (!response.ok) {
        throw new Error(`GET /api/messages responded ${response.status}`)
      }
      const payload = await response.json()
      if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
        return null
      const email = this.emailById(id)
      if (email && payload.screening_status) email.screeningStatus = payload.screening_status
      const {
        body_html,
        body_text,
        unsubscribe,
        thread_summary,
        thread_latest_message_id,
        thread,
        attachments,
        calendar_invite,
      } = payload
      const body = {
        html: body_html ?? null,
        text: body_text ?? null,
        unsubscribe: unsubscribe ?? null,
        thread: Array.isArray(thread) ? thread : [],
        attachments: Array.isArray(attachments) ? attachments : [],
      }
      if (payload.thread_id) {
        body.threadId = payload.thread_id
        body.threadLatestMessageId = thread_latest_message_id ?? null
        if ([true, false].includes(payload.thread_muted)) {
          body.threadMuted = payload.thread_muted
        }
        // How far the owner had read it; see useThreadChanges.
        if (payload.thread_read_through) body.threadReadThrough = payload.thread_read_through
      }
      if (payload.expiry_type) {
        body.expiryType = payload.expiry_type
        body.expiresAt = payload.expires_at ?? null
      }
      // Keep backwards compatibility with older API responses that omit the
      // field while preserving an explicit null from the new API.
      if (Object.prototype.hasOwnProperty.call(payload, 'calendar_invite')) {
        body.calendarInvite = calendar_invite ?? null
      }
      if (payload.calendar_invite_pending === true) body.calendarInvitePending = true
      // Bodies carry full HTML, whole threads and attachment lists; they only
      // ever need reference-level reactivity (getters read the entry, never
      // a field on it), so keep them raw instead of deep-proxying every
      // message of a long thread right as the reader paints. Later updates
      // replace the entry (replaceMessageBody) rather than mutate it.
      cacheSet(this.messageBodies, id, markRaw(body), MAX_CACHED_MESSAGE_BODIES)
      if (body.calendarInvitePending) void this.fetchCalendarInvite(id)
      const summaryText = String(thread_summary ?? '')
        .replace(/\s+/g, ' ')
        .trim()
      if (body.threadId) {
        if (summaryText) {
          cacheSet(this.threadSummaries, body.threadId, summaryText, MAX_CACHED_SUMMARIES)
        } else {
          this.threadSummaries.delete(body.threadId)
        }
      }
      return body
    } catch (error) {
      if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
        return null
      console.error('Failed to load message body:', error)
      return null
    } finally {
      completeTiming()
      // Always clear, whether the fetch succeeded or failed, but only if this
      // call is still the one in flight (a newer open may have superseded it).
      if (
        generation === this.composeGeneration &&
        queueGeneration === this.senderQueueGeneration &&
        this.bodyLoadingId === id
      )
        this.bodyLoadingId = null
    }
  },

  // Exempts a message from Email Expiry for good.
  async keepMessage(id) {
    const generation = this.composeGeneration
    try {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== this.composeGeneration) return false
      const response = await fetch(`${MESSAGES_API_URL}/messages`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ id, is_kept: true }),
      })
      if (!response.ok) throw new Error(`PATCH /messages responded ${response.status}`)
      // A read that began before this would bring the old date back.
      await pendingBodyFetches.get(id)
      if (generation !== this.composeGeneration) return false
      this.replaceMessageBody(id, { expiresAt: null })
      this.notify('This email will be kept.')
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to keep message:', error)
      this.notify('Could not keep this email. Please try again.', 'error')
      return false
    }
  },

  async fetchCalendarInvite(id) {
    if (pendingInviteFetches.has(id)) return pendingInviteFetches.get(id)
    const generation = this.composeGeneration
    const request = (async () => {
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration) return
        const response = await fetch(
          `${MESSAGES_API_URL}/messages/calendar-invite?id=${encodeURIComponent(id)}`,
          { headers },
        )
        if (!response.ok) return
        const { calendar_invite, calendar_invitation } = await response.json()
        if (generation !== this.composeGeneration) return
        // Bodies are replaced, not mutated, so identity with `cached` can
        // change underneath a slow invite fetch (a thread mute, say). The
        // invite still belongs to this entry as long as it is still waiting
        // for one, or is having its invitation refreshed.
        const entry = this.messageBodies.get(id)
        if (!entry?.calendarInvitePending && !entry?.calendarInvitation) return
        this.replaceMessageBody(id, {
          calendarInvite: calendar_invite ?? null,
          calendarInvitation: calendar_invitation ?? null,
          calendarInvitePending: false,
        })
      } catch {
        // Keep the body readable and retry enrichment on the next open.
      } finally {
        if (pendingInviteFetches.get(id) === request) pendingInviteFetches.delete(id)
      }
    })()
    pendingInviteFetches.set(id, request)
    return request
  },

  downloadAttachment(...args) {
    return invokeMailSettings(this, 'downloadAttachment', args)
  },

  respondToInvitation(...args) {
    return invokeMailSettings(this, 'respondToInvitation', args)
  },

  async ensureThreadSummary(email) {
    if (!email?.id || isWithheld(email)) return null
    const body = this.messageBodies.get(email.id)
    if (!body?.threadId || !body.threadLatestMessageId) return null
    if (!Array.isArray(body.thread) || body.thread.length < 2) return null
    if (this.threadSummaries.has(body.threadId)) return this.threadSummaries.get(body.threadId)
    return this.summarizeEmail(email)
  },

  async summarizeEmail(email) {
    if (!email || this.summaryLoadingIds.has(email.id) || isWithheld(email)) return null
    const generation = this.composeGeneration
    const queueGeneration = this.senderQueueGeneration
    const id = email.id
    const body = this.messageBodies.get(id)
    if (!body?.threadId || !body.threadLatestMessageId) return null
    if (this.summaryRejectedVersions.get(body.threadId) === body.threadLatestMessageId) return null
    this.summaryLoadingIds.add(id)
    try {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        const requestedBody = this.messageBodies.get(id)
        const response = await fetch(`${AI_API_URL}/summarize`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id }),
        })
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        if (response.status === 413) {
          const currentBody = this.messageBodies.get(id)
          if (
            requestedBody?.threadId &&
            requestedBody.threadLatestMessageId &&
            currentBody?.threadId === requestedBody.threadId &&
            currentBody.threadLatestMessageId === requestedBody.threadLatestMessageId
          ) {
            cacheSet(
              this.summaryRejectedVersions,
              requestedBody.threadId,
              requestedBody.threadLatestMessageId,
              MAX_CACHED_SUMMARIES,
            )
            this.notify('This email thread is too large to summarize.', 'error')
          }
          return null
        }
        if (response.status === 409 && attempt === 0) {
          await this.refetchMessageBody(id)
          if (this.openEmailId !== id) return null
          continue
        }
        if (!response.ok) {
          throw new Error(`POST /summarize responded ${response.status}`)
        }
        const { summary, threadId, latestMessageId } = await response.json()
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        const normalized = String(summary ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        if (!normalized) {
          throw new Error('POST /summarize returned an invalid summary')
        }
        const currentBody = this.messageBodies.get(id)
        if (
          currentBody?.threadId !== threadId ||
          currentBody.threadLatestMessageId !== latestMessageId
        ) {
          if (attempt === 0) {
            await this.refetchMessageBody(id)
            if (this.openEmailId !== id) return null
            continue
          }
          return null
        }
        cacheSet(this.threadSummaries, threadId, normalized, MAX_CACHED_SUMMARIES)
        email.hasAiSummary = true
        return normalized
      }
      return null
    } catch (error) {
      if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
        return null
      console.error('AI summarization failed:', error)
      this.notify('AI summarization failed. Please try again.', 'error')
      return null
    } finally {
      if (generation === this.composeGeneration && queueGeneration === this.senderQueueGeneration) {
        this.summaryLoadingIds.delete(id)
      }
    }
  },

  async refreshOpenThread() {
    const id = this.openEmailId
    if (!id) return null
    await this.refetchMessageBody(id)
    if (this.openEmailId !== id) return null
    return this.ensureThreadSummary(this.openEmail)
  },

  closeReader() {
    this.openEmailId = null
    this.linkedEmail = null
  },

  // Automated unsubscribe for newsletters (List-Unsubscribe header). The
  // server performs a one-click POST when the sender supports RFC 8058,
  // sends a mailto unsubscribe via Resend, or — for link-only senders —
  // drives the sender's unsubscribe page with AI (allow_ai). That last
  // tier can take up to three minutes, so the reader shows a spinner off
  // unsubscribingId for the duration. A confirmed unsubscribe marks the
  // email done; a failed AI attempt flags the cached body so the reader
  // shows a disabled "AI Unsubscribe Failed" state instead.
  async unsubscribeEmail(email) {
    if (!email || this.unsubscribingId) return
    const generation = this.composeGeneration
    this.unsubscribingId = email.id
    try {
      const [{ isSafeUnsubscribeUrl }, { parseMailto }] = await Promise.all([
        import('../lib/isSafeUnsubscribeUrl'),
        import('../lib/unsubscribeContent'),
      ])
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== this.composeGeneration) return
      const response = await fetch(`${MESSAGES_API_URL}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: email.id, action: 'unsubscribe', allow_ai: true }),
        // Slightly longer than the server's own three-minute AI budget so
        // the server verdict, not this abort, decides the outcome.
        signal: AbortSignal.timeout(190_000),
      })
      if (!response.ok) {
        throw new Error(`POST /api/messages responded ${response.status}`)
      }
      const result = await response.json()
      if (generation !== this.composeGeneration) return
      if (result.status === 'unsubscribed') {
        const cached = this.messageBodies.get(email.id)
        if (cached) {
          cacheSet(
            this.messageBodies,
            email.id,
            markRaw({ ...cached, unsubscribed: true }),
            MAX_CACHED_MESSAGE_BODIES,
          )
        }
        this.notify(`Unsubscribed from ${email.sender}.`)
        this.archiveEmail(email)
      } else if (result.status === 'ai_failed') {
        const cached = this.messageBodies.get(email.id)
        if (cached) {
          cacheSet(
            this.messageBodies,
            email.id,
            markRaw({ ...cached, unsubscribeFailed: true }),
            MAX_CACHED_MESSAGE_BODIES,
          )
        }
        this.notify(`AI could not unsubscribe from ${email.sender}.`, 'error')
      } else if (result.status === 'manual' && isSafeUnsubscribeUrl(result.url)) {
        window.open(result.url, '_blank', 'noopener')
        this.notify('Finish unsubscribing on the page that just opened.')
      } else {
        // Same strict mailto policy as the reader bridge: single address,
        // subject-only param, no control characters — the value comes from
        // sender-controlled List-Unsubscribe headers.
        const mailto = result.status === 'manual' ? parseMailto(result.mailto) : null
        if (mailto) {
          window.location.href = mailto.href
        } else {
          this.notify('This sender offers no automated unsubscribe.', 'error')
        }
      }
    } catch (error) {
      if (generation !== this.composeGeneration) return
      console.error('Unsubscribe failed:', error)
      this.notify('Failed to unsubscribe. Please try again.', 'error')
    } finally {
      if (this.unsubscribingId === email.id) this.unsubscribingId = null
    }
  },
}
export { pendingBodyFetches, pendingInviteFetches }
