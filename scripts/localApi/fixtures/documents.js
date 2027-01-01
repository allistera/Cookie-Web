// Fixture rows in the same shape as /api/tasks?resource=documents. Served by
// the local Vite middleware in e2e mode (and in dev when DATABASE_URL is
// unset) so the Documents workspace works without a database.
import { resolveDocumentTabs } from '../../../src/features/documents/documentTabs.js'
import { jsonbOrder } from '../jsonb.js'
import { fixtureDocumentId, fixtureFolderId } from './ids.js'

/** @internal */
export const FIXTURE_PROJECTS_FOLDER_ID = fixtureFolderId(1)
/** @internal */
export const FIXTURE_KITCHEN_FOLDER_ID = fixtureFolderId(2)
export const FIXTURE_FLOOR_PLAN_DOCUMENT_ID = fixtureDocumentId(1)
/** @internal */
export const FIXTURE_SCRATCHPAD_DOCUMENT_ID = fixtureDocumentId(2)

const folders = [
  { id: FIXTURE_PROJECTS_FOLDER_ID, parent_id: null, title: 'Projects', emoji: '📁' },
  {
    id: FIXTURE_KITCHEN_FOLDER_ID,
    parent_id: FIXTURE_PROJECTS_FOLDER_ID,
    title: 'Kitchen Renovation',
    emoji: '📁',
  },
]

const documents = [
  {
    id: FIXTURE_FLOOR_PLAN_DOCUMENT_ID,
    folder_id: FIXTURE_KITCHEN_FOLDER_ID,
    title: 'Floor plan notes',
    emoji: '💡',
    starred: true,
    tags: ['home', 'project'],
    blocks: [
      {
        id: 'b-fp-1',
        type: 'paragraph',
        data: { text: 'Notes from the revised floor plan review.' },
      },
      { id: 'b-fp-2', type: 'header', data: { text: 'Open questions', level: 2 } },
      {
        id: 'b-fp-3',
        type: 'list',
        data: { style: 'unordered', items: ['Bay window dimensions', 'Framing crew start date'] },
      },
    ],
  },
  {
    id: FIXTURE_SCRATCHPAD_DOCUMENT_ID,
    folder_id: null,
    title: 'Scratchpad',
    emoji: '🔹',
    starred: false,
    tags: ['notes'],
    blocks: [{ id: 'b-sp-1', type: 'paragraph', data: { text: 'Loose notes live here.' } }],
  },
]

export function fixtureDocumentFolders() {
  const createdAt = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
  return folders.map((row) => ({ ...row, created_at: createdAt }))
}

export function fixtureDocuments() {
  const createdAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
  const updatedAt = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString()
  return documents.map((row) => ({
    color: null,
    properties: [],
    ...row,
    blocks: jsonbOrder(row.blocks),
    // Every document has a tab; `blocks` is the first one's.
    tabs: resolveDocumentTabs({ blocks: jsonbOrder(row.blocks) }),
    created_at: createdAt,
    updated_at: updatedAt,
  }))
}

export function fixtureDocumentTemplates() {
  return []
}
