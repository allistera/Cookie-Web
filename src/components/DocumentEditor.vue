<script setup>
import {
  defineAsyncComponent,
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowReactive,
  watch,
} from 'vue'

import { useDocumentsStore } from '../stores/documents'
import { useToastStore } from '../stores/toasts'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { toPlain } from '../lib/offlineCache'
import { formatInsertedDate } from '../features/documents/documentDates'
import { createDocumentSaveScheduler } from '../features/documents/documentSaveScheduler'
import { CodeBlockTool } from '../features/documents/codeBlockTool'
import { ExcalidrawBlockTool } from '../features/documents/excalidrawBlockTool'
import { KanbanBlockTool } from '../features/documents/kanbanBlockTool'
import { LiveTaskListTool } from '../features/documents/liveTaskListTool'
import { collectHeadings, TocBlockTool } from '../features/documents/tocBlockTool'
import { createHeadingCollapse } from '../features/documents/headingCollapse'
import { attachDocumentHistory } from '../features/documents/documentHistory'
import { attachCodePaste } from '../features/documents/codePaste'
import { attachTablePaste } from '../features/documents/tablePaste'
import { LOAD_EDITOR_JS, loadEditorJs } from '../features/documents/editorJs'
import { highlightScheduleLines } from '../features/documents/documentScheduleHighlight'
import { UniverSheetTool } from '../features/documents/univerSheetTool'
import { createImageUploader } from '../features/documents/documentImageUploader'
import {
  prepareExportBlocks,
  convertBlocksToMarkdown,
  convertBlocksToHTML,
  downloadPDF,
  downloadMarkdown,
  sanitizeEditorBlocks,
  sanitizeFilename,
} from '../features/documents/documentExport'

const DailyJournal = defineAsyncComponent(() => import('./DailyJournal.vue'))
const LiveTaskList = defineAsyncComponent(() => import('./LiveTaskList.vue'))
const ChecklistTasks = defineAsyncComponent(() => import('./ChecklistTasks.vue'))
const liveLists = shallowReactive(new Set())
const checkpoint = () => history?.checkpoint()
const checklistTasks = ref(null)
const hasChecklist = ref(false)

// The icon picker and its emoji list are a chunk of their own (the inbox view
// uses them too). Its slot in the title row is sized, so the title does not
// move when it arrives.
const EmojiPicker = defineAsyncComponent(() => import('./EmojiPicker.vue'))
const DocumentMarkdownForm = defineAsyncComponent(() => import('./DocumentMarkdownForm.vue'))
// The Properties panel is its own chunk, fetched as the editor first renders,
// so the editor's bundle stays inside its budget.
const DocumentProperties = defineAsyncComponent(() => import('./DocumentProperties.vue'))
// The `[[` link popup and its logic load on the first `[[` typed.
const LinkAutocomplete = defineAsyncComponent(() => import('./LinkAutocomplete.vue'))
// Link chips (deleted marks, clicks) and the Linked from list: one chunk,
// loaded as the editor first renders.
const DocumentLinks = defineAsyncComponent(() => import('./DocumentLinks.vue'))

// "/" menu entry that stamps today's date ("Monday - 4th September") into the
// document. It is not a real block type: on selection it swaps itself for a
// plain paragraph holding the text, so nothing custom is ever persisted.
class InsertDateTool {
  static get toolbox() {
    return {
      title: 'Date',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="3" x2="8" y2="7"/><line x1="16" y1="3" x2="16" y2="7"/></svg>',
    }
  }

  constructor({ api, block }) {
    this.api = api
    this.block = block
  }

  render() {
    // Deferred so Editor.js finishes mounting this block before it is
    // replaced; the paragraph lands at the same index with the caret at its
    // end, ready to keep typing. The index comes only from this block's own
    // id — getCurrentBlockIndex tracks focus, which the popover click moves
    // in some engines, and deleting a guessed index destroys real content.
    // If the id can't be found, do nothing rather than guess.
    setTimeout(() => {
      let index = -1
      for (let i = 0; i < this.api.blocks.getBlocksCount(); i++) {
        if (this.api.blocks.getBlockByIndex(i)?.id === this.block?.id) {
          index = i
          break
        }
      }
      if (index === -1) return
      this.api.blocks.insert('paragraph', { text: formatInsertedDate() }, {}, index + 1, false)
      this.api.blocks.delete(index)
      this.api.caret.setToBlock(index, 'end')
    })
    return document.createElement('div')
  }

  save() {
    return {}
  }
}

// The paper-style block editor for one document: an Editor.js instance under
// a contenteditable title. Content changes are emitted upward; persistence
// (and its debounce) belongs to the documents store, not this component.
const props = defineProps({
  doc: { type: Object, required: true },
  blocks: { type: Array, default: null },
  tabKey: { type: String, default: '' },
  compact: { type: Boolean, default: false },
  // Only Daily notes (Daily/<year>/<month>/DD-MM-YY) actually sync a typed
  // time line into a real calendar event (Cookie-Worker's cookie-web-tasks/src/dailyEventSync.js) - the
  // highlight only appears there too, so it never implies a regular
  // document's line is doing something it isn't.
  dailyDate: { type: Date, default: null },
  // `@save` arrives as a prop rather than a declared emit: the unmount flush
  // reads Editor.js asynchronously, and Vue drops emits from an unmounted
  // component, so every save (blocks, title, tags, emoji, properties,
  // colour) calls the handler
  // directly.
  onSave: { type: Function, default: null },
})
const emit = defineEmits(['dirty', 'markdown-cancel', 'headings'])

