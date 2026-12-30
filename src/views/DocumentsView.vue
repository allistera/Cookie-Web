<script setup>
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch,
} from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'

import { useDocumentsStore } from '../stores/documents'
import { useDocumentFilesStore } from '../stores/documentFiles'
import { useDocumentTemplatesStore } from '../stores/documentTemplates'
import { dateKey } from '../utils/calendarDates'
import { dailyEventsKey, useDailyNoteEvents } from '../composables/useDailyNote'
import { useCalendarRail } from '../composables/useCalendarRail'
import DocumentIcon from '../components/DocumentIcon.vue'
import DocumentTabsOutline from '../components/DocumentTabsOutline.vue'
import DocumentOutlineIndicator from '../components/DocumentOutlineIndicator.vue'
import DocumentsBrowser from '../components/DocumentsBrowser.vue'
import { useBucketCandidate } from '../composables/useBucketCandidate'
import { documentBucketItem } from '../lib/bucketItems'
import { documentContentKey, requestDocumentChat } from '../features/documents/documentAi'
import { confirmDocumentDelete } from '../features/documents/documentDeleteConfirmation'
import { hasDraggedFiles } from '../features/documents/documentFiles'
import {
  addDocumentTab,
  DEFAULT_TAB_ID,
  primaryTabBlocks,
  removeDocumentTab,
  renameDocumentTab,
  resolveDocumentTabs,
  updateDocumentTabBlocks,
} from '../features/documents/documentTabs'
import { withDecisions } from '../features/documents/meetingFollowThrough'
import { EMAIL_ATTACHMENTS_FOLDER } from '../features/mail/emailAttachments'

// The dashboard only needs document metadata. Keep Editor.js and its tools out
// of that route payload until a specific document is actually opened.
const DocumentEditor = defineAsyncComponent(() => import('../components/DocumentEditor.vue'))
// Version history and its diff load only when the panel is opened, and stay
// out of the editor's chunk too.
const DocumentVersionHistory = defineAsyncComponent(
  () => import('../components/DocumentVersionHistory.vue'),
)
const DocumentVersionView = defineAsyncComponent(
  () => import('../components/DocumentVersionView.vue'),
)
// Conditional panels, dialogs and file views stay out of the dashboard chunk.
const NewDocumentDialog = defineAsyncComponent(() => import('../components/NewDocumentDialog.vue'))
const DocumentCalendarSidebar = defineAsyncComponent(
  () => import('../components/DocumentCalendarSidebar.vue'),
)
const DocumentExportDropdown = defineAsyncComponent(
  () => import('../components/DocumentExportDropdown.vue'),
)
const EmailAttachmentsFolder = defineAsyncComponent(
  () => import('../components/EmailAttachmentsFolder.vue'),
)
const FilePreview = defineAsyncComponent(() => import('../components/FilePreview.vue'))
const MeetingFollowThrough = defineAsyncComponent(
  () => import('../components/MeetingFollowThrough.vue'),
)

const store = useDocumentsStore()
const dailyKey = computed(() => store.openDocDailyDate && dateKey(store.openDocDailyDate))
provide(dailyEventsKey, useDailyNoteEvents(dailyKey))
const files = useDocumentFilesStore()
const templates = useDocumentTemplatesStore()
const { isOpen: calendarRailOpen } = useCalendarRail()
const route = useRoute()
const router = useRouter()
const editorComponent = ref(null)
const editorScroller = ref(null)
const pasteButton = ref(null)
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

function onEditorHeadings(headings) {
  activeHeadings.value = headings
  updateActiveHeading()
}

function updateActiveHeading() {
  if (activeHeadings.value.length < 2) {
    activeHeadingId.value = ''
    return
  }
  const top = editorScroller.value?.getBoundingClientRect().top ?? 0
  activeHeadingId.value = editorComponent.value?.activeHeadingIdAt?.(top) ?? ''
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
  if (!store.openDoc) return
  await editorComponent.value?.flushPendingBlocks?.()
  const nextTabs = removeDocumentTab(docTabs.value, tabId)
  if (nextTabs === docTabs.value) return
  const nextActive = nextTabs.some((tab) => tab.id === activeTabId.value)
    ? activeTabId.value
    : nextTabs[0].id
  await persistTabsChange(nextTabs, nextActive)
}
const sectionActions = [
  { label: 'Collapse all sections', collapse: true, path: 'm7 3 5 5 5-5M7 21l5-5 5 5' },
  { label: 'Expand all sections', collapse: false, path: 'm7 8 5-5 5 5M7 16l5 5 5-5' },
]
const isCopying = ref(false)
const aiPanelOpen = ref(false)
const aiDraft = ref('')
const aiMessages = ref([])
const aiBusy = ref(false)
const includeFiles = ref(true)
const sourceStatus = {
  included: 'Included',
  too_large: 'Skipped · size limit',
  unsupported: 'Skipped · unsupported format',
  unavailable: 'Skipped · unavailable',
}
const aiError = ref('')
const aiConversation = ref(null)
let aiController = null
let aiRequestSerial = 0
let aiConversationId = null

function resetAiChat() {
  aiRequestSerial++
  aiController?.abort()
  aiController = null
  aiBusy.value = false
  aiMessages.value = []
  aiConversationId = null
  aiError.value = ''
}
onBeforeUnmount(resetAiChat)

async function scrollAiChat() {
  await nextTick()
  aiConversation.value?.scrollTo({ top: aiConversation.value.scrollHeight })
}

