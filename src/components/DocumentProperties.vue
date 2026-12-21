<script setup>
import { nextTick, onMounted, onUnmounted, reactive, ref, useId, watch } from 'vue'

import ColorSwatches from './ColorSwatches.vue'
import DocumentTagChip from './DocumentTagChip.vue'
import { useToastStore } from '../stores/toasts'
import { MAX_DOCUMENT_TAGS, normalizeDocumentTag } from '../features/documents/documentTags'
import {
  MAX_DOCUMENT_PROPERTIES,
  MAX_PROPERTY_LIST_ITEMS,
  MAX_PROPERTY_LIST_ITEM_LENGTH,
  MAX_PROPERTY_NAME_LENGTH,
  MAX_PROPERTY_TEXT_LENGTH,
  PROPERTY_TYPES,
  createProperty,
  moveProperty,
  propertyValueFromInput,
} from '../features/documents/documentProperties'

// The Properties panel under a document's title: its tags, its background
// colour and the custom fields the user adds. It owns no document state:
// every edit is emitted as the whole new value, and the editor hands it to
// the save queue. Tags and Background are always there; the rest are the
// document's own list, in its order.
const props = defineProps({
  tags: { type: Array, default: () => [] },
  color: { type: String, default: null },
  properties: { type: Array, default: () => [] },
  // { [tag]: { icon, color } } for the tags that have been styled.
  tagStyles: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['update:tags', 'update:color', 'update:properties', 'tag-style'])

// Remembered per device, not per document: someone who folds the panel away
// wants it folded on the next note too.
const COLLAPSED_KEY = 'cookie:documents:properties-collapsed'
const TYPES = Object.fromEntries(PROPERTY_TYPES.map((entry) => [entry.type, entry]))

const toasts = useToastStore()
const rowsId = useId()
const rootRef = ref(null)
const collapsed = ref(readCollapsed())
// The open menu: 'add', or the id of the property whose row menu is open.
const openMenu = ref(null)
const tagDraft = ref('')
// What is being typed into a number field or a list's input, by property id.
// A number field shows this rather than the stored value while it has
// focus: "1." stores 1, and echoing that back would eat the point.
const numberDrafts = reactive({})
// The same for a date field: it reports years such as 0020 on the way to
// 2026, which store nothing, and putting that nothing back would empty the
// field under the person typing.
const dateDrafts = reactive({})
const listDrafts = reactive({})
// Where focus goes once the rows have been drawn again: the name of a
// property just added, or the Options button of one just moved. Without it,
// focus would fall out of the panel with the menu item that was used.
let focusWhenRendered = null

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function toggleCollapsed() {
  collapsed.value = !collapsed.value
  openMenu.value = null
  try {
    if (collapsed.value) localStorage.setItem(COLLAPSED_KEY, '1')
    else localStorage.removeItem(COLLAPSED_KEY)
  } catch {
    // Storage is unavailable (private mode): the choice lasts for this visit.
  }
}

// The element that wraps a menu and the button that opens it.
function menuHost(name) {
  return [...(rootRef.value?.querySelectorAll('[data-menu]') ?? [])].find(
    (candidate) => candidate.dataset.menu === name,
  )
}

const usableItems = (host) => [
  ...(host?.querySelectorAll('[role="menuitem"]:not(:disabled)') ?? []),
]

async function toggleMenu(name) {
  openMenu.value = openMenu.value === name ? null : name
  if (openMenu.value === null) return
  await nextTick()
  usableItems(menuHost(name))[0]?.focus()
}

// Up and Down walk the open menu, wrapping at either end.
function onMenuKeydown(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (!step) return
  event.preventDefault()
  const items = usableItems(event.currentTarget)
  const next = (items.indexOf(document.activeElement) + step + items.length) % items.length
  items[next]?.focus()
}

function onDocumentClick(event) {
  if (openMenu.value === null) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('[data-menu]')?.dataset.menu === openMenu.value) return
  openMenu.value = null
}