const toasts = useToastStore()
const documents = useDocumentsStore()
const loadEditor = inject(LOAD_EDITOR_JS, loadEditorJs)
const holder = ref(null)
const editorReady = ref(false)
const titleEl = ref(null)
// The Properties panel's values. Like the title, they are this component's
// own copy, filled when a document is mounted: the store echoes each save
// back, and re-reading that mid-typing would undo what is being typed.
const tags = ref([])
const properties = ref([])
const color = ref(null)
const markdownOpen = ref(false)
let history = null
let editor = null
// Collapsed-heading view state for the mounted editor (headingCollapse.js).
let headingCollapse = null
let detachEditorListeners = null
let headingsFrame = null
let lastHeadingsSignature = ''
// Editor.js loads on the first mount (features/documents/editorJs.js). editorMount changes
// on every mount and on unmount, so an instance whose load finishes after
// either is never created. editorLoad settles once the current mount has its
// instance, or has given up on it.
let editorMount = 0
let editorLoad = null
let editorLoadFailed = false

// Editor.js emits a change for each block mutation. Serializing every block on
// every keystroke makes editing cost grow with the whole document, even though
// the store already waits before sending the result to the API. Coalesce those
// mutations here so both serialization and persistence are bounded.
const BLOCK_SERIALIZE_DEBOUNCE_MS = 300

// Images are uploaded to private file storage to avoid base64 bloat in documents.
const MAX_IMAGE_DIMENSION = 2048
const IMAGE_QUALITY = 0.85

async function compressImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    const objectUrl = URL.createObjectURL(file)

    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      let { width, height } = img

      // Scale down if image is too large
      if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        const ratio = Math.min(MAX_IMAGE_DIMENSION / width, MAX_IMAGE_DIMENSION / height)
        width = Math.round(width * ratio)
        height = Math.round(height * ratio)
      }

      canvas.width = width
      canvas.height = height

      if (!ctx) {
        URL.revokeObjectURL(objectUrl)
        reject(new Error('Image compression failed'))
        return
      }
      ctx.drawImage(img, 0, 0, width, height)

      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(new File([blob], file.name, { type: file.type }))
          } else {
            reject(new Error('Image compression failed'))
          }
        },
        file.type,
        IMAGE_QUALITY,
      )
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Failed to load image'))
    }
    img.src = objectUrl
  })
}

async function uploadFileToBlob(file) {
  // Compress image before upload
  const compressedFile = await compressImage(file)

  const formData = new FormData()
  formData.append('image', compressedFile)
  const headers = await documents.authHeaders()

  const data = await jsonRequest(`${TASKS_API_URL}/tasks/image-upload`, {
    ...UNTRACKED,
    method: 'POST',
    headers,
    body: formData,
  }).catch((error) => {
    if (!error.status) throw error
    throw new Error(error.body?.error || 'Upload failed')
  })
  return data.url
}

const imageUploader = createImageUploader(uploadFileToBlob, (message, kind) =>
  toasts.notify(message, kind),
)

// The current mount's instance, once Editor.js has loaded for it. A save asked
// for while it loads (Restore, leaving the page) waits rather than reading an
// empty editor. With no instance at all (the load failed, or the editor was
// unmounted first) there are no blocks to read, and an empty list would save
// the document as empty, so it refuses instead.
async function currentEditor() {
  let waited = null
  while (!editor && editorLoad && editorLoad !== waited) {
    waited = editorLoad
    await waited
  }
  if (!editor) throw new Error('The editor did not load.')
  return editor
}

async function readBlocks(target) {
  target ??= await currentEditor()
  await target.isReady
  const output = await target.save()
  // The Date tool is transient — it swaps itself for a paragraph. Should a
  // save catch it mid-swap, persisting it would re-run its replacement on
  // every future load, so it never reaches storage.
  return output.blocks.filter((block) => block.type !== 'date')
}

async function serializeAndEmitBlocks() {
  if (!editor) return
  const activeEditor = editor
  const documentId = props.doc.id
  const tabId = props.tabKey
  try {
    const blocks = await readBlocks(activeEditor)
    props.onSave?.(tabId ? { id: documentId, tabId, blocks } : { id: documentId, blocks })
  } catch (error) {
    console.error('Reading editor content failed:', error)
  }
}

const blockSaveScheduler = createDocumentSaveScheduler(
  serializeAndEmitBlocks,
  BLOCK_SERIALIZE_DEBOUNCE_MS,
)

function scheduleBlocksSave() {
  // Announce the edit before the scheduler's own debounce, not after it.
  // Block saves run through two delays — this serializer's, then the store's
  // — and the store only leaves 'saved' once it is handed a payload, so
  // without this the document reads "All changes saved" for the whole
  // serialize window while an edit is sitting here unsaved.
  emit('dirty')
  blockSaveScheduler.schedule()
}

function flushPendingBlocks() {
  return blockSaveScheduler.flush()
}

async function snapshot() {
  await flushPendingBlocks()
  return {
    title: titleEl.value?.textContent ?? '',
    // A caller can click Save in the same task that Editor.js observes a DOM
    // mutation. Read the editor directly here so an explicit snapshot never
    // returns the cached pre-edit blocks before onChange has scheduled work.
    blocks: await readBlocks(),
  }
}

function setAllCollapsed(shouldCollapse) {
  headingCollapse?.setAllCollapsed(shouldCollapse)
}

function scheduleHeadingsEmit() {
  if (headingsFrame !== null) return
  headingsFrame = requestAnimationFrame(() => {
    headingsFrame = null
    if (!editorReady.value || !editor) return
    const headings = collectHeadings(editor.blocks).map(({ id, index, level, text }) => ({
      id,
      index,
      level,
      text,
    }))
    const signature = JSON.stringify(headings.map(({ id, level, text }) => [id, level, text]))
    if (signature === lastHeadingsSignature) return
    lastHeadingsSignature = signature
    emit('headings', headings)
  })
}

