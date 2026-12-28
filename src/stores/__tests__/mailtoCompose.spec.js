import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { useInboxStore } from '../inbox'

let store

beforeEach(() => {
  setActivePinia(createPinia())
  setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
  // Opening the composer loads its preferences and contacts in passing.
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
  store = useInboxStore()
  vi.spyOn(store, 'persistDraft').mockResolvedValue('draft-1')
})

afterEach(async () => {
  await vi.dynamicImportSettled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('opening a mailto link in the composer', () => {
  it('fills the recipient lines, subject and body', async () => {
    const opened = await store.openMailto(
      'mailto:ada@example.org?cc=grace@example.org&bcc=linus@example.org&subject=Hello%20there&body=Line%201%0A%0ALine%202',
    )

    expect(opened).toBe(true)
    expect(store.isComposerActive).toBe(true)
    expect(store.composerTo).toBe('ada@example.org')
    expect(store.composerCc).toBe('grace@example.org')
    expect(store.composerBcc).toBe('linus@example.org')
    expect(store.composerSubject).toBe('Hello there')
    expect(store.composerHtml).toBe('<p>Line 1</p><p>Line 2</p>')
    expect(store.composerTextArea).toBe('Line 1\n\nLine 2')
  })

  it('puts the body above the saved signature', async () => {
    store.signatureHtml = '<p>Regards, Ada</p>'

    await store.openMailto('mailto:ada@example.org?body=Hi')

    expect(store.composerHtml).toBe('<p>Hi</p><p><br></p><p><br></p><p>Regards, Ada</p>')
    expect(store.composerTextArea).toBe('Hi\n\nRegards, Ada')
  })

  it('escapes the body instead of inserting it as markup', async () => {
    await store.openMailto('mailto:ada@example.org?body=%3Cscript%3Ealert(1)%3C%2Fscript%3E')

    expect(store.composerHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(store.composerHtml).not.toContain('<script>')
  })

  it('keeps a draft being written as a tab in the window dock', async () => {
    store.openComposer()
    store.composerSubject = 'Quarterly numbers'
    store.composerTextArea = 'Some words.'
    store.composerHtml = '<p>Some words.</p>'

    await store.openMailto('mailto:ada@example.org?subject=New%20message')

    expect(store.composerSubject).toBe('New message')
    expect(store.dockTabs.some((tab) => tab.snapshot?.subject === 'Quarterly numbers')).toBe(true)
  })

  it('leaves the composer alone for a link that is not a mailto', async () => {
    expect(await store.openMailto('https://example.org')).toBe(false)
    expect(store.isComposerActive).toBe(false)
  })
})
