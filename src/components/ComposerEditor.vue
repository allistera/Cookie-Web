<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'

import { escapeHtml, plainTextToHtml } from '../features/mail/composeHtml'
import { convertEmojiToEmoticons } from '../features/mail/emoticons'
import { filterSlashCommands } from '../features/mail/slashCommands'
import { sanitizeEmailHtml } from '../features/mail/sanitizeEmailHtml'
import { getSlashSnippetCommands } from '../features/mail/snippets'
import { renderSnippetPreview, snippetFields } from '../features/mail/snippetVariables'

const props = defineProps({
  modelValue: { type: String, default: '' },
  ariaLabel: { type: String, default: undefined },
  placeholder: { type: String, default: 'Write your message, or type “/” for commands…' },
  // Hides the AI "Generate Message" slash command (e.g. in the signature editor).
  hideGenerate: { type: Boolean, default: false },
  snippets: { type: Array, default: () => [] },
  recipientValues: { type: Object, default: () => ({}) },
  // What the message is about ({ subject, to, replyToMessageId }), for the
  // writing suggestions. Left out, the editor never asks for any (the
  // signature and snippet editors).
  smartCompose: { type: Object, default: null },
})
const emit = defineEmits([
  'update:modelValue',
  'update:text',
  'generate',
  'focusPrev',
  'previewState',
])

const editorRef = ref(null)
const previewSnippet = ref(null)
const previewValues = ref({})
const previewFirstInputRef = ref(null)
const previewBackdropRef = ref(null)
const previewDialogRef = ref(null)
let previewSelection = null
let previewBackgroundObserver = null
const previouslyInert = new Map()
const previewFields = computed(() => snippetFields(previewSnippet.value?.html))
const previewResult = computed(() =>
  previewSnippet.value
    ? renderSnippetPreview(previewSnippet.value.html, previewValues.value)
    : { html: '', unresolved: [] },
)

// --- Slash menu state ---
const menuOpen = ref(false)
const menuQuery = ref('')
const menuIndex = ref(0)
const menuStyle = ref({})
const menuCommands = computed(() =>
  filterSlashCommands(menuQuery.value, getSlashSnippetCommands(props.snippets)).filter(
    (command) => !(props.hideGenerate && command.id === 'generate'),
  ),
)

// Matches the final slash sequence before the caret. Commands are deliberately
// available anywhere in the compose body, including directly after text.
const SLASH_RE = /\/([^\s/]*)$/

function textBeforeCaret() {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount || !selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const editor = editorRef.value
  if (!editor || !editor.contains(range.startContainer)) return null
  const before = range.cloneRange()
  before.selectNodeContents(editor)
  before.setEnd(range.startContainer, range.startOffset)
  return { text: before.toString(), range }
}

function updateSlashMenu() {
  const before = textBeforeCaret()
  const match = before && SLASH_RE.exec(before.text)
  if (!match) {
    menuOpen.value = false
    return
  }
  // Set the query first so menuCommands — the very list the menu renders —
  // decides whether there is anything to show, rather than filtering twice.
  menuQuery.value = match[1]
  if (!menuCommands.value.length) {
    menuOpen.value = false
    return
  }
  menuIndex.value = 0
  const range = window.getSelection().getRangeAt(0)
  const host = editorRef.value.getBoundingClientRect()
  const caret = range.getBoundingClientRect?.() || host
  menuStyle.value = {
    top: `${caret.bottom - host.top + editorRef.value.scrollTop + 4}px`,
    left: `${caret.left - host.left}px`,
  }
  menuOpen.value = true
}

