import { AI_API_URL } from '../../lib/apiWorkers'
import { htmlToText, plainTextToHtml } from '../mail/composeHtml'
import { jsonRequest } from '../../lib/jsonRequest'
import { localToday } from '../../lib/localDate'

// Meeting Follow-through: Cookie AI reads the notes in the open document and
// suggests tasks, decisions and follow-up emails (Cookie-Worker cookie-web-ai,
// POST /meeting-follow-through). Nothing happens until the owner accepts a
// suggestion: tasks are added to Tasks, decisions are written into the notes,
// and an email only ever opens as a draft.

const DECISIONS_HEADING = 'Decisions'

const isText = (value) => value?.trim instanceof Function

/**
 * Asks for suggestions from the editor's current draft. Throws with words
 * that can be shown when the notes cannot be read.
 */
export async function requestFollowThrough(store, { document, signal }) {
  const body = { document, today: localToday() }
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 1024 * 1024) {
    throw new Error('This document is too large to read at once.')
  }
  const result = await jsonRequest(`${AI_API_URL}/meeting-follow-through`, {
    method: 'POST',
    headers: await store.authHeaders({ 'Content-Type': 'application/json' }),
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(70_000)]),
    timeoutMs: 70_000,
  })
  if (
    !Array.isArray(result?.tasks) ||
    !Array.isArray(result.decisions) ||
    !Array.isArray(result.emails) ||
    !result.tasks.every((task) => isText(task?.title)) ||
    !result.decisions.every(isText) ||
    !result.emails.every(
      (email) => isText(email?.subject) && isText(email.body) && Array.isArray(email.to),
    )
  ) {
    throw new Error('Cookie AI returned an answer that could not be read. Please try again.')
  }
  return result
}

const fold = (text) =>
  String(text ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

// Editor.js text is inline HTML, so a decision's own "<" must not become a tag.
const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const listItem = (text) => ({ content: escapeHtml(text), meta: {}, items: [] })

// Blocks the editor makes carry an id, and a save that meets a newer copy of
// the document merges by it (documentSaves.js), so blocks made here get one.
const blockId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10)

const itemText = (item) => fold(item?.content ?? item)

/**
 * The document's blocks with the decisions written in: added to the list
 * under an existing "Decisions" heading, or as a new Decisions section at the
 * top. A decision the list already holds is not written twice. The blocks
 * passed in are left as they are.
 */
export function withDecisions(blocks, decisions) {
  const at = blocks.findIndex(
    (block) => block.type === 'header' && fold(block.data?.text) === fold(DECISIONS_HEADING),
  )
  const next = blocks[at + 1]
  const list = at !== -1 && next?.type === 'list' && next.data?.style === 'unordered' ? next : null
  const held = new Set((list?.data.items ?? []).map(itemText))
  const added = []
  for (const decision of decisions) {
    const text = decision.replace(/\s+/g, ' ').trim()
    if (!text || held.has(fold(escapeHtml(text)))) continue
    held.add(fold(escapeHtml(text)))
    added.push(listItem(text))
  }
  if (!added.length) return blocks
  if (list) {
    const grown = { ...list, data: { ...list.data, items: [...list.data.items, ...added] } }
    return blocks.map((block) => (block === list ? grown : block))
  }
  const fresh = {
    id: blockId(),
    type: 'list',
    data: { style: 'unordered', meta: {}, items: added },
  }
  if (at !== -1) return [...blocks.slice(0, at + 1), fresh, ...blocks.slice(at + 1)]
  return [
    { id: blockId(), type: 'header', data: { text: DECISIONS_HEADING, level: 2 } },
    fresh,
    ...blocks,
  ]
}

const ADDRESS_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/

/**
 * Who a suggested email goes to. The notes name people, usually without an
 * address, so each name is looked up among the mailbox's contacts: a full
 * name, or a first name, that belongs to exactly one address. A name that
 * fits nobody, or more than one person, is left for the writer to fill in.
 *
 * @returns {{to: string, unmatched: string[]}}
 */
export function resolveRecipients(names, contacts) {
  const addresses = []
  const unmatched = []
  for (const raw of names) {
    const name = String(raw ?? '').trim()
    if (!name) continue
    if (ADDRESS_RE.test(name)) {
      addresses.push(name)
      continue
    }
    const wanted = fold(name)
    const full = new Set()
    const first = new Set()
    for (const contact of contacts ?? []) {
      const known = fold(contact?.name)
      if (!known || !contact.address) continue
      if (known === wanted) full.add(contact.address.toLowerCase())
      else if (known.split(' ')[0] === wanted) first.add(contact.address.toLowerCase())
    }
    const matches = full.size ? full : first
    if (matches.size === 1) addresses.push([...matches][0])
    else unmatched.push(name)
  }
  return { to: [...new Set(addresses)].join(', '), unmatched }
}

/**
 * Opens a suggested email as a new draft in the composer, above the
 * signature. Whatever was being written stays as a tab. Nothing is sent.
 */
export async function openFollowUpDraft(mail, { to, subject, body }) {
  // Join the startup load before filling the body: a late signature can only
  // be added automatically to a blank draft.
  if (mail.composeOwnerSub && !mail.composePreferencesLoaded) {
    await mail.loadComposePreferences()
    if (!mail.composePreferencesLoaded) {
      mail.notify('Could not load your signature. Check the draft before sending.', 'error')
    }
  }
  mail.setComposerAside()
  mail.openComposer()
  mail.composerTo = to
  mail.composerSubject = subject
  mail.composerHtml = plainTextToHtml(body) + mail.composerHtml
  mail.composerTextArea = [body.trim(), htmlToText(mail.signatureHtml)].filter(Boolean).join('\n\n')
}
