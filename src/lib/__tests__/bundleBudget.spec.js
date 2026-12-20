import { describe, expect, it } from 'vitest'
import { lazyGraphBytes, staticGraphBytes } from '../../../scripts/bundleBudget.mjs'

const chunk = (code, imports = []) => ({ type: 'chunk', code, imports })

describe('startup bundle accounting', () => {
  it('includes shared imports once, terminates cycles, and excludes optional features', () => {
    const bundle = {
      entry: chunk('123', ['shared', 'other']),
      shared: chunk('12345', ['entry']),
      other: chunk('12', ['shared']),
      optional: chunk('x'.repeat(1000)),
    }
    expect(staticGraphBytes(bundle, 'entry')).toBe(10)
  })
})

describe('lazy chunk accounting', () => {
  it('counts only the chunks a lazy chunk adds to what the entry already loads', () => {
    const bundle = {
      entry: chunk('1'.repeat(100), ['vendor']),
      vendor: chunk('2'.repeat(50)),
      lazy: chunk('3'.repeat(7), ['entry', 'vendor', 'lazyShared']),
      lazyShared: chunk('4'.repeat(5), ['vendor', 'lazy']),
    }
    expect(staticGraphBytes(bundle, 'lazy')).toBe(162)
    expect(lazyGraphBytes(bundle, 'lazy', 'entry')).toBe(12)
  })

  it('leaves the entry itself at zero', () => {
    const bundle = { entry: chunk('123', ['vendor']), vendor: chunk('45') }
    expect(lazyGraphBytes(bundle, 'entry', 'entry')).toBe(0)
  })
})