function scrollToHeading({ id, text, level, occurrence = 0 } = {}) {
  if (!editorReady.value || !editor) return
  const headings = collectHeadings(editor.blocks)
  const target =
    (id && headings.find((entry) => entry.id === id)) ||
    headings.filter((entry) => entry.text === text && entry.level === level)[occurrence] ||
    headings[0]
  if (!target) return
  headingCollapse?.reveal(target.id, true)
  target.element.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  editor.caret?.setToBlock?.(target.index, 'end')
}

function activeHeadingIdAt(referenceTop) {
  if (!editorReady.value || !editor) return ''
  const headings = collectHeadings(editor.blocks)
  let current = ''
  for (const entry of headings) {
    const top = entry.element.getBoundingClientRect().top
    if (top <= referenceTop + 80) current = entry.id
    else break
  }
  return current || headings[0]?.id || ''
}

defineExpose({
  flushPendingBlocks,
  snapshot,
  editorReady,
  setAllCollapsed,
  scrollToHeading,
  activeHeadingIdAt,
  markdownOpen,
  toggleMarkdown,
  exportToPDF,
  exportToMarkdown,
})

// Template drafts have no source document. Ordinary notes without any
// checklists need neither the conversion UI nor its task subscriptions.
function refreshChecklistTasks() {
  hasChecklist.value = !props.compact && Boolean(holder.value?.querySelector('.cdx-list-checklist'))
  if (hasChecklist.value) checklistTasks.value?.scan()
}

function onBlocksChanged() {
  scheduleBlocksSave()
  headingCollapse?.refresh()
  scheduleHeadingsEmit()
  if (props.dailyDate) highlightScheduleLines(holder.value)
  refreshChecklistTasks()
}

// `[[` link autocomplete: features/documents/linkAutocompleteSession.js, loaded on the first
// `[[` typed, handles the holder's events. linkPopup is the popup's
// { items, loading, anchorRect }, or null while it is closed. linkMount
// changes on every remount and unmount, so a session whose import finishes
// after one is never created.
const linkPopup = ref(null)
const linkPopupEl = ref(null)
let linkSession = null
let linkMount = 0
async function onLinkEvent(event) {
  if (!linkSession) {
    if (event.type !== 'input' || !document.getSelection()?.focusNode?.textContent?.includes('[['))
      return
    const mount = linkMount
    const { createLinkAutocompleteSession } =
      await import('../features/documents/linkAutocompleteSession')
    if (mount !== linkMount) return
    linkSession ??= createLinkAutocompleteSession({
      excludeDocumentId: props.doc.id,
      popup: linkPopup,
      popupEl: linkPopupEl,
      onBeforeInsert: () => history?.checkpoint(),
      onInsert: onBlocksChanged,
    })
  }
  linkSession.handleEvent(event)
}
function closeLinkSession() {
  linkMount++
  linkSession?.dispose()
  linkSession = null
}

function mountEditor() {
  if (!holder.value) return
  editorReady.value = false
  liveLists.clear()
  markdownOpen.value = false
  // The title is contenteditable, so it is filled imperatively — a template
  // text binding would re-render on the store's own save echo and throw the
  // caret back to the start mid-typing.
  if (titleEl.value) titleEl.value.textContent = props.doc.title ?? ''
  tags.value = [...(props.doc.tags ?? [])]
  // A document saved before properties existed has none. The panel never
  // edits the list in place, so the document's own array is safe to show.
  properties.value = props.doc.properties ?? []
  color.value = props.doc.color ?? null
  headingCollapse?.destroy()
  headingCollapse = null
  closeLinkSession()
  detachEditorListeners?.()
  detachEditorListeners = null
  editor?.destroy?.()
  editor = null
  // Pinia wraps document rows in reactive proxies. Editor.js tools may clone
  // their input internally, and structuredClone cannot copy a Vue Proxy, so
  // hand the editor a plain detached copy of the persisted block data, with
  // its inline HTML sanitised (display only: nothing is saved back for it).
  if (headingsFrame !== null) {
    cancelAnimationFrame(headingsFrame)
    headingsFrame = null
  }
  lastHeadingsSignature = ''
  const sourceBlocks = props.blocks ?? props.doc.blocks
  const blocks = Array.isArray(sourceBlocks) ? sanitizeEditorBlocks(toPlain(sourceBlocks)) : []
  loadAndCreateEditor(blocks)
}

function loadAndCreateEditor(blocks) {
  const mount = ++editorMount
  editorLoadFailed = false
  editorLoad = loadEditor().then(
    (modules) => {
      if (mount === editorMount && holder.value?.isConnected) createEditor(modules, blocks)
    },
    (error) => {
      if (mount !== editorMount) return
      editorLoadFailed = true
      console.error('Loading the editor failed:', error)
      toasts.notify('The editor could not load. Check your connection and reload.', 'error')
    },
  )
}

// A load that failed offline is tried again once the connection is back.
// Nothing could be typed into the body meanwhile, so the document's own
// blocks are still the content.
function onOnline() {
  if (!editorLoadFailed || !holder.value) return
  const sourceBlocks = props.blocks ?? props.doc.blocks
  loadAndCreateEditor(
    Array.isArray(sourceBlocks) ? sanitizeEditorBlocks(toPlain(sourceBlocks)) : [],
  )
}

