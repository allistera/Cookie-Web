import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import LinkAutocomplete from '../LinkAutocomplete.vue'

const items = [
  { type: 'document', id: 'd1', date: null, title: 'Plan', hint: '', projectId: null },
  {
    type: 'email',
    id: 'm1',
    date: null,
    title: 'Notes',
    hint: 'Ana · Fri 18 Dec',
    projectId: null,
  },
  {
    type: 'event',
    id: 'e1',
    date: '2026-12-21',
    title: 'Standup',
    hint: 'Mon 21 Dec · 09:30',
    projectId: null,
  },
]

const key = (name, extra = {}) => ({ key: name, isComposing: false, ...extra })

describe('LinkAutocomplete', () => {
  it('groups rows under headings with hints', () => {
    const wrapper = mount(LinkAutocomplete, { props: { items } })
    expect(wrapper.findAll('h3').map((heading) => heading.text())).toEqual([
      'Documents',
      'Emails',
      'Events',
    ])
    expect(wrapper.text()).toContain('Ana · Fri 18 Dec')
    expect(wrapper.find('.link-autocomplete-row.active').text()).toContain('Plan')
  })

  it('moves with the arrows, wrapping, and picks with Enter or Tab', () => {
    const wrapper = mount(LinkAutocomplete, { props: { items } })
    expect(wrapper.vm.handleKey(key('ArrowDown'))).toBe(true)
    expect(wrapper.vm.handleKey(key('ArrowDown'))).toBe(true)
    expect(wrapper.vm.handleKey(key('Enter'))).toBe(true)
    expect(wrapper.emitted('pick')[0]).toEqual([items[2]])
    wrapper.vm.handleKey(key('ArrowDown'))
    expect(wrapper.vm.handleKey(key('Tab'))).toBe(true)
    expect(wrapper.emitted('pick')[1]).toEqual([items[0]])
    wrapper.vm.handleKey(key('ArrowUp'))
    wrapper.vm.handleKey(key('Enter'))
    expect(wrapper.emitted('pick')[2]).toEqual([items[2]])
  })

  it('closes on Escape and leaves other keys to the editor', () => {
    const wrapper = mount(LinkAutocomplete, { props: { items } })
    expect(wrapper.vm.handleKey(key('Escape'))).toBe(true)
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.vm.handleKey(key('a'))).toBe(false)
    expect(wrapper.vm.handleKey(key('Enter', { isComposing: true }))).toBe(false)
  })

  it('lets Enter through when there is nothing to pick', () => {
    const wrapper = mount(LinkAutocomplete, { props: { items: [], loading: true } })
    expect(wrapper.text()).toContain('Searching…')
    expect(wrapper.vm.handleKey(key('Enter'))).toBe(false)
    expect(wrapper.vm.handleKey(key('ArrowDown'))).toBe(false)
    expect(wrapper.vm.handleKey(key('ArrowUp'))).toBe(false)
    expect(wrapper.emitted('pick')).toBeUndefined()
  })

  it('shows No matches once loaded empty, and picks a clicked row', async () => {
    const wrapper = mount(LinkAutocomplete, { props: { items: [], loading: false } })
    expect(wrapper.text()).toContain('No matches')
    await wrapper.setProps({ items })
    await wrapper.findAll('.link-autocomplete-row')[1].trigger('click')
    expect(wrapper.emitted('pick')[0]).toEqual([items[1]])
  })

  it('resets the highlight when the items change', async () => {
    const wrapper = mount(LinkAutocomplete, { props: { items } })
    wrapper.vm.handleKey(key('ArrowDown'))
    await wrapper.setProps({ items: [...items] })
    wrapper.vm.handleKey(key('Enter'))
    expect(wrapper.emitted('pick')[0]).toEqual([items[0]])
  })

  it('sits under the caret', () => {
    const wrapper = mount(LinkAutocomplete, {
      props: { items, anchorRect: { left: 120, top: 40, bottom: 60 } },
    })
    expect(wrapper.attributes('style')).toContain('left: 120px')
    expect(wrapper.attributes('style')).toContain('top: 64px')
  })
})