async function currentAiDocument() {
  const id = route.params.id
  if (!id) return null
  if (store.isOpenDocLoading || !editorComponent.value || store.openDoc?.id !== id) {
    throw new Error('Wait for the document to finish loading.')
  }
  const snapshot = await editorComponent.value.snapshot()
  return { id, ...JSON.parse(JSON.stringify(snapshot)) }
}

async function sendAiMessage() {
  const instruction = aiDraft.value.trim()
  if (!instruction || aiBusy.value) return
  aiBusy.value = true
  aiError.value = ''
  const serial = ++aiRequestSerial
  aiController = new AbortController()
  try {
    const document = await currentAiDocument()
    if (serial !== aiRequestSerial) return
    const history = aiMessages.value.slice(-12).map(({ role, content, proposal, applied }) => ({
      role,
      content: proposal
        ? `${content}\n${applied ? 'Applied' : 'Proposed, not yet applied'} document: ${proposal.title}\n${proposal.preview}`.slice(
            0,
            16000,
          )
        : content,
    }))
    const userMessage = { role: 'user', content: instruction }
    aiMessages.value.push(userMessage)
    void scrollAiChat()
    aiConversationId ??= crypto.randomUUID()
    const result = await requestDocumentChat(store, {
      conversationId: aiConversationId,
      includeFiles: document ? includeFiles.value : undefined,
      instruction,
      document,
      history,
      signal: aiController.signal,
    })
    if (serial !== aiRequestSerial) return
    aiMessages.value.push({
      role: 'assistant',
      content: result.reply,
      model: result.model,
      sources: result.sources,
      moreFilesSkipped: result.moreFilesSkipped,
      proposal: result.proposal,
      base: documentContentKey(document),
      documentId: document?.id ?? null,
      tabId: document ? activeTabId.value : null,
      applied: false,
    })
    aiDraft.value = ''
    void scrollAiChat()
  } catch (error) {
    if (serial !== aiRequestSerial) return
    if (aiMessages.value.at(-1)?.role === 'user') aiMessages.value.pop()
    aiError.value =
      error.name === 'TimeoutError'
        ? 'AI took too long to respond. Your message is still here; try again.'
        : error.message || 'AI request failed. Please try again.'
  } finally {
    if (serial === aiRequestSerial) {
      aiBusy.value = false
      aiController = null
    }
  }
}

function onAiEnter(event) {
  if (event.isComposing || event.shiftKey) return
  event.preventDefault()
  void sendAiMessage()
}

async function applyAiProposal(message) {
  if (aiBusy.value || message.applied) return
  aiBusy.value = true
  aiError.value = ''
  const serial = aiRequestSerial
  try {
    const current = await currentAiDocument()
    if (serial !== aiRequestSerial) return
    if (
      (current?.id ?? null) !== message.documentId ||
      (current && message.tabId && activeTabId.value !== message.tabId) ||
      documentContentKey(current) !== message.base
    ) {
      throw new Error(
        'The document changed since this suggestion. Ask AI again using the latest draft.',
      )
    }
    let id = current?.id
    if (id) {
      if (!(await store.flushPendingSave()))
        throw new Error('Save your current changes before applying this suggestion.')
      const latest = await currentAiDocument()
      if (serial !== aiRequestSerial) return
      if (documentContentKey(latest) !== message.base)
        throw new Error('The document changed. Ask AI again using the latest draft.')
    } else {
      const created = await store.createDocument({ title: message.proposal.title })
      if (!created) throw new Error('Could not create the document.')
      id = created.id
    }
    store.scheduleContentSave(id, {
      title: message.proposal.title,
      ...blocksPayloadForTab(id, message.proposal.blocks),
      source: 'ai',
    })
    if (current && serial === aiRequestSerial) store.editorRevision++
    message.applied = true
    const saved = await store.flushPendingSave()
    if (!current && serial === aiRequestSerial) await router.push(`/documents/${id}`)
    if (!saved)
      throw new Error(
        'The changes are in your draft, but saving failed. Use Retry save in the document header.',
      )
  } catch (error) {
    if (serial === aiRequestSerial)
      aiError.value = error.message || 'Could not apply these changes.'
  } finally {
    if (serial === aiRequestSerial) aiBusy.value = false
  }
}

const aiButton = ref(null)
const aiCloseButton = ref(null)

async function toggleAiPanel() {
  if (aiPanelOpen.value) return closeAiPanel()
  followThroughOpen.value = false
  hideHistory()
  aiPanelOpen.value = true
  await nextTick()
  aiCloseButton.value?.focus()
}

function closeAiPanel() {
  aiPanelOpen.value = false
  aiButton.value?.focus()
}

// Follow through: suggested tasks, decisions and emails from the open notes.
// It shares the side of the page with document AI, so only one is open.
const followThroughOpen = ref(false)
const followThroughButton = ref(null)

function toggleFollowThrough() {
  if (followThroughOpen.value) return closeFollowThrough()
  aiPanelOpen.value = false
  hideHistory()
  followThroughOpen.value = true
}

function closeFollowThrough() {
  followThroughOpen.value = false
  followThroughButton.value?.focus()
}

