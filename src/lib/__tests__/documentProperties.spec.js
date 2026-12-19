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
  readDocumentProperties,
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

describe('readDocumentProperties', () => {
  it('reads a document with no properties as an empty list', () => {
    expect(readDocumentProperties(null)).toEqual([])
    expect(readDocumentProperties({})).toEqual([])
    expect(readDocumentProperties({ properties: null })).toEqual([])
    expect(readDocumentProperties({ properties: 'x' })).toEqual([])
  })

  it('copies the list, so editing it never changes the document it came from', () => {
    const doc = { properties: [{ id: 'a', name: 'People', type: 'list', value: ['Sam'] }] }
    const properties = readDocumentProperties(doc)
    expect(properties).toEqual(doc.properties)
    properties[0].value.push('Alex')
    properties[0].name = 'Team'
    expect(doc.properties).toEqual([{ id: 'a', name: 'People', type: 'list', value: ['Sam'] }])
  })
})
