import { describe, expect, it } from 'vitest'
import { findSendWarnings } from '../sendChecks'

// A Wednesday; the 18th is a Friday.
const NOW = new Date(2026, 11, 16, 10)
const CONTACTS = [
  { name: 'Sarah Jones', address: 'sarah@acme.com' },
  { name: 'Robert Smith', address: 'robert@acme.com' },
  { name: 'Priya Patel', address: 'priya.patel@gmail.com' },
  { name: 'Acme Support', address: 'support@acme.com' },
  { name: null, address: 'jt42@example.org' },
]
const check = (message) =>
  findSendWarnings({ to: 'sarah@acme.com', subject: 'Hello', contacts: CONTACTS, ...message }, NOW)
const texts = (message) => check(message).map(({ text }) => text)
const kinds = (message) => check(message).map(({ kind }) => kind)

describe('missing attachments', () => {
  it.each([
    "I've attached the report.",
    'I’ve attached the report.',
    'I am attaching the report',
    'Please find attached the report.',
    'Please see attached.',
    'Hi Sarah,\n\nAttached is the report.',
    'The report is attached.',
    'Have a look at the attached report.',
    'Please find enclosed our quote.',
  ])('warns about %j', (text) => {
    expect(kinds({ text })).toEqual(['attachment'])
    expect(check({ text, attachments: [{ id: 'a' }] })).toEqual([])
  })

  it.each([
    'I am attached to this idea.',
    'The garage is attached to the house.',
    "I can't see the attachment, could you resend it?",
    'Did you see the attachment from Tom?',
    'Thanks for your attachment.',
    'Can you attach the report?',
    'There was no attachment.',
  ])('stays quiet about %j', (text) => {
    expect(check({ text })).toEqual([])
  })

  it('ignores quoted mail, a forwarded message and the signature', () => {
    const claim = '<p>Please find attached the report.</p>'
    expect(check({ html: `<p>Thanks!</p><blockquote>${claim}</blockquote>` })).toEqual([])
    expect(
      check({
        html: `<p>See below</p><p>---------- Forwarded message ----------<br>From: x</p>${claim}`,
      }),
    ).toEqual([])
    expect(check({ html: `<p>Thanks!</p>${claim}`, signatureHtml: claim })).toEqual([])
  })
})

describe('incorrect names', () => {
  it.each(['Tom', 'Sara', 'Tom Jones', 'Mr Brown'])('warns when greeting %s', (name) => {
    expect(kinds({ text: `Hi ${name},\nThanks` })).toEqual(['name'])
  })

  it('names who the message is really going to', () => {
    expect(texts({ html: '<p>Hi Tom,</p><p>Thanks</p>' })).toEqual([
      'You greet “Tom”, but this is going to Sarah Jones.',
    ])
  })

  it.each([
    'Hi Sarah,',
    'Hi Sarah 👋',
    'Dear Ms. Jones,',
    'Good morning Sarah Jones!',
    'Hi all,',
    'Hi there,',
    'Hello Acme team,',
    'Hi',
    'Hi Just checking in on this',
    'Hi sarah hope you are well',
    'Tom is joining us.',
  ])('accepts %j', (line) => {
    expect(check({ text: `${line}\nThanks` })).toEqual([])
  })

  it('accepts short names, accents and people on Cc', () => {
    expect(check({ to: 'robert@acme.com', text: 'Hi Bob,' })).toEqual([])
    expect(check({ to: 'robert@acme.com', text: 'Hi Rob,' })).toEqual([])
    expect(check({ cc: 'robert@acme.com', text: 'Hi Sarah and Rob,' })).toEqual([])
    const contacts = [{ name: 'Zoë Müller', address: 'zoe@acme.com' }]
    expect(check({ to: 'zoe@acme.com', contacts, text: 'Hi Zoe,' })).toEqual([])
  })

  it('warns only about the greeted person who is missing', () => {
    expect(texts({ text: 'Hi Sarah and Tom,' })).toEqual([
      'You greet “Tom”, but this is going to Sarah Jones.',
    ])
  })

  it('stays quiet when a recipient could be anyone', () => {
    for (const to of ['support@acme.com', 'jt42@example.org', 'stranger@example.org'])
      expect(check({ to, text: 'Hi Tom,' })).toEqual([])
    expect(check({ cc: 'jt42@example.org', text: 'Hi Tom,' })).toEqual([])
  })

  it('reads a name out of the address when there is no contact', () => {
    expect(kinds({ to: 'mary.brown@example.org', text: 'Hi Tom,' })).toEqual(['name'])
    expect(check({ to: 'm.brown@example.org', text: 'Hi Mary,' })).toEqual([])
  })
})

