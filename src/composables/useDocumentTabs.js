import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  addDocumentTab,
  DEFAULT_TAB_ID,
  primaryTabBlocks,
  removeDocumentTab,
  renameDocumentTab,
  resolveDocumentTabs,
  updateDocumentTabBlocks,
} from '../features/documents/documentTabs'

/**
 * Manages active tab selection, tab CRUD mutations, heading outline tracking,
 * and tab-aware save payloads for the currently open document.
 */
export function useDocumentTabs({ store, route, editorComponent, editorScroller }) {
  const tabsMapOpen = ref(
    !globalThis.matchMedia || !globalThis.matchMedia('(max-width: 1024px)').matches,
  )
  const activeTabId = ref(DEFAULT_TAB_ID)
  const activeHeadings = ref([])
  const activeHeadingId = ref('')

  const docTabs = computed(() => (store.openDoc ? resolveDocumentTabs(store.openDoc) : []))
  const activeTab = computed(
    () => docTabs.value.find((tab) => tab.id === activeTabId.value) ?? docTabs.value[0] ?? null,
  )
  const activeTabBlocks = computed(() => activeTab.value?.blocks ?? store.openDoc?.blocks ?? [])

  watch(
    () => store.openDoc?.id,
    () => {
      const tabs = docTabs.value
      const requested = Array.isArray(route.query.tab) ? route.query.tab[0] : route.query.tab
      activeTabId.value =
        requested && tabs.some((tab) => tab.id === requested)
          ? String(requested)
          : (tabs[0]?.id ?? DEFAULT_TAB_ID)
      activeHeadings.value = []
      activeHeadingId.value = ''
    },
    { immediate: true },
  )

  watch(docTabs, (tabs) => {
    if (tabs.length && !tabs.some((tab) => tab.id === activeTabId.value)) {
      activeTabId.value = tabs[0].id
    }
  })

  let headingScrollFrame = null

  function updateActiveHeading() {
    if (activeHeadings.value.length < 2) {
      activeHeadingId.value = ''
      return
    }
    const top = editorScroller.value?.getBoundingClientRect().top ?? 0
    activeHeadingId.value = editorComponent.value?.activeHeadingIdAt?.(top) ?? ''
  }

  function onEditorHeadings(headings) {
    activeHeadings.value = headings
    updateActiveHeading()
  }

  function scheduleActiveHeadingUpdate() {
    if (headingScrollFrame !== null) return
    headingScrollFrame = requestAnimationFrame(() => {
      headingScrollFrame = null
      updateActiveHeading()
    })
  }

  onBeforeUnmount(() => {
    if (headingScrollFrame !== null) {
      cancelAnimationFrame(headingScrollFrame)
      headingScrollFrame = null
    }
  })

  function jumpToHeading(heading) {
    activeHeadingId.value = heading.id ?? ''
    editorComponent.value?.scrollToHeading?.(heading)
  }

  async function selectDocumentTab(tabId) {
    if (tabId === activeTabId.value) return
    if (!docTabs.value.some((tab) => tab.id === tabId)) return
    await editorComponent.value?.flushPendingBlocks?.()
    activeTabId.value = tabId
    activeHeadings.value = []
    activeHeadingId.value = ''
  }

  async function persistTabsChange(nextTabs, nextActiveId = activeTabId.value) {
    const doc = store.openDoc
    if (!doc) return
    const blocks = primaryTabBlocks(nextTabs)
    store.scheduleContentSave(doc.id, { blocks, tabs: nextTabs })
    if (nextActiveId !== activeTabId.value) {
      activeTabId.value = nextActiveId
      activeHeadings.value = []
      activeHeadingId.value = ''
    }
  }

  async function addTab(parentId = null) {
    if (!store.openDoc) return
    await editorComponent.value?.flushPendingBlocks?.()
    const id = crypto.randomUUID()
    const nextTabs = addDocumentTab(docTabs.value, { id, parentId })
    if (nextTabs === docTabs.value) return
    await persistTabsChange(nextTabs, id)
  }

  async function renameTab({ id, title }) {
    if (!store.openDoc) return
    await editorComponent.value?.flushPendingBlocks?.()
    const nextTabs = renameDocumentTab(docTabs.value, id, title)
    if (nextTabs === docTabs.value) return
    await persistTabsChange(nextTabs, activeTabId.value)
  }

  async function deleteTab(tabId) {
    const doomed = docTabs.value.find((tab) => tab.id === tabId)
    if (!store.openDoc || !doomed) return
    const subtabs = docTabs.value.length - removeDocumentTab(docTabs.value, tabId).length - 1
    const others = subtabs > 0 ? ` and its ${subtabs} subtab${subtabs === 1 ? '' : 's'}` : ''
    if (
      !window.confirm(
        `Delete tab "${doomed.title}"${others}?\n\nEverything written there goes too. This action cannot be undone.`,
      )
    )
      return
    await editorComponent.value?.flushPendingBlocks?.()
    const nextTabs = removeDocumentTab(docTabs.value, tabId)
    if (nextTabs === docTabs.value) return
    const nextActive = nextTabs.some((tab) => tab.id === activeTabId.value)
      ? activeTabId.value
      : nextTabs[0].id
    await persistTabsChange(nextTabs, nextActive)
  }

  function blocksPayloadForTab(id, blocks, tabId = activeTabId.value) {
    if (
      store.openDoc?.id === id &&
      Array.isArray(store.openDoc.tabs) &&
      store.openDoc.tabs.length > 0
    ) {
      const nextTabs = updateDocumentTabBlocks(docTabs.value, tabId, blocks)
      return { blocks: primaryTabBlocks(nextTabs), tabs: nextTabs }
    }
    return { blocks }
  }

  function onEditorSave(payload) {
    if (!payload.id) return
    const { tabId, ...rest } = payload
    if (rest.blocks !== undefined) {
      store.scheduleContentSave(rest.id, {
        ...rest,
        ...blocksPayloadForTab(rest.id, rest.blocks, tabId || activeTabId.value),
      })
      return
    }
    store.scheduleContentSave(rest.id, rest)
  }

  return {
    tabsMapOpen,
    activeTabId,
    activeHeadings,
    activeHeadingId,
    docTabs,
    activeTabBlocks,
    onEditorHeadings,
    scheduleActiveHeadingUpdate,
    jumpToHeading,
    selectDocumentTab,
    addTab,
    renameTab,
    deleteTab,
    blocksPayloadForTab,
    onEditorSave,
  }
}