function createEditor({ EditorJS, Header, List, Delimiter, ImageTool, DragDrop }, blocks) {
  editor = new EditorJS({
    holder: holder.value,
    data: { blocks },
    placeholder: 'Write something, or press Tab for blocks…',
    tools: {
      header: {
        class: Header,
        inlineToolbar: ['link', 'bold', 'italic'],
        config: { placeholder: 'Heading', levels: [1, 2, 3], defaultLevel: 2 },
      },
      // List v2 covers unordered/ordered/checklist styles in one tool — a
      // separate Checklist tool would double-list "Checklist" in the "/" menu.
      list: { class: List, inlineToolbar: true, config: { defaultStyle: 'unordered' } },
      table: { class: UniverSheetTool, config: { onChange: scheduleBlocksSave } },
      code: { class: CodeBlockTool, config: { placeholder: 'Write code here…' } },
      delimiter: Delimiter,
      date: InsertDateTool,
      excalidraw: { class: ExcalidrawBlockTool, config: { onChange: scheduleBlocksSave } },
      image: { class: ImageTool, config: { uploader: imageUploader } },
      taskList: {
        class: LiveTaskListTool,
        config: {
          connect: (tool) => liveLists.add(tool),
          disconnect: (tool) => liveLists.delete(tool),
          checkpoint,
        },
      },
      kanban: KanbanBlockTool,
      toc: TocBlockTool,
    },
    onChange: onBlocksChanged,
    onReady: () => {
      if (!editor || !holder.value?.isConnected) return
      editorReady.value = true
      new DragDrop(editor)
      history = attachDocumentHistory({
        editor,
        holder: holder.value,
        onRestore: onBlocksChanged,
      })
      // Code is attached first so it claims a paste before the table handler.
      const detachCode = attachCodePaste({ editor, holder: holder.value })
      const detachTable = attachTablePaste({ editor, holder: holder.value })
      // Editor.js batches changes and reports them some 400 ms later. Taking
      // the browser's own event as well means a tab switch, unmount or closed
      // page inside that window still has an edit to flush. The block menu's
      // filter field is typing too, but not into the document.
      const onEditorInput = (event) => {
        scheduleHeadingsEmit()
        if (!event.target.closest?.('.ce-popover')) scheduleBlocksSave()
      }
      holder.value.addEventListener('input', onEditorInput)
      detachEditorListeners = () => {
        history.detach()
        history = null
        detachCode()
        detachTable()
        holder.value?.removeEventListener('input', onEditorInput)
      }
      headingCollapse = createHeadingCollapse({
        editor,
        holder: holder.value,
        docId: props.tabKey ? `${props.doc.id}:${props.tabKey}` : props.doc.id,
      })
      if (props.dailyDate) highlightScheduleLines(holder.value)
      refreshChecklistTasks()
      scheduleHeadingsEmit()
    },
  })
}

// Leaving the page (or hiding it: iOS Safari and the installed app may never
// fire pagehide) must send the edit now, not arm the store's 800 ms timer,
// which a closing tab never reaches. Only an edit still on its way is sent;
// a refused or offline-queued save is left for its own Retry path.
async function flushOnLeave() {
  await flushPendingBlocks()
  if (documents.saveState === 'saving') await documents.flushPendingSave()
}
function onPageHide() {
  void flushOnLeave()
}
function onVisibilityChange() {
  if (document.visibilityState === 'hidden') void flushOnLeave()
}

onMounted(() => {
  mountEditor()
  for (const type of ['input', 'keydown', 'keyup', 'click', 'focusout'])
    holder.value?.addEventListener(type, onLinkEvent, true)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  // An Editor.js load still in flight creates no instance after this.
  editorMount++
  if (headingsFrame !== null) {
    cancelAnimationFrame(headingsFrame)
    headingsFrame = null
  }
  const activeEditor = editor
  headingCollapse?.destroy()
  headingCollapse = null
  closeLinkSession()
  detachEditorListeners?.()
  detachEditorListeners = null
  Promise.resolve(flushPendingBlocks()).finally(() => {
    editor = null
    blockSaveScheduler.cancel()
    activeEditor?.destroy?.()
  })
})

// Switching to another document rebuilds the instance; Editor.js has no
// cheap "replace all content" path that keeps tool state consistent.
watch(
  () => props.doc.id,
  () => mountEditor(),
)

function onTitleInput(event) {
  props.onSave?.({ id: props.doc.id, title: event.target.textContent ?? '' })
}

function onTagsChange(list) {
  tags.value = list
  props.onSave?.({ id: props.doc.id, tags: list })
}

function onPropertiesChange(list) {
  properties.value = list
  props.onSave?.({ id: props.doc.id, properties: list })
}

function onColorChange(value) {
  color.value = value
  props.onSave?.({ id: props.doc.id, color: value })
}

// A tag's icon and colour belong to the tag, not to this document, so they
// are saved on their own rather than with the document.
function onTagStyle({ name, ...style }) {
  documents.setTagStyle(name, style)
}

// Enter in the title moves into the body, like paper.
function onTitleEnter() {
  try {
    editor?.caret?.setToFirstBlock?.('start')
  } catch {
    editor?.focus?.()
  }
}

function cancelMarkdown() {
  markdownOpen.value = false
  emit('markdown-cancel')
}

function toggleMarkdown() {
  markdownOpen.value = !markdownOpen.value
}

function insertMarkdown(blocks) {
  appendBlocks(blocks)
  markdownOpen.value = false
}

function appendBlocks(blocks) {
  if (!editorReady.value) return
  const count = editor.blocks.getBlocksCount()
  const last = count ? editor.blocks.getBlockByIndex(count - 1) : null
  const replaceEmpty = last?.name === 'paragraph' && last.isEmpty
  history.checkpoint()
  editor.blocks.insertMany(blocks, count)
  if (replaceEmpty) editor.blocks.delete(count - 1)
  onBlocksChanged()
  editor.caret.setToLastBlock('end')
}

