import { describe, expect, it } from 'vitest'
import { actionSummaries, offeredActions, ruleActions } from '../ruleActions'

const lookups = {
  labels: [{ id: 'l1', name: 'Receipts' }],
  categories: [{ id: 'c1', name: 'Projects' }],
}

describe('rule actions', () => {
  it('summarises every action type', () => {
    expect(
      actionSummaries(
        [
          { type: 'apply_label', label_id: 'l1' },
          { type: 'mark_done' },
          { type: 'star' },
          { type: 'set_category', category_id: 'c1' },
          { type: 'snooze', days: 3 },
          { type: 'set_expiry', expiry_type: 'promotion' },
          { type: 'create_task', task_due: 'today' },
          { type: 'send_push' },
        ],
        lookups,
      ),
    ).toEqual([
      'Tag Receipts',
      'Done',
      'Star',
      'Category Projects',
      'Snooze 3d',
      'Expire as promotion',
      'Task',
      'Push',
    ])
  })

  it('names a deleted tag or category', () => {
    expect(
      actionSummaries(
        [
          { type: 'apply_label', label_id: 'gone' },
          { type: 'set_category', category_id: 'gone' },
        ],
        lookups,
      ),
    ).toEqual(['Tag Unknown label', 'Category Unknown category'])
  })

  it('reads a rule without actions from its legacy columns', () => {
    expect(ruleActions({ actions: [{ type: 'star' }] })).toEqual([{ type: 'star' }])
    expect(ruleActions({ action: 'apply_label', label_id: 'l1' })).toEqual([
      { type: 'apply_label', label_id: 'l1' },
    ])
    expect(ruleActions({ actions: [], action: 'mark_done', label_id: 'l1' })).toEqual([
      { type: 'apply_label', label_id: 'l1' },
      { type: 'mark_done' },
    ])
    expect(ruleActions({ action: 'mark_done', label_id: null })).toEqual([{ type: 'mark_done' }])
    expect(ruleActions({ action: 'apply_label', label_id: null })).toEqual([])
  })

  it('never offers an action the stand-in API would refuse', async () => {
    const { parseActions } = await import('../../../scripts/localApi/ruleActions.js')
    const labels = [
      { id: 'l1', name: 'A' },
      { id: 'l2', name: 'B' },
    ]
    const categories = [{ id: 'c1', name: 'C' }]
    const known = { labelIds: new Set(['l1', 'l2']), categoryIds: new Set(['c1']) }
    const filled = (type, actions) => {
      if (type === 'apply_label') {
        const used = actions.map((action) => action.label_id)
        return { type, label_id: labels.find((label) => !used.includes(label.id)).id }
      }
      if (type === 'set_category') return { type, category_id: 'c1' }
      if (type === 'snooze') return { type, days: 1 }
      if (type === 'set_expiry') return { type, expiry_type: 'code' }
      if (type === 'create_task') return { type, task_due: 'today' }
      return { type }
    }
    // Every list reachable through the add menu from a single tag is valid.
    const seen = new Set()
    const walk = (actions) => {
      const key = actions.map((action) => action.type).join()
      if (seen.has(key)) return
      seen.add(key)
      expect(parseActions(actions, known)).toEqual({ actions })
      for (const type of offeredActions(actions, { labels, categories }).types) {
        walk([...actions, filled(type, actions)])
      }
    }
    walk([{ type: 'apply_label', label_id: 'l1' }])
    expect(seen.size).toBeGreaterThan(50)
  })
})