// Written the way an AI proposal is applied: save what is pending, read the
// draft again, then save it with the decisions in and reload the editor.
async function addDecisionsToNotes(decisions) {
  await currentAiDocument()
  if (!(await store.flushPendingSave()))
    throw new Error('Save your current changes before adding decisions.')
  const latest = await currentAiDocument()
  const blocks = withDecisions(latest.blocks, decisions)
  if (blocks === latest.blocks) return
  // Suggested decisions count as an AI change in Version history.
  store.scheduleContentSave(latest.id, {
    title: latest.title,
    ...blocksPayloadForTab(latest.id, blocks),
    source: 'ai',
  })
  store.editorRevision++
  if (!(await store.flushPendingSave()))
    throw new Error(
      'The decisions are in your draft, but saving failed. Use Retry save in the document header.',
    )
}

function onAiEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (aiPanelOpen.value) {
    event.preventDefault()
    closeAiPanel()
  } else if (historyOpen.value) {
    event.preventDefault()
    closeHistory()
  }
}
onMounted(() => window.addEventListener('keydown', onAiEscape))
onBeforeUnmount(() => window.removeEventListener('keydown', onAiEscape))

async function flushEditor() {
  await editorComponent.value?.flushPendingBlocks?.()
  return store.flushPendingSave()
}

// Version history: a side panel like Document AI's (one open at a time), and
// a selected version shown read-only in place of the editor. The editor stays
// mounted, hidden, so its undo stack and unsaved blocks survive.
const historyOpen = ref(false)
const historyButton = ref(null)
const historyPanel = ref(null)
const versionView = ref(null)
const historyError = ref('')
const historyBusy = ref(false)
const SAVE_FIRST = 'Save your current changes before restoring.'
// Edits queued offline are not on the server yet, so the restore's snapshot
// of the current state would miss them and they would land on top of it.
const SYNC_FIRST =
  'Your latest edits are saved on this device only. Restore once you are back online and they have synced.'

// flushEditor, plus an edit Editor.js has not reported yet: its onChange is
// debounced, so typing followed at once by Restore would otherwise miss the
// save and be overwritten. The editor's own blocks are read and saved when
// they differ from what the store holds.
async function saveEditorNow() {
  const id = route.params.id
  const editor = editorComponent.value
  if (id && editor?.snapshot && store.openDoc?.id === id) {
    try {
      const { blocks } = await editor.snapshot()
      const key = (value) => documentContentKey({ title: '', blocks: value ?? [] })
      if (store.openDoc?.id === id && key(blocks) !== key(activeTabBlocks.value))
        store.scheduleContentSave(id, blocksPayloadForTab(id, blocks))
    } catch (error) {
      console.error('Reading the editor before saving failed:', error)
    }
  }
  return flushEditor()
}

function hideHistory() {
  historyOpen.value = false
  versionView.value = null
  historyError.value = ''
}

async function openHistory() {
  if (historyOpen.value) return closeHistory()
  // The list's "Current version" is what is saved, so save what is typed.
  await saveEditorNow()
  aiPanelOpen.value = false
  followThroughOpen.value = false
  historyError.value = ''
  historyOpen.value = true
}

function closeHistory() {
  hideHistory()
  historyButton.value?.focus()
}

async function restoreFromHistory(version) {
  if (historyBusy.value) return
  if (
    !window.confirm(
      'Restore this version?\n\nThe current document is kept in Version history, so you can go back to it.',
    )
  )
    return
  historyBusy.value = true
  historyError.value = ''
  try {
    if (store.saveState === 'offline') {
      historyError.value = SYNC_FIRST
      return
    }
    if (!(await saveEditorNow())) {
      historyError.value = SAVE_FIRST
      return
    }
    if (store.saveState === 'offline') {
      historyError.value = SYNC_FIRST
      return
    }
    const { applyRestoredDocument, restoreVersion } =
      await import('../features/documents/documentVersions')
    const document = await restoreVersion(store, version.id)
    await applyRestoredDocument(store, document)
    versionView.value = null
    await historyPanel.value?.reload()
  } catch (error) {
    console.error('Failed to restore the version:', error)
    historyError.value = 'Could not restore this version.'
  } finally {
    historyBusy.value = false
  }
}

async function nameCurrent(name) {
  if (historyBusy.value) return
  historyBusy.value = true
  historyError.value = ''
  try {
    if (!(await saveEditorNow())) {
      historyError.value = 'Save your current changes before naming this version.'
      return
    }
    const { nameCurrentVersion } = await import('../features/documents/documentVersions')
    await nameCurrentVersion(store, store.openDoc.id, name)
    await historyPanel.value?.reload()
  } catch (error) {
    console.error('Failed to name the version:', error)
    historyError.value = error.userMessage || 'Could not name this version.'
  } finally {
    historyBusy.value = false
  }
}

