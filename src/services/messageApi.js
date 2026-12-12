import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest } from '../lib/jsonRequest'

export function writeMessages(headers, method, body) {
  return jsonRequest(`${MESSAGES_API_URL}/messages`, { method, headers, body })
}