// Escape closes the open menu and goes back to the button that opened it.
function onEscape(event) {
  const name = openMenu.value
  if (name === null) return
  event.stopPropagation()
  openMenu.value = null
  menuHost(name)?.querySelector('[aria-haspopup="menu"]')?.focus()
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onUnmounted(() => document.removeEventListener('click', onDocumentClick))

// The list handed back is plain data. Built from the props it would carry
// Vue's reactive wrappers for every property left untouched, and the offline
// outbox (IndexedDB) cannot store those.
function update(list) {
  emit('update:properties', JSON.parse(JSON.stringify(list)))
}

function patch(property, changes) {
  update(
    props.properties.map((candidate) =>
      candidate.id === property.id ? { ...candidate, ...changes } : candidate,
    ),
  )
}

function addProperty(type) {
  openMenu.value = null
  if (props.properties.length >= MAX_DOCUMENT_PROPERTIES) return
  const property = createProperty(type)
  focusWhenRendered = { id: property.id, selector: '.doc-prop-name-input' }
  update([...props.properties, property])
}

watch(
  () => props.properties.map((property) => property.id).join(' '),
  () => {
    if (!focusWhenRendered) return
    const { id, selector } = focusWhenRendered
    focusWhenRendered = null
    const row = [...(rootRef.value?.querySelectorAll('[data-property-id]') ?? [])].find(
      (candidate) => candidate.dataset.propertyId === id,
    )
    row?.querySelector(selector)?.focus()
  },
  { flush: 'post' },
)

function setValue(property, raw) {
  patch(property, { value: propertyValueFromInput(property.type, raw) })
}

function onNumberInput(property, raw) {
  numberDrafts[property.id] = raw
  setValue(property, raw)
}

function onDateInput(property, raw) {
  dateDrafts[property.id] = raw
  setValue(property, raw)
}

function numberText(property) {
  return numberDrafts[property.id] ?? (property.value === null ? '' : String(property.value))
}

function addListItem(property) {
  const item = (listDrafts[property.id] ?? '').trim().slice(0, MAX_PROPERTY_LIST_ITEM_LENGTH)
  if (!item || property.value.length >= MAX_PROPERTY_LIST_ITEMS) return
  listDrafts[property.id] = ''
  patch(property, { value: [...property.value, item] })
}

function removeListItem(property, index) {
  patch(property, { value: property.value.filter((_, position) => position !== index) })
}

function move(property, delta) {
  openMenu.value = null
  focusWhenRendered = { id: property.id, selector: '[aria-haspopup="menu"]' }
  update(moveProperty(props.properties, property.id, delta))
}

function remove(property) {
  openMenu.value = null
  delete numberDrafts[property.id]
  delete dateDrafts[property.id]
  delete listDrafts[property.id]
  update(props.properties.filter((candidate) => candidate.id !== property.id))
  rootRef.value?.querySelector('.doc-props-add')?.focus()
}

function addTag() {
  const tag = normalizeDocumentTag(tagDraft.value)
  if (!tag) {
    toasts.notify('Use letters, numbers, hyphens, or underscores for document tags.', 'error')
    return
  }
  if (props.tags.includes(tag)) {
    tagDraft.value = ''
    return
  }
  if (props.tags.length >= MAX_DOCUMENT_TAGS) {
    toasts.notify(`Documents can have up to ${MAX_DOCUMENT_TAGS} tags.`, 'error')
    return
  }
  tagDraft.value = ''
  emit('update:tags', [...props.tags, tag])
}

// Once a tag is gone, focus moves to the tag that took its place, else the
// one before it, else the field for adding a tag.
let focusTagAt = null

function removeTag(tag) {
  focusTagAt = props.tags.indexOf(tag)
  emit(
    'update:tags',
    props.tags.filter((candidate) => candidate !== tag),
  )
}

watch(
  () => props.tags.join(' '),
  () => {
    if (focusTagAt === null) return
    const chips = rootRef.value?.querySelectorAll('.doc-tag-main') ?? []
    const next = chips[Math.min(focusTagAt, chips.length - 1)]
    focusTagAt = null
    ;(next ?? rootRef.value?.querySelector('.doc-prop-tag-input'))?.focus()
  },
  { flush: 'post' },
)
</script>

<template>
  <section ref="rootRef" class="doc-props" aria-label="Properties" @keydown.esc="onEscape">
    <button
      type="button"
      class="doc-props-toggle"
      :aria-expanded="!collapsed"
      :aria-controls="rowsId"
      @click="toggleCollapsed"
    >
      <span class="material-symbols-outlined doc-props-chevron" aria-hidden="true"
        >expand_more</span
      >
      <span>Properties</span>
    </button>
    <div v-show="!collapsed" :id="rowsId" class="doc-props-rows">
      <div class="doc-prop" data-property="tags">
        <div class="doc-prop-name">
          <span class="material-symbols-outlined doc-prop-icon" aria-hidden="true">sell</span>
          <span class="doc-prop-label">Tags</span>
        </div>
        <div class="doc-prop-value doc-prop-chips" aria-label="Document tags">
          <DocumentTagChip
            v-for="tag in tags"
            :key="tag"
            :tag="tag"
            :tag-style="tagStyles[tag]"
            @remove="removeTag(tag)"
            @style="emit('tag-style', { name: tag, ...$event })"
          />
          <form class="doc-prop-tag-form" @submit.prevent="addTag">
            <input
              v-model="tagDraft"
              type="text"
              class="doc-prop-field doc-prop-tag-input"
              maxlength="41"
              autocomplete="off"
              aria-label="Add document tag"
              placeholder="Add a tag"
            />
            <button
              v-if="tagDraft.trim()"
              type="submit"
              class="doc-prop-inline-btn"
              aria-label="Add tag"
              title="Add tag"
            >
              <span class="material-symbols-outlined" aria-hidden="true">add</span>
            </button>
          </form>
        </div>
      </div>

      <div class="doc-prop" data-property="background">
        <div class="doc-prop-name">
          <span class="material-symbols-outlined doc-prop-icon" aria-hidden="true">palette</span>
          <span class="doc-prop-label">Background</span>
        </div>
        <div class="doc-prop-value">
          <ColorSwatches
            :model-value="color"
            label="Background colour"
            @update:model-value="emit('update:color', $event)"
          />
        </div>
      </div>

      <div
        v-for="(property, index) in properties"
        :key="property.id"
        class="doc-prop"
        :data-property-id="property.id"
      >
        <div class="doc-prop-name">
          <span
            class="material-symbols-outlined doc-prop-icon"
            aria-hidden="true"
            :title="TYPES[property.type]?.label"
            >{{ TYPES[property.type]?.icon }}</span
          >
          <input
            type="text"
            class="doc-prop-field doc-prop-name-input"
            :value="property.name"
            :maxlength="MAX_PROPERTY_NAME_LENGTH"
            autocomplete="off"
            placeholder="Name"
            :aria-label="`${TYPES[property.type]?.label ?? 'Property'} property name`"
            @input="patch(property, { name: $event.target.value })"
          />
        </div>
        <div class="doc-prop-value">
          <input
            v-if="property.type === 'text'"
            type="text"
            class="doc-prop-field doc-prop-input"
            :value="property.value"
            :maxlength="MAX_PROPERTY_TEXT_LENGTH"
            autocomplete="off"
            placeholder="Empty"
            :aria-label="property.name || 'Text value'"
            @input="setValue(property, $event.target.value)"
          />
          <input
            v-else-if="property.type === 'number'"
            type="text"
            inputmode="decimal"
            class="doc-prop-field doc-prop-input"
            :value="numberText(property)"
            maxlength="30"
            autocomplete="off"
            placeholder="Empty"
            :aria-label="property.name || 'Number value'"
            @input="onNumberInput(property, $event.target.value)"
            @blur="delete numberDrafts[property.id]"
          />
          <input
            v-else-if="property.type === 'date'"
            type="date"
            class="doc-prop-field doc-prop-input doc-prop-date"
            :class="{ empty: !property.value }"
            :value="dateDrafts[property.id] ?? property.value ?? ''"
            :aria-label="property.name || 'Date value'"
            @input="onDateInput(property, $event.target.value)"
            @blur="delete dateDrafts[property.id]"
          />
          <label v-else-if="property.type === 'checkbox'" class="doc-prop-check">
            <input
              type="checkbox"
              :checked="property.value === true"
              :aria-label="property.name || 'Checkbox value'"
              @change="setValue(property, $event.target.checked)"
            />
          </label>
          <div v-else-if="property.type === 'list'" class="doc-prop-chips">
            <span v-for="(item, position) in property.value" :key="position" class="doc-prop-item">
              <span class="doc-prop-item-text">{{ item }}</span>
              <button
                type="button"
                class="doc-prop-item-remove"
                :aria-label="`Remove ${item}`"
                :title="`Remove ${item}`"
                @click="removeListItem(property, position)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </span>
            <input
              type="text"
              class="doc-prop-field doc-prop-list-input"
              :value="listDrafts[property.id] ?? ''"
              :maxlength="MAX_PROPERTY_LIST_ITEM_LENGTH"
              :disabled="property.value.length >= MAX_PROPERTY_LIST_ITEMS"
              autocomplete="off"
              :placeholder="property.value.length ? 'Add another' : 'Empty'"
              :aria-label="`Add to ${property.name || 'list'}`"
              @input="listDrafts[property.id] = $event.target.value"
              @keydown.enter.prevent="addListItem(property)"
              @blur="addListItem(property)"
            />
            <span v-if="property.value.length >= MAX_PROPERTY_LIST_ITEMS" class="doc-prop-limit">
              A list can have up to {{ MAX_PROPERTY_LIST_ITEMS }} items.
            </span>
          </div>
        </div>
        <div class="doc-prop-actions" :data-menu="property.id">
          <button
            type="button"
            class="doc-prop-inline-btn doc-prop-menu-btn"
            aria-haspopup="menu"
            :aria-expanded="openMenu === property.id"
            :aria-label="`Options for ${property.name || 'this property'}`"
            title="Options"
            @click="toggleMenu(property.id)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">more_vert</span>
          </button>
          <div
            v-if="openMenu === property.id"
            class="doc-prop-menu doc-prop-menu-end"
            role="menu"
            @keydown="onMenuKeydown"
          >
            <button
              type="button"
              role="menuitem"
              :disabled="index === 0"
              @click="move(property, -1)"
            >
              Move up
            </button>
            <button
              type="button"
              role="menuitem"
              :disabled="index === properties.length - 1"
              @click="move(property, 1)"
            >
              Move down
            </button>
            <button type="button" role="menuitem" class="danger" @click="remove(property)">
              Delete
            </button>
          </div>
        </div>
      </div>

      <div class="doc-props-footer" data-menu="add">
        <button
          type="button"
          class="doc-props-add"
          aria-haspopup="menu"
          :aria-expanded="openMenu === 'add'"
          :disabled="properties.length >= MAX_DOCUMENT_PROPERTIES"
          @click="toggleMenu('add')"
        >
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          <span>Add property</span>
        </button>
        <span v-if="properties.length >= MAX_DOCUMENT_PROPERTIES" class="doc-prop-limit">
          Documents can have up to {{ MAX_DOCUMENT_PROPERTIES }} properties.
        </span>
        <div v-if="openMenu === 'add'" class="doc-prop-menu" role="menu" @keydown="onMenuKeydown">
          <button
            v-for="entry in PROPERTY_TYPES"
            :key="entry.type"
            type="button"
            role="menuitem"
            @click="addProperty(entry.type)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">{{ entry.icon }}</span>
            <span>{{ entry.label }}</span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.doc-props {
  margin-top: 10px;
  font-size: 13px;
}

.doc-props-toggle {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: -6px;
  padding: 2px 8px 2px 2px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
}

.doc-props-toggle:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-props-chevron {
  font-size: 18px;
  transition: transform var(--transition-fast);
}

.doc-props-toggle[aria-expanded='false'] .doc-props-chevron {
  transform: rotate(-90deg);
}

.doc-props-rows {
  display: flex;
  flex-direction: column;
  margin-top: 4px;
}

/* A row: the name on the left, the value taking the rest, and the row's
   menu at the end. The name column narrows with the pane, so a phone keeps
   the same two columns. */
.doc-prop {
  display: grid;
  grid-template-columns: clamp(96px, 32%, 150px) minmax(0, 1fr) 24px;
  align-items: start;
  gap: 8px;
  min-height: 32px;
  padding: 2px 0;
  border-radius: 6px;
}

.doc-prop-name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  min-width: 0;
  color: var(--text-secondary);
}

