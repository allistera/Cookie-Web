import { messageRecipientsValid } from '../lib/recipients'
import { unresolvedSnippetFields, unresolvedSnippetWarning } from '../lib/snippetVariables'
import { normalizeOutgoingDraft } from './compose'
import { SEND_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { htmlToText, plainTextToHtml } from '../lib/composeHtml'
import { notifyAppUpdated } from '../lib/sendingChunks'
import { APP_UPDATED } from '../lib/staleChunkReload'

let scheduledSendsLoadSeq = 0

export function invalidateScheduledSends() {
  scheduledSendsLoadSeq++
}

export const scheduledEmails = {
  // Composer analog of scheduleEmail (inbound snooze): queues the current
  // draft to go out later instead of now. Validation mirrors sendEmail; the
  // actual delivery happens server-side once scheduled_for is due: the
  // scheduled-send-flusher Worker in Cookie-Worker calls the send Worker
  // on an interval.
  async sendEmailLater(sendAt, label) {
    if (this.isSendingEmail || this.pendingSend) return false
    if (this.composerSnippetPreviewOpen || this.composerAvailabilityPreviewOpen) return false
    if (
      !messageRecipientsValid(this.composerTo, this.composerCc, this.composerBcc) ||
      !this.composerTextArea.trim()
    )
      return false
    const originalSendAt = this.composerSendIdentity?.outgoing?.sendAt
    if (originalSendAt) {
      sendAt = originalSendAt
      label = new Date(originalSendAt).toLocaleString()
    }
    const unresolved = unresolvedSnippetFields(this.composerHtml, this.composerTextArea)
    if (unresolved.length) {
      this.notify(unresolvedSnippetWarning(unresolved), 'error')
      return false
    }
    const draft = normalizeOutgoingDraft({
      to: this.composerTo,
      cc: this.composerCc,
      bcc: this.composerBcc,
      subject: this.composerSubject,
      text: this.composerTextArea,
      html: this.composerHtml,
      replyToMessageId: this.composerReplyToMessageId,
      followUpAt: this.composerFollowUpAt,
      attachments: this.composerAttachments.map((attachment) => ({ ...attachment })),
      recoveryId: this.composerRecoveryId,
      sendIdentity: this.composerSendIdentity,
      owner: this.composeOwnerSub,
    })
    const generation = this.composeGeneration
    const recovery = this.persistComposerRecovery(draft)
    let draftId = this.consumeComposerDraft()
    this.closeComposer({ save: false })
    this.isSendingEmail = true
    try {
      await recovery
      if (generation !== this.composeGeneration || draft.owner !== this.composeOwnerSub)
        return false
      // A first save still in flight owns the only row for this message.
      const handoff = draftId ? null : this.settleComposerHandoff()
      if (handoff) draftId = await handoff
      if (generation !== this.composeGeneration || draft.owner !== this.composeOwnerSub)
        return false
      draft.sendAt = sendAt
      const { scheduledSend } = await this.sendMail(draft)
      if (generation !== this.composeGeneration) return false
      const status = scheduledSend.status
      if (this.isScheduledSendsLoaded) {
        this.scheduledSends = this.scheduledSends.filter((item) => item.id !== scheduledSend.id)
        if (status !== 'sent') this.scheduledSends.unshift(scheduledSend)
      } else if (status !== 'sent') this.scheduledCountHint += 1
      const outcome = {
        sent: 'Email was already sent.',
        sending: 'The original scheduled email is being sent.',
        failed: 'The original scheduled send failed. Review it in Scheduled.',
        uncertain:
          'Delivery needs confirmation. Check with the recipient before sending another copy.',
      }
      this.notify(
        outcome[status] ?? `Email scheduled for ${label}.`,
        status === 'failed' || status === 'uncertain' ? 'error' : 'info',
      )
      // The scheduled_sends row is now the durable copy of this message.
      await this.discardDraft(draftId)
      await this.discardComposerRecovery(draft.recoveryId, draft.owner, draft.recoveryRevision)
      return true
    } catch (error) {
      if (
        error.code === 'ACCOUNT_CHANGED' ||
        generation !== this.composeGeneration ||
        (draft.owner && draft.owner !== this.composeOwnerSub)
      )
        return false
      console.error('Failed to schedule email:', error)
      if (error.code === APP_UPDATED) {
        notifyAppUpdated(
          this,
          'Cookie was updated. Reload to finish scheduling — your email is saved in Drafts.',
          () => this.flushComposerDraft(),
        )
      } else {
        this.notify(
          error.code === 'DELIVERY_CONFLICT'
            ? 'Confirm the original schedule before sending an edited copy.'
            : 'Scheduling was not confirmed. Retry the original schedule from this draft.',
          'error',
        )
      }
      this.restoreComposerMessage(draft, draftId)
      return false
    } finally {
      if (generation === this.composeGeneration) this.isSendingEmail = false
    }
  },

  // Loads the user's pending "Send Later" queue for the Scheduled view.
  // Best-effort and cached, like loadContacts/loadTasks.
  async loadScheduledSends() {
    if (this.isScheduledSendsLoaded) return
    const generation = this.composeGeneration
    const seq = ++scheduledSendsLoadSeq
    this.isScheduledSendsLoading = true
    this.scheduledSendsError = null
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration || seq !== scheduledSendsLoadSeq) return
      const { scheduledSends } = await jsonRequest(`${SEND_API_URL}/send/scheduled`, {
        ...UNTRACKED,
        headers,
      })
      if (generation !== this.composeGeneration || seq !== scheduledSendsLoadSeq) return
      this.scheduledSends = scheduledSends
      this.isScheduledSendsLoaded = true
    } catch (error) {
      if (generation !== this.composeGeneration || seq !== scheduledSendsLoadSeq) return
      console.error('Failed to load scheduled sends:', error)
      this.scheduledSendsError = 'Could not load your scheduled mail.'
    } finally {
      if (generation === this.composeGeneration && seq === scheduledSendsLoadSeq)
        this.isScheduledSendsLoading = false
    }
  },

  // Cancels a still-pending scheduled send and reopens its content in the
  // composer for further editing — the "Send Later" equivalent of
  // undoPendingSend. Throws if it can no longer be canceled (e.g. it
  // already went out) so the caller can tell the user rather than silently
  // losing the row.
  async cancelScheduledSend(scheduledSend) {
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    const isCurrent = () => owner === this.composeOwnerSub && generation === this.composeGeneration
    const { stripReplyQuote } = await import('../lib/forwardEmail')
    if (!isCurrent()) return false
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCurrent()) return false
    const data = await jsonRequest(`${SEND_API_URL}/send/scheduled`, {
      ...UNTRACKED,
      method: 'DELETE',
      headers,
      body: { id: scheduledSend.id },
    }).catch((error) => {
      if (isCurrent()) throw error
    })
    if (!isCurrent()) return false
    const { scheduledSend: canceled } = data
    this.scheduledSends = this.scheduledSends.filter((item) => item.id !== scheduledSend.id)
    // A scheduled reply went in with the original quoted below it; sending
    // it again quotes afresh, so the composer gets the reply alone.
    const html = stripReplyQuote(canceled.html)
    // It has no draft row (scheduling discarded it), so autosave starts a
    // new one rather than writing over whatever draft is open now.
    this.restoreComposerMessage({
      owner,
      to: canceled.toAddresses,
      cc: canceled.ccAddresses,
      bcc: canceled.bccAddresses,
      subject: canceled.subject,
      text: html === (canceled.html ?? '') ? canceled.text : htmlToText(html),
      html: html || plainTextToHtml(canceled.text),
      replyToMessageId: canceled.replyToMessageId,
      followUpAt: canceled.followUpAt,
      attachments: canceled.attachments,
    })
  },
}
