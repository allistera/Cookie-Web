import { htmlToText, plainTextToHtml } from '../features/mail/composeHtml'
import { convertEmojiToEmoticons, convertEmojiInHtml } from '../features/mail/emoticons'
import { sanitizeEmailHtml } from '../features/mail/sanitizeEmailHtml'
import { SEND_API_URL, EMAILS_API_URL, AI_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { matchingEmailCopies } from './mailboxModel'
import { parseComposePreferences } from '../features/mail/composePreferences'
import { createSharedLoad } from '../lib/sharedLoad'
import { invokeMailSettings } from '../features/mail/lazyMailSettings'
import { cancelComposerAutosave } from './drafts'
import { MAX_ATTACHMENTS } from '../features/mail/attachmentLimits'
import { messageRecipientsValid } from '../features/mail/recipients'
import {
  unresolvedSnippetFields,
  unresolvedSnippetWarning,
} from '../features/mail/snippetVariables'
import { loadAttachmentUpload, loadMailSending } from '../features/mail/sendingChunks'
import { APP_UPDATED, holdStaleReload } from '../lib/staleChunkReload'

// Undo-send: the message waits this many (cancellable) seconds before it is
// actually sent. sendCountdownTimer is the interval driving that countdown; it
// lives at module scope so it stays out of reactive state.
const UNDO_SEND_SECONDS = 5
let sendCountdownTimer = null
// A send counting down to Undo is as much in flight as one being sent: a
// stale view opened in those seconds must not reload the page under it, so
// the stale-chunk reload waits (holdStaleReload) until it has gone or been
// undone.
let releaseCountdownHold = null

function holdReloadForCountdown() {
  releaseCountdownHold?.()
  holdStaleReload(new Promise((resolve) => (releaseCountdownHold = resolve)))
}

function endCountdownHold() {
  releaseCountdownHold?.()
  releaseCountdownHold = null
}

// AI compose should draft the message body only. The personal signature is
// boilerplate the user pre-configured (and we prefill it into fresh drafts), so
// feeding it back as "existing text" makes the model reply to its own footer.
// Strip the trailing signature (and the blank lines above it) before sending.
function bodyWithoutSignature(bodyText, signatureHtml) {
  if (!signatureHtml) return bodyText
  const signatureText = htmlToText(signatureHtml).trim()
  if (!signatureText) return bodyText
  const at = bodyText.lastIndexOf(signatureText)
  if (at === -1) return bodyText
  return bodyText.slice(0, at).trimEnd()
}

export function followUpSubject(subject) {
  const value = String(subject ?? '').trim()
  if (!value) return ''
  return /^re:/i.test(value) ? value : `Re: ${value}`
}

function normalizeOutgoingDraft(draft) {
  return {
    ...draft,
    subject: convertEmojiToEmoticons(draft.subject),
    text: convertEmojiToEmoticons(draft.text),
    html: convertEmojiInHtml(sanitizeEmailHtml(draft.html)),
  }
}

// How many composer attachments upload at once.
const ATTACHMENT_UPLOAD_CONCURRENCY = 3
// The newest AI compose request; only it may clear isAiDraftLoading.
let aiDraftRequestSeq = 0
const sharedPreferencesLoad = createSharedLoad()

export function resetComposeRequests(store) {
  sharedPreferencesLoad.reset(store)
  aiDraftRequestSeq++
  clearInterval(sendCountdownTimer)
  endCountdownHold()
}

export const compose = {
  // replyToMessageId (optional) threads the stored sent copy with the
  // message being replied to.
  // The send code is normally here already (warmed as the message opened);
  // if it cannot be fetched now this rejects with APP_UPDATED and nothing is
  // sent. A stale-chunk reload elsewhere waits for a send in flight.
  async sendMail(message) {
    const { sendMail } = await loadMailSending()
    return holdStaleReload(sendMail.call(this, message))
  },

  async setMessageFollowUp(email, followUpAt) {
    const generation = this.composeGeneration
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    if (generation !== this.composeGeneration) return null
    const data = await jsonRequest(`${SEND_API_URL}/send/follow-up`, {
      ...UNTRACKED,
      method: 'PATCH',
      headers,
      body: { messageId: email.id, followUpAt },
    }).catch((error) => {
      if (generation === this.composeGeneration) throw error
    })
    if (generation !== this.composeGeneration) return null
    const { message } = data
    for (const item of matchingEmailCopies(this, email)) {
      item.followUpAt = message.followUpAt
    }
    if (message.followUpAt === null && email.isSent) {
      const inboxIndex = this.traditionalEmails.findIndex((item) => item.id === email.id)
      if (inboxIndex > -1) this.traditionalEmails.splice(inboxIndex, 1)
    }
    return message
  },

  openComposer() {
    if (!this.isComposerActive) this.composerSessionId += 1
    this.isComposerActive = true
    this.claimComposerTab()
    if (!this.composePreferencesLoaded) this.loadComposePreferences()
    // Populate the "to" auto-suggest; cached after the first load.
    this.loadContacts()
    // Pre-fill a fresh compose with the saved signature (blank lines above so
    // the message goes on top). Never clobbers an in-progress draft.
    if (!this.composerHtml && this.signatureHtml) {
      this.composerHtml = `<p><br></p><p><br></p>${this.signatureHtml}`
      this.composerTextArea = htmlToText(this.composerHtml)
    }
  },

  async loadComposePreferences({ force = false } = {}) {
    if (!this.composeOwnerSub) return
    if (this.composePreferencesLoaded && !force) return
    return sharedPreferencesLoad(this, () => this.loadComposePreferencesUncached(force), { force })
  },

  async loadComposePreferencesUncached(force) {
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    this.composePreferencesLoading = true
    this.composePreferencesError = ''
    try {
      const headers = await this.authHeaders()
      if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
      const saved = parseComposePreferences(
        await jsonRequest(`${EMAILS_API_URL}/emails/compose-preferences`, {
          ...UNTRACKED,
          headers,
          cache: 'no-store',
        }),
      )
      if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
      // A save that finished during this load is newer than its response.
      if (this.composePreferencesLoaded && !force) return
      if (saved.revision < this.composePreferencesRevision) return
      this.applyComposePreferences(saved)
      if (
        this.isComposerActive &&
        !this.composerHtml &&
        !this.composerTextArea &&
        saved.signatureHtml
      ) {
        this.composerHtml = `<p><br></p><p><br></p>${saved.signatureHtml}`
        this.composerTextArea = htmlToText(this.composerHtml)
      }
    } catch (error) {
      if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
      this.composePreferencesError = 'Could not load synced composer preferences. Try again.'
      console.error('Failed to load compose preferences:', error)
    } finally {
      if (owner === this.composeOwnerSub && generation === this.composeGeneration)
        this.composePreferencesLoading = false
    }
  },

  applyComposePreferences(preferences) {
    const saved = parseComposePreferences(preferences)
    this.composePreferencesRevision = saved.revision
    this.signatureHtml = saved.signatureHtml
    this.snippets = saved.snippets
    this.composePreferencesLoaded = true
    this.composePreferencesError = ''
  },

  saveComposePreferences(...args) {
    return invokeMailSettings(this, 'saveComposePreferences', args)
  },

  // Returns an unsaved suggestion. Only createRule/updateRule persist rules.
  requestAiRuleDraft(...args) {
    return invokeMailSettings(this, 'requestAiRuleDraft', args)
  },

  requestAiSnippet(...args) {
    return invokeMailSettings(this, 'requestAiSnippet', args)
  },

  // Loads the contact list (two-way correspondents) for compose auto-suggest.
  // Best-effort and cached: a failure just leaves auto-suggest empty.
  loadContacts(...args) {
    return invokeMailSettings(this, 'loadContacts', args)
  },

  // save:false is for the send paths, which have already taken the draft id
  // via consumeComposerDraft() — flushing there would write a fresh row for
  // a message that is on its way out. Returns the snapshot it saved.
  closeComposer({ save = true } = {}) {
    cancelComposerAutosave()
    this.flushComposerRecovery()
    // The save can queue behind one still in flight, and by then the fields
    // below are cleared: it carries a snapshot of this message.
    const snapshot = save ? this.composerDraftSnapshot() : null
    const draft = snapshot && { ...snapshot, closing: true }
    const session = this.composerSessionId
    // A new session keeps anything still in flight for the closed message
    // (an autosave's row id, an AI draft) off whatever opens next.
    this.composerSessionId += 1
    if (draft) this.saveComposerDraft(session, draft)
    // The closed message's tab goes with it (minimizeComposer keeps its own).
    if (this.composerTabKey) this.closeDockTab(this.composerTabKey)
    this.composerTabKey = null
    this.isComposerActive = false
    this.composerSnippetPreviewOpen = false
    this.composerAvailabilityPreviewOpen = false
    this.composerTo = ''
    this.composerCc = ''
    this.composerBcc = ''
    this.composerSubject = ''
    this.composerTextArea = ''
    this.composerHtml = ''
    this.composerReplyToMessageId = null
    this.composerFollowUpAt = null
    this.composerAttachments = []
    this.composerDraftId = null
    this.composerRecoveryId = null
    this.composerSendIdentity = null
    this.isAiDraftActive = false
    this.isAiDraftLoading = false
    this.aiDraftPreview = ''
    this.composerAiInstruction = ''
    return draft
  },

  // --- Window dock ------------------------------------------------------
  // Gives the open composer its tab: `key` when a minimised message is
  // coming back, a new one otherwise (a session belongs to one message, so
  // it names the tab).
  claimComposerTab(key = null) {
    if (key) this.composerTabKey = key
    if (this.composerTabKey) return
    this.composerTabKey = `compose:${this.composerSessionId}`
    this.dockTabs.push({ key: this.composerTabKey, kind: 'compose', snapshot: null })
  },

  closeDockTab(key) {
    if (this.composerTabKey === key) this.composerTabKey = null
    this.dockTabs = this.dockTabs.filter((tab) => tab.key !== key)
  },

  // The email left the list it was open in, so the reader and a tab kept
  // on it would point at nothing.
  releaseEmail(id) {
    if (this.openEmailId === id) this.closeReader()
    this.closeDockTab(`email:${id}`)
  },

  // Puts the open message away as a tab. It is saved exactly as closing it
  // would, so it is in Drafts too if the page goes before it is reopened;
  // tabKey has that save bring the row it writes back to this tab
  // (writeComposerDraft).
  minimizeComposer() {
    if (!this.isComposerActive) return
    this.claimComposerTab()
    const tab = this.dockTabs.find((entry) => entry.key === this.composerTabKey)
    if (!tab) return
    this.composerTabKey = null
    tab.snapshot = this.closeComposer()
    if (tab.snapshot) tab.snapshot.tabKey = tab.key
  },

  // Clears the composer for another message: the open one stays as a tab,
  // unless nothing was written in it.
  setComposerAside() {
    if (this.isComposerActive && !this.isComposerBlank) this.minimizeComposer()
    else this.closeComposer()
  },

  // The Compose button: a new message beside whatever is being written.
  composeNew() {
    if (!this.isComposerBlank) this.setComposerAside()
    this.openComposer()
  },

  // A mailto: link clicked in the app or handed over by the desktop wrapper
  // opens a new message with its recipients and subject/body filled in. The
  // parser and prefill stay off the entry bundle until a link is used.
  async openMailto(href) {
    const { openMailtoComposer } = await import('../features/mail/mailtoComposer')
    return openMailtoComposer(this, href)
  },

  openComposerTab(key) {
    const tab = this.dockTabs.find((entry) => entry.key === key)
    const snapshot = tab?.snapshot
    if (!snapshot) return
    // Null when the message is another account's and stays where it is.
    if (this.restoreComposerMessage(snapshot, snapshot.draftId, key) !== null) tab.snapshot = null
  },

  // Puts a message that left the composer back into it (an undone or
  // failed send, a canceled scheduled send, a minimised tab: `tabKey`).
  // Anything opened meanwhile is a different message: it stays as a tab,
  // its last edits saved to its own row, and the new session keeps its
  // in-flight autosave from claiming composerDraftId for the restored
  // message. Returns that session.
  restoreComposerMessage(message, draftId, tabKey = null) {
    if (message.owner !== undefined && message.owner !== this.composeOwnerSub) return null
    this.setComposerAside()
    this.composerTo = message.to
    this.composerCc = message.cc ?? ''
    this.composerBcc = message.bcc ?? ''
    this.composerSubject = message.subject
    this.composerTextArea = message.text
    this.composerHtml = message.html
    this.composerReplyToMessageId = message.replyToMessageId
    this.composerFollowUpAt = message.followUpAt
    this.composerAttachments = message.attachments ?? []
    this.composerDraftId = draftId ?? null
    this.composerRecoveryId = message.recoveryId ?? null
    this.composerSendIdentity = message.sendIdentity ?? null
    this.isComposerActive = true
    this.claimComposerTab(tabKey)
    return this.composerSessionId
  },

  // Uploads picked files and returns the stored attachment rows. Shared by
  // the composer and the inline reply box, which keep their own draft
  // state. Each file is independent: one failure notifies and drops that
  // file alone rather than discarding a batch already waited for.
  async uploadAttachmentFiles(files, existingCount = 0) {
    return this.uploadAttachmentSources(
      Array.from(files ?? [], (file) => ({ name: file.name, load: async () => file })),
      existingCount,
    )
  },

  // The same for anything that becomes a file: a source is { name, load },
  // where load() resolves to the File to upload. A file from this device is
  // already one; a file kept in Documents has to be read first and a
  // document made into a PDF, and that work counts as part of the upload.
  async uploadAttachmentSources(sources, existingCount = 0) {
    if (!sources.length) return []
    const room = MAX_ATTACHMENTS - existingCount
    if (room <= 0) {
      this.notify(`You can attach up to ${MAX_ATTACHMENTS} files.`, 'error')
      return []
    }
    if (sources.length > room) {
      this.notify(`Only the first ${room} of those files were attached.`, 'info')
    }

    // A few uploads at once rather than one after another; results keep
    // the order the files were picked in.
    const generation = this.composeGeneration
    const queue = sources.slice(0, room)
    const results = Array.from({ length: queue.length }, () => null)
    let next = 0
    const worker = async () => {
      while (next < queue.length) {
        if (generation !== this.composeGeneration) return
        const index = next++
        const source = queue[index]
        this.pendingAttachmentUploads += 1
        try {
          const attachment = await this.uploadAttachmentFile(await source.load())
          results[index] = { ...attachment, source: 'upload' }
        } catch (error) {
          if (generation !== this.composeGeneration) return
          console.error('Attachment upload failed:', error)
          this.notify(
            error.code === APP_UPDATED
              ? `Cookie was updated, so ${source.name} was not attached. Reload and attach it again.`
              : `Could not attach ${source.name}.`,
            'error',
          )
        } finally {
          if (generation === this.composeGeneration) {
            this.pendingAttachmentUploads = Math.max(0, this.pendingAttachmentUploads - 1)
          }
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(ATTACHMENT_UPLOAD_CONCURRENCY, queue.length) }, worker),
    )
    return results.filter(Boolean)
  },

  // One file to storage; the stored attachment row.
  async uploadAttachmentFile(file) {
    const { uploadAttachment } = await loadAttachmentUpload()
    return uploadAttachment(file, { authHeaders: (extra) => this.authHeaders(extra) })
  },

  // Uploads that outlived the message they were picked for have no owner:
  // reclaim them now rather than leaving bytes for the 24-hour sweep.
  discardUploads(attachments) {
    for (const attachment of attachments) {
      this.discardUploadedAttachment(attachment.id).catch(() => {})
    }
  },

  async attachComposerFiles(files) {
    const session = this.composerSessionId
    const uploaded = await this.uploadAttachmentFiles(files, this.composerAttachments.length)
    if (!uploaded.length) return
    // Closing the composer and starting another message while a large file
    // uploads would otherwise attach it to whatever is on screen when it
    // lands, which is not the message the user picked it for.
    if (!this.isComposerActive || session !== this.composerSessionId) {
      this.discardUploads(uploaded)
      return
    }
    this.composerAttachments.push(...uploaded)
  },

  // Forwarded attachments belong to the original message and are only
  // dropped from this draft; an upload exists solely for this draft, so
  // removing it should reclaim its bytes now rather than wait for the sweep.
  removeComposerAttachment(id) {
    const removed = this.composerAttachments.find((attachment) => attachment.id === id)
    this.composerAttachments = this.composerAttachments.filter((attachment) => attachment.id !== id)
    if (removed?.source !== 'upload') return
    this.discardUploadedAttachment(id).catch(() => {})
  },

  async discardUploadedAttachment(id) {
    const headers = await this.authHeaders()
    await jsonRequest(`${SEND_API_URL}/send/attachments/${encodeURIComponent(id)}`, {
      ...UNTRACKED,
      method: 'DELETE',
      headers,
      responseType: 'none',
    }).catch((error) => {
      if (error.status !== 404) throw error
    })
  },

  openAiDraft() {
    this.isAiDraftActive = true
    if (!this.composerAiInstruction) {
      this.composerAiInstruction = this.composerTextArea.trim()
        ? 'Improve this draft while keeping its meaning.'
        : 'Write a concise, friendly email.'
    }
  },

  requestAiReply(...args) {
    return invokeMailSettings(this, 'requestAiReply', args)
  },

  async requestAiDraft({ replyToMessageId = this.composerReplyToMessageId } = {}) {
    const instruction = this.composerAiInstruction.trim()
    if (!instruction || this.isAiDraftLoading) return
    // A reply that lands after the composer closed or moved on to another
    // message belongs to neither.
    const session = this.composerSessionId
    const request = ++aiDraftRequestSeq
    this.isAiDraftActive = true
    this.isAiDraftLoading = true
    try {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (session !== this.composerSessionId) return false
      const body = {
        instruction,
        to: this.composerTo,
        subject: this.composerSubject,
        existingText: bodyWithoutSignature(this.composerTextArea, this.signatureHtml),
      }
      if (replyToMessageId) body.replyToMessageId = replyToMessageId
      const { draft } = await jsonRequest(`${AI_API_URL}/compose`, {
        ...UNTRACKED,
        method: 'POST',
        headers,
        body,
      })
      if (session !== this.composerSessionId) return false
      this.aiDraftPreview = convertEmojiToEmoticons(draft.text)
      if (!this.composerSubject.trim() && draft.subject) {
        this.composerSubject = convertEmojiToEmoticons(draft.subject)
      }
      return true
    } catch (error) {
      if (session !== this.composerSessionId) return false
      console.error('AI compose failed:', error)
      this.notify('AI compose failed. Please try again.', 'error')
      return false
    } finally {
      if (request === aiDraftRequestSeq) this.isAiDraftLoading = false
    }
  },

  insertAiDraft() {
    if (!this.aiDraftPreview) return
    const generatedHtml = plainTextToHtml(this.aiDraftPreview)
    this.composerHtml = this.signatureHtml
      ? `${generatedHtml}<p><br></p>${this.signatureHtml}`
      : generatedHtml
    this.composerTextArea = htmlToText(this.composerHtml)
    this.isAiDraftActive = false
  },

  // Generates an editable, review-before-send reply for an email-sourced
  // follow-up task. The owned message id supplies server-side context and is
  // retained so a later send stays in the original thread.
  async draftFollowUp(task) {
    if (!task?.message_id || this.followUpDraftTaskId) return false
    this.followUpDraftTaskId = task.id
    // A fresh message: whatever the composer held (body, attachments, its
    // Drafts row) is saved and kept as a tab rather than carried into this
    // reply.
    this.setComposerAside()
    this.openComposer()
    const session = this.composerSessionId
    this.composerTo = task.reply_to || ''
    this.composerSubject = followUpSubject(task.message_subject)
    this.composerReplyToMessageId = task.message_id
    this.composerAiInstruction = [
      'Write a concise follow-up email for this action item.',
      task.content,
      task.description,
    ]
      .filter(Boolean)
      .join(' ')
    this.isAiDraftActive = true

    const generation = this.composeGeneration
    try {
      const generated = await this.requestAiDraft({ replyToMessageId: task.message_id })
      if (!generated || session !== this.composerSessionId) return false
      this.insertAiDraft()
      return true
    } finally {
      if (generation === this.composeGeneration && this.followUpDraftTaskId === task.id) {
        this.followUpDraftTaskId = null
      }
    }
  },

  // Sending is deferred behind a short, cancellable countdown so the user can
  // undo. This snapshots the draft, closes the composer, and hands off to the
  // countdown; the real request happens in commitPendingSend. The guards also
  // stop two rapid clicks from queueing a second send.
  async sendEmail() {
    if (this.isSendingEmail || this.pendingSend) return
    if (this.composerSendIdentity?.outgoing?.sendAt) return this.sendEmailLater()
    if (this.composerSnippetPreviewOpen || this.composerAvailabilityPreviewOpen) return
    if (
      !messageRecipientsValid(this.composerTo, this.composerCc, this.composerBcc) ||
      !this.composerTextArea.trim()
    )
      return
    const unresolved = unresolvedSnippetFields(this.composerHtml, this.composerTextArea)
    if (unresolved.length) {
      this.notify(unresolvedSnippetWarning(unresolved), 'error')
      return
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
    this.persistComposerRecovery(draft)
    const draftId = this.consumeComposerDraft()
    this.closeComposer({ save: false })
    this.startPendingSend({ ...draft, draftId })
    // The first save may still be in flight; its row goes with this send.
    const handoff = draftId ? null : this.settleComposerHandoff()
    if (!handoff) return
    const generation = this.composeGeneration
    const pending = this.pendingSend
    const lateDraftId = await handoff
    if (!lateDraftId || generation !== this.composeGeneration) return
    // Counting down or sending: commit and undo read draftId from this
    // object later, so attaching it is enough.
    if (this.pendingSend === pending || pending.outcome === 'sending') {
      pending.draftId = lateDraftId
    } else if (pending.outcome === 'sent') {
      await this.discardDraft(lateDraftId)
    } else {
      // Undone or failed: the message is back in the composer, in the
      // session the restore recorded.
      this.adoptLateComposerDraft(pending.restoredSession, lateDraftId)
    }
  },

  // Counts down UNDO_SEND_SECONDS, then sends. Hovering the toast pauses it
  // (pause/resumePendingSend); the Undo button cancels it (undoPendingSend).
  startPendingSend(draft) {
    this.pendingSend = { ...draft, secondsLeft: UNDO_SEND_SECONDS, paused: false }
    holdReloadForCountdown()
    clearInterval(sendCountdownTimer)
    sendCountdownTimer = setInterval(() => {
      if (!this.pendingSend || this.pendingSend.paused) return
      this.pendingSend.secondsLeft -= 1
      if (this.pendingSend.secondsLeft <= 0) this.commitPendingSend()
    }, 1000)
  },

  pausePendingSend() {
    if (this.pendingSend) this.pendingSend.paused = true
  },

  resumePendingSend() {
    if (this.pendingSend) this.pendingSend.paused = false
  },

  // Cancels the queued send and restores the message in the composer so the
  // user can keep editing it — nothing is sent.
  undoPendingSend() {
    if (!this.pendingSend) return
    clearInterval(sendCountdownTimer)
    const pending = this.pendingSend
    this.pendingSend = null
    pending.outcome = 'undone'
    // Keep writing into the same row the composer was autosaving before.
    pending.restoredSession = this.restoreComposerMessage(pending, pending.draftId)
    endCountdownHold()
  },

  // Fires when the countdown reaches zero: performs the real send. On failure
  // the message is restored in the composer rather than silently lost.
  async commitPendingSend() {
    if (!this.pendingSend) return
    clearInterval(sendCountdownTimer)
    const generation = this.composeGeneration
    const draft = this.pendingSend
    this.pendingSend = null
    draft.outcome = 'sending'
    this.isSendingEmail = true
    try {
      if (draft.owner && draft.owner !== this.composeOwnerSub) return
      const result = await this.sendMail(draft)
      if (generation !== this.composeGeneration) return
      this.notify(
        result?.sentCopyPending
          ? 'Email sent. Your Sent copy is being recovered.'
          : result?.followUpScheduled === false
            ? 'Email sent, but the reminder could not be saved.'
            : 'Email sent.',
        result?.followUpScheduled === false ? 'error' : 'info',
      )
      // Only now is the message really gone; deleting the draft any earlier
      // would lose it if the send failed.
      draft.outcome = 'sent'
      await this.discardDraft(draft.draftId)
      await this.discardComposerRecovery(draft.recoveryId, draft.owner, draft.recoveryRevision)
    } catch (error) {
      draft.outcome = 'failed'
      if (
        error.code === 'ACCOUNT_CHANGED' ||
        generation !== this.composeGeneration ||
        (draft.owner && draft.owner !== this.composeOwnerSub)
      )
        return
      console.error('Failed to send email:', error)
      // Nothing went: the send code could not be fetched. The composer,
      // given the message back below, offers the Reload (ComposerWindow).
      if (error.code === APP_UPDATED) {
        this.composerAppUpdated = 'sent'
      } else {
        this.notify(
          error.code === 'DELIVERY_UNCERTAIN' || error.code === 'DELIVERY_CONFLICT'
            ? 'Delivery needs confirmation. Check with the recipient before sending another copy.'
            : error.code === 'DELIVERY_PENDING'
              ? 'Delivery is being confirmed. Retry this unchanged draft shortly.'
              : error.code === 'DELIVERY_REJECTED'
                ? 'The email was rejected. Check the recipients, then send it again.'
                : error.released
                  ? 'The email was not sent. Check it, then send it again.'
                  : 'Sending was not confirmed. Retry this unchanged draft.',
          'error',
        )
      }
      draft.restoredSession = this.restoreComposerMessage(draft, draft.draftId)
    } finally {
      if (generation === this.composeGeneration) this.isSendingEmail = false
      endCountdownHold()
    }
  },
}
export { normalizeOutgoingDraft }