.doc-prop-icon {
  flex-shrink: 0;
  font-size: 16px;
  opacity: 0.8;
}

.doc-prop-label {
  padding: 0 6px;
}

.doc-prop-value {
  display: flex;
  align-items: center;
  min-height: 28px;
  min-width: 0;
}

.doc-prop-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  width: 100%;
}

/* Inputs read as plain text until hovered or focused, so a filled panel
   looks like a sheet of facts rather than a form. */
.doc-prop-field {
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  outline: none;
  transition:
    background var(--transition-fast),
    border-color var(--transition-fast);
}

.doc-prop-field::placeholder {
  color: var(--text-secondary);
  opacity: 0.55;
}

.doc-prop-field:hover:not(:disabled) {
  background: var(--bg-hover);
}

.doc-prop-field:focus-visible {
  border-color: var(--accent);
  background: var(--bg-card);
}

.doc-prop-field:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.doc-prop-name-input {
  color: var(--text-secondary);
}

.doc-prop-name-input:focus-visible {
  color: var(--text-primary);
}

.doc-prop-date {
  width: auto;
  font-variant-numeric: tabular-nums;
}

.doc-prop-date.empty:not(:focus) {
  color: var(--text-secondary);
  opacity: 0.7;
}

.doc-prop-check {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 6px;
}