// Read the live blocks so repeated clicks and unsaved template edits reuse
// the same section. Reflections follow ordinary document save and undo.
function writeReflection() {
  if (!editorReady.value) return
  const count = editor.blocks.getBlocksCount()
  for (let i = 0; i < count; i++) {
    const block = editor.blocks.getBlockByIndex(i)
    if (block.name !== 'header') continue
    const text = block.holder.querySelector('.ce-header')?.textContent.trim()
    if (!/^(personal )?reflections?$/i.test(text)) continue
    headingCollapse?.reveal(block.id, true)
    let next = i + 1
    while (
      next + 1 < count &&
      editor.blocks.getBlockByIndex(next).name === 'paragraph' &&
      editor.blocks.getBlockByIndex(next + 1).name === 'paragraph'
    )
      next++
    if (next === count || editor.blocks.getBlockByIndex(next).name !== 'paragraph') {
      history.checkpoint()
      editor.blocks.insert('paragraph', {}, undefined, next, true)
      onBlocksChanged()
    }
    editor.caret.setToBlock(next, 'end')
    return
  }
  appendBlocks([
    { type: 'header', data: { text: 'Reflections', level: 2 } },
    { type: 'paragraph', data: { text: '' } },
  ])
}

async function exportToMarkdown() {
  try {
    await flushPendingBlocks()
    const title = titleEl.value?.textContent ?? 'Untitled'
    const blocks = await prepareExportBlocks(await readBlocks())
    const markdown = convertBlocksToMarkdown(blocks, title)
    const filename = sanitizeFilename(title)
    downloadMarkdown(markdown, filename)
    toasts.notify('Document exported to Markdown', 'success')
  } catch (error) {
    console.error('Markdown export failed:', error)
    toasts.notify(error.message || 'Failed to export to Markdown', 'error')
  }
}

// Export commands from the palette; the editor is the only place that can
// read the open document's blocks.
watch(
  () => documents.viewActionRequest,
  (request) => {
    const exporters = { 'export-markdown': exportToMarkdown, 'export-pdf': exportToPDF }
    const run = exporters[request?.action]
    if (!run) return
    documents.viewActionRequest = null
    run()
  },
  { immediate: true },
)

async function exportToPDF() {
  try {
    await flushPendingBlocks()
    const title = titleEl.value?.textContent ?? 'Untitled'
    const blocks = await prepareExportBlocks(await readBlocks())
    const html = convertBlocksToHTML(blocks, title)
    const filename = sanitizeFilename(title)
    await downloadPDF(html, filename)
    toasts.notify('Document exported to PDF', 'success')
  } catch (error) {
    console.error('PDF export failed:', error)
    toasts.notify(error.message || 'Failed to export to PDF', 'error')
  }
}
</script>

<template>
  <div
    class="document-editor"
    :class="{ compact, tinted: color }"
    :style="color ? { '--doc-tint': color } : undefined"
  >
    <div class="document-header">
      <div class="document-title-row">
        <div v-if="!compact" class="document-icon-picker">
          <EmojiPicker
            label="Change document icon"
            :emoji="doc.emoji || '🔹'"
            icons
            @select="props.onSave?.({ id: doc.id, emoji: $event })"
          />
        </div>
        <h1
          ref="titleEl"
          class="document-title"
          contenteditable="true"
          spellcheck="false"
          data-placeholder="Untitled"
          aria-label="Document title"
          @input="onTitleInput"
          @keydown.enter.prevent="onTitleEnter"
        ></h1>
      </div>
      <DocumentProperties
        v-if="!compact"
        :tags="tags"
        :color="color"
        :properties="properties"
        :tag-styles="documents.tagStyles"
        @update:tags="onTagsChange"
        @update:color="onColorChange"
        @update:properties="onPropertiesChange"
        @tag-style="onTagStyle"
      />
    </div>
    <DailyJournal
      v-if="dailyDate && !compact"
      :date="dailyDate"
      :ready="editorReady"
      @reflect="writeReflection"
    />
    <DocumentMarkdownForm v-if="markdownOpen" @insert="insertMarkdown" @cancel="cancelMarkdown" />
    <div ref="holder" class="document-blocks" :inert="!editorReady" :aria-busy="!editorReady"></div>
    <Teleport v-for="tool in liveLists" :key="tool.key" :to="tool.root">
      <LiveTaskList :initial="tool.data" @select="(source, label) => tool.select(source, label)" />
    </Teleport>
    <ChecklistTasks
      ref="checklistTasks"
      v-if="hasChecklist && editorReady && holder"
      :key="doc.id"
      :holder="holder"
      :document-id="doc.id"
      @checkpoint="checkpoint"
      @changed="onBlocksChanged"
    />
    <DocumentLinks
      v-if="!compact"
      :id="doc.id"
      :updated-at="doc.updated_at"
      :holder="editorReady && holder"
      @append="appendBlocks"
    />
    <LinkAutocomplete
      v-if="linkPopup"
      ref="linkPopupEl"
      v-bind="linkPopup"
      @pick="linkSession.pick($event)"
      @close="linkSession.dismiss()"
    />
  </div>
</template>

<style scoped>
.document-editor {
  width: 100%;
  max-width: none;
  box-sizing: border-box;
  margin: 0 auto;
  padding: 40px 24px 120px;
  transition: background var(--transition-fast);
}

/* A document with a background colour tints its whole page: the colour is
   mixed into whatever is behind it, so it reads in light and dark. */
.document-editor.tinted {
  background: color-mix(in srgb, var(--doc-tint) 12%, transparent);
}

/* The title and the Properties panel, in the body's 720px column. The
   padding reaches 16px past the column on each side, so the text inside
   stays in line with the body below. */
.document-header {
  --header-pad: 16px;
  box-sizing: content-box;
  max-width: 720px;
  /* Centred like the body's column; in a pane narrower than the column plus
     its padding, the padding runs into the gutter instead of pushing the
     text in. */
  margin: 0 max(calc(-1 * var(--header-pad)), calc((100% - 720px - 2 * var(--header-pad)) / 2)) 12px;
  padding: 12px var(--header-pad);
}

