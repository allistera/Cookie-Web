import { computed, ref, watch } from 'vue'

import { useInboxStore } from '../stores/inbox'

/**
 * Unsubscribing from the sender of the email open in the reader: through
 * its List-Unsubscribe header, which the server acts on, or through a link
 * EmailBody found in the message itself.
 */
export function useOpenEmailUnsubscribe() {
  const store = useInboxStore()

  // RFC header metadata wins. When it is confirmed absent, EmailBody may supply
  // a validated manual link discovered in the rendered message content.
  const contentUnsubscribe = ref(null)
  watch(
    () => store.openEmailId,
    () => {
      contentUnsubscribe.value = null
    },
  )
  const openEmailUnsubscribe = computed(
    () =>
      store.openEmailUnsubscribe ?? (store.isOpenBodyResolved ? contentUnsubscribe.value : null),
  )
  const isUnsubscribed = computed(() => store.openEmailUnsubscribed)
  const isUnsubscribing = computed(() => store.unsubscribingId === store.openEmailId)
  const hasUnsubscribeFailed = computed(() => store.openEmailUnsubscribeFailed)
  const unsubscribeMenuLabel = computed(() => {
    if (hasUnsubscribeFailed.value) return 'AI Unsubscribe Failed'
    if (isUnsubscribing.value) return 'Unsubscribing\u2026'
    return isUnsubscribed.value ? 'Unsubscribed' : 'Unsubscribe from sender'
  })

  // The store marks the email done itself once the server confirms the
  // unsubscribe (the AI tier can take minutes and can fail, so done is no
  // longer assumed at click time).
  function unsubscribeOpenEmail() {
    const email = store.openEmail
    if (!email) return
    store.unsubscribeEmail(email)
  }

  function unsubscribeFromContent() {
    if (store.openEmail) store.archiveEmail(store.openEmail)
  }

  function setContentUnsubscribe(target) {
    contentUnsubscribe.value = target
  }

  return {
    openEmailUnsubscribe,
    isUnsubscribed,
    isUnsubscribing,
    hasUnsubscribeFailed,
    unsubscribeMenuLabel,
    unsubscribeOpenEmail,
    unsubscribeFromContent,
    setContentUnsubscribe,
  }
}
