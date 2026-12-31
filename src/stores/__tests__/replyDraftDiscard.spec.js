import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAuth0Client } from '../../auth0-client'
import { DRAFTS_API_URL } from '../../lib/apiWorkers'
import { useInboxStore } from '../inbox'

const reply = { to: 'friend@example.com', subject: 'Re: Hello', text: 'Hi', html: '<p>Hi</p>' }

// A drafts Worker that holds each save until the test lets it finish.
describe('discarding a reply while it is being saved', () => {
  let store
  let rows
  let saves

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    store = useInboxStore()
    rows = new Set()
    saves = []
    let created = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, { method = 'GET' } = {}) => {
        const id = String(url).slice(`${DRAFTS_API_URL}/drafts/`.length)
        if (method === 'DELETE') {
          return new Response(null, { status: rows.delete(id) ? 204 : 404 })
        }
        await new Promise((resolve) => saves.push(resolve))
        if (method === 'PATCH' && !rows.has(id)) return Response.json({}, { status: 404 })
        const saved = method === 'POST' ? `draft-${++created}` : id
        rows.add(saved)
        return Response.json({ draft: { id: saved, updatedAt: new Date().toISOString() } })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function finishSaves() {
    for (let round = 0; round < 5; round += 1) {
      await flushPromises()
      saves.splice(0).forEach((finish) => finish())
    }
    await flushPromises()
  }

  it('removes the draft that its first save creates', async () => {
    store.flushReplyDraft(reply)
    await vi.waitFor(() => expect(saves).toHaveLength(1))
    const discarded = store.discardReplyDraft()
    await finishSaves()
    await discarded
    expect([...rows]).toEqual([])
    expect(store.drafts).toEqual([])
  })

  it('does not let a later save bring the draft back', async () => {
    store.flushReplyDraft(reply)
    await vi.waitFor(() => expect(saves).toHaveLength(1))
    await finishSaves()
    expect([...rows]).toEqual(['draft-1'])

    store.flushReplyDraft({ ...reply, text: 'Hi again' })
    await vi.waitFor(() => expect(saves).toHaveLength(1))
    const discarded = store.discardReplyDraft()
    await finishSaves()
    await discarded
    expect([...rows]).toEqual([])
    expect(store.drafts).toEqual([])
  })
})
