import { describe, expect, it } from 'vitest'

import {
  MAX_DOCUMENT_PROPERTIES,
  MAX_PROPERTY_LIST_ITEMS,
  MAX_PROPERTY_LIST_ITEM_LENGTH,
  MAX_PROPERTY_NAME_LENGTH,
  MAX_PROPERTY_TEXT_LENGTH,
  PROPERTY_TYPES,
  createProperty,
  moveProperty,
  propertyValueFromInput,
} from '../documentProperties'

describe('document property types', () => {
  it('offers text, number, date, checkbox and list, in that order', () => {
    expect(PROPERTY_TYPES.map(({ type, label }) => [type, label])).toEqual([
      ['text', 'Text'],
      ['number', 'Number'],
      ['date', 'Date'],
      ['checkbox', 'Checkbox'],
      ['list', 'List'],
    ])
    for (const { icon } of PROPERTY_TYPES) expect(icon).toMatch(/^[a-z_]+$/)
  })

  it('uses the limits the Worker enforces', () => {
    expect([
      MAX_DOCUMENT_PROPERTIES,
      MAX_PROPERTY_NAME_LENGTH,
      MAX_PROPERTY_TEXT_LENGTH,
      MAX_PROPERTY_LIST_ITEMS,
      MAX_PROPERTY_LIST_ITEM_LENGTH,
    ]).toEqual([30, 60, 2000, 20, 100])
  })
})

describe('createProperty', () => {
  it('starts each type unnamed and empty', () => {
    expect(createProperty('text')).toMatchObject({ name: '', type: 'text', value: '' })
    expect(createProperty('number')).toMatchObject({ name: '', type: 'number', value: null })
    expect(createProperty('date')).toMatchObject({ name: '', type: 'date', value: null })
    expect(createProperty('checkbox')).toMatchObject({ name: '', type: 'checkbox', value: false })
    expect(createProperty('list')).toMatchObject({ name: '', type: 'list', value: [] })
  })

  it('gives every property its own id, in the form the Worker accepts', () => {
    const first = createProperty('text')
    const second = createProperty('text')
    expect(first.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(second.id).not.toBe(first.id)
  })

  it('gives every list its own array', () => {
    expect(createProperty('list').value).not.toBe(createProperty('list').value)
  })
})

describe('propertyValueFromInput', () => {
  it('reads a number, and nothing from a half-typed one', () => {
    expect(propertyValueFromInput('number', '1.5')).toBe(1.5)
    expect(propertyValueFromInput('number', '-3')).toBe(-3)
    expect(propertyValueFromInput('number', '0')).toBe(0)
    for (const raw of ['', '   ', '-', '1e', 'abc', '1,5', 'Infinity', 'NaN']) {
      expect(propertyValueFromInput('number', raw)).toBeNull()
    }
  })

  it('reads nothing from a year still being typed, or typed with two digits', () => {
    // A date field reports 0002, 0020 and 0202 on the way to 2026, and 0026
    // when someone types 24/12/26. The Worker refuses a year below 100, and
    // a refused property stops every later save of the document.
    for (const typed of ['0002-12-24', '0020-12-24', '0202-12-24', '0026-12-24', '0000-01-01']) {
      expect(propertyValueFromInput('date', typed)).toBeNull()
    }
    expect(propertyValueFromInput('date', '1000-01-01')).toBe('1000-01-01')
  })

  it('reads a date, and nothing from a cleared or partial field', () => {
    expect(propertyValueFromInput('date', '2026-12-24')).toBe('2026-12-24')
    expect(propertyValueFromInput('date', '')).toBeNull()
    expect(propertyValueFromInput('date', '2026-12')).toBeNull()
  })

  it('reads a checkbox as a boolean', () => {
    expect(propertyValueFromInput('checkbox', true)).toBe(true)
    expect(propertyValueFromInput('checkbox', false)).toBe(false)
  })

  it('keeps text as typed, up to the limit', () => {
    expect(propertyValueFromInput('text', ' Sam ')).toBe(' Sam ')
    expect(propertyValueFromInput('text', 't'.repeat(2500))).toHaveLength(2000)
  })
})

describe('moveProperty', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const ids = (properties) => properties.map((property) => property.id)

  it('moves a property up or down by one', () => {
    expect(ids(moveProperty(list, 'b', -1))).toEqual(['b', 'a', 'c'])
    expect(ids(moveProperty(list, 'b', 1))).toEqual(['a', 'c', 'b'])
  })

  it('leaves the order alone at either end, and for an unknown id', () => {
    expect(ids(moveProperty(list, 'a', -1))).toEqual(['a', 'b', 'c'])
    expect(ids(moveProperty(list, 'c', 1))).toEqual(['a', 'b', 'c'])
    expect(ids(moveProperty(list, 'missing', 1))).toEqual(['a', 'b', 'c'])
  })

  it('returns a new array and never reorders the one it was given', () => {
    const moved = moveProperty(list, 'b', -1)
    expect(moved).not.toBe(list)
    expect(ids(list)).toEqual(['a', 'b', 'c'])
  })
})
