import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  openFollowUpDraft,
  requestFollowThrough,
  resolveRecipients,
  withDecisions,
} from '../meetingFollowThrough'

const header = (text, level = 2) => ({ type: 'header', data: { text, level } })
const paragraph = (text) => ({ type: 'paragraph', data: { text } })
const list = (items, style = 'unordered') => ({
  type: 'list',
  data: { style, meta: {}, items: items.map((content) => ({ content, meta: {}, items: [] })) },
})
const texts = (block) => block.data.items.map((item) => item.content)

afterEach(() => vi.unstubAllGlobals())

describe('withDecisions', () => {
  it('starts a Decisions section at the top of notes that have none', () => {
    const notes = [paragraph('We met.')]
    const result = withDecisions(notes, ['Launch in March.', 'Keep the name.'])
    expect(result[0]).toEqual({ ...header('Decisions'), id: expect.stringMatching(/^\w{10}$/) })
    expect(result[1].id).toMatch(/^\w{10}$/)
    expect(result[1].id).not.toBe(result[0].id)
    expect(texts(result[1])).toEqual(['Launch in March.', 'Keep the name.'])
    expect(result[2]).toBe(notes[0])
    expect(notes).toHaveLength(1)
  })

  it('adds to the list under an existing heading, without repeating what it holds', () => {
    const notes = [paragraph('Intro'), header('<b>Decisions</b>'), list(['Launch in March.'])]
    const result = withDecisions(notes, ['launch  in march.', 'Keep the name.'])
    expect(result).toHaveLength(3)
    expect(texts(result[2])).toEqual(['Launch in March.', 'Keep the name.'])
    expect(texts(notes[2])).toEqual(['Launch in March.'])
  })

  it('starts a list under a heading that has none of its own', () => {
    const notes = [header('Decisions'), paragraph('None yet.'), list(['A task'], 'checklist')]
    const result = withDecisions(notes, ['Keep the name.'])
    expect(result.map((block) => block.type)).toEqual(['header', 'list', 'paragraph', 'list'])
    expect(texts(result[1])).toEqual(['Keep the name.'])
  })

  it('writes a decision as text, never as markup', () => {
    const result = withDecisions([], ['Use <b>v2</b> & ship'])
    expect(texts(result[1])).toEqual(['Use &lt;b&gt;v2&lt;/b&gt; &amp; ship'])
  })

  it('returns the same blocks when there is nothing new to write', () => {
    const notes = [header('Decisions'), list(['Keep the name.'])]
    expect(withDecisions(notes, ['Keep the name.', '  '])).toBe(notes)
  })
})

describe('resolveRecipients', () => {
  const contacts = [
    { name: 'Priya Shah', address: 'Priya@Example.com' },
    { name: 'Coach Mike', address: 'mike@league.test' },
    { name: 'Sam Lee', address: 'sam@one.test' },
    { name: 'Sam Roe', address: 'sam@two.test' },
    { name: '', address: 'nobody@example.com' },
  ]

  it('finds an address by full name, or by a first name only one person has', () => {
    expect(resolveRecipients(['priya shah', 'Coach'], contacts)).toEqual({
      to: 'priya@example.com, mike@league.test',
      unmatched: [],
    })
  })

  it('leaves a name that fits nobody, or more than one person, for the writer', () => {
    expect(resolveRecipients(['Dana', 'Sam'], contacts)).toEqual({
      to: '',
      unmatched: ['Dana', 'Sam'],
    })
  })

  it('prefers the full name when a first name is shared', () => {
    expect(resolveRecipients(['Sam Lee'], contacts).to).toBe('sam@one.test')
  })

  it('keeps an address the notes gave, and lists nobody twice', () => {
    expect(resolveRecipients(['ana@example.org', 'Priya', 'Priya Shah', ' '], contacts)).toEqual({
      to: 'ana@example.org, priya@example.com',
      unmatched: [],
    })
  })

  it('works before any contacts have loaded', () => {
    expect(resolveRecipients(['Priya'], undefined)).toEqual({ to: '', unmatched: ['Priya'] })
  })
})