.doc-prop-check input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.doc-prop-tag-form {
  display: inline-flex;
  align-items: center;
  flex: 1 1 96px;
  min-width: 96px;
}

.doc-prop-tag-input,
.doc-prop-list-input {
  flex: 1 1 96px;
  width: auto;
  min-width: 96px;
  height: 24px;
}

.doc-prop-item {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  height: 24px;
  padding-left: 8px;
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 12px;
}

.doc-prop-item-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-prop-item-remove {
  display: inline-flex;
  align-items: center;
  height: 100%;
  padding: 0 5px 0 3px;
  border: 0;
  border-radius: 0 6px 6px 0;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  opacity: 0.6;
}

.doc-prop-item-remove:hover {
  color: var(--text-primary);
  opacity: 1;
}

.doc-prop-item-remove .material-symbols-outlined {
  font-size: 13px;
}

.doc-prop-inline-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.doc-prop-inline-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-prop-inline-btn .material-symbols-outlined {
  font-size: 16px;
}

.doc-prop-actions,
.doc-props-footer {
  position: relative;
}

.doc-prop-actions {
  display: flex;
  align-items: center;
  height: 28px;
}

/* The row menu stays out of the way until its row is pointed at or holds
   focus. Touch screens have no hover, so it is always shown there. */
.doc-prop-menu-btn {
  opacity: 0;
}

