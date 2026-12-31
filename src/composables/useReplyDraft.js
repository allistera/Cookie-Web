import {
  computed,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  onWatcherCleanup,
  provide,
  ref,
  watch,
} from 'vue'

import { useInboxStore, draftContentKey } from '../stores/inbox'
import { useAppBusStore } from '../stores/appBus'
import { useAuth } from './useAuth'
import { isOnline } from '../lib/connectivity'
import { sanitizeEmailHtml } from '../features/mail/sanitizeEmailHtml'
import { plainTextToHtml } from '../features/mail/composeHtml'
import {
  appendSignature,
  replySignatureEnabled,
  saveReplySignatureEnabled,
} from '../features/mail/signature'
import { messageRecipientsValid } from '../features/mail/recipients'
import {
  snippetRecipientValues,
  unresolvedSnippetFields,
  unresolvedSnippetWarning,
} from '../features/mail/snippetVariables'
import { FOLLOW_UP_FMT } from './useEmailDisplay'
import { loadSendChecks, threadPeople, useSendChecks } from './useSendChecks'
import {
  forgetResume,
  newerOfRowAndRecovery,
  offerReload,
  readResume,
  rememberResume,
  warmSending,
} from '../features/mail/appUpdated'
import { APP_UPDATED } from '../lib/staleChunkReload'

// An attachment of an earlier email, attached from Cookie where it is. It
// belongs to that email: dropping it from a reply must reclaim nothing.
function isLinkedAttachment(attachment) {
  return attachment?.source === 'inbound'
}

const REPLY_DRAFT = Symbol('replyDraft')

/**
 * The reader's inline reply to the open email: its recipients, text, files
 * and reminder, the draft it autosaves into, AI writing, and sending. Reset
 * whenever the open email changes. Called by the reader, which outlives the
 * reply box; its box (ReplyComposer.vue) reaches the same state through
 * injectReplyDraft().
 *
 * `readerActions` are the reader's other command-palette actions, forward
 * and snooze (with its schedule choice).
 */
