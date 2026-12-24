import { describe, it, expect } from 'vitest'
import { checkLinks } from '../impersonationLinks'
import { checkSender, differingLinkHosts } from '../impersonationGuard'

const contact = { name: 'Ana Taylor', address: 'ana@northwind.co.uk', familiar: true }
const contacts = [contact, { name: 'Ana Taylor', address: 'a@personal.test', familiar: true }]

describe('incoming sender comparisons', () => {
  it('compares the whole normalized display name and ignores the new entry for this very email', () => {
    const address = 'someone@outside.test'
    expect(
      checkSender(' ANa\u200b   Taylor ', address, [
        ...contacts,
        { name: 'Ana Taylor', address, familiar: false },
      ]),
    ).toEqual([{ kind: 'name', name: 'ANa Taylor', address, known: contact.address, others: 1 }])
  })
  it('keeps quiet about known alternate addresses, unrelated people and ambiguous names', () => {
    expect(checkSender('Ana Taylor', 'A@PERSONAL.TEST', contacts)).toEqual([])
    expect(checkSender('Ana', 'unknown@outside.test', contacts)).toEqual([])
    expect(checkSender('Support', 'new@outside.test', [{ ...contact, name: 'Support' }])).toEqual(
      [],
    )
    expect(
      checkSender('Ana Taylor', 'sender@outside.test', [{ ...contact, familiar: false }]),
    ).toEqual([])
    expect(checkSender('Ana Taylor', 'bad address', contacts)).toEqual([])
    expect(checkSender('Ana Taylor', 'someone@outside.test', [])).toEqual([])
  })
  it('uses only established addresses in the current account, even for a short domain', () => {
    const directory = [{ name: 'Ana Taylor', address: 'ana@msn.com', familiar: true }]
    const check = (entries) =>
      checkSender('Ana Taylor', 'ana@msm.com', entries).map((item) => item.kind)
    expect(check(directory)).toEqual(['name', 'domain'])
    expect(check([{ name: 'Ana Taylor', address: 'ana@msn.com' }])).toEqual([])
    expect(check(directory)).toEqual(['name', 'domain'])
  })
  it('does not normalize a different mailbox into a familiar address', () => {
    for (const local of ['a\u200bna', 'ａｎａ']) {
      const warnings = checkSender('Ana Taylor', local + '@northwind.co.uk', contacts)
      expect(warnings).toMatchObject([{ kind: 'name', known: contact.address }])
    }
  })
  it.each(['northwnd', 'northwiind', 'northw1nd', 'northwnid'])(
    'detects a single slip in %s even with a different mailbox',
    (domain) => {
      expect(checkSender('Billing', `other@${domain}.co.uk`, contacts)).toMatchObject([
        { kind: 'domain', domain: `${domain}.co.uk`, known: 'northwind.co.uk' },
      ])
    },
  )
  it('keeps both signals and recognizes familiar domains and common providers', () => {
    expect(checkSender('Ana Taylor', 'new@northwnd.co.uk', contacts).map((w) => w.kind)).toEqual([
      'name',
      'domain',
    ])
    expect(
      checkSender('Someone', 'news@northwnd.co.uk', [
        ...contacts,
        { address: 'me@northwnd.co.uk', familiar: true },
      ]),
    ).toEqual([])
    expect(checkSender('Someone', 'news@northwd.co.uk', contacts)).toEqual([])
    expect(checkSender('Someone', 'news@mail.com', contacts)).toEqual([])
    expect(checkSender('Someone', 'news@gmial.com', [])).toEqual([
      {
        kind: 'domain',
        domain: 'gmial.com',
        known: 'gmail.com',
        change: { prefix: 'gm', left: 'ia', right: 'ai', suffix: 'l.com' },
      },
    ])
  })
})

describe('displayed and destination sites', () => {
  it('pre-selects only links whose text shows another host', () => {
    expect(
      differingLinkHosts([
        { text: 'https://bank.com/login', host: 'bank.com.' },
        { text: 'View details', host: 'bank.com' },
        { text: 'https://bank.com', host: 'other.org' },
      ]),
    ).toEqual([{ shown: 'bank.com', actual: 'other.org', hasScheme: true }])
    expect(differingLinkHosts(null)).toEqual([])
  })
  it('shows only hostnames, deduplicates pairs and detects misleading subdomains', () => {
    expect(
      checkLinks([
        { text: 'Visit https://WWW.Example.com/account?q=123', host: 'www.example.com.other.org' },
        { text: 'www.example.com', host: 'www.example.com.other.org' },
        { text: 'Sign in at bank.co.uk.', host: 'bank-login.co.uk' },
        { text: 'https://my-site.github.io', host: 'other.github.io' },
      ]),
    ).toEqual([
      { shown: 'www.example.com', actual: 'www.example.com.other.org' },
      { shown: 'bank.co.uk', actual: 'bank-login.co.uk' },
      { shown: 'my-site.github.io', actual: 'other.github.io' },
    ])
  })
  it('compares IDNs in ASCII and warns for numeric destinations', () => {
    expect(checkLinks([{ text: 'bücher.de', host: 'xn--bcher-kva.de' }])).toEqual([])
    expect(checkLinks([{ text: 'https://shop.example/login', host: '192.0.2.1' }])).toEqual([
      { shown: 'shop.example', actual: '192.0.2.1' },
    ])
  })
  it('ignores normal navigation, file names, email addresses, malformed input, and aliases on one site', () => {
    expect(
      checkLinks([
        null,
        { text: 'View details', host: 'bank.com' },
        { text: 'receipt.pdf', host: 'storage.net' },
        { text: 'support@bank.com', host: 'mail.com' },
        { text: 'bank.com', host: '<a href="x">' },
        { text: 'shop.example.co.uk/buy', host: 'checkout.example.co.uk' },
        { text: 'https://bank.com/path/other.com', host: 'www.bank.com.' },
      ]),
    ).toEqual([])
    expect(checkLinks(null)).toEqual([])
  })
})
