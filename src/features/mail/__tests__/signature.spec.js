import { describe, it, expect, beforeEach } from 'vitest'

import {
  appendSignature,
  clearLegacySignature,
  getLegacySignature,
  replySignatureEnabled,
  saveReplySignatureEnabled,
} from '../signature.js'

describe('signature storage', () => {
  beforeEach(() => localStorage.clear())

  it('returns an empty string when nothing is stored', () => {
    expect(getLegacySignature()).toBe('')
  })

  it('reads old browser data without changing it and removes it only after import', () => {
    localStorage.setItem('cookie-signature-html', '<p>Best<script>alert(1)</script></p>')
    expect(getLegacySignature()).toBe('<p>Best</p>')
    expect(localStorage.getItem('cookie-signature-html')).toContain('<script>')
    clearLegacySignature()
    expect(localStorage.getItem('cookie-signature-html')).toBeNull()
  })

  it('sanitizes on read, so a value planted directly in localStorage stays inert', () => {
    localStorage.setItem('cookie-signature-html', '<img src=x onerror="alert(1)"><p>Hi</p>')

    const signature = getLegacySignature()

    expect(signature).not.toContain('onerror')
    expect(signature).toContain('<p>Hi</p>')
  })

  it('pins signature links to a disowned new tab', () => {
    localStorage.setItem('cookie-signature-html', '<a href="https://example.com">site</a>')
    const stored = getLegacySignature()

    expect(stored).toContain('target="_blank"')
    expect(stored).toContain('rel="noopener noreferrer"')
  })
})

describe('reply signature', () => {
  beforeEach(() => localStorage.clear())

  it('remembers the choice per account and defaults to off', () => {
    expect(replySignatureEnabled('user-1')).toBe(false)
    saveReplySignatureEnabled('user-1', true)
    expect(replySignatureEnabled('user-1')).toBe(true)
    expect(replySignatureEnabled('user-2')).toBe(false)
    expect(replySignatureEnabled(null)).toBe(false)
  })

  it('appends the signature below the message in both parts', () => {
    expect(appendSignature({ html: '<p>Hi</p>', text: 'Hi\n' }, '<p>Best, Sam</p>')).toEqual({
      html: '<p>Hi</p><p><br></p><p>Best, Sam</p>',
      text: 'Hi\n\nBest, Sam',
    })
  })

  it('leaves a body alone when it already ends with the signature or there is none', () => {
    const signed = { html: '<p>Hi</p><p>Best, Sam</p>', text: 'Hi\n\nBest, Sam\n' }
    expect(appendSignature(signed, '<p>Best, Sam</p>')).toEqual(signed)
    expect(appendSignature({ html: '<p>Hi</p>', text: 'Hi' }, '')).toEqual({
      html: '<p>Hi</p>',
      text: 'Hi',
    })
  })
})