function warnBeforeUnload(event) {
  if (!['saving', 'error'].includes(store.saveState)) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', warnBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnBeforeUnload))

async function saveCopy() {
  if (isCopying.value) return
  isCopying.value = true
  try {
    await editorComponent.value?.flushPendingBlocks?.()
    const copy = await store.saveConflictAsCopy()
    if (copy) await router.push(`/documents/${copy.id}`)
  } finally {
    isCopying.value = false
  }
}

onBeforeRouteLeave(flushEditor)
onBeforeRouteUpdate(flushEditor)

// /documents shows the dashboard; /documents/:id opens that document.
watch(
  () => route.params.id,
  (id) => {
    if (route.name !== 'documents') return
    aiPanelOpen.value = false
    followThroughOpen.value = false
    hideHistory()
    aiDraft.value = ''
    includeFiles.value = true
    resetAiChat()
    store.openDocument(id || null)
  },
  { immediate: true },
)

// The documents browser's "Version history" opens /documents/<id>?history=1.
watch(
  () => route.query.history,
  (history) => {
    if (route.name !== 'documents' || !route.params.id || history !== '1') return
    const query = { ...route.query }
    delete query.history
    void router.replace({ query })
    void openHistory()
  },
  { immediate: true },
)

// The open document is what 'b' pins to the bucket, once it has loaded.
useBucketCandidate(() =>
  route.name === 'documents' && route.params.id && store.openDoc?.id === route.params.id
    ? documentBucketItem(store.openDoc)
    : null,
)

// Leaving the app entirely must not drop an edit still on the debounce timer.
onBeforeUnmount(() => {
  void flushEditor()
})

const starredOnly = ref(false)
const activeTag = computed(() => {
  const value = Array.isArray(route.query.tag) ? route.query.tag[0] : route.query.tag
  return String(value ?? '')
})
const requestedFolderId = computed(() => {
  const value = Array.isArray(route.query.folder) ? route.query.folder[0] : route.query.folder
  return String(value ?? '')
})
// The built-in Email attachments folder lists the mailbox's files; it is not
// a folder of the workspace, so nothing can be created in or dropped on it.
const showEmailAttachments = computed(() => requestedFolderId.value === EMAIL_ATTACHMENTS_FOLDER)
const currentFolderId = computed(() => {
  const id = requestedFolderId.value
  if (!id || showEmailAttachments.value) return null
  // An unknown or foreign folder id falls back to the root once folders are known.
  if (store.isLoaded && !store.folders.some((folder) => folder.id === id)) return null
  return id
})
// The folder browser is the default; starred and tag cut across folders and
// keep the flat table.
const showBrowser = computed(() => !starredOnly.value && !activeTag.value)

// Files dragged in from outside the page upload into the open folder (the
// root for the starred and tag lists) wherever on the dashboard they
// land. A folder card takes its own drop and marks it defaultPrevented. An
// open document is left alone: the editor handles what is dropped into it.
const fileDropActive = ref(false)
function acceptsFileDrop(event) {
  if (route.params.id || route.params.fileId) return false
  // Starred and tag lists replace the folder browser, Email attachments
  // included, and upload into the root.
  if (showEmailAttachments.value && showBrowser.value) return false
  return hasDraggedFiles(event)
}
function onFileDragOver(event) {
  if (!acceptsFileDrop(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
  fileDropActive.value = true
}
function onFileDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) fileDropActive.value = false
}
function onFileDrop(event) {
  fileDropActive.value = false
  if (!acceptsFileDrop(event) || event.defaultPrevented) return
  event.preventDefault()
  void files.uploadDropped(event.dataTransfer, currentFolderId.value)
}

const dashboardOffset = ref(0)
const dashboardScope = computed(() => ({ starred: starredOnly.value, tag: activeTag.value }))
watch(
  () => [starredOnly.value, activeTag.value, store.workspaceVersion],
  () => {
    dashboardOffset.value = 0
    void store.loadDocumentPage(dashboardScope.value)
  },
  { immediate: true },
)
const dashboardPage = computed(() => store.pageFor(dashboardScope.value))
watch(
  () => dashboardPage.value?.ids.length ?? 0,
  (length) => {
    if (length > 0 && dashboardOffset.value >= length) {
      dashboardOffset.value = Math.floor((length - 1) / 100) * 100
    }
  },
)
async function nextDashboardPage() {
  if (dashboardOffset.value + 100 >= (dashboardPage.value?.ids.length ?? 0)) {
    // A scope switch mid-load resets the offset for the new scope; don't
    // skip its first page by advancing it with this scope's result.
    const scope = dashboardScope.value
    const version = store.workspaceVersion
    await store.loadDocumentPage(scope, { more: true })
    if (dashboardScope.value !== scope || store.workspaceVersion !== version) return
  }
  if (dashboardOffset.value + 100 < (dashboardPage.value?.ids.length ?? 0))
    dashboardOffset.value += 100
}

// The starred or tag list; on a legacy, unpaged workspace the filters run
// over every document.
const dashboardDocs = computed(() => {
  let documents = store.workspacePaged
    ? store
        .documentsForPage(dashboardScope.value)
        .slice(dashboardOffset.value, dashboardOffset.value + 100)
    : store.documents
  if (starredOnly.value) documents = documents.filter((doc) => doc.starred)
  if (activeTag.value) documents = documents.filter((doc) => doc.tags?.includes(activeTag.value))
  return documents
})

const folderTitles = computed(() => {
  const titles = new Map(store.folders.map((folder) => [folder.id, folder.title]))
  return (doc) => (doc.folder_id ? (titles.get(doc.folder_id) ?? '') : '')
})

const saveStatusText = computed(() => {
  if (store.saveState === 'saving') return 'Saving…'
  if (store.saveState === 'saved') return 'All changes saved'
  if (store.saveState === 'offline') return 'Saved on this device — syncs when back online'
  if (store.saveConflict) return 'Changed elsewhere — save your edits as a copy'
  if (store.saveState === 'error') return 'Save failed — your edits are still open'
  return ''
})

const UPDATED_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

function formatUpdated(value) {
  const date = new Date(value)
  // Intl.DateTimeFormat throws on an invalid date, unlike toLocaleString.
  return Number.isNaN(date.getTime()) ? '' : UPDATED_FMT.format(date)
}

function newDocument() {
  templates.openNewDocumentDialog()
}

async function deleteFromDashboard(doc) {
  if (!confirmDocumentDelete(doc)) return
  await store.deleteDocument(doc.id)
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
</script>

<template>
  <div
    class="documents-view"
    :class="{ 'file-drop-active': fileDropActive }"
    @dragover="onFileDragOver"
    @dragleave="onFileDragLeave"
    @drop="onFileDrop"
  >
    <!-- Editor -->
    <template v-if="route.params.id && !route.params.fileId">
      <div class="editor-statusbar">
        <div class="editor-save-navigation">
          <router-link to="/documents" class="back-link" aria-label="Back to all documents">
            <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
          </router-link>
          <div class="save-status" :class="`save-${store.saveState}`">
            <button
              ref="aiButton"
              type="button"
              class="document-ai-toggle"
              aria-label="Open document AI"
              title="Open document AI"
              :aria-expanded="aiPanelOpen"
              aria-controls="document-ai-panel"
              @click="toggleAiPanel"
            >
              <svg
                class="save-ai-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m12 3 2.7 6.3L21 12l-6.3 2.7L12 21l-2.7-6.3L3 12l6.3-2.7L12 3Z" />
                <path d="M20 2v4M18 4h4M4 18v4M2 20h4" />
              </svg>
            </button>
            <span
              role="status"
              :title="saveStatusText"
              :class="{ 'saved-status-text': store.saveState === 'saved' }"
              >{{ saveStatusText }}</span
            >
          </div>
        </div>
        <div v-if="editorComponent?.editorReady" class="section-actions">
          <button
            ref="historyButton"
            type="button"
            class="version-history-toggle"
            aria-label="Version history"
            title="Version history"
            :aria-expanded="historyOpen"
            aria-controls="document-versions-panel"
            @click="openHistory"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5M12 7v5l3 2" />
            </svg>
          </button>
          <!-- A version shown read-only hides the editor; these act on it. -->
          <template v-if="!versionView">
            <button
              type="button"
              :aria-label="tabsMapOpen ? 'Hide document tabs' : 'Show document tabs'"
              :title="tabsMapOpen ? 'Hide document tabs' : 'Show document tabs'"
              :aria-expanded="tabsMapOpen"
              @click="tabsMapOpen = !tabsMapOpen"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
              </svg>
            </button>
            <button
              ref="followThroughButton"
              type="button"
              class="follow-through-toggle"
              aria-label="Follow through on these notes"
              title="Follow through: suggest tasks, decisions and emails from these notes"
              :aria-expanded="followThroughOpen"
              aria-controls="follow-through-panel"
              @click="toggleFollowThrough"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m3 6 2 2 3-3M3 13l2 2 3-3M12 7h9M12 14h9M5 20h16" />
              </svg>
            </button>
            <button
              ref="pasteButton"
              type="button"
              aria-label="Paste Markdown"
              title="Paste Markdown"
              :aria-expanded="editorComponent.markdownOpen"
              @click="editorComponent.toggleMarkdown()"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M8 5H5v16h14V5h-3" />
                <rect x="8" y="3" width="8" height="4" rx="1" />
              </svg>
            </button>
            <DocumentExportDropdown
              @pdf="editorComponent.exportToPDF()"
              @markdown="editorComponent.exportToMarkdown()"
            />
            <button
              v-for="action in sectionActions"
              :key="action.label"
              type="button"
              :aria-label="action.label"
              :title="action.label"
              @click="editorComponent.setAllCollapsed(action.collapse)"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="action.path" />
              </svg>
            </button>
          </template>
        </div>
        <div v-if="store.saveState === 'error'" class="save-actions">
          <button
            v-if="!store.saveConflict"
            type="button"
            class="btn btn-secondary"
            :disabled="isCopying"
            @click="flushEditor"
          >
            Retry save
          </button>
          <button type="button" class="btn btn-secondary" :disabled="isCopying" @click="saveCopy">
            {{ isCopying ? 'Saving copy…' : 'Save a copy' }}
          </button>
        </div>
      </div>
      <div v-if="store.isOpenDocLoading" class="documents-loading loading-state">
        <div class="spinner"></div>
      </div>
      <div
        v-else-if="store.openDoc"
        ref="editorScroller"
        class="editor-with-sidebar"
        @scroll.passive="scheduleActiveHeadingUpdate"
      >
        <DocumentTabsOutline
          v-if="tabsMapOpen && !versionView"
          :tabs="docTabs"
          :active-tab-id="activeTabId"
          :headings="activeHeadings"
          :active-heading-id="activeHeadingId"
          @select-tab="selectDocumentTab"
          @add-tab="addTab(null)"
          @add-subtab="addTab($event)"
          @rename-tab="renameTab"
          @delete-tab="deleteTab"
          @jump-heading="jumpToHeading"
          @close="tabsMapOpen = false"
        />
        <DocumentOutlineIndicator
          v-else-if="!versionView"
          :headings="activeHeadings"
          :active-heading-id="activeHeadingId"
          @jump-heading="jumpToHeading"
          @open="tabsMapOpen = true"
        />
        <DocumentVersionView v-if="versionView" v-bind="versionView" />
        <DocumentEditor
          v-show="!versionView"
          ref="editorComponent"
          :key="`${route.params.id}:${activeTabId}:${store.editorRevision}`"
          class="editor-column"
          :doc="store.openDoc"
          :blocks="activeTabBlocks"
          :tab-key="activeTabId"
          :daily-date="store.openDocDailyDate"
          @save="onEditorSave"
          @dirty="store.markContentDirty()"
          @headings="onEditorHeadings"
          @markdown-cancel="pasteButton?.focus()"
        />
        <!-- The app-wide calendar rail follows the note's day while it is open. -->
        <DocumentCalendarSidebar
          v-if="store.openDocDailyDate && !calendarRailOpen"
          :date="store.openDocDailyDate"
        />
      </div>
      <div v-else class="documents-empty empty-state">
        <p>This document is gone or never existed.</p>
        <router-link to="/documents">Back to all documents</router-link>
      </div>
    </template>

    <Transition name="document-ai-slide">
      <aside
        v-if="aiPanelOpen"
        id="document-ai-panel"
        class="document-ai-panel"
        aria-label="Document AI"
      >
        <header class="document-ai-panel-header">
          <h2>Document AI</h2>
          <button
            ref="aiCloseButton"
            type="button"
            aria-label="Close document AI"
            @click="closeAiPanel"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </header>
        <div class="document-ai-context">
          <span class="material-symbols-outlined" aria-hidden="true">description</span>
          <span>{{
            route.params.id ? store.openDoc?.title || 'Untitled' : 'No document attached'
          }}</span>
        </div>
        <label v-if="route.params.id" class="document-ai-files">
          <input v-model="includeFiles" type="checkbox" :disabled="aiBusy" />
          Include page images and linked files
        </label>
        <div
          ref="aiConversation"
          class="document-ai-conversation"
          role="log"
          aria-label="AI conversation"
          aria-live="polite"
        >
          <div v-if="!aiMessages.length" class="document-ai-welcome">
            <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
            <h3>A space for your ideas</h3>
            <p>Ask a question or describe the changes you want to make.</p>
            <p v-if="route.params.id && includeFiles">
              Type <kbd>[[</kbd> and a filename on the page to link an upload. Each message can send
              up to six images and files (6 MiB total) to OpenAI.
            </p>
          </div>
          <article
            v-for="(message, index) in aiMessages"
            :key="index"
            class="document-ai-message"
            :class="`message-${message.role}`"
          >
            <strong>{{ message.role === 'user' ? 'You' : 'AI' }}</strong>
            <p>{{ message.content }}</p>
            <details
              v-if="message.sources?.length"
              class="document-ai-sources"
              :open="
                message.moreFilesSkipped ||
                message.sources.some((source) => source.status !== 'included')
              "
            >
              <summary>Images and files ({{ message.sources.length }})</summary>
              <ul>
                <li v-for="(source, i) of message.sources" :key="i">
                  <span>{{ source.name }}</span>
                  <span>{{ sourceStatus[source.status] }}</span>
                </li>
              </ul>
              <p v-if="message.moreFilesSkipped">Only the first six references were checked.</p>
            </details>
            <template v-if="message.proposal">
              <details>
                <summary>Preview changes</summary>
                <h3>{{ message.proposal.title }}</h3>
                <pre>{{ message.proposal.preview }}</pre>
              </details>
              <button
                type="button"
                :disabled="aiBusy || message.applied"
                @click="applyAiProposal(message)"
              >
                {{
                  message.applied
                    ? 'Applied'
                    : message.documentId
                      ? 'Apply changes'
                      : 'Create document'
                }}
              </button>
            </template>
          </article>
          <p v-if="aiBusy" class="document-ai-thinking" role="status">Working on your request…</p>
        </div>
        <div class="document-ai-composer">
          <div class="document-ai-input-wrap">
            <textarea
              v-model="aiDraft"
              aria-label="Message document AI"
              aria-describedby="document-ai-availability"
              :disabled="aiBusy"
              maxlength="8000"
              @keydown.enter="onAiEnter"
              placeholder="Ask about this document…"
              rows="3"
            ></textarea>
            <div class="document-ai-composer-actions">
              <span>{{ route.params.id ? 'Current document included' : 'New conversation' }}</span>
              <button
                type="button"
                aria-label="Send message"
                :disabled="aiBusy || !aiDraft.trim()"
                title="Send message"
                @click="sendAiMessage"
              >
                <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
              </button>
            </div>
          </div>
          <p v-if="aiError" class="document-ai-error" role="alert">{{ aiError }}</p>
          <p id="document-ai-availability">Enter to send · Shift+Enter for a new line</p>
        </div>
      </aside>
    </Transition>

    <Transition name="document-ai-slide">
      <MeetingFollowThrough
        v-if="followThroughOpen && route.params.id && store.openDoc"
        :key="String(route.params.id)"
        :read-document="currentAiDocument"
        :add-decisions="addDecisionsToNotes"
        @close="closeFollowThrough"
      />
    </Transition>

    <Transition name="document-ai-slide">
      <DocumentVersionHistory
        v-if="historyOpen && route.params.id && store.openDoc"
        ref="historyPanel"
        :key="String(route.params.id)"
        :document-id="String(route.params.id)"
        :current="store.openDoc"
        :error="historyError"
        :busy="historyBusy"
        @view="versionView = $event"
        @restore="restoreFromHistory"
        @name="nameCurrent"
        @close="closeHistory"
      />
    </Transition>

    <FilePreview v-if="route.params.fileId" :file-id="String(route.params.fileId)" />

    <!-- Dashboard -->
    <template v-if="!route.params.id && !route.params.fileId">
      <header class="documents-header">
        <div>
          <h1 class="page-title">{{ activeTag ? `#${activeTag}` : 'Documents' }}</h1>
          <p class="page-subtitle">
            {{
              activeTag
                ? `Documents tagged #${activeTag}`
                : showBrowser
                  ? 'Notes, docs and files, organised in folders.'
                  : 'Notes and docs, organised in folders. Autosaved as you type.'
            }}
          </p>
        </div>
        <div class="documents-header-actions">
          <button
            ref="aiButton"
            type="button"
            class="btn btn-secondary document-ai-open"
            aria-label="Open document AI"
            :aria-expanded="aiPanelOpen"
            aria-controls="document-ai-panel"
            @click="toggleAiPanel"
          >
            <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
            AI
          </button>
          <router-link v-if="activeTag" to="/documents" class="btn btn-secondary clear-tag-filter">
            Clear tag
          </router-link>
          <button
            class="btn btn-secondary filter-toggle"
            :class="{ active: starredOnly }"
            :aria-pressed="starredOnly"
            @click="starredOnly = !starredOnly"
          >
            <span class="material-symbols-outlined">star</span>
            <span>Starred</span>
          </button>
          <button class="btn btn-primary new-doc-button" @click="newDocument">
            <span class="material-symbols-outlined">note_add</span>
            <span>New document</span>
          </button>
        </div>
      </header>

      <EmailAttachmentsFolder v-if="showBrowser && showEmailAttachments" />
      <DocumentsBrowser v-else-if="showBrowser" :folder-id="currentFolderId" />

      <template v-else>
        <div v-if="store.isLoading && !store.isLoaded" class="documents-loading loading-state">
          <div class="spinner"></div>
        </div>

        <div v-else-if="!dashboardDocs.length" class="documents-empty empty-state">
          <p v-if="activeTag">No documents tagged #{{ activeTag }}.</p>
          <p v-else-if="starredOnly">
            No starred documents yet — star one from the list or the sidebar.
          </p>
          <p v-else>No documents yet. Create your first one to get started.</p>
        </div>

        <table v-else class="documents-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Folder</th>
              <th scope="col">Updated</th>
              <th scope="col"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="doc in dashboardDocs"
              :key="doc.id"
              class="documents-table-row"
              @click="router.push(`/documents/${doc.id}`)"
            >
              <td class="doc-name-cell">
                <DocumentIcon :value="doc.emoji" />
                <!-- The row click is a pointer convenience; the link is what a
                     keyboard or screen reader reaches. -->
                <router-link :to="`/documents/${doc.id}`" class="doc-name-link" @click.stop>{{
                  doc.title || 'Untitled'
                }}</router-link>
              </td>
              <td class="doc-folder-cell">{{ folderTitles(doc) }}</td>
              <td class="doc-updated-cell">{{ formatUpdated(doc.updated_at) }}</td>
              <td class="doc-actions-cell" @click.stop>
                <button
                  class="table-action-btn"
                  :class="{ 'is-starred': doc.starred }"
                  :title="doc.starred ? 'Unstar document' : 'Star document'"
                  :aria-label="`${doc.starred ? 'Unstar' : 'Star'} ${doc.title || 'Untitled'}`"
                  @click="store.toggleStar(doc.id)"
                >
                  <span class="material-symbols-outlined">star</span>
                </button>
                <button
                  class="table-action-btn"
                  :title="`Delete ${doc.title || 'Untitled'}`"
                  :aria-label="`Delete ${doc.title || 'Untitled'}`"
                  @click="deleteFromDashboard(doc)"
                >
                  <span class="material-symbols-outlined">delete</span>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="store.workspacePaged" class="document-pagination">
          <button
            v-if="dashboardOffset > 0"
            class="btn btn-secondary"
            @click="dashboardOffset -= 100"
          >
            Newer documents
          </button>
          <button
            v-if="dashboardPage?.nextCursor || dashboardOffset + 100 < dashboardPage?.ids.length"
            class="btn btn-secondary"
            :disabled="dashboardPage?.loading"
            @click="nextDashboardPage"
          >
            Older documents
          </button>
        </div>
      </template>
    </template>
    <NewDocumentDialog v-if="templates.newDocumentDialogOpen" />
  </div>
</template>

<style scoped>
.documents-view {
  height: 100%;
  overflow-y: auto;
  background: var(--bg-card);
}

.documents-view.file-drop-active {
  outline: 2px dashed var(--accent);
  outline-offset: -2px;
  background: linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg-card);
}

.documents-view:has(> .editor-statusbar) {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.editor-with-sidebar {
  flex: 1;
  overflow-y: auto;
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  align-content: flex-start;
}

.editor-column {
  /* Let the fixed-width calendar wrap below a narrow note. */
  flex: 1 0 min(400px, 100%);
  min-width: 0;
  /* As tall as its content, and at least the pane: stretched, it would
     stop at the pane's height and a background colour would end at the
     first screen. */
  align-self: flex-start;
  min-height: 100%;
}

.editor-statusbar {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  padding: 10px 24px;
  flex-shrink: 0;
  background: var(--bg-card);
  border-bottom: 1px solid var(--border-color);
  z-index: var(--z-header);
}

.editor-save-navigation {
  display: flex;
  flex: 1;
  justify-content: flex-start;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  text-decoration: none;
  font-size: 13px;
}

.back-link:hover {
  color: var(--text-primary);
}

.back-link .material-symbols-outlined {
  font-size: 16px;
}

.save-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

.save-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.save-ai-icon {
  width: 20px;
  height: 20px;
  color: var(--gemini-purple);
}

.saved-status-text {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.save-status.save-error {
  color: var(--danger);
}

.documents-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: var(--page-top) var(--page-gutter) 20px;
}

.documents-header-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 8px;
}

@media (max-width: 760px) {
  .documents-header {
    flex-direction: column;
  }
}

.documents-table {
  width: calc(100% - 2 * var(--page-gutter));
  margin: 0 var(--page-gutter) 48px;
  border-collapse: collapse;
  font-size: 14px;
}

.documents-table th {
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--text-secondary);
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-color);
}

.documents-table td {
  padding: 10px;
  border-bottom: 1px solid var(--border-color);
  color: var(--text-primary);
}

.documents-table-row {
  cursor: pointer;
}

.documents-table-row:hover td {
  background: var(--bg-hover);
}

.doc-name-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 500;
}

