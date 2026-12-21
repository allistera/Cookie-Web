// The composer fetches the send code as it opens, so Send never waits on a
// chunk that a newer deploy may have taken away (21 Dec 2026).
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import ComposerWindow from '../ComposerWindow.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { replaceChunkLoader } from '../../lib/sendingChunks'

const warm = { calls: 0 }
let restoreChunk

let wrapper
beforeEach(() => {
  setActivePinia(createPinia())
  warm.calls = 0
  restoreChunk = replaceChunkLoader('mailSending', async () => {
    warm.calls += 1
    return {}
  })
})
afterEach(() => {
  wrapper?.unmount()
  restoreChunk()
})

it('fetches the send code as the composer opens, and only once', async () => {
  const store = useInboxStore()
  store.isComposerActive = true
  wrapper = mount(ComposerWindow)
  await flushPromises()
  expect(warm.calls).toBe(1)

  store.isComposerActive = false
  await nextTick()
  store.isComposerActive = true
  await flushPromises()
  expect(warm.calls).toBe(1)
  expect(useToastStore().toasts).toHaveLength(0)
})

it('offers a reload as soon as the send code turns out to be missing', async () => {
  restoreChunk()
  restoreChunk = replaceChunkLoader('mailSending', () =>
    Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/old.js')),
  )
  const store = useInboxStore()
  store.isComposerActive = true
  wrapper = mount(ComposerWindow)
  await flushPromises()

  const toast = useToastStore().toasts.at(-1)
  expect(toast.message).toBe(
    'Cookie was updated. Reload before sending — your email will be kept in Drafts.',
  )
  expect(toast.action).toMatchObject({ label: 'Reload', undo: false })
})
