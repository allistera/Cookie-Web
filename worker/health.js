// postgres.js v4 hangs on queries inside Workers (Cookie-Worker RUNBOOK.md,
// "postgres.js must stay on v3"), so this Worker has v3 under its own name.
import postgres from 'postgres-v3'

import { BACKENDS, createHealthChecks, runHealthChecks } from '../api/_lib/health.js'

/** @internal */
export const HEALTH_CACHE_MS = 30_000

const SERVICE_BY_HOST = new Map(
  Object.entries(BACKENDS).map(([name, origin]) => [new URL(origin).host, name.toUpperCase()]),
)

const MEILISEARCH_HOST = 'meilisearch.infinitywave.online'

// Sends each API Worker's probe over its service binding (named after the
// backend, in capitals), so the probes do not compete for the six connections
// a request may have open. Meilisearch uses its private Workers VPC binding
// when present (rewriting to http: for http_port 7700). Workers reject
// redirect: 'error'; a redirect followed manually is not `ok`, so it still
// counts as unhealthy.
/** @internal */
export function probeFetch(env, send = (...args) => fetch(...args)) {
  return (url, init) => {
    const options = { ...init, redirect: 'manual' }
    const parsed = new URL(url)
    if (parsed.host === MEILISEARCH_HOST && env.MEILISEARCH_VPC) {
      parsed.protocol = 'http:'
      return env.MEILISEARCH_VPC.fetch(parsed, options)
    }
    const service = env[SERVICE_BY_HOST.get(parsed.host)]
    return service ? service.fetch(url, options) : send(url, options)
  }
}

async function probeAll(env, ctx) {
  const connectionString = env.HYPERDRIVE?.connectionString
  let sql
  const checks = createHealthChecks({
    env: { DATABASE_URL: connectionString },
    fetch: probeFetch(env),
    // No ssl option: Hyperdrive makes the encrypted connection itself.
    getSql: () => {
      sql = postgres(connectionString, { prepare: false, max: 1, connect_timeout: 10 })
      return sql
    },
  })
  try {
    return await runHealthChecks(checks)
  } finally {
    if (sql) ctx.waitUntil(sql.end({ timeout: 2 }).catch(() => {}))
  }
}

// Answers as api/health.js does. The endpoint is public and each run probes
// everything, so a finished result is reused for 30 seconds. Only the result
// is kept, not the running promise: a Worker request cannot wait on I/O that
// another request started.
export function createHealthHandler({ probe = probeAll, now = Date.now } = {}) {
  let cached = null
  return async function health(request, env, ctx) {
    const headers = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...headers, Allow: 'GET, HEAD' },
      })
    }
    if (!cached || now() - cached.startedAt >= HEALTH_CACHE_MS) {
      const startedAt = now()
      cached = { startedAt, result: await probe(env, ctx) }
    }
    const { result } = cached
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(result), {
      status: result.status === 'ok' ? 200 : 503,
      headers,
    })
  }
}