.document-title-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.document-icon-picker {
  flex-shrink: 0;
  /* The picker's button (a 32px icon) is 40px wide. The slot is that size
     before the picker has loaded, so the title does not move when it does. */
  min-width: 40px;
  min-height: 38px;
}

.document-icon-picker :deep(.composer-emoji-btn) {
  padding: 0;
  font-size: 32px;
  line-height: 1.2;
}

.document-icon-picker :deep(.composer-emoji-popover) {
  top: calc(100% + 8px);
  bottom: auto;
  left: 0;
  right: auto;
  width: min(320px, calc(100vw - 64px));
}

.document-title {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  margin: 0;
  font-size: 32px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
  outline: none;
}

.document-title:focus-visible,
.document-blocks :deep(.kanban-lane__title:focus-visible),
.document-blocks :deep(.kanban-task__title:focus-visible),
.document-blocks :deep(.kanban-task__description:focus-visible) {
  box-shadow: inset 0 -2px 0 var(--accent-soft);
}

.document-blocks :deep(.code-block__textarea:focus-visible) {
  outline: 2px solid var(--accent-soft);
  outline-offset: 2px;
  border-radius: 4px;
}

.document-title:empty::before {
  content: attr(data-placeholder);
  color: var(--text-secondary);
  opacity: 0.5;
}

:deep(.markdown-import button) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12px;
  padding: 6px 12px;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid var(--border-color);
  background: var(--bg-card);
  color: var(--text-secondary);
  transition: background var(--transition-fast);
}

:deep(.markdown-import button:hover) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.document-editor.compact {
  max-width: none;
  padding: 8px 18px 28px;
}

.document-editor.compact .document-header {
  --header-pad: 10px;
  margin-bottom: 6px;
  padding-block: 6px;
}

.document-editor.compact .document-title {
  max-width: none;
  font-size: 24px;
}

.document-editor.compact .document-blocks :deep(.codex-editor__redactor) {
  min-height: 180px;
  padding-bottom: 32px !important;
}

/* Editor.js paints for a light page by default; pull its chrome onto the
   app's theme tokens so it follows dark mode too. */
.document-blocks :deep(.ce-block__content),
.document-blocks :deep(.ce-toolbar__content) {
  max-width: 720px;
}

.document-blocks :deep(.ce-block--stretched .ce-block__content) {
  max-width: none;
}

.document-editor.compact .document-blocks :deep(.ce-block__content),
.document-editor.compact .document-blocks :deep(.ce-toolbar__content) {
  max-width: 100%;
}

.document-blocks :deep(.codex-editor__redactor) {
  padding-bottom: 120px !important;
}

/* Leave room to click below the last block without pushing connections
   past the bottom of the screen on short notes. */
.document-blocks:has(~ .wiki) :deep(.codex-editor__redactor) {
  padding-bottom: 48px !important;
}

.document-blocks :deep(.ce-paragraph[data-placeholder]:empty::before) {
  color: var(--text-secondary);
}

/* A line synced into a real calendar event (see documentScheduleHighlight.js
   and Cookie-Worker's cookie-web-tasks/src/dailyEventSync.js) - only ever applied on Daily notes. */
.document-blocks :deep(.is-schedule-line) {
  font-family: var(--font-mono);
  color: var(--schedule-line);
}

/* A checklist item's checkbox rounds into a circle once its line syncs to a
   calendar event, so it reads as "this is an event", not a plain to-do
   (which stays the tool's default square). Unordered/ordered list items
   have no checkbox at all, so this never applies to them. */
.document-blocks :deep(.is-schedule-checkbox) {
  border-radius: 50% !important;
}

.document-blocks :deep(.ce-popover),
.document-blocks :deep(.ce-inline-toolbar),
.document-blocks :deep(.ce-conversion-toolbar) {
  background: var(--bg-dialog);
  border-color: var(--border-color);
  color: var(--text-primary);
  box-shadow: var(--shadow-md);
}

.document-blocks :deep(.ce-popover-item),
.document-blocks :deep(.ce-popover-item__title),
.document-blocks :deep(.ce-inline-tool),
.document-blocks :deep(.ce-conversion-tool) {
  color: var(--text-primary);
}

.document-blocks :deep(.ce-popover-item:hover),
.document-blocks :deep(.ce-inline-tool:hover),
.document-blocks :deep(.ce-conversion-tool:hover) {
  background: var(--bg-hover);
}

.document-blocks :deep(.ce-popover-item__icon),
.document-blocks :deep(.ce-toolbar__plus),
.document-blocks :deep(.ce-toolbar__settings-btn) {
  color: var(--text-primary);
  background: transparent;
}

.document-blocks :deep(.ce-toolbar__plus:hover),
.document-blocks :deep(.ce-toolbar__settings-btn:hover) {
  background: var(--bg-hover);
}

.document-blocks :deep(.code-block) {
  margin: 8px 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-input);
  overflow: hidden;
}

.document-blocks :deep(.code-block__bar) {
  display: flex;
  justify-content: flex-end;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-color);
}

