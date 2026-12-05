// Editor.js creates and removes blocks outside the browser's native editing
// history. Capture before an editing gesture so one paste, split, or merge
// stays one step even when Editor.js reports several changes later.
import { sanitizeEditorBlocks } from './documentExport'

const HISTORY_LIMIT = 50
const TEXT_INPUT = '.ce-paragraph, .ce-header, .cdx-list__item-content'

async function capture(editor, lastBlocks) {
  const { blocks } = editor
  const index = blocks.getCurrentBlockIndex()
  const selection = window.getSelection()
  let offset = 0
  if (selection?.rangeCount && document.activeElement?.matches(TEXT_INPUT)) {
    const range = selection.getRangeAt(0).cloneRange()
    range.selectNodeContents(document.activeElement)
    range.setEnd(selection.focusNode, selection.focusOffset)
    offset = range.toString().length
  }
  // BlockAPI.save includes empty paragraphs, which editor.save() filters
  // out for persistence. Undo needs their original IDs and positions too.
  const reads = Array.from({ length: blocks.getBlocksCount() }, async (_, i) => {
    const block = blocks.getBlockByIndex(i)
    const { id, tool, data, tunes } = await block.save()
    const serialized = JSON.stringify(tool === 'stub' ? data : { id, type: tool, data, tunes })
    // A long typing session can share the same large drawing or sheet across
    // all its checkpoints.
    return serialized === lastBlocks[i] ? lastBlocks[i] : serialized
  })
  return { blocks: await Promise.all(reads), index, offset }
}

// Keep unaffected block instances mounted (including live sheets, drawings,
// and uploads). Editor.js's full renderer also supports legacy/missing tools
// and block tunes that its public insert method cannot reconstruct.
async function restore(editor, before, after) {
  let start = 0
  let oldEnd = before.length
  let newEnd = after.length
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--
    newEnd--
  }

  if (start === oldEnd && start === newEnd) return false

  const changed = sanitizeEditorBlocks(after.slice(start, newEnd).map((block) => JSON.parse(block)))
  if (
    changed.some(
      (block) =>
        !['paragraph', 'header', 'list'].includes(block.type) ||
        Object.keys(block.tunes ?? {}).length,
    )
  ) {
    await editor.blocks.render({
      blocks: sanitizeEditorBlocks(after.map((block) => JSON.parse(block))),
    })
  } else {
    for (const [offset, block] of changed.entries()) {
      const index = start + offset
      editor.blocks.insert(
        block.type,
        block.data,
        undefined,
        index,
        false,
        index < oldEnd,
        block.id,
      )
    }
    for (let index = oldEnd - 1; index >= newEnd; index--) editor.blocks.delete(index)
  }
  return true
}

export function attachDocumentHistory({ editor, holder, onRestore }) {
  const undo = []
  const redo = []
  let group = null
  let restoring = false
  let detached = false
  let clipboardEdit = false
  let revision = 0
  let lastBlocks = []

  async function snapshot() {
    try {
      const state = await capture(editor, lastBlocks)
      lastBlocks = state.blocks
      return state
    } catch (error) {
      console.error('Reading document history failed:', error)
      return null
    }
  }

  function checkpoint() {
    revision++
    undo.push(snapshot())
    if (undo.length > HISTORY_LIMIT) undo.shift()
    group = null
  }

  function beforeInput(event) {
    if (clipboardEdit || !event.target.closest(TEXT_INPUT)) return
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
      replay(event, event.inputType === 'historyRedo')
      return
    }
    const now = performance.now()
    const continues =
      group?.target === event.target && group.type === event.inputType && now - group.time < 750
    if (!continues) checkpoint()
    group = { target: event.target, type: event.inputType, time: now }
    redo.length = 0
  }

  async function replay(event, forward) {
    event.preventDefault()
    event.stopPropagation()
    const from = forward ? redo : undo
    const to = forward ? undo : redo
    if (restoring || !from.length) return
    group = null
    restoring = true
    try {
      const startRevision = revision
      const current = await snapshot()
      if (!current || detached) return
      // An attempted edit (e.g. Backspace at the start) may be a no-op.
      while (from.length) {
        const previous = await from.at(-1)
        if (detached || revision !== startRevision) return
        const changed = previous && (await restore(editor, current.blocks, previous.blocks))
        if (detached || revision !== startRevision) return
        if (changed) {
          editor.caret.setToBlock(Math.max(0, previous.index), 'default', previous.offset)
          onRestore()
          to.push(current)
          from.pop()
          break
        }
        from.pop()
      }
    } catch (error) {
      console.error('Restoring document history failed:', error)
    } finally {
      restoring = false
    }
  }

  function keydown(event) {
    // Embedded tools and form fields own their keyboard shortcuts.
    if (!event.target.closest(TEXT_INPUT) || event.isComposing) return
    const key = event.key.toLowerCase()
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      (key === 'z' || (key === 'y' && !event.shiftKey))
    ) {
      void replay(event, event.shiftKey || key === 'y')
    } else if (
      key === 'enter' ||
      key === 'tab' ||
      ((key === 'backspace' || key === 'delete') && !window.getSelection()?.focusOffset)
    ) {
      checkpoint()
      redo.length = 0
    } else if (key.startsWith('arrow') || key === 'home' || key === 'end') {
      group = null
    }
  }

  function editBoundary(event) {
    if (event.target.closest(TEXT_INPUT)) {
      checkpoint()
      redo.length = 0
      // Inline paste may issue additional beforeinput events while inserting
      // its content. Those belong to the same clipboard gesture.
      clipboardEdit = true
      queueMicrotask(() => {
        clipboardEdit = false
      })
    }
  }

  function pointerdown(event) {
    group = null
    if (event.target.closest('.ce-popover-item, .ce-inline-tool')) {
      checkpoint()
      redo.length = 0
    }
  }

  const listeners = {
    keydown,
    beforeinput: beforeInput,
    paste: editBoundary,
    cut: editBoundary,
    pointerdown,
  }
  for (const [type, handler] of Object.entries(listeners))
    holder.addEventListener(type, handler, true)
  checkpoint()
  return () => {
    detached = true
    for (const [type, handler] of Object.entries(listeners))
      holder.removeEventListener(type, handler, true)
  }
}