describe('requestFollowThrough', () => {
  const store = { authHeaders: async (extra) => ({ Authorization: 'Bearer t', ...extra }) }
  const document = { id: 'doc-1', title: 'Kick-off', blocks: [] }
  const answer = (body, ok = true, status = 200) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok, status, json: async () => body })),
    )
  const ask = () => requestFollowThrough(store, { document, signal: new AbortController().signal })

  it('sends the draft with today’s date and returns the suggestions', async () => {
    const result = { tasks: [{ title: 'Call Ana' }], decisions: ['Agreed.'], emails: [] }
    answer(result)
    expect(await ask()).toEqual(result)
    const [url, options] = fetch.mock.calls[0]
    expect(url).toMatch(/\/meeting-follow-through$/)
    const sent = JSON.parse(options.body)
    expect(sent.document).toEqual(document)
    expect(sent.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each([
    ['no lists', {}],
    ['a task without a title', { tasks: [{}], decisions: [], emails: [] }],
    ['a decision that is not text', { tasks: [], decisions: [7], emails: [] }],
    [
      'an email without recipients',
      { tasks: [], decisions: [], emails: [{ subject: 's', body: 'b' }] },
    ],
  ])('refuses an answer with %s', async (_name, body) => {
    answer(body)
    await expect(ask()).rejects.toThrow('could not be read')
  })

  it('passes on the Worker’s own words when it refuses', async () => {
    answer({ error: 'These notes are too long to read at once' }, false, 400)
    await expect(ask()).rejects.toThrow('These notes are too long to read at once')
  })

  it('refuses a document too large to send, without sending it', async () => {
    answer({})
    const large = {
      ...document,
      blocks: [{ type: 'paragraph', data: { text: 'x'.repeat(1024 * 1024) } }],
    }
    await expect(
      requestFollowThrough(store, { document: large, signal: new AbortController().signal }),
    ).rejects.toThrow('too large')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('openFollowUpDraft', () => {
  function mailbox(overrides = {}) {
    const mail = {
      composeOwnerSub: 'owner',
      composePreferencesLoaded: true,
      signatureHtml: '<p>Sam</p>',
      composerHtml: 'old',
      composerTo: 'old@example.com',
      composerSubject: 'Old',
      composerTextArea: 'old',
      loadComposePreferences: vi.fn(async () => {}),
      notify: vi.fn(),
      setComposerAside: vi.fn(() => {
        mail.composerHtml = ''
      }),
      openComposer: vi.fn(() => {
        if (mail.signatureHtml) mail.composerHtml = `<p><br></p>${mail.signatureHtml}`
      }),
      ...overrides,
    }
    return mail
  }
  const email = {
    to: 'mike@league.test',
    subject: 'Thursdays',
    body: 'Hi Mike,\n\nSee you <then>.',
  }

  it('sets what was being written aside and fills a new draft above the signature', async () => {
    const mail = mailbox()
    await openFollowUpDraft(mail, email)
    expect(mail.setComposerAside).toHaveBeenCalledBefore(mail.openComposer)
    expect(mail.composerTo).toBe('mike@league.test')
    expect(mail.composerSubject).toBe('Thursdays')
    expect(mail.composerHtml).toBe(
      '<p>Hi Mike,</p><p>See you &lt;then&gt;.</p><p><br></p><p>Sam</p>',
    )
    expect(mail.composerTextArea).toBe('Hi Mike,\n\nSee you <then>.\n\nSam')
  })

  it('waits for the signature to load, and says so when it cannot', async () => {
    const mail = mailbox({ composePreferencesLoaded: false, signatureHtml: '' })
    await openFollowUpDraft(mail, email)
    expect(mail.loadComposePreferences).toHaveBeenCalled()
    expect(mail.notify).toHaveBeenCalledWith(expect.stringContaining('signature'), 'error')
    expect(mail.composerHtml).toBe('<p>Hi Mike,</p><p>See you &lt;then&gt;.</p>')
  })
})
