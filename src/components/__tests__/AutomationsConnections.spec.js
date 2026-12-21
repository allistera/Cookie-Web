import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'

import AutomationsConnections from '../AutomationsConnections.vue'
import { CONNECTION_GROUPS } from '../../features/automations/automationConnections'
import { MATERIAL_SYMBOL_NAMES } from '../../lib/iconFont'

function mountDirectory() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:path(.*)*', component: { template: '<div />' } }],
  })
  return mount(AutomationsConnections, { global: { plugins: [router] } })
}

const groupTitles = (wrapper) => wrapper.findAll('h2').map((heading) => heading.text())
const cardTitles = (wrapper) => wrapper.findAll('.gallery-card-title').map((title) => title.text())

describe('automation connections', () => {
  it('names every connection once and only uses icons that exist', () => {
    const connections = CONNECTION_GROUPS.flatMap((group) => group.connections)
    const ids = connections.map((connection) => connection.id)

    expect(new Set(ids).size).toBe(ids.length)
    for (const connection of connections) {
      expect(connection.title).not.toBe('')
      expect(connection.description).not.toBe('')
      expect(connection.to).toEqual({
        path: '/automations/connection',
        query: { id: connection.id },
      })
      expect(connection.icons.length).toBeGreaterThan(0)
      for (const { icon } of connection.icons) expect(MATERIAL_SYMBOL_NAMES).toContain(icon)
    }
  })
})

describe('AutomationsConnections', () => {
  it('lists the built-in Cookie connection and Todoist, leading to their details', () => {
    const wrapper = mountDirectory()

    expect(wrapper.get('h1').text()).toBe('Connections')
    expect(groupTitles(wrapper)).toEqual(['Built in', 'Productivity'])
    expect(cardTitles(wrapper)).toEqual(['Cookie', 'Todoist'])
    const [cookie, card] = wrapper.findAll('.gallery-card')
    expect(cookie.attributes('href')).toBe('/automations/connection?id=cookie')
    expect(card.attributes('href')).toBe('/automations/connection?id=todoist')
    expect(card.get('.gallery-app').attributes('title')).toBe('Todoist')
    expect(card.get('.gallery-author').text()).toBe('By Cookie')
    // One card fits in the row, so there is nothing more to show.
    expect(wrapper.find('.gallery-see-all').exists()).toBe(false)
  })

  it('narrows the directory as the search box is typed in, and says when nothing matches', async () => {
    const wrapper = mountDirectory()
    const search = wrapper.get('.gallery-search input')

    await search.setValue('todoist projects')
    expect(cardTitles(wrapper)).toEqual(['Todoist'])
    expect(wrapper.find('.gallery-empty').exists()).toBe(false)

    await search.setValue('  nothing like this ')
    expect(groupTitles(wrapper)).toEqual([])
    expect(wrapper.get('.gallery-empty').text()).toBe('No connections match “nothing like this”.')
  })
})