.doc-prop:hover .doc-prop-menu-btn,
.doc-prop:focus-within .doc-prop-menu-btn,
.doc-prop-menu-btn[aria-expanded='true'] {
  opacity: 1;
}

@media (hover: none) {
  .doc-prop-menu-btn {
    opacity: 1;
  }
}

.doc-prop-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: var(--z-popover);
  display: flex;
  flex-direction: column;
  min-width: 150px;
  padding: 4px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-dialog);
  box-shadow: var(--shadow-md);
}

.doc-prop-menu-end {
  right: 0;
  left: auto;
}

.doc-prop-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.doc-prop-menu button:hover:not(:disabled),
.doc-prop-menu button:focus-visible {
  background: var(--bg-hover);
  outline: none;
}

.doc-prop-menu button:disabled {
  color: var(--text-secondary);
  cursor: default;
  opacity: 0.5;
}

.doc-prop-menu button.danger {
  color: var(--danger);
}

.doc-prop-menu .material-symbols-outlined {
  color: var(--text-secondary);
  font-size: 16px;
}

.doc-props-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.doc-props-add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  margin-left: -4px;
  padding: 0 8px 0 4px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}

.doc-props-add:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-props-add:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.doc-props-add .material-symbols-outlined {
  font-size: 16px;
}

.doc-prop-limit {
  color: var(--text-secondary);
  font-size: 12px;
}

.doc-props-toggle:focus-visible,
.doc-props-add:focus-visible,
.doc-prop-inline-btn:focus-visible,
.doc-prop-item-remove:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