.document-blocks :deep(.code-block__language) {
  padding: 3px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.document-blocks :deep(.code-block__language:focus-visible) {
  outline: 2px solid var(--text-primary);
  outline-offset: 0;
}

/* The textarea sits on top of the highlighted preview in the same grid
   cell; both share font, padding and wrapping so glyphs line up exactly. */
.document-blocks :deep(.code-block__editor) {
  display: grid;
}

.document-blocks :deep(.code-block__preview),
.document-blocks :deep(.code-block__textarea) {
  grid-area: 1 / 1;
  box-sizing: border-box;
  width: 100%;
  min-height: 3.5em;
  margin: 0;
  padding: 12px 14px;
  border: 0;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.55;
  tab-size: 2;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.document-blocks :deep(.code-block__preview) {
  color: var(--text-primary);
  pointer-events: none;
}

.document-blocks :deep(.code-block__preview code) {
  font: inherit;
  white-space: inherit;
}

.document-blocks :deep(.code-block__textarea) {
  display: block;
  resize: none;
  overflow: hidden;
  background: transparent;
  color: transparent;
  caret-color: var(--text-primary);
  outline: none;
}

.document-blocks :deep(.code-block__textarea::placeholder) {
  color: var(--text-secondary);
}

.document-blocks :deep(.code-block__textarea::selection) {
  background: var(--accent-soft);
}

/* Highlight palette on the app's tokens, so both themes stay consistent. */
.document-blocks :deep(.code-block .hljs-comment),
.document-blocks :deep(.code-block .hljs-quote) {
  color: var(--text-secondary);
  font-style: italic;
}

.document-blocks :deep(.code-block .hljs-keyword),
.document-blocks :deep(.code-block .hljs-selector-tag),
.document-blocks :deep(.code-block .hljs-built_in),
.document-blocks :deep(.code-block .hljs-doctag),
.document-blocks :deep(.code-block .hljs-meta) {
  color: var(--code-keyword);
}

.document-blocks :deep(.code-block .hljs-string),
.document-blocks :deep(.code-block .hljs-regexp),
.document-blocks :deep(.code-block .hljs-addition),
.document-blocks :deep(.code-block .hljs-template-tag) {
  color: var(--code-string);
}

.document-blocks :deep(.code-block .hljs-number),
.document-blocks :deep(.code-block .hljs-literal),
.document-blocks :deep(.code-block .hljs-symbol),
.document-blocks :deep(.code-block .hljs-bullet) {
  color: var(--code-number);
}

.document-blocks :deep(.code-block .hljs-title),
.document-blocks :deep(.code-block .hljs-section),
.document-blocks :deep(.code-block .hljs-name),
.document-blocks :deep(.code-block .hljs-selector-id),
.document-blocks :deep(.code-block .hljs-selector-class) {
  color: var(--code-title);
}

.document-blocks :deep(.code-block .hljs-attr),
.document-blocks :deep(.code-block .hljs-attribute),
.document-blocks :deep(.code-block .hljs-variable),
.document-blocks :deep(.code-block .hljs-template-variable),
.document-blocks :deep(.code-block .hljs-type),
.document-blocks :deep(.code-block .hljs-params) {
  color: var(--code-attr);
}

.document-blocks :deep(.code-block .hljs-deletion) {
  color: var(--danger);
}

.document-blocks :deep(.code-block .hljs-emphasis) {
  font-style: italic;
}

.document-blocks :deep(.code-block .hljs-strong) {
  font-weight: 700;
}

.document-blocks :deep(.univer-sheet-block) {
  /* Keep sheet canvas layers beneath the document insertion menu. */
  isolation: isolate;
  width: 100%;
  margin: 12px 0;
}

.document-blocks :deep(.univer-sheet-block__canvas),
.document-blocks :deep(.univer-sheet-block__loading) {
  width: 100%;
  height: 340px;
  min-height: 180px;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  box-shadow: var(--shadow-sm);
}

.document-blocks :deep(.univer-sheet-block__canvas) {
  resize: vertical;
}

.document-blocks :deep(.univer-sheet-block__loading) {
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  font-size: 13px;
}

.document-blocks :deep(.univer-sheet-block__loading.error) {
  color: var(--danger);
}

.document-editor.compact .document-blocks :deep(.univer-sheet-block__canvas),
.document-editor.compact .document-blocks :deep(.univer-sheet-block__loading) {
  height: 260px;
}

@media (max-width: 760px) {
  .document-blocks :deep(.univer-sheet-block) {
    width: calc(100% + 48px);
    margin-left: -24px;
  }
}

.document-blocks :deep(.excalidraw-block) {
  width: 100%;
  margin: 12px 0;
}

.document-blocks :deep(.excalidraw-block__canvas),
.document-blocks :deep(.excalidraw-block__loading) {
  width: 100%;
  height: 420px;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
}

.document-blocks :deep(.excalidraw-block__loading) {
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  font-size: 13px;
}

.document-blocks :deep(.excalidraw-block__loading.error) {
  color: var(--danger);
}

.document-blocks :deep(.excalidraw-block .excalidraw) {
  --color-primary: var(--accent);
  --color-primary-darker: var(--accent-hover);
  font-family: var(--font-family);
}

.document-editor.compact .document-blocks :deep(.excalidraw-block__canvas),
.document-editor.compact .document-blocks :deep(.excalidraw-block__loading) {
  height: 320px;
}

@media (max-width: 760px) {
  .document-blocks :deep(.excalidraw-block) {
    width: calc(100% + 48px);
    margin-left: -24px;
  }

  .document-blocks :deep(.excalidraw-block__canvas),
  .document-blocks :deep(.excalidraw-block__loading) {
    height: 360px;
  }
}

.document-blocks :deep(.ce-block--collapsed-hidden) {
  display: none;
}

/* A collapsed heading says so even when the toolbar isn't showing. */
.document-blocks :deep(.ce-block--collapsed .ce-block__content::after) {
  content: '…';
  display: block;
  margin-top: -4px;
  color: var(--text-secondary);
}

.document-blocks :deep(.ce-toolbar__collapse) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbox-buttons-size, 26px);
  height: var(--toolbox-buttons-size, 26px);
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.document-blocks :deep(.ce-toolbar__collapse[hidden]) {
  display: none;
}

.document-blocks :deep(.ce-toolbar__collapse:hover) {
  background: var(--bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--text-primary);
}

.document-blocks :deep(.ce-toolbar__collapse:focus-visible) {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}

.document-blocks :deep(.image-tool__caption) {
  border: none;
  box-shadow: none;
  background: transparent;
  text-align: center;
}

/* The "Caption" placeholder is absolutely positioned inside the caption, so
   it needs its own full width to centre with the text. */
.document-blocks :deep(.image-tool__caption[data-placeholder]::before) {
  left: 0;
  right: 0;
  width: auto;
  text-align: center;
}

.document-blocks :deep(.toc-block) {
  display: block;
  margin: 12px 0;
  padding: 4px 0;
}

.document-blocks :deep(.toc-block__title) {
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.document-blocks :deep(.toc-block__list) {
  margin: 0;
  padding: 0;
  list-style: none;
}

.document-blocks :deep(.toc-block__item) {
  padding-left: calc(var(--toc-depth, 0) * 16px);
}

.document-blocks :deep(.toc-block__link) {
  display: block;
  width: 100%;
  padding: 3px 0;
  border: 0;
  background: none;
  font: inherit;
  text-align: left;
  color: var(--accent-color);
  cursor: pointer;
  overflow-wrap: anywhere;
}

.document-blocks :deep(.toc-block__link:hover) {
  text-decoration: underline;
}

.document-blocks :deep(.toc-block__link:focus-visible) {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
  border-radius: 4px;
}

.document-blocks :deep(.toc-block__empty) {
  color: var(--text-secondary);
  font-size: 13px;
}

.document-blocks :deep(.kanban-block) {
  display: block;
  margin: 12px 0;
}

.document-blocks :deep(.kanban-board) {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  overflow-x: auto;
  padding-bottom: 4px;
}

.document-blocks :deep(.kanban-lane) {
  display: flex;
  flex-direction: column;
  flex: 0 0 240px;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
}

.document-blocks :deep(.kanban-lane__header) {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.document-blocks :deep(.kanban-lane__title) {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  font-size: 13px;
  color: var(--text-primary);
  outline: none;
  overflow-wrap: break-word;
}

.document-blocks :deep(.kanban-lane__tasks) {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* A non-zero floor even with zero tasks, so an empty lane still has a
     droppable area rather than collapsing to a sliver between the lane
     title and the "+ Add task" button. */
  min-height: 20px;
}

.document-blocks :deep(.kanban-task) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-input);
  cursor: grab;
}

.document-blocks :deep(.kanban-task--dragging) {
  opacity: 0.4;
}

.document-blocks :deep(.kanban-drop-indicator) {
  height: 3px;
  border-radius: 2px;
  background: var(--accent);
  flex: 0 0 auto;
}

.document-blocks :deep(.kanban-task__header) {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.document-blocks :deep(.kanban-task__title) {
  flex: 1;
  min-width: 0;
  font-weight: 500;
  font-size: 13px;
  color: var(--text-primary);
  outline: none;
  overflow-wrap: break-word;
  /* Overrides the card's own grab cursor - editing text here shouldn't
     look like it's about to start a drag. */
  cursor: text;
}

.document-blocks :deep(.kanban-task__description) {
  font-size: 12px;
  color: var(--text-secondary);
  outline: none;
  overflow-wrap: break-word;
  white-space: pre-wrap;
  cursor: text;
}

.document-blocks :deep(.kanban-lane__title[data-placeholder]:empty::before),
.document-blocks :deep(.kanban-task__title[data-placeholder]:empty::before),
.document-blocks :deep(.kanban-task__description[data-placeholder]:empty::before) {
  content: attr(data-placeholder);
  color: var(--text-secondary);
  opacity: 0.5;
}

.document-blocks :deep(.kanban-lane__delete),
.document-blocks :deep(.kanban-task__delete) {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.document-blocks :deep(.kanban-lane__delete:hover),
.document-blocks :deep(.kanban-task__delete:hover) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.document-blocks :deep(.kanban-lane__add-task),
.document-blocks :deep(.kanban-board__add-lane) {
  align-self: flex-start;
  padding: 4px 8px;
  border: 1px dashed var(--border-color);
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}

.document-blocks :deep(.kanban-lane__add-task) {
  align-self: stretch;
  text-align: left;
}

.document-blocks :deep(.kanban-board__add-lane) {
  margin-top: 8px;
}

.document-blocks :deep(.kanban-lane__add-task:hover),
.document-blocks :deep(.kanban-board__add-lane:hover) {
  border-color: var(--accent);
  color: var(--text-primary);
}
/* Cookie link chips (the hrefs features/documents/documentLinks.js parses), each with its
   type's icon. A deleted target is marked at runtime only. The plain
   `content` before each alt-text one is for engines without alt text. */
.document-blocks
  :deep(
    :is(
      a[href^='/documents/'],
      a[href^='/inbox?open='],
      a[href^='/tasks?task='],
      a[href^='/calendar?date=']
    )
  ) {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--bg-hover);
  color: var(--text-primary);
  text-decoration: none;
  cursor: pointer;
}
.document-blocks :deep(a[href^='/documents/'])::before {
  content: '📄 ';
  content: '📄 ' / '';
}
.document-blocks :deep(a[href^='/documents/file/'])::before {
  content: '📎 ';
  content: '📎 ' / '';
}
.document-blocks :deep(a[href^='/inbox?open='])::before {
  content: '✉️ ';
  content: '✉️ ' / '';
}
.document-blocks :deep(a[href^='/tasks?task='])::before {
  content: '☑️ ';
  content: '☑️ ' / '';
}
.document-blocks :deep(a[href^='/calendar?date='])::before {
  content: '📅 ';
  content: '📅 ' / '';
}
.document-blocks :deep(a.cookie-link-missing) {
  color: var(--text-secondary);
  text-decoration: line-through;
  opacity: 0.6;
}
</style>
