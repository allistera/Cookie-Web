import { describe, expect, it } from 'vitest'

import { searchQueryError } from '../searchQueryError'

describe('searchQueryError', () => {
  it('returns the message of an invalid_query answer', () => {
    const error = Object.assign(new Error('Close the bracket in the search query.'), {
      status: 400,
      body: { error: 'Close the bracket in the search query.', code: 'invalid_query' },
      userMessage: 'Close the bracket in the search query.',
    })
    expect(searchQueryError(error)).toBe('Close the bracket in the search query.')
  })

  it('is null for other failures', () => {
    expect(searchQueryError({ status: 400, body: { error: 'q is required' } })).toBeNull()
    expect(searchQueryError({ status: 503, body: { code: 'invalid_query' } })).toBeNull()
    expect(searchQueryError(new Error('offline'))).toBeNull()
    expect(searchQueryError(undefined)).toBeNull()
  })
})