export function useReplyDraft(readerActions, { includeSaved = false } = {}) {
  const store = useInboxStore()
  const appBus = useAppBusStore()
  const { user } = useAuth()
  const openEmail = computed(() => store.openEmail)

  const isReplyOpen = ref(false)
  const loadingReply = ref(false)
  const failedReply = ref(false)
  // Reply all addresses the sender plus everyone else on the To and Cc lines;
  // the flag decides which recipient set the open reply box sends to.
  const isReplyAll = ref(false)
  const isAiReply = ref(false)
  const savedReplyTo = ref(null)
  // The reply's Cc line as typed or restored from a draft; null while it still
  // follows the mode (the original's Cc list for Reply all, nobody for Reply).
  const savedReplyCc = ref(null)
  const replyBcc = ref('')
  const savedReplySubject = ref(null)
  // A refresh must not reopen a draft handed to the composer, sent, or discarded.
  const handledReplyDrafts = new Set()
  // The reply uses the same rich editor as compose: html is what gets sent
  // (sanitized at the send boundary), the plain text mirrors it for validation
  // and the text/plain part.
  const replyHtml = ref('')
  const replyTextPlain = ref('')
  // The signature is added when the reply is sent rather than typed into the
  // box, so AI drafts and autosaved drafts stay the message alone. The choice
  // is remembered per account.
  const includeReplySignature = ref(replySignatureEnabled(store.composeOwnerSub))
  watch(
    () => store.composeOwnerSub,
    (owner) => {
      includeReplySignature.value = replySignatureEnabled(owner)
    },
  )
  function setIncludeReplySignature(event) {
    includeReplySignature.value = event.target.checked
    saveReplySignatureEnabled(store.composeOwnerSub, includeReplySignature.value)
  }
  const replySnippetPreviewOpen = ref(false)
  const replyAvailabilityPreviewOpen = ref(false)
  const replyAttachments = ref([])
  const replyFollowUpAt = ref(null)
  const replyFollowUpOpen = ref(false)
  const isSendingReply = ref(false)
  const replyAiInstruction = ref('')
  const replyAiPromptOpen = ref(false)
  const replyAiPreview = ref('')
  const isGeneratingReply = ref(false)
  let replyGenerationSeq = 0
  const replyEditorRef = ref(null)
  const replyFollowUpLabel = computed(() =>
    replyFollowUpAt.value ? FOLLOW_UP_FMT.format(new Date(replyFollowUpAt.value)) : 'Remind me',
  )

  // Everyone a reply-all goes to, minus the signed-in account and any
  // duplicates (case-insensitive): the sender and the To list are written to,
  // and the Cc list stays on Cc.
  const replyAllRecipients = computed(() => {
    const email = openEmail.value
    const lines = { to: [], cc: [] }
    if (!email) return lines
    const self = String(user.value?.email ?? '')
      .trim()
      .toLowerCase()
    const seen = new Set()
    const take = (line, candidates) => {
      for (const candidate of candidates ?? []) {
        const address = String(candidate?.address ?? '').trim()
        const key = address.toLowerCase()
        if (!address || key === self || seen.has(key)) continue
        seen.add(key)
        lines[line].push({ name: candidate.name || null, address })
      }
    }
    take('to', [{ name: email.sender, address: email.address }, ...(email.recipients?.to ?? [])])
    take('cc', email.recipients?.cc)
    // Mail needs someone on "to": with nobody left there, the Cc list moves up.
    return lines.to.length ? lines : { to: lines.cc, cc: [] }
  })

  // Reply all is only offered when it would reach more than one person; a
  // one-to-one message has nobody to add beyond the sender.
  const canReplyAll = computed(
    () => replyAllRecipients.value.to.length + replyAllRecipients.value.cc.length > 1,
  )

  const replyRecipients = computed(() => {
    const email = openEmail.value
    if (!email) return []
    return isReplyAll.value
      ? replyAllRecipients.value.to
      : [{ name: email.sender, address: email.address }]
  })

  const replyTo = computed(
    () =>
      savedReplyTo.value ?? replyRecipients.value.map((recipient) => recipient.address).join(', '),
  )
  const replyCc = computed({
    get: () =>
      savedReplyCc.value ??
      (isReplyAll.value
        ? replyAllRecipients.value.cc.map((recipient) => recipient.address).join(', ')
        : ''),
    set: (value) => {
      savedReplyCc.value = value
    },
  })
  const replyRecipientsValid = computed(() =>
    messageRecipientsValid(replyTo.value, replyCc.value, replyBcc.value),
  )
  const replyRecipientValues = computed(() =>
    snippetRecipientValues(replyTo.value, replyRecipients.value),
  )
  const unresolvedReplyFields = computed(() =>
    unresolvedSnippetFields(replyHtml.value, replyTextPlain.value),
  )
  const isReplySendDisabled = computed(
    () =>
      !isOnline.value ||
      isSendingReply.value ||
      isGeneratingReply.value ||
      replySnippetPreviewOpen.value ||
      replyAvailabilityPreviewOpen.value ||
      store.pendingAttachmentUploads > 0 ||
      !replyRecipientsValid.value ||
      !replyTextPlain.value.trim(),
  )
  const replySubject = computed(() => {
    if (savedReplySubject.value !== null) return savedReplySubject.value
    const subject = openEmail.value?.subject || ''
    return /^re:/i.test(subject) ? subject : `Re: ${subject}`
  })

  const replyHeading = computed(() => {
    if (savedReplyTo.value && savedReplyTo.value !== openEmail.value?.address)
      return `Reply to ${savedReplyTo.value}`
    const names = replyRecipients.value.map((recipient) => recipient.name || recipient.address)
    return `${isReplyAll.value ? 'Reply all to' : 'Reply to'} ${names.join(', ')}`
  })

  // Held so the draft can still be flushed after navigation has already moved
  // openEmailId on: rebuilding the payload at that point would file the reply
  // against whichever email was opened next.
  const pendingReplyDraft = ref(null)
  // What a saved reply draft held when it filled the reply box, and that reply
  // session: saving it back unchanged would only reorder Drafts.
  let loadedReply = null

  // Reset reply state whenever the open email changes or closes, including
  // changes made from outside this view (e.g. the command palette).
  watch(
    () => store.openEmailId,
    () => {
      // Navigating away is not discarding: save what was typed, then start the
      // next email with a clean slate and a fresh draft row.
      if (pendingReplyDraft.value) {
        store.leaveReplyDraft(pendingReplyDraft.value)
        pendingReplyDraft.value = null
      }
      store.replyDraftId = null
      store.replyRecoveryId = null
      store.replySendIdentity = null
      store.replySessionId += 1
      resetReplyAi()
      isReplyOpen.value = false
      replySnippetPreviewOpen.value = false
      replyAvailabilityPreviewOpen.value = false
      isReplyAll.value = false
      isAiReply.value = false
      savedReplyTo.value = null
      savedReplyCc.value = null
      replyBcc.value = ''
      savedReplySubject.value = null
      replyHtml.value = ''
      replyTextPlain.value = ''
      // Attachments picked for the abandoned reply live on in its saved draft.
      replyAttachments.value = []
      replyFollowUpAt.value = null
      replyFollowUpOpen.value = false
    },
  )

  // Switching modes keeps any text already typed; only the recipient set
  // changes. That includes the Cc line, which follows the mode again; asking
  // for the mode the box is already in leaves a Cc typed by hand alone.
  function openReply(all) {
    savedReplyTo.value = null
    if (isReplyAll.value !== all) savedReplyCc.value = null
    if (!isReplyOpen.value) store.replySessionId += 1
    isReplyAll.value = all
    isReplyOpen.value = true
    nextTick(() => replyEditorRef.value?.focus())
  }

  function discardReply() {
    resetReplyAi()
    if (store.replyDraftId) handledReplyDrafts.add(store.replyDraftId)
    isReplyOpen.value = false
    replySnippetPreviewOpen.value = false
    replyAvailabilityPreviewOpen.value = false
    isReplyAll.value = false
    isAiReply.value = false
    savedReplyTo.value = null
    savedReplyCc.value = null
    replyBcc.value = ''
    savedReplySubject.value = null
    replyHtml.value = ''
    replyTextPlain.value = ''
    replyFollowUpAt.value = null
    replyFollowUpOpen.value = false
    // Discard is explicit: unlike navigating away, it should leave no saved
    // draft behind. discardReplyDraft() also cancels any queued autosave and
    // waits for one in flight, so nothing re-creates the row a moment later.
    pendingReplyDraft.value = null
    store.discardComposerRecovery(store.replyRecoveryId)
    store.discardReplyDraft()
    // Files picked for a reply that is being thrown away have no other owner,
    // so reclaim their bytes now instead of leaving them to the orphan sweep.
    const abandoned = replyAttachments.value
    replyAttachments.value = []
    for (const attachment of abandoned) {
      if (isLinkedAttachment(attachment)) continue
      store.discardUploadedAttachment(attachment.id).catch(() => {})
    }
  }

  // The reply box keeps its own local state, so its draft payload is assembled
  // here rather than read off the store like the composer's.
  function replyDraftPayload() {
    const email = openEmail.value
    return {
      to: replyTo.value,
      cc: replyCc.value,
      bcc: replyBcc.value,
      subject: replySubject.value,
      text: replyTextPlain.value,
      html: replyHtml.value,
      replyToMessageId: email?.id ?? null,
      followUpAt: replyFollowUpAt.value,
      attachments: replyAttachments.value,
      recoveryId: store.replyRecoveryId,
      sendIdentity: store.replySendIdentity,
      owner: store.composeOwnerSub,
    }
  }

  // Adds the rows a pending attach resolves to, unless the reply it was for is
  // no longer the one on screen: switching emails mid-upload must not attach
  // the file to the reply that happens to be open when it finishes.
  function addReplyAttachments(pending) {
    const session = store.replySessionId
    pending
      .then((rows) => {
        if (!rows.length) return
        if (!isReplyOpen.value || session !== store.replySessionId) {
          store.discardUploads(rows.filter((row) => !isLinkedAttachment(row)))
          return
        }
        const attachedIds = new Set(replyAttachments.value.map((attachment) => attachment.id))
        replyAttachments.value = [
          ...replyAttachments.value,
          ...rows.filter((row) => !attachedIds.has(row.id)),
        ]
      })
      .catch(() => {})
  }

  function onReplyAttachFiles(files) {
    addReplyAttachments(store.uploadAttachmentFiles(files, replyAttachments.value.length))
  }

  // What was ticked in the Attach from Cookie picker. Its rules are loaded with
  // the picker, so they are already here by the time something is chosen.
  function onReplyAttachFromCookie(picked) {
    const existing = replyAttachments.value
    addReplyAttachments(
      import('../features/mail/cookieAttachments').then(({ attachPicked }) =>
        attachPicked(store, picked, existing),
      ),
    )
  }

  function removeReplyAttachment(id) {
    const removed = replyAttachments.value.find((attachment) => attachment.id === id)
    replyAttachments.value = replyAttachments.value.filter((attachment) => attachment.id !== id)
    if (isLinkedAttachment(removed)) return
    store.discardUploadedAttachment(id).catch(() => {})
  }

  function selectReplyFollowUp(choice) {
    replyFollowUpAt.value = choice.date.toISOString()
    replyFollowUpOpen.value = false
  }

  function clearReplyFollowUp() {
    replyFollowUpAt.value = null
    replyFollowUpOpen.value = false
  }

  // The prompt and preview belong to the open reply only. Neither is
  // part of the draft payload until the writer chooses Insert.
  function closeReplyAiPreview() {
    replyGenerationSeq += 1
    isGeneratingReply.value = false
    replyAiPreview.value = ''
  }

  function resetReplyAi() {
    closeReplyAiPreview()
    replyAiInstruction.value = ''
    replyAiPromptOpen.value = false
  }

  // Do not offer an old suggestion over a newer edit or recipient change.
  watch([replyHtml, replyTo, replySubject], () => {
    if (replyAiPreview.value || isGeneratingReply.value) closeReplyAiPreview()
  })

  async function generateInlineReply() {
    const email = openEmail.value
    const instruction = replyAiInstruction.value.trim()
    if (
      !instruction ||
      !email ||
      !isReplyOpen.value ||
      isSendingReply.value ||
      isCheckingReply.value ||
      isGeneratingReply.value
    )
      return
    const request = ++replyGenerationSeq
    const session = store.replySessionId
    const isCurrent = () =>
      request === replyGenerationSeq && session === store.replySessionId && isReplyOpen.value
    replyAiPreview.value = ''
    isGeneratingReply.value = true
    try {
      const text = await store.requestAiReply({
        instruction,
        replyToMessageId: email.id,
        to: replyTo.value,
        subject: replySubject.value,
        existingText: replyTextPlain.value,
      })
      if (isCurrent()) replyAiPreview.value = text
    } catch {
      if (isCurrent()) store.notify('AI could not generate a reply. Please try again.', 'error')
    } finally {
      if (request === replyGenerationSeq) isGeneratingReply.value = false
    }
  }

  function insertReplyAiDraft() {
    if (
      !replyAiPreview.value ||
      !replyEditorRef.value ||
      isSendingReply.value ||
      isCheckingReply.value
    )
      return
    replyEditorRef.value.replaceContent(plainTextToHtml(replyAiPreview.value))
    isAiReply.value = true
    resetReplyAi()
    replyEditorRef.value.focus()
  }

  // The editor's /generate shortcut still opens the full compose window
  // with the reply, its saved draft and its attachments.
  function generateReplyDraft() {
    const email = openEmail.value
    if (!email) return
    // A message already being written stays as a tab in the window dock.
    store.setComposerAside()
    store.composerTo = replyTo.value
    store.composerCc = replyCc.value
    store.composerBcc = replyBcc.value
    store.composerSubject = replySubject.value
    store.composerReplyToMessageId = email.id
    store.composerHtml = replyHtml.value
    store.composerTextArea = replyTextPlain.value
    store.composerFollowUpAt = replyFollowUpAt.value
    store.composerAttachments = replyAttachments.value
    store.composerRecoveryId = store.replyRecoveryId
    store.replyRecoveryId = null
    store.composerSendIdentity = store.replySendIdentity
    // The composer now owns this draft row and keeps autosaving into it.
    const replyDraftId = store.consumeReplyDraft()
    // The reply's first save may still be in flight; its row is this
    // message's, so it goes to the composer once it lands. Taken now, because
    // discardReply() consumes the reply again and would replace the handoff.
    const handoff = replyDraftId ? null : store.settleReplyHandoff()
    if (replyDraftId) handledReplyDrafts.add(replyDraftId)
    store.composerDraftId = replyDraftId
    pendingReplyDraft.value = null
    // Handed to the composer, so discardReply() must not reclaim them.
    replyAttachments.value = []
    discardReply()
    store.openComposer()
    store.openAiDraft()
    if (handoff) {
      const session = store.composerSessionId
      handoff.then((lateId) => store.adoptLateComposerDraft(session, lateId))
    }
  }

  // The command palette raises reader actions through the store because the
  // reply box and forward draft live here. Immediate so a request made before
  // this view mounted (palette on another route) is honoured on arrival, and
  // before a saved draft below can fill the reply box.
  const paletteActions = {
    reply: () => openReply(false),
    'reply-all': () => openReply(true),
    ...readerActions,
  }
  watch(
    () => appBus.readerActionRequest,
    (request) => {
      if (!request) return
      appBus.readerActionRequest = null
      if (!openEmail.value) return
      paletteActions[request.action]?.(request.payload)
    },
    { immediate: true },
  )

  watch(
    () => [store.openEmailId, store.drafts, store.isComposerActive, store.composerDraftId],
    async () => {
      const id = store.openEmailId
      loadingReply.value = false
      failedReply.value = false
      if (!id || isReplyOpen.value || isSendingReply.value) return
      // A reply kept across a Reload (keepReplyForReload) reopens like an AI draft.
      const resume = readResume('reply', store.composeOwnerSub)
      const resumeId = resume?.draftId ?? null
      let draft = store.drafts.find(
        (entry) =>
          entry.replyToMessageId === id &&
          (entry.isAiGenerated || (resumeId && entry.id === resumeId) || includeSaved) &&
          !(includeSaved && store.dockTabs.some((tab) => tab.snapshot?.draftId === entry.id)) &&
          !handledReplyDrafts.has(entry.id) &&
          !(store.isComposerActive && store.composerDraftId === entry.id),
      )
      if (!draft) return
      const resuming = draft.id === resumeId
      if (draft.isSummary || resuming) {
        let cancelled = false
        onWatcherCleanup(() => {
          cancelled = true
        })
        const session = store.replySessionId
        loadingReply.value = true
        draft = await store.loadDraftContent(draft)
        if (cancelled) return
        loadingReply.value = false
        failedReply.value = !draft
        // The local recovery copy is the truth when it is newer than the row.
        if (draft && resuming) {
          await store.loadDraftRecoveries().catch(() => {})
          draft = newerOfRowAndRecovery(
            draft,
            store.draftRecoveries.find((entry) => entry.id === resume.recoveryId),
          )
        }
        if (
          !draft ||
          cancelled ||
          session !== store.replySessionId ||
          isReplyOpen.value ||
          isSendingReply.value
        )
          return
      }
      store.replySessionId += 1
      store.replyDraftId = draft.id
      savedReplyTo.value = draft.to || null
      savedReplyCc.value = draft.cc ?? ''
      replyBcc.value = draft.bcc ?? ''
      savedReplySubject.value = draft.subject ?? null
      replyHtml.value = draft.html ? sanitizeEmailHtml(draft.html) : plainTextToHtml(draft.text)
      replyTextPlain.value = draft.text || ''
      replyAttachments.value = draft.attachments || []
      replyFollowUpAt.value = draft.followUpAt || null
      if (resuming) {
        forgetResume('reply')
        store.replyRecoveryId = resume.recoveryId ?? null
        store.replySendIdentity = resume.sendIdentity ?? null
      }
      isAiReply.value = Boolean(draft.isAiGenerated)
      isReplyOpen.value = true
      // Content taken from the recovery copy is newer than the row: let it save.
      loadedReply =
        resuming && draft.recoveryId
          ? null
          : { session: store.replySessionId, key: draftContentKey(replyDraftPayload()) }
    },
    { immediate: true },
  )

  // An autosave found this reply's draft changed in another tab: the store
  // hands back the server's version, which replaces what the box holds — the
  // same fields an existing draft fills. A conflict for an earlier session (the
  // person has since moved to another message) is dropped.
  watch(
    () => store.replyDraftConflict,
    (conflict) => {
      if (!conflict) return
      store.replyDraftConflict = null
      const { session, draft } = conflict
      if (session !== store.replySessionId || !isReplyOpen.value || !draft) return
      savedReplyTo.value = draft.to || null
      savedReplyCc.value = draft.cc ?? ''
      replyBcc.value = draft.bcc ?? ''
      savedReplySubject.value = draft.subject ?? null
      replyHtml.value = draft.html ? sanitizeEmailHtml(draft.html) : plainTextToHtml(draft.text)
      replyTextPlain.value = draft.text || ''
      replyAttachments.value = draft.attachments || []
      replyFollowUpAt.value = draft.followUpAt || null
      // The editor ignores a new model value while focused (so typing is not
      // clobbered), and a conflict usually lands mid-typing; replace it outright.
      replyEditorRef.value?.replaceContent(replyHtml.value)
    },
  )

  watch(
    () => [
      replyTextPlain.value,
      replyHtml.value,
      replyCc.value,
      replyBcc.value,
      replyFollowUpAt.value,
      replyAttachments.value.map((attachment) => attachment.id).join(','),
    ],
    () => {
      if (!isReplyOpen.value) return
      const payload = replyDraftPayload()
      if (loadedReply?.session === store.replySessionId) {
        if (loadedReply.key === draftContentKey(payload)) return
        loadedReply = null
      }
      pendingReplyDraft.value = payload
      store.scheduleReplyDraftSave(pendingReplyDraft.value)
    },
  )

  const {
    warnings: replyWarnings,
    unanswered: replyUnanswered,
    isChecking: isCheckingReply,
    checkThenSend: checkThenSendReply,
    sendAnyway: sendReplyAnyway,
    keepEditing: keepEditingReply,
  } = useSendChecks(
    () => {
      const thread = threadPeople(openEmail.value)
      return {
        ...replyDraftPayload(),
        contacts: [...thread, ...store.contacts],
        signatureHtml: store.signatureHtml,
        self: user.value?.email,
        isReply: true,
        participants: thread.map((person) => person.address),
      }
    },
    () => `${store.replySessionId}:${isReplyOpen.value}`,
    {
      onAbandoned: () =>
        store.notify('Reply not sent: you moved on before it was checked.', 'error'),
    },
  )
  // Saves the open reply to its draft row and marks it to reopen, before the
  // reload that brings in the current version of Cookie. The reload goes to
  // the same page with this email open (?open=), where the reply comes back.
  async function keepReplyForReload() {
    const email = openEmail.value
    if (!isReplyOpen.value || !email) return
    const saved = await store.flushReplyDraft(replyDraftPayload())
    if (saved === false || !store.replyDraftId) throw new Error('The reply could not be saved.')
    rememberResume('reply', {
      owner: store.composeOwnerSub,
      draftId: store.replyDraftId,
      recoveryId: store.replyRecoveryId,
      sendIdentity: store.replySendIdentity,
    })
    const url = new URL(globalThis.location.href)
    url.searchParams.set('open', email.id)
    return url.href
  }

  // The send code is fetched as the reply opens, not when Send is pressed.
  watch(
    isReplyOpen,
    async (open) => {
      if (!open) return
      loadSendChecks()
      const error = await warmSending()
      if (error?.code === APP_UPDATED && isReplyOpen.value) {
        offerReload(
          store,
          'Cookie was updated. Reload before sending — your reply will be kept.',
          keepReplyForReload,
          { quiet: true },
        )
      }
    },
    { immediate: true },
  )

  async function sendReply() {
    if (
      isSendingReply.value ||
      isGeneratingReply.value ||
      replySnippetPreviewOpen.value ||
      replyAvailabilityPreviewOpen.value ||
      !replyRecipientsValid.value
    )
      return
    if (unresolvedReplyFields.value.length) {
      store.notify(unresolvedSnippetWarning(unresolvedReplyFields.value), 'error')
      return
    }
    // Snapshot what is being sent before the first await: moving to another
    // email while a first save is still in flight resets the reply box, and
    // the mail must still go to this email's sender with what was typed.
    const payload = replyDraftPayload()
    if (includeReplySignature.value && store.signatureHtml) {
      Object.assign(payload, appendSignature(payload, store.signatureHtml))
    }
    payload.html = sanitizeEmailHtml(payload.html)
    const recovery = store.persistComposerRecovery(payload, -1)
    // Taken before the request so a queued autosave cannot re-create the row
    // while the mail is in flight; deleted only once the send succeeds.
    let replyDraftId = store.consumeReplyDraft()
    // consumeReplyDraft() began a fresh session; navigating away or opening
    // another reply moves it on again, and the reply box then belongs to that
    // other reply, which the cleanup below must leave alone.
    const session = store.replySessionId
    if (replyDraftId) handledReplyDrafts.add(replyDraftId)
    pendingReplyDraft.value = null
    isSendingReply.value = true
    // A reminder picked from a menu left open would miss the snapshot above.
    replyFollowUpOpen.value = false
    let delivered = false
    let result
    try {
      await recovery
      // A first save still in flight owns the only row for this reply.
      const handoff = replyDraftId ? null : store.settleReplyHandoff()
      if (handoff) replyDraftId = await handoff
      result = await store.sendMail(payload)
      delivered = true
    } catch (error) {
      console.error('Failed to send reply:', error)
      if (error.code === APP_UPDATED) {
        // Nothing was sent: the send code could not be fetched. The reply
        // stays open and is saved; reloading brings it back ready to send.
        offerReload(
          store,
          'Cookie was updated, so your reply was not sent. Reload to send it — it is kept.',
          keepReplyForReload,
        )
      } else {
        store.notify(
          ['DELIVERY_UNCERTAIN', 'DELIVERY_CONFLICT'].includes(error.code)
            ? 'Delivery needs confirmation before retrying. Your reply is kept in Drafts.'
            : error.code === 'DELIVERY_PENDING'
              ? 'Delivery is still being checked. Retry this unchanged reply to check its status.'
              : error.code === 'DELIVERY_REJECTED'
                ? 'The reply was rejected. Check the recipients, then send it again.'
                : 'Failed to send reply. Please try again.',
          'error',
        )
      }
      if (payload.owner !== store.composeOwnerSub) return
      // The recovery keeps the request identity when delivery is uncertain.
      handledReplyDrafts.delete(replyDraftId)
      if (session === store.replySessionId) {
        store.replyDraftId = replyDraftId
        store.replyRecoveryId = payload.recoveryId
        store.replySendIdentity = payload.sendIdentity
        pendingReplyDraft.value = replyDraftPayload()
        store.scheduleReplyDraftSave(pendingReplyDraft.value)
      } else {
        // The reader moved on mid-send: file the failed reply in its own draft
        // row without touching the reply that is open now.
        store.persistDraft(replyDraftId, payload).catch((saveError) => {
          console.error('Reply draft autosave failed:', saveError)
        })
      }
    } finally {
      isSendingReply.value = false
    }
    if (!delivered) return
    // Post-send cleanup runs outside the delivery try/catch so a local cleanup
    // error never reports a failed send or invites a duplicate reply.
    await Promise.allSettled([
      store.discardDraft(replyDraftId),
      store.discardComposerRecovery(payload.recoveryId, payload.owner, payload.recoveryRevision),
    ])
    if (session === store.replySessionId) {
      // The send consumed them; clear before discardReply() so its cleanup
      // doesn't delete attachments that just went out.
      replyAttachments.value = []
      discardReply()
    }
    store.notify(
      result?.followUpScheduled === false
        ? 'Reply sent, but the reminder could not be saved.'
        : result?.sentCopyPending
          ? 'Reply sent. Its Sent copy is still syncing.'
          : 'Reply sent.',
      result?.followUpScheduled === false ? 'error' : 'info',
    )
  }

  // Typing writes the reply's local recovery copy on a short debounce; leaving
  // the reply box or the page writes it at once.
  function onReplyBoxFocusOut(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) store.flushReplyRecovery()
  }

  function onPageHide(event) {
    if (event.type === 'pagehide' || document.visibilityState === 'hidden') {
      store.flushReplyRecovery()
    }
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onPageHide)
    window.addEventListener('pagehide', onPageHide)
  })
  onUnmounted(() => {
    replyGenerationSeq += 1
    if (pendingReplyDraft.value) store.leaveReplyDraft(pendingReplyDraft.value)
    document.removeEventListener('visibilitychange', onPageHide)
    window.removeEventListener('pagehide', onPageHide)
  })

  const reply = {
    isReplyOpen,
    loadingReply,
    failedReply,
    isReplyAll,
    isAiReply,
    replyHeading,
    replyCc,
    replyBcc,
    replyHtml,
    replyTextPlain,
    replyTo,
    replySubject,
    replyRecipientValues,
    replySnippetPreviewOpen,
    replyAvailabilityPreviewOpen,
    unresolvedReplyFields,
    replyAttachments,
    replyFollowUpAt,
    replyFollowUpOpen,
    replyFollowUpLabel,
    includeReplySignature,
    setIncludeReplySignature,
    isSendingReply,
    isGeneratingReply,
    isReplySendDisabled,
    replyEditorRef,
    canReplyAll,
    openReply,
    discardReply,
    onReplyAttachFiles,
    onReplyAttachFromCookie,
    removeReplyAttachment,
    selectReplyFollowUp,
    clearReplyFollowUp,
    replyAiPromptOpen,
    replyAiInstruction,
    replyAiPreview,
    closeReplyAiPreview,
    insertReplyAiDraft,
    generateInlineReply,
    generateReplyDraft,
    replyWarnings,
    replyUnanswered,
    isCheckingReply,
    checkThenSendReply,
    sendReplyAnyway,
    keepEditingReply,
    sendReply,
    onReplyBoxFocusOut,
  }
  provide(REPLY_DRAFT, reply)
  return reply
}

// The reply that the reader above the calling component holds.
export function injectReplyDraft() {
  return inject(REPLY_DRAFT)
}