.doc-name-link {
  color: inherit;
  text-decoration: none;
}

.doc-name-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.doc-folder-cell,
.doc-updated-cell {
  color: var(--text-secondary);
  white-space: nowrap;
}

.doc-actions-cell {
  width: 72px;
  text-align: right;
  white-space: nowrap;
}

.table-action-btn {
  border: none;
  background: none;
  padding: 2px;
  cursor: pointer;
  color: var(--text-secondary);
  border-radius: 4px;
}

.table-action-btn:hover {
  color: var(--text-primary);
}

.table-action-btn .material-symbols-outlined {
  font-size: 17px;
}

.table-action-btn.is-starred {
  color: var(--ni-star);
}

.section-actions {
  display: flex;
  gap: 4px;
}

.section-actions > button,
.document-ai-toggle,
.document-ai-panel-header button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  padding: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.section-actions > button:hover,
.section-actions > button[aria-expanded='true'].follow-through-toggle,
.section-actions > button[aria-expanded='true'].version-history-toggle,
.document-ai-toggle:hover,
.document-ai-toggle[aria-expanded='true'],
.document-ai-panel-header button:hover {
  background: var(--bg-hover);
}
.document-ai-panel {
  display: flex;
  flex-direction: column;
  position: fixed;
  top: var(--top-bar-height);
  right: 0;
  bottom: 0;
  width: min(380px, 100vw);
  box-sizing: border-box;
  z-index: var(--z-drawer);
  background: var(--bg-card);
  color: var(--text-primary);
  border-left: 1px solid var(--border-color);
  box-shadow: -8px 0 24px rgb(0 0 0 / 8%);
  overflow: hidden;
}
.document-ai-panel-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
}
.document-ai-panel-header h2 {
  margin: 0;
  font-size: var(--section-title-size);
}
.document-ai-context {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin: 12px 16px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  color: var(--text-secondary);
  font-size: 12px;
}
.document-ai-context > span:last-child {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.document-ai-context .material-symbols-outlined {
  font-size: 16px;
}
.document-ai-files {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 8px;
  cursor: pointer;
  font-size: 13px;
}
.document-ai-files input {
  accent-color: var(--gemini-purple);
}
.document-ai-sources ul {
  padding: 0;
  margin: 8px 0 0;
}
.document-ai-sources li {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  padding: 6px 0;
  border-top: 1px solid var(--border-color);
}
.document-ai-sources li span:last-child {
  flex-shrink: 0;
  max-width: 48%;
  color: var(--text-secondary);
  text-align: right;
  font-size: 12px;
}
.document-ai-conversation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 20px;
}
.document-ai-welcome {
  margin-top: 24px;
  text-align: center;
}
.document-ai-welcome > span {
  color: var(--gemini-purple);
  font-size: 32px;
}
.document-ai-welcome h3 {
  margin: 12px 0 8px;
  font-size: 16px;
}
.document-ai-welcome p {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}
.document-ai-composer {
  flex-shrink: 0;
  padding: 12px 16px 16px;
}
.document-ai-input-wrap {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-primary);
  padding: 12px;
}
.document-ai-input-wrap:focus-within {
  border-color: var(--gemini-purple);
}
.document-ai-input-wrap textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
}
.document-ai-composer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--text-secondary);
}
.document-ai-composer-actions button {
  display: inline-flex;
  padding: 6px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--accent);
  color: white;
  cursor: pointer;
}
.document-ai-composer-actions button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.document-ai-message {
  padding: 12px;
  margin: 0 0 12px;
  border-radius: 10px;
  background: var(--bg-primary);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.document-ai-message.message-user {
  margin-left: 24px;
  background: color-mix(in srgb, var(--gemini-purple) 10%, var(--bg-card));
}
.document-ai-message p,
.document-ai-message pre {
  white-space: pre-wrap;
  font: inherit;
  line-height: 1.6;
}
.document-ai-message p {
  margin: 6px 0;
}
.document-ai-message details {
  margin: 12px 0;
}
.document-ai-message summary {
  cursor: pointer;
}
.document-ai-message button {
  padding: 6px 10px;
  background: var(--accent);
  color: white;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.document-ai-message button:disabled {
  opacity: 0.5;
  cursor: default;
}
.document-ai-thinking {
  color: var(--text-secondary);
  font-size: 13px;
}
.document-ai-error {
  color: var(--danger);
}
.document-ai-composer > p {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.document-ai-slide-enter-active,
.document-ai-slide-leave-active {
  transition: transform 200ms ease;
}
.document-ai-slide-enter-from,
.document-ai-slide-leave-to {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: reduce) {
  .document-ai-slide-enter-active,
  .document-ai-slide-leave-active {
    transition: none;
  }
}
</style>
