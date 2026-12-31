import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'

import { useDocumentTabs } from '../useDocumentTabs'

const tab = (id, title, parentId = null) => ({ id, parentId, title, blocks: [] })

function setup(tabs) {
  const store = reactive({ openDoc: { id: 'd', tabs, blocks: [] }, scheduleContentSave: vi.fn() })
  let api
  mount({
    setup() {
      api = useDocumentTabs({
        store,
        route: { query: {} },
        editorComponent: ref(null),
        editorScroller: ref(null),
      })
      return () => null
    },
  })
  return { store, api }
}

afterEach(() => vi.restoreAllMocks())

describe('deleting a document tab', () => {
  const tabs = [tab('a', 'Plan'), tab('b', 'Notes'), tab('c', 'Ideas', 'b'), tab('d', 'Old', 'c')]

  it('changes nothing when the question is declined', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { store, api } = setup(tabs)
    await api.deleteTab('b')
    expect(confirm).toHaveBeenCalledOnce()
    expect(store.scheduleContentSave).not.toHaveBeenCalled()
  })

  it('names the tab and says how many subtabs go with it', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { store, api } = setup(tabs)
    await api.deleteTab('b')
    expect(confirm.mock.calls[0][0]).toContain('"Notes" and its 2 subtabs')
    expect(store.scheduleContentSave.mock.calls[0][1].tabs.map(({ id }) => id)).toEqual(['a'])
    await api.deleteTab('d')
    expect(confirm.mock.calls[1][0]).toContain('Delete tab "Old"?')
  })
})
