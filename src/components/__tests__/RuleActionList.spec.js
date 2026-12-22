import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import RuleActionList from '../RuleActionList.vue'

const LABELS = [
  { id: 'l1', name: 'Receipts' },
  { id: 'l2', name: 'Finance' },
]
const CATEGORIES = [{ id: 'c1', name: 'Projects' }]

// v-model through the real emit: each update is fed back as the new value.
function mountList(actions, props = {}) {
  const wrapper = mount(RuleActionList, {
    props: {
      modelValue: actions,
      labels: LABELS,
      categories: CATEGORIES,
      ...props,
      'onUpdate:modelValue': (value) => wrapper.setProps({ modelValue: value }),
    },
  })
  return wrapper
}

const offered = (wrapper) =>
  wrapper
    .findAll('[aria-label="Add action"] option')
    .filter((option) => option.element.value)
    .map((option) => option.text())

const add = (wrapper, type) => wrapper.get('[aria-label="Add action"]').setValue(type)
const types = (wrapper) => wrapper.props('modelValue').map((action) => action.type)

describe('RuleActionList', () => {
  it('offers every action for a rule that only tags', () => {
    const wrapper = mountList([{ type: 'apply_label', label_id: 'l1' }])
    expect(offered(wrapper)).toEqual([
      'Add tag',
      'Mark done',
      'Star',
      'Set category',
      'Snooze',
      'Set expiry',
      'Create task',
      'Send push',
    ])
    expect(wrapper.text()).not.toContain("Some actions can't be combined")
  })

  it('add menu hides actions that cannot combine', async () => {
    const wrapper = mountList([{ type: 'apply_label', label_id: 'l1' }])
    await add(wrapper, 'mark_done')
    expect(types(wrapper)).toEqual(['apply_label', 'mark_done'])
    expect(offered(wrapper)).toEqual([
      'Add tag',
      'Star',
      'Set category',
      'Set expiry',
      'Create task',
    ])
    expect(wrapper.text()).toContain("Some actions can't be combined with ones already added.")
    // The menu goes back to its prompt, ready for the next pick.
    expect(wrapper.get('[aria-label="Add action"]').element.value).toBe('')
  })

  it('hides expiry after star, and star and push after snooze', async () => {
    const wrapper = mountList([{ type: 'star' }])
    expect(offered(wrapper)).not.toContain('Set expiry')
    await wrapper.setProps({ modelValue: [{ type: 'snooze', days: 2 }] })
    expect(offered(wrapper)).not.toContain('Mark done')
    expect(offered(wrapper)).not.toContain('Send push')
    expect(offered(wrapper)).not.toContain('Set expiry')
    expect(offered(wrapper)).toContain('Star')
  })

  it('second category not offered', async () => {
    const wrapper = mountList([{ type: 'apply_label', label_id: 'l1' }])
    await add(wrapper, 'set_category')
    expect(wrapper.props('modelValue')[1]).toEqual({ type: 'set_category', category_id: '' })
    expect(offered(wrapper)).not.toContain('Set category')
    await wrapper.get('[aria-label="Action 2 category"]').setValue('c1')
    expect(wrapper.props('modelValue')[1]).toEqual({ type: 'set_category', category_id: 'c1' })
    // Only a duplicate is hidden, so there is no combination hint.
    expect(wrapper.text()).not.toContain("Some actions can't be combined")
  })

  it('offers no category without categories and no tag once every tag is used', () => {
    const wrapper = mountList(
      [
        { type: 'apply_label', label_id: 'l1' },
        { type: 'apply_label', label_id: 'l2' },
      ],
      { categories: [] },
    )
    expect(offered(wrapper)).not.toContain('Add tag')
    expect(offered(wrapper)).not.toContain('Set category')
  })

  it('each tag picker leaves out the tags other rows use', () => {
    const wrapper = mountList([
      { type: 'apply_label', label_id: 'l1' },
      { type: 'apply_label', label_id: '' },
    ])
    const names = (index) =>
      wrapper
        .findAll(`[aria-label="Action ${index} tag"] option`)
        .filter((option) => option.element.value)
        .map((option) => option.text())
    expect(names(1)).toEqual(['Receipts', 'Finance'])
    expect(names(2)).toEqual(['Finance'])
  })

  it('offers nothing at ten actions', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ type: 'apply_label', label_id: `x${i}` }))
    const labels = many.map((action) => ({ id: action.label_id, name: action.label_id }))
    const wrapper = mountList(many, { labels: [...labels, { id: 'spare', name: 'Spare' }] })
    expect(wrapper.find('[aria-label="Add action"]').exists()).toBe(false)
  })

  it('remove action', async () => {
    const wrapper = mountList([{ type: 'apply_label', label_id: 'l1' }, { type: 'star' }])
    await wrapper.get('[aria-label="Remove action 1"]').trigger('click')
    expect(wrapper.props('modelValue')).toEqual([{ type: 'star' }])
    // A rule keeps at least one action.
    expect(wrapper.get('[aria-label="Remove action 1"]').element.disabled).toBe(true)
  })

  it('snooze days clamp to 1–30', async () => {
    const wrapper = mountList([{ type: 'apply_label', label_id: 'l1' }])
    await add(wrapper, 'snooze')
    expect(wrapper.props('modelValue')[1]).toEqual({ type: 'snooze', days: 1 })
    expect(wrapper.text()).toContain('for')
    expect(wrapper.text()).toContain('days, until 8am')
    const days = wrapper.get('[aria-label="Action 2 snooze days"]')
    await days.setValue('45')
    await days.trigger('change')
    expect(wrapper.props('modelValue')[1].days).toBe(30)
    await days.setValue('0')
    await days.trigger('change')
    expect(wrapper.props('modelValue')[1].days).toBe(1)
    await days.setValue('7.6')
    await days.trigger('change')
    expect(wrapper.props('modelValue')[1].days).toBe(8)
    await days.setValue('')
    await days.trigger('change')
    expect(wrapper.props('modelValue')[1].days).toBe(1)
    expect(days.element.value).toBe('1')
  })

  it('sets expiry and task parameters with defaults', async () => {
    const wrapper = mountList([{ type: 'apply_label', label_id: 'l1' }])
    await add(wrapper, 'set_expiry')
    await add(wrapper, 'create_task')
    expect(wrapper.props('modelValue').slice(1)).toEqual([
      { type: 'set_expiry', expiry_type: 'promotion' },
      { type: 'create_task', task_due: 'today' },
    ])
    expect(
      wrapper.findAll('[aria-label="Action 2 expiry type"] option').map((option) => [
        option.element.value,
        option.text(),
      ]),
    ).toEqual([
      ['code', 'Verification code'],
      ['promotion', 'Promotion'],
      ['other', 'Short-lived'],
    ])
    await wrapper.get('[aria-label="Action 2 expiry type"]').setValue('code')
    await wrapper.get('[aria-label="Action 3 task due"]').setValue('none')
    expect(wrapper.props('modelValue').slice(1)).toEqual([
      { type: 'set_expiry', expiry_type: 'code' },
      { type: 'create_task', task_due: 'none' },
    ])
  })

  it('says when the chosen expiry type is off in Settings', async () => {
    // Named as Settings → Email expiry names the type.
    const hint =
      "Verification code expiry is off in Settings → Email expiry, so this won't delete anything."
    const wrapper = mountList([{ type: 'set_expiry', expiry_type: 'code' }], {
      expiry: { code: { enabled: false, days: 2 }, promotion: { enabled: true, days: 7 } },
    })
    expect(wrapper.text()).toContain(hint)
    await wrapper.get('[aria-label="Action 1 expiry type"]').setValue('promotion')
    expect(wrapper.text()).not.toContain('expiry is off')
    // Without the owner's settings there is nothing to say.
    await wrapper.setProps({
      expiry: null,
      modelValue: [{ type: 'set_expiry', expiry_type: 'code' }],
    })
    expect(wrapper.text()).not.toContain('expiry is off')
  })

  it('names each row after its action', () => {
    const wrapper = mountList([
      { type: 'apply_label', label_id: 'l1' },
      { type: 'star' },
      { type: 'send_push' },
    ])
    expect(wrapper.findAll('.rule-action-name').map((name) => name.text())).toEqual([
      'Add tag',
      'Star',
      'Send push',
    ])
  })
})
