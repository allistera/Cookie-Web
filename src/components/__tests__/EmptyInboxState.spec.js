import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { compileStyle, parse } from '@vue/compiler-sfc'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import EmptyInboxState from '../EmptyInboxState.vue'

describe('EmptyInboxState', () => {
  it('renders the sleeping cookie illustration with default copy', () => {
    const wrapper = mount(EmptyInboxState)
    expect(wrapper.get('.empty-inbox-title').text()).toBe('No emails in your inbox.')
    expect(wrapper.get('.empty-inbox-subtitle').text()).toContain('Nothing to do here but nap.')
    expect(wrapper.find('svg.empty-inbox-art').exists()).toBe(true)
  })

  it('scopes the dark-theme shadow opacity rule to .empty-inbox-shadow rather than the whole document', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'EmptyInboxState.vue'), 'utf8')
    const { descriptor } = parse(source)
    const css = descriptor.styles
      .map(
        (style, index) =>
          compileStyle({
            source: style.content,
            filename: 'EmptyInboxState.vue',
            id: `data-v-test${index}`,
            scoped: Boolean(style.scoped),
          }).code,
      )
      .join('\n')

    expect(css).toMatch(/\[data-theme=['"]?dark['"]?\]\s+\.empty-inbox-shadow\[data-v-test0\]/)
    expect(css).not.toMatch(/\[data-theme=['"]?dark['"]?\]\s*\{/)
  })
})
