import { Buffer } from 'node:buffer'
import { URL } from 'node:url'

export function createReceiptsHandlers() {
  // cookie-web-receipts: /read-receipts (?token= pixel | ?messageIds= status).
  // Fixture-only, like the other migrated Workers — the real handler lives in
  // Cookie-Worker now.
  const handleWorkerReceiptsApi = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname !== '/read-receipts') {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Not Found' }))
      return
    }
    if (url.searchParams.has('token')) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/gif')
      res.end(Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64'))
      return
    }
    const ids = (url.searchParams.get('messageIds') || '').split(',')
    const firstId = ids.find(Boolean)
    const openedAt = new Date(Date.now() - 30 * 60 * 1000).toISOString()
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        receipts: firstId
          ? [
              {
                message_id: firstId,
                first_opened_at: openedAt,
                last_opened_at: openedAt,
                open_count: 1,
              },
            ]
          : [],
      }),
    )
  }
  // Same-origin adapter for the legacy /api/read-receipts shape (dev-sent
  // pixels and not-yet-refreshed SPA bundles) — production forwards this path
  // to the receipts Worker with a vercel.json redirect instead.
  const handleReadReceipts = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    req.url = `/read-receipts${url.search}`
    return handleWorkerReceiptsApi(req, res)
  }

  return { handleReadReceipts, handleWorkerReceiptsApi }
}
