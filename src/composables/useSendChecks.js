import { computed, ref, shallowRef, watch } from 'vue'

import { loadCriticalChunk } from '../lib/staleChunkReload'

const checks = shallowRef(null)

// The checks are their own chunk, fetched while a message is being written so
// they are ready by the time Send is pressed. If they cannot be had the
// message still goes: they advise, they do not guard. A tab older than the
// current deploy must not reload over a message being sent for them, so a
// missing chunk is left to the send (see features/mail/sendingChunks).
export async function loadSendChecks() {
  if (checks.value) return
  try {
    checks.value = await loadCriticalChunk(() => import('../features/mail/sendChecks'))
  } catch (error) {
    console.error('Failed to load the send checks:', error)
  }
}

// Who is already in the conversation a reply belongs to: their names help
// check the greeting, and their addresses are not slips.
export function threadPeople(email) {
  if (!email) return []
  return [
    { name: email.sender, address: email.address },
    ...(email.recipients?.to ?? []),
    ...(email.recipients?.cc ?? []),
  ]
}

// A question is shown on one line, cut short if it runs on.
const MAX_SHOWN = 200
const oneLine = (text) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN).trimEnd()}…` : line
}

// Stands between a Send button and the send. `describe` gives the message as
// it is now, and `session` a value that changes when another message takes its
// place, which drops a warning left unanswered.
//
// A reply (`replyToMessageId` in what `describe` gives) is also put to Reply
// Coverage, which asks Cookie AI and so takes a moment: `isChecking` is true
// meanwhile. `unanswered` keeps the questions it found, for highlighting in
// the email being answered, until the reply is checked again or goes.
// `onAbandoned` is called when the message is left during that moment, which
// means it was not sent.
export function useSendChecks(describe, session, { onAbandoned } = {}) {
  const held = ref(null)
  const isChecking = ref(false)
  const unanswered = ref([])
  // The last reply asked about, so pressing Send twice asks once.
  let asked = null

  // Live, so a warning goes as soon as what caused it is put right. The
  // questions are as of the last press of Send.
  const warnings = computed(() =>
    held.value && checks.value
      ? [
          ...checks.value.findSendWarnings({ ...describe(), sendAt: held.value.sendAt }),
          ...held.value.questions.map((quote, index) => ({
            kind: 'question',
            text: `Not answered: “${oneLine(quote)}”`,
            index,
          })),
        ]
      : [],
  )

  function keepEditing() {
    held.value = null
  }

  // What to ask Reply Coverage about, or null when there is nothing to ask:
  // not a reply, nothing written, or switched off.
  function coverageRequest() {
    const message = describe()
    if (!message.replyToMessageId || !checks.value.replyCoverageEnabled()) return null
    const text = checks.value.writtenText(message)
    if (!text) return null
    return { replyToMessageId: message.replyToMessageId, text }
  }
  const keyOf = (request) => `${request.replyToMessageId}\n${request.text}`

  function settle(send, sendAt, questions) {
    held.value = { send, sendAt, questions }
    unanswered.value = questions
    if (warnings.value.length) return
    held.value = null
    return send()
  }

  // Sends at once unless there is something to wait for: the checks still
  // loading, or a reply Cookie AI has not been asked about yet.
  function checkThenSend(send, { sendAt = null } = {}) {
    if (isChecking.value) return
    if (checks.value) {
      const request = coverageRequest()
      if (!request) return settle(send, sendAt, [])
      if (asked?.key === keyOf(request)) return settle(send, sendAt, asked.questions)
    }
    return checkSlowly(send, sendAt)
  }

  // Counts the slow checks, so one that was left behind can tell.
  let run = 0

  // Disowns the check in hand, which frees Send for the message now here.
  function abandon() {
    run += 1
    isChecking.value = false
    onAbandoned?.()
  }

  async function checkSlowly(send, sendAt) {
    const mine = ++run
    const started = session()
    // True once this check is no longer the one in hand. The session is
    // compared here as well as watched: the watcher below runs a moment
    // after the change, and an answer can arrive in that moment.
    const left = () => {
      if (mine === run && started !== session()) abandon()
      return mine !== run
    }
    let request
    let questions = []
    isChecking.value = true
    try {
      if (!checks.value) await loadSendChecks()
      if (left()) return
      request = checks.value && coverageRequest()
      if (request) {
        // Null means it could not be found out, which is not remembered: the
        // next Send asks again.
        const found = await checks.value.findUnanswered(request)
        if (left()) return
        if (found) asked = { key: keyOf(request), questions: found }
        questions = found ?? []
      }
    } finally {
      if (mine === run) isChecking.value = false
    }
    // Words changed while Cookie AI was asked are words it was not asked
    // about. The writer is still writing; Send is theirs to press again.
    const now = request && coverageRequest()
    if (request && (!now || keyOf(now) !== keyOf(request))) return
    return settle(send, sendAt, questions)
  }

  function sendAnyway() {
    const send = held.value?.send
    held.value = null
    unanswered.value = []
    return send?.()
  }

  watch(session, () => {
    keepEditing()
    unanswered.value = []
    asked = null
    // The message was left while it was being checked. What `send` would
    // send is no longer there, so nothing goes, and the writer is told so.
    if (isChecking.value) abandon()
  })
  // Putting everything right ends the hold; the next Send checks afresh.
  watch(
    () => warnings.value.length,
    (count) => {
      if (!count) keepEditing()
    },
  )

  return {
    warnings,
    unanswered,
    isChecking,
    isScheduled: computed(() => Boolean(held.value?.sendAt)),
    checkThenSend,
    sendAnyway,
    keepEditing,
  }
}
