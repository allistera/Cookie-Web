import { describe, expect, it } from 'vitest'
import { isCompanyContact } from '../contactType'

describe('isCompanyContact', () => {
  it.each([
    ['Northwind Ltd.', 'a@example.org', null],
    ['City Tiles', 'uk@news.city-tiles.co.uk', null],
    ['Acme', 'team1@example.com', 'ACME'],
    [null, 'No-Reply@northwind.com', null],
    ['Updates', 'alerts+orders@example.com', null],
  ])('recognises an organisation or shared address for %s at %s', (name, address, company) => {
    expect(isCompanyContact({ name, address, company })).toBe(true)
  })

  it.each([
    ['Sam Patel', 'sam+orders@city-tiles.co.uk', 'City Tiles Ltd'],
    ['Léa Martin', 'lea.martin@example.com', 'Example'],
    ['Sky', 'sky@sky.com', null],
    [null, 'james.ward@northwind.test', null],
    ['jane@mail.example.com', 'jane@mail.example.com', null],
  ])(
    'keeps individuals and ambiguous contacts in People for %s at %s',
    (name, address, company) => {
      expect(isCompanyContact({ name, address, company })).toBe(false)
    },
  )
})