// Deletes the "/query" the user typed before invoking a command.
function removeSlashText() {
  const before = textBeforeCaret()
  const match = before && SLASH_RE.exec(before.text)
  if (!match) return
  const deleteLength = match[1].length + 1 // the "/" plus the query
  const startAt = before.text.length - deleteLength
  const walker = document.createTreeWalker(editorRef.value, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  let seen = 0
  while (node) {
    const next = seen + node.textContent.length
    if (startAt < next) break
    seen = next
    node = walker.nextNode()
  }
  if (!node) return
  const range = document.createRange()
  range.setStart(node, Math.max(0, startAt - seen))
  range.setEnd(before.range.startContainer, before.range.startOffset)
  range.deleteContents()
  // Deleting the trigger can leave its line as an empty block, which the
  // browser resolves to the end of the previous line — so a block command
  // would restyle that line instead. Keep the emptied line renderable.
  const line = emptiedLine(range.startContainer)
  if (line) {
    line.appendChild(document.createElement('br'))
    placeCaret(line, 0)
  } else {
    placeCaret(range.startContainer, range.startOffset)
  }
}

const LINE_BLOCKS = 'div, p, li, h1, h2, h3, h4, blockquote, pre'

function emptiedLine(node) {
  const editor = editorRef.value
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode
  const line = element.closest(LINE_BLOCKS)
  if (!line || line === editor || !editor.contains(line)) return null
  return line.textContent === '' && !line.querySelector('br') ? line : null
}

function insertHtmlAtCaret(html) {
  const editor = editorRef.value
  if (!editor || !html) return
  const selection = window.getSelection()
  if (!selection?.rangeCount) {
    editor.insertAdjacentHTML('beforeend', html)
    return
  }
  const range = selection.getRangeAt(0)
  if (range.commonAncestorContainer !== editor && !editor.contains(range.commonAncestorContainer)) {
    editor.insertAdjacentHTML('beforeend', html)
    return
  }
  range.deleteContents()
  const fragment = range.createContextualFragment(html)
  const lastNode = fragment.lastChild
  range.insertNode(fragment)
  if (!lastNode) return
  range.setStartAfter(lastNode)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

function insertSnippet(html) {
  insertHtmlAtCaret(sanitizeEmailHtml(html))
}

// Toolbar controls move focus away from the editor. Insert at the browser's
// retained selection when it is still inside the editor, or append otherwise.
function insertText(text) {
  if (!text) return
  insertHtmlAtCaret(escapeHtml(text))
  emitUpdate()
}

// The availability review owns focus and selection. Append its reviewed text
// without replacing the message or signature, then update both draft models.
function insertAvailability(text) {
  if (!text || !editorRef.value) return
  editorRef.value.insertAdjacentHTML('beforeend', `<br>${plainTextToHtml(text)}`)
  emitUpdate()
  editorRef.value.focus()
}

function onPaste(event) {
  const html = event.clipboardData?.getData('text/html')
  const text = event.clipboardData?.getData('text/plain') ?? ''
  const inserted = html ? sanitizeEmailHtml(html) : escapeHtml(text).replace(/\n/g, '<br>')
  insertHtmlAtCaret(inserted)
  emitUpdate()
  updateSlashMenu()
}

function applyCommand(command) {
  if (command.type === 'snippet') {
    insertSnippet(command.html)
    return
  }
  // execCommand is deprecated but is still the pragmatic, dependency-free way
  // to apply inline formatting inside a contenteditable across browsers.
  switch (command.id) {
    case 'generate':
      emit('generate')
      break
    case 'heading':
      document.execCommand('formatBlock', false, '<h2>')
      break
    case 'quote':
      document.execCommand('formatBlock', false, '<blockquote>')
      break
    case 'bullet':
      document.execCommand('insertUnorderedList')
      break
    case 'numbered':
      document.execCommand('insertOrderedList')
      break
    case 'bold':
      document.execCommand('bold')
      break
    case 'code':
      document.execCommand('formatBlock', false, '<pre>')
      break
    case 'divider':
      document.execCommand('insertHorizontalRule')
      break
  }
}

// --- Code blocks ---
// Browsers disagree on Enter inside a <pre> (Chrome splits the block, Firefox
// inserts a line break), so the editor handles it: Enter adds a line break and
// Enter on an empty trailing line leaves the block for a fresh paragraph.

function caretCodeBlock() {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const editor = editorRef.value
  if (!editor || !editor.contains(range.startContainer)) return null
  const { startContainer } = range
  const element =
    startContainer.nodeType === Node.ELEMENT_NODE ? startContainer : startContainer.parentNode
  const pre = element.closest('pre')
  return pre && pre !== editor && editor.contains(pre) ? { pre, range } : null
}

// Child nodes of a fragment that render something (empty text nodes don't).
function visibleNodes(fragment) {
  return [...fragment.childNodes].filter(
    (node) => node.nodeType !== Node.TEXT_NODE || node.data !== '',
  )
}

function isLineBreak(node) {
  return node.nodeName === 'BR'
}

function placeCaret(container, offset) {
  const caret = document.createRange()
  caret.setStart(container, offset)
  caret.collapse(true)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(caret)
}

function nodesAfterCaret(pre, range) {
  const after = range.cloneRange()
  after.setEnd(pre, pre.childNodes.length)
  return visibleNodes(after.cloneContents())
}

// The caret is on an empty trailing line when it directly follows a line
// break and only line breaks remain after it in the block.
function onEmptyTrailingLine(pre, range) {
  if (!nodesAfterCaret(pre, range).every(isLineBreak)) return false
  const before = range.cloneRange()
  before.setStart(pre, 0)
  const last = visibleNodes(before.cloneContents()).at(-1)
  return Boolean(last && isLineBreak(last))
}

function insertCodeLineBreak(pre, range) {
  const br = document.createElement('br')
  range.insertNode(br)
  const caret = document.createRange()
  caret.setStartAfter(br)
  caret.collapse(true)
  // A caret after the block's last <br> renders on the same line unless a
  // placeholder <br> follows it.
  if (nodesAfterCaret(pre, caret).length === 0) pre.appendChild(document.createElement('br'))
  placeCaret(caret.startContainer, caret.startOffset)
}

function leaveCodeBlock(pre) {
  while (pre.lastChild && (isLineBreak(pre.lastChild) || pre.lastChild.data === '')) {
    pre.lastChild.remove()
  }
  const paragraph = document.createElement('div')
  paragraph.appendChild(document.createElement('br'))
  pre.after(paragraph)
  if (!pre.textContent) pre.remove()
  placeCaret(paragraph, 0)
}

function onCodeBlockEnter(event) {
  const block = caretCodeBlock()
  if (!block) return false
  event.preventDefault()
  if (onEmptyTrailingLine(block.pre, block.range)) leaveCodeBlock(block.pre)
  else insertCodeLineBreak(block.pre, block.range)
  emitUpdate()
  return true
}

function selectCommand(command) {
  if (command.type === 'snippet' && snippetFields(command.html).length) {
    previewSelection = window.getSelection()?.rangeCount
      ? window.getSelection().getRangeAt(0).cloneRange()
      : null
    previewValues.value = { ...props.recipientValues }
    previewSnippet.value = command
    menuOpen.value = false
    emit('previewState', true)
    nextTick(() => {
      if (!previewSnippet.value) return
      inertPreviewBackground()
      previewBackgroundObserver = new MutationObserver(inertPreviewBackground)
      previewBackgroundObserver.observe(document.body, { childList: true })
      document.addEventListener('focusin', containPreviewFocus, true)
      previewFirstInputRef.value?.focus()
    })
    return
  }
  editorRef.value.focus()
  removeSlashText()
  applyCommand(command)
  menuOpen.value = false
  emitUpdate()
}

function inertPreviewBackground() {
  for (const child of document.body.children) {
    if (child === previewBackdropRef.value || previouslyInert.has(child)) continue
    previouslyInert.set(child, child.hasAttribute('inert'))
    child.setAttribute('inert', '')
  }
}

function containPreviewFocus(event) {
  if (previewSnippet.value && !previewDialogRef.value?.contains(event.target)) {
    previewFirstInputRef.value?.focus()
  }
}

function releasePreviewBackground() {
  previewBackgroundObserver?.disconnect()
  previewBackgroundObserver = null
  document.removeEventListener('focusin', containPreviewFocus, true)
  for (const [child, wasInert] of previouslyInert) {
    if (!wasInert) child.removeAttribute('inert')
  }
  previouslyInert.clear()
}

function onPreviewKeydown(event) {
  event.stopPropagation()
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelSnippetPreview()
    return
  }
  if (event.key !== 'Tab') return
  const focusable = [...previewDialogRef.value.querySelectorAll('input, button')].filter(
    (element) => !element.disabled,
  )
  const first = focusable[0]
  const last = focusable.at(-1)
  if (!first) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function restorePreviewSelection() {
  editorRef.value?.focus()
  if (!previewSelection) return
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(previewSelection)
  previewSelection = null
}

function cancelSnippetPreview() {
  previewSnippet.value = null
  releasePreviewBackground()
  emit('previewState', false)
  restorePreviewSelection()
}

function confirmSnippetPreview() {
  if (!previewSnippet.value) return
  const html = previewResult.value.html
  previewSnippet.value = null
  releasePreviewBackground()
  emit('previewState', false)
  restorePreviewSelection()
  removeSlashText()
  insertSnippet(html)
  emitUpdate()
}

function normalizeEmoji() {
  const editor = editorRef.value
  if (!editor) return false

  const selection = window.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null
  const selectionInEditor =
    range &&
    (range.startContainer === editor || editor.contains(range.startContainer)) &&
    (range.endContainer === editor || editor.contains(range.endContainer))
  const startContainer = selectionInEditor ? range.startContainer : null
  const endContainer = selectionInEditor ? range.endContainer : null
  let startOffset = selectionInEditor ? range.startOffset : 0
  let endOffset = selectionInEditor ? range.endOffset : 0
  let changed = false

  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    const original = node.data
    const converted = convertEmojiToEmoticons(original)
    if (converted !== original) {
      if (node === startContainer) {
        startOffset = convertEmojiToEmoticons(original.slice(0, startOffset)).length
      }
      if (node === endContainer) {
        endOffset = convertEmojiToEmoticons(original.slice(0, endOffset)).length
      }
      node.data = converted
      changed = true
    }
    node = walker.nextNode()
  }

  if (changed && selectionInEditor) {
    const restored = document.createRange()
    restored.setStart(startContainer, startOffset)
    restored.setEnd(endContainer, endOffset)
    selection.removeAllRanges()
    selection.addRange(restored)
  }
  return changed
}

let lastEmittedHtml = null
// The writing suggestions (features/mail/smartCompose.js), loaded once the editor is up.
let suggestions = null

function emitUpdate() {
  if (!editorRef.value) return
  // A suggestion on show is not part of the message until it is accepted.
  suggestions?.hide()
  normalizeEmoji()
  const html = editorRef.value.innerHTML
  lastEmittedHtml = html
  emit('update:modelValue', html)
  // innerText is layout-aware (keeps line breaks); jsdom doesn't implement
  // it, so tests fall back to textContent.
  emit('update:text', editorRef.value.innerText ?? editorRef.value.textContent)
}

// Explicit insertions update the visible editor and both models together,
// including when it is focused. Callers must protect intervening user edits.
function replaceContent(html) {
  if (!editorRef.value) return
  editorRef.value.innerHTML = sanitizeEmailHtml(html)
  menuOpen.value = false
  emitUpdate()
}

const DANGEROUS_HTML_RE =
  /<(?:script|style|iframe|object|embed|form|meta)\b|on\w+=|(?:javascript|data):/i

function onInput(event) {
  if (event?.isComposing) return
  const el = editorRef.value
  if (el) {
    const currentHtml = el.innerHTML
    if (DANGEROUS_HTML_RE.test(currentHtml)) {
      const clean = sanitizeEmailHtml(currentHtml)
      // Only rewrite when sanitization actually changed something: assigning
      // innerHTML resets the caret to the start even when the output is
      // identical — e.g. while literally typing "javascript:" in a message.
      if (clean !== currentHtml) el.innerHTML = clean
    }
  }
  emitUpdate()
  updateSlashMenu()
}

function onKeydown(event) {
  if (menuOpen.value && menuCommands.value.length) {
    const count = menuCommands.value.length
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      menuIndex.value = (menuIndex.value + 1) % count
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      menuIndex.value = (menuIndex.value - 1 + count) % count
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      selectCommand(menuCommands.value[menuIndex.value])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      menuOpen.value = false
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey && onCodeBlockEnter(event)) return
  if (event.key === 'Tab' && event.shiftKey) {
    event.preventDefault()
    emit('focusPrev')
  }
}

function onBlur() {
  // Item clicks use mousedown.prevent, so blur won't fire from selecting one.
  menuOpen.value = false
}

// External updates (AI insert, reset on close, conflict refresh) replace the
// content. Echoes of our own emitUpdate() are skipped so live typing and caret
// position are never disturbed.
watch(
  () => props.modelValue,
  (value) => {
    const el = editorRef.value
    if (!el || value === lastEmittedHtml || value === el.innerHTML) return
    const clean = sanitizeEmailHtml(value)
    if (document.activeElement !== el || value === '') {
      el.innerHTML = clean
      lastEmittedHtml = el.innerHTML
      if (normalizeEmoji()) emitUpdate()
    }
  },
)

onMounted(() => {
  if (editorRef.value) {
    editorRef.value.innerHTML = sanitizeEmailHtml(props.modelValue)
    if (normalizeEmoji()) emitUpdate()
  }
  if (!props.smartCompose) return
  import('../features/mail/smartCompose')
    .then(({ createSmartCompose }) => {
      if (!editorRef.value) return
      suggestions = createSmartCompose({
        editor: editorRef.value,
        context: () => props.smartCompose,
        blocked: () => menuOpen.value,
        insertText,
      })
    })
    // Without the chunk there are no suggestions; writing carries on.
    .catch(() => {})
})

onUnmounted(() => {
  suggestions?.destroy()
  releasePreviewBackground()
  if (previewSnippet.value) emit('previewState', false)
})

defineExpose({
  focus: () => editorRef.value?.focus(),
  insertText,
  insertAvailability,
  replaceContent,
})
</script>

<template>
  <div class="composer-editor-wrap">
    <div
      ref="editorRef"
      class="composer-editor"
      contenteditable="true"
      role="textbox"
      :aria-label="ariaLabel"
      aria-multiline="true"
      :data-placeholder="placeholder"
      @input="onInput"
      @paste.prevent="onPaste"
      @keydown="onKeydown"
      @blur="onBlur"
    ></div>
    <div v-if="menuOpen && menuCommands.length" class="composer-slash-menu" :style="menuStyle">
      <div
        v-for="(command, i) in menuCommands"
        :key="command.id"
        class="suggestion-item"
        :class="{ highlighted: i === menuIndex }"
        @mousedown.prevent="selectCommand(command)"
        @mouseenter="menuIndex = i"
      >
        <span class="material-symbols-outlined text-purple">{{ command.icon }}</span>
        <span class="composer-slash-title">{{ command.title }}</span>
        <span class="composer-slash-hint">{{ command.hint }}</span>
      </div>
    </div>
  </div>
  <Teleport to="body">
    <div
      v-if="previewSnippet"
      ref="previewBackdropRef"
      class="snippet-preview-backdrop"
      role="presentation"
      @keydown="onPreviewKeydown"
    >
      <form
        ref="previewDialogRef"
        class="snippet-preview-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="`Preview /${previewSnippet.title}`"
        @submit.prevent="confirmSnippetPreview"
      >
        <h3>Preview /{{ previewSnippet.title }}</h3>
        <p>Check the personalised text and fill any missing fields before inserting.</p>
        <div class="snippet-preview-fields">
          <label v-for="(field, index) in previewFields" :key="field.key">
            <span>{{ field.label }}</span>
            <input
              :ref="
                (el) => {
                  if (index === 0) previewFirstInputRef = el
                }
              "
              v-model="previewValues[field.key]"
              type="text"
              :placeholder="field.token"
              :aria-invalid="!String(previewValues[field.key] ?? '').trim()"
            />
          </label>
        </div>
        <p v-if="previewResult.unresolved.length" class="snippet-preview-warning" role="alert">
          Missing: {{ previewResult.unresolved.map((field) => field.label).join(', ') }}. You can
          insert now and complete these before sending.
        </p>
        <div class="snippet-preview-content" v-html="previewResult.html" />
        <div class="snippet-preview-actions">
          <button type="button" class="btn btn-secondary" @click="cancelSnippetPreview">
            Cancel
          </button>
          <button type="submit" class="btn btn-primary">Insert snippet</button>
        </div>
      </form>
    </div>
  </Teleport>
</template>