describe('conflicting dates', () => {
  it.each([
    ['See you Thursday 18 December', 'Friday, not a Thursday'],
    ['See you Thurs, December 18th', 'Friday, not a Thursday'],
    ['See you Thursday the 18th of December 2026', 'Friday, not a Thursday'],
    ['See you on 18 December (Thursday)', 'Friday, not a Thursday'],
    ['See you Thursday 2026-12-18', 'Friday, not a Thursday'],
  ])('checks the weekday in %j', (text, expected) => {
    expect(texts({ text })).toEqual([expect.stringContaining(expected)])
  })

  it.each([
    'See you Friday 18 December at 10am',
    'We met on Monday 5 October',
    'See you Monday 4 January',
    'Friday 18/12 works',
    'Friday 12/18 works',
    'Friday 18/12/26 works',
    'We are open Mon 24/7',
    'Option 2 may be better, and 10 march past',
    'Between 12 December and 19 December',
    'Dinner on December 18 10:30',
    'See you tomorrow (Thursday)',
    'See you tomorrow, 17 December',
    "I can't do tomorrow, Friday works",
    'Back on 29 February',
  ])('stays quiet about %j', (text) => {
    expect(check({ text })).toEqual([])
  })

  it('spots impossible and slash dates', () => {
    expect(texts({ text: 'Due 31 November' })).toEqual(['“31 November” is not a real date.'])
    expect(texts({ text: 'On 29 February 2027' })).toEqual([
      '“29 February 2027” is not a real date.',
    ])
    expect(kinds({ text: 'See you Monday 18/12' })).toEqual(['date'])
  })

  it('counts today and tomorrow from when the message goes out', () => {
    const text = 'See you tomorrow (Thursday)'
    expect(check({ text })).toEqual([])
    expect(texts({ text, sendAt: new Date(2026, 11, 17, 9).toISOString() })).toEqual([
      '“tomorrow (Thursday)” does not match: tomorrow will be Friday 18 December when this is sent.',
    ])
    expect(kinds({ text: 'See you tomorrow, 18 December' })).toEqual(['date'])
  })

  it('compares the subject with the message', () => {
    const message = { subject: 'Lunch 18 December', text: 'Are you free on 19 December?' }
    expect(texts(message)).toEqual([
      'The subject says “18 December” but the message says “19 December”.',
    ])
    expect(check({ ...message, subject: 'Re: Lunch 18 December' })).toEqual([])
    expect(check({ ...message, text: 'Please reply by 17 December' })).toEqual([])
    expect(check({ ...message, text: 'The 18th December, or 19 December?' })).toEqual([])
  })
})

describe('unintended recipients', () => {
  const text = 'Hello'
  it.each([
    ['someone@gmial.com', 'someone@gmail.com'],
    ['someone@hotmail.co', 'someone@hotmail.com'],
    ['sarah@acmee.com', 'sarah@acme.com'],
    ['priya.patle@gmail.com', 'priya.patel@gmail.com'],
  ])('offers %s as a slip for %s', (to, intended) => {
    expect(texts({ to, text })).toEqual([`${to} looks like a slip for ${intended}.`])
  })

  it('leaves real neighbours alone', () => {
    const contacts = [{ address: 'desk1@acme.com' }, { address: 'jo@acme.com' }]
    for (const to of ['desk2@acme.com', 'joe@acme.com', 'someone@ymail.com', 'a@mail.com'])
      expect(check({ to, contacts, text })).toEqual([])
    expect(check({ to: 'sarahh@acme.com, sarah@acme.com', text })).toEqual([])
  })

  it('points out the one person outside the organisation', () => {
    const to = 'sarah@acme.com, robert@uk.acme.com'
    expect(texts({ to, bcc: 'priya.patel@gmail.com', text })).toEqual([
      'priya.patel@gmail.com is the only recipient outside acme.com.',
    ])
    expect(check({ to, text })).toEqual([])
    expect(check({ to: 'sarah@acme.com, priya.patel@gmail.com', text })).toEqual([])
    expect(check({ to, bcc: 'Me@Home.org', self: 'me@home.org', text })).toEqual([])
  })

  it('accepts people already in the conversation', () => {
    const message = {
      to: 'sarah@acme.com, robert@acme.com, priya.patel@gmail.com',
      isReply: true,
      text,
    }
    expect(check({ ...message, participants: ['Priya.Patel@gmail.com'] })).toEqual([])
    expect(check(message)).toEqual([])
    expect(kinds({ ...message, participants: ['sarah@acme.com'] })).toEqual(['recipient'])
  })
})
