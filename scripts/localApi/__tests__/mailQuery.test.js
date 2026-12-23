import { describe, expect, it } from 'vitest'

import { matchesMailQuery, planMailQuery, savedQueryError, usesFolder } from '../mailQuery.js'

const email = { words: ['invoice', 'shop'], starred: true }
const matchLeaf = (leaf) =>
  leaf.type === 'text' ? email.words.includes(leaf.value) : leaf.key === 'starred' && email.starred

/** @param {string} query */
const matches = (query) => {
  const plan = planMailQuery(query)
  if (!plan.ok) throw new Error(plan.error)
  return matchesMailQuery(plan.ast, matchLeaf)
}

describe('fixture mail query (mirror of the Worker parser)', () => {
  it('evaluates OR, NOT and grouping', () => {
    expect(matches('receipt OR invoice')).toBe(true)
    expect(matches('invoice -shop')).toBe(false)
    expect(matches('invoice NOT (receipt OR draft)')).toBe(true)
    expect(matches('is:starred !invoice | shop')).toBe(true)
  })

  it('reports errors the same way as the Worker', () => {
    expect(planMailQuery('invoice OR')).toEqual({
      ok: false,
      error: 'OR needs a search term on both sides.',
    })
    expect(planMailQuery('larger:big')).toEqual({
      ok: false,
      error: 'larger: needs a size such as 500K, 5M or 1G.',
    })
  })

  it('finds in: anywhere in the tree', () => {
    const plan = planMailQuery('a OR -in:done')
    expect(plan.ok && usesFolder(plan.ast)).toBe(true)
  })

  it('gives the legacy shape only for a plain AND of older operators', () => {
    expect(planMailQuery('budget tag:Work').simple).toEqual({
      text: 'budget',
      filters: { tag: 'Work' },
    })
    expect(planMailQuery('a OR b').simple).toBeNull()
  })
})

describe('fixture saved-view rules', () => {
  it.each(['from:a OR from:b', 'is:unread -tag:News', 'NOT invoice', 'larger:5M filename:pdf'])(
    'accepts %s',
    (query) => {
      expect(savedQueryError(query)).toBeNull()
    },
  )

  it.each([
    ['in:done', 'Choose the folder with the folder selector, not in:.'],
    ['re:meeting', 're: is not a supported saved-view operator.'],
    ['invoice OR', 'OR needs a search term on both sides.'],
  ])('rejects %s', (query, error) => {
    expect(savedQueryError(query)).toBe(error)
  })
})
