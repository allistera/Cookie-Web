import { EMAILS_API_URL } from '../lib/apiWorkers'
import { noteNetworkSuccess } from '../lib/connectivity'

export async function fetchMailboxPage(headers, { folder, label, limit, before }) {
  const params = new URLSearchParams()
  if (folder) params.set('folder', folder)
  if (folder === 'label' && label) params.set('label', label)
  params.set('limit', limit)
  if (before) params.set('before', before)
  const response = await fetch(`${EMAILS_API_URL}/emails?${params}`, { headers })
  noteNetworkSuccess()
  if (!response.ok) {
    throw new Error(`GET /emails responded ${response.status}`)
  }
  return response.json()
}

export async function fetchMailboxState(headers) {
  const response = await fetch(`${EMAILS_API_URL}/emails/state`, { headers })
  if (!response.ok) throw new Error(`GET inbox state responded ${response.status}`)
  return response.json()
}
