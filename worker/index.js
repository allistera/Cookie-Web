import { createHealthHandler } from './health.js'

// Serves the app from Cloudflare Workers Static Assets. Files in dist/ and the
// index.html fallback for client routes are answered without running this
// script; wrangler.jsonc sends it only /api/*, /monitoring and /assets/*.
// It mirrors vercel.json, which serves production until the domain moves.

// The SDK posts envelopes to the same-origin /monitoring path, since ad and
// privacy blockers cancel requests to *.ingest.sentry.io.
const SENTRY_ENVELOPE_URL =
  'https://o4512301183074304.ingest.de.sentry.io/api/4512301205749840/envelope/'
const READ_RECEIPTS_URL = 'https://receipts-api.infinitywave.online/read-receipts'

function errorResponse(status, error, headers = {}) {
  return Response.json(
    { error },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        ...headers,
      },
    },
  )
}

// A chunk removed by a deploy must be a 404. The single-page app fallback
// answers with index.html instead, under the immutable cache header of
// /assets/*, so browsers would keep HTML under a script URL for a year.
async function serveAsset(request, env) {
  const response = await env.ASSETS.fetch(request)
  if (!response.headers.get('Content-Type')?.includes('text/html')) return response
  await response.body?.cancel()
  return errorResponse(404, 'Not found')
}

// Only what Sentry reads is passed on: cookies and the sender's address stay
// here. The destination is fixed, so this cannot reach any other host.
async function forwardEnvelope(request) {
  if (request.method !== 'POST') return errorResponse(405, 'Method not allowed', { Allow: 'POST' })
  const headers = new Headers()
  for (const name of ['Content-Type', 'Content-Encoding', 'User-Agent']) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  try {
    return await fetch(SENTRY_ENVELOPE_URL, { method: 'POST', headers, body: request.body })
  } catch {
    return errorResponse(502, 'Monitoring is unavailable')
  }
}

export function createWorker({ health = createHealthHandler() } = {}) {
  return {
    async fetch(request, env, ctx) {
      const { pathname, search } = new URL(request.url)
      if (pathname.startsWith('/assets/')) return serveAsset(request, env)
      if (pathname === '/monitoring') return forwardEnvelope(request)
      if (pathname === '/api/health') return health(request, env, ctx)
      // Tracking images in mail sent before the receipts Worker still use this.
      if (pathname === '/api/read-receipts') {
        return new Response(null, {
          status: 307,
          headers: { Location: `${READ_RECEIPTS_URL}${search}` },
        })
      }
      if (pathname.startsWith('/api/')) return errorResponse(404, 'Not found')
      return env.ASSETS.fetch(request)
    },
  }
}

export default createWorker()
