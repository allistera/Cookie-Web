// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { actionsFromLegacy, legacyColumns, parseActions, validTimeZone } from '../ruleActions.js'

const known = { labelIds: new Set(['l1', 'l2']), categoryIds: new Set(['c1']) }

describe('stand-in rule actions', () => {
  it('keeps only the keys a type uses', () => {
    const parsed = parseActions([{ type: 'snooze', days: 3, label_id: 'x' }], known)
    expect(parsed).toEqual({ actions: [{ type: 'snooze', days: 3 }] })
  })

  it('rejects forbidden pairs, duplicates and bad values', () => {
    const combined = { status: 400, error: 'Those actions cannot be combined' }
    expect(parseActions([{ type: 'mark_done' }, { type: 'snooze', days: 1 }], known)).toEqual(
      combined,
    )
    const invalid = { status: 400, error: 'A rule needs 1-10 valid actions' }
    expect(parseActions([], known)).toEqual(invalid)
    expect(parseActions([{ type: 'star' }, { type: 'star' }], known)).toEqual(combined)
    expect(parseActions([{ type: 'snooze', days: 31 }], known)).toEqual(invalid)
    expect(
      parseActions(
        [
          { type: 'apply_label', label_id: 'l1' },
          { type: 'apply_label', label_id: 'l1' },
        ],
        known,
      ),
    ).toEqual(combined)
  })

  it('rejects labels and categories the user does not own', () => {
    const unknown = { status: 400, error: 'Unknown label or category' }
    expect(parseActions([{ type: 'apply_label', label_id: 'nope' }], known)).toEqual(unknown)
    expect(parseActions([{ type: 'set_category', category_id: 'nope' }], known)).toEqual(unknown)
    expect(parseActions([{ type: 'set_category', category_id: 'c1' }], known).actions).toHaveLength(
      1,
    )
  })

  it('mirrors and translates the legacy fields', () => {
    expect(actionsFromLegacy('mark_done', null)).toEqual([{ type: 'mark_done' }])
    expect(actionsFromLegacy('apply_label', 'l1')).toEqual([
      { type: 'apply_label', label_id: 'l1' },
    ])
    expect(legacyColumns([{ type: 'star' }])).toEqual({ action: 'apply_label', label_id: null })
    expect(legacyColumns([{ type: 'apply_label', label_id: 'l2' }, { type: 'mark_done' }])).toEqual(
      { action: 'mark_done', label_id: 'l2' },
    )
  })

  it('takes a time zone as the Worker does', () => {
    expect(validTimeZone('Asia/Kolkata')).toBe('Asia/Kolkata')
    expect(validTimeZone('+05:30')).toBeNull()
    expect(validTimeZone('-05:00')).toBeNull()
    expect(validTimeZone(5)).toBeNull()
    expect(validTimeZone('Nowhere/Land')).toBeNull()
  })
})
