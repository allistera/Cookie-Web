import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DocumentOutlineIndicator from '../DocumentOutlineIndicator.vue'

describe('DocumentOutlineIndicator', () => {
  it('stays hidden when the active tab has fewer than two headings', () => {
    const wrapper = mount(DocumentOutlineIndicator, {
      props: {
        headings: [{ id: 'h1', level: 2, text: 'Only heading' }],
      },
    })
    expect(wrapper.find('.doc-outline-rail').exists()).toBe(false)
  })

  it('renders heading depth lines, marks the active heading, previews on hover, and emits open/jump', async () => {
    const wrapper = mount(DocumentOutlineIndicator, {
      props: {
        headings: [
          { id: 'h1', level: 1, text: 'Redesign' },
          { id: 'h2', level: 2, text: 'Done in Phases' },
          { id: 'h3', level: 3, text: 'Build first' },
        ],
        activeHeadingId: 'h2',
      },
    })

    const lines = wrapper.findAll('.doc-outline-line')
    expect(lines).toHaveLength(3)
    expect(lines[0].attributes('style')).toContain('--line-width: 18px')
    expect(lines[1].attributes('style')).toContain('--line-width: 12px')
    expect(lines[2].attributes('style')).toContain('--line-width: 8px')
    expect(lines[0].classes()).not.toContain('is-active')
    expect(lines[1].classes()).toContain('is-active')

    // Hovering opens the outline preview popover
    expect(wrapper.find('.doc-outline-popover').exists()).toBe(false)
    await wrapper.get('.doc-outline-anchor').trigger('mouseenter')
    const buttons = wrapper.findAll('.doc-outline-popover-btn')
    expect(buttons.map((btn) => btn.text())).toEqual(['Redesign', 'Done in Phases', 'Build first'])
    expect(buttons[1].attributes('aria-current')).toBe('location')

    // Clicking a heading jumps to it and closes the popover
    await buttons[2].trigger('click')
    expect(wrapper.emitted('jump-heading')[0][0]).toMatchObject({ id: 'h3', text: 'Build first' })
    expect(wrapper.find('.doc-outline-popover').exists()).toBe(false)

    // Clicking the lines trigger opens the document tabs list
    await wrapper.get('.doc-outline-trigger').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  it('highlights the first line when activeHeadingId is empty', () => {
    const wrapper = mount(DocumentOutlineIndicator, {
      props: {
        headings: [
          { id: 'h1', level: 2, text: 'First' },
          { id: 'h2', level: 2, text: 'Second' },
        ],
        activeHeadingId: '',
      },
    })
    const lines = wrapper.findAll('.doc-outline-line')
    expect(lines[0].classes()).toContain('is-active')
    expect(lines[1].classes()).not.toContain('is-active')
  })
})
