import { computed, ref, shallowRef, watch } from 'vue'

const checks = shallowRef(null)

// The checks are their own chunk, fetched while a message is being written so
// they are ready by the time Send is pressed. If they cannot be had the
// message still goes: they advise, they do not guard.
export async function loadSendChecks() {
  if (checks.value) return
  try {
    checks.value = await import('../lib/sendChecks')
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

// Stands between a Send button and the send. `describe` gives the message as
// it is now, and `session` a value that changes when another message takes its
// place, which drops a warning left unanswered.
export function useSendChecks(describe, session) {
  const held = ref(null)
  let checking = false

  // Live, so a warning goes as soon as what caused it is put right.
  const warnings = computed(() =>
    held.value && checks.value
      ? checks.value.findSendWarnings({ ...describe(), sendAt: held.value.sendAt })
      : [],
  )

  function keepEditing() {
    held.value = null
  }

  async function checkThenSend(send, { sendAt = null } = {}) {
    if (checking) return
    if (!checks.value) {
      checking = true
      const started = session()
      await loadSendChecks()
      checking = false
      if (started !== session()) return
    }
    held.value = { send, sendAt }
    if (warnings.value.length) return
    held.value = null
    return send()
  }

  function sendAnyway() {
    const send = held.value?.send
    held.value = null
    return send?.()
  }

  watch(session, keepEditing)
  // Putting everything right ends the hold; the next Send checks afresh.
  watch(
    () => warnings.value.length,
    (count) => {
      if (!count) keepEditing()
    },
  )

  return {
    warnings,
    isScheduled: computed(() => Boolean(held.value?.sendAt)),
    checkThenSend,
    sendAnyway,
    keepEditing,
  }
}
