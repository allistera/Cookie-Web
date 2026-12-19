// A document's properties: the custom fields in the panel under its title,
// stored on the document as an ordered list of { id, name, type, value }.
// The Worker validates every save (cookie-web-tasks documentProperties.js);
// the limits here are the same ones, so the panel stops accepting input
// before a save could be refused.

export const MAX_DOCUMENT_PROPERTIES = 30
export const MAX_PROPERTY_NAME_LENGTH = 60
export const MAX_PROPERTY_TEXT_LENGTH = 2000
export const MAX_PROPERTY_LIST_ITEMS = 20
export const MAX_PROPERTY_LIST_ITEM_LENGTH = 100

// `icon` is a Material Symbols name already in the app's subset.
export const PROPERTY_TYPES = [
  { type: 'text', label: 'Text', icon: 'title' },
  { type: 'number', label: 'Number', icon: 'tag' },
  { type: 'date', label: 'Date', icon: 'calendar_month' },
  { type: 'checkbox', label: 'Checkbox', icon: 'check_box' },
  { type: 'list', label: 'List', icon: 'format_list_bulleted' },
]

const EMPTY_VALUES = {
  text: () => '',
  number: () => null,
  date: () => null,
  checkbox: () => false,
  list: () => [],
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// What a finished number looks like. Number('') is 0 and Number('1e') is NaN,
// so a field that is empty or still being typed is checked here first.
const NUMBER_RE = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

// A new, unnamed property. The id only has to tell this document's rows
// apart; it keeps a row's identity while it is renamed or moved.
export function createProperty(type) {
  return { id: crypto.randomUUID(), name: '', type, value: EMPTY_VALUES[type]() }
}

// What a property's input holds, as the value to store. A number or date
// field that is empty or half-typed stores null rather than something the
// Worker would refuse.
export function propertyValueFromInput(type, raw) {
  if (type === 'checkbox') return Boolean(raw)
  if (type === 'number') {
    const text = String(raw ?? '').trim()
    if (!NUMBER_RE.test(text)) return null
    const number = Number(text)
    return Number.isFinite(number) ? number : null
  }
  if (type === 'date') return DATE_RE.test(raw ?? '') ? raw : null
  return String(raw ?? '').slice(0, MAX_PROPERTY_TEXT_LENGTH)
}

// The list with one property moved up (-1) or down (1) a place.
export function moveProperty(list, id, delta) {
  const from = list.findIndex((property) => property.id === id)
  const to = from + delta
  const moved = [...list]
  if (from === -1 || to < 0 || to >= list.length) return moved
  ;[moved[from], moved[to]] = [moved[to], moved[from]]
  return moved
}

// A document's properties as the panel's own copy. A document saved before
// properties existed, or served by an older Worker, has none.
export function readDocumentProperties(doc) {
  return Array.isArray(doc?.properties) ? JSON.parse(JSON.stringify(doc.properties)) : []
}
