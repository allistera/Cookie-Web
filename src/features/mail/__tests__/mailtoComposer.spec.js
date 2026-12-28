import { describe, expect, it } from 'vitest'

import { parseMailtoComposer } from '../mailtoComposer'

describe('parseMailtoComposer', () => {
  it('reads recipients, cc, bcc, subject and body', () => {
    expect(
      parseMailtoComposer(
        'mailto:ada@example.org,grace@example.org?cc=linus@example.org&bcc=alan@example.org&subject=Hello%20there&body=Line%201%0A%0ALine%202',
      ),
    ).toEqual({
      to: 'ada@example.org, grace@example.org',
      cc: 'linus@example.org',
      bcc: 'alan@example.org',
      subject: 'Hello there',
      body: 'Line 1\n\nLine 2',
    })
  })

  it('accepts query recipients, uppercase headers and ignores unknown headers', () => {
    expect(
      parseMailtoComposer('MAILTO:?TO=ada@example.org&CC=grace@example.org&SUBJECT=Hi&x-ignored=1'),
    ).toEqual({
      to: 'ada@example.org',
      cc: 'grace@example.org',
      bcc: '',
      subject: 'Hi',
      body: '',
    })
  })

  it('keeps literal plus signs and decodes percent-encoded text', () => {
    expect(parseMailtoComposer('mailto:ada@example.org?body=C%2B%2B%20and%20C++')).toMatchObject({
      body: 'C++ and C++',
    })
  })

  it('accepts an empty mailto and rejects other schemes or overlong links', () => {
    expect(parseMailtoComposer('mailto:')).toEqual({
      to: '',
      cc: '',
      bcc: '',
      subject: '',
      body: '',
    })
    expect(parseMailtoComposer('https://example.org')).toBeNull()
    expect(parseMailtoComposer('not a link')).toBeNull()
    expect(parseMailtoComposer(`mailto:${'a'.repeat(40_000)}@example.org`)).toBeNull()
  })

  it('removes header line breaks and NUL characters', () => {
    const parsed = parseMailtoComposer(
      'mailto:ada%0D%0A@example.org?subject=%0D%0ABcc%3A%20evil%40example.org&body=a%00b%0D%0Ac',
    )
    expect(parsed).toEqual({
      to: 'ada @example.org',
      cc: '',
      bcc: '',
      subject: 'Bcc: evil@example.org',
      body: 'ab\nc',
    })
  })
})
