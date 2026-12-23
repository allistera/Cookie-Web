import process from 'node:process'
import { pathToFileURL } from 'node:url'

const VERCEL_API_ORIGIN = 'https://api.vercel.com'
const IN_FLIGHT_STATES = new Set(['BUILDING', 'INITIALIZING', 'QUEUED'])
const DEFAULT_KEEP_PRODUCTION = 3
const DEFAULT_WAIT_TIMEOUT_MS = 5 * 60_000
const DEFAULT_WAIT_INTERVAL_MS = 10_000

function createdTimestamp(deployment) {
  return deployment.created ?? deployment.createdAt ?? 0
}

function commitSha(deployment) {
  return deployment.meta?.githubCommitSha ?? deployment.gitSource?.sha ?? null
}

function isCustomDomain(alias) {
  return Boolean(alias) && !alias.endsWith('.vercel.app')
}

export function selectDeploymentsToDelete(
  deployments,
  { keepProduction = DEFAULT_KEEP_PRODUCTION, protectedIds = new Set(), targetSha = '' } = {},
) {
  const sorted = [...deployments].toSorted((a, b) => createdTimestamp(b) - createdTimestamp(a))
  const seen = new Set()
  const toDelete = []
  let keptProduction = 0

  for (const deployment of sorted) {
    const id = deployment.uid ?? deployment.id
    if (!id || seen.has(id)) continue
    seen.add(id)

    const state = deployment.readyState ?? deployment.state
    const isTarget = Boolean(targetSha) && commitSha(deployment) === targetSha
    const isProductionReady = deployment.target === 'production' && state === 'READY'

    if (protectedIds.has(id) || IN_FLIGHT_STATES.has(state) || isTarget) {
      if (isProductionReady) keptProduction += 1
      continue
    }

    if (isProductionReady) {
      if (keptProduction < keepProduction) {
        keptProduction += 1
        continue
      }
      toDelete.push(deployment)
      continue
    }

    toDelete.push(deployment)
  }

  return toDelete
}

function createVercelClient({ token, teamId, fetchImpl = globalThis.fetch }) {
  async function request(path, { method = 'GET', params = {} } = {}) {
    const url = new URL(path, VERCEL_API_ORIGIN)
    if (teamId) url.searchParams.set('teamId', teamId)
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value))
      }
    }

    const response = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!response.ok) {
      const body = await response.text()
      throw new Error(`Vercel API ${method} ${path} failed (${response.status}): ${body}`)
    }
    return response.status === 204 ? null : response.json()
  }

  async function listPaginated(path, key, params = {}) {
    const items = []
    let until
    while (true) {
      const data = await request(path, { params: { ...params, limit: 100, until } })
      const batch = data[key] ?? []
      if (batch.length === 0) break
      items.push(...batch)
      const next = data.pagination?.next
      if (!next || batch.length < 100) break
      until = next - 1
    }
    return items
  }

  return { request, listPaginated }
}

export async function waitForProductionDeployment(
  client,
  {
    projectId,
    sha,
    timeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
    intervalMs = DEFAULT_WAIT_INTERVAL_MS,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
    log = console.log,
  },
) {
  const deadline = now() + timeoutMs
  while (now() <= deadline) {
    const data = await client.request('/v6/deployments', {
      params: { projectId, sha, target: 'production', limit: 10 },
    })
    const deployments = data.deployments ?? []
    const ready = deployments.find((entry) => (entry.readyState ?? entry.state) === 'READY')
    if (ready) return ready

    const failed = deployments.find((entry) => {
      const state = entry.readyState ?? entry.state
      return state === 'ERROR' || state === 'CANCELED'
    })
    if (failed) {
      log(
        `Deployment ${failed.uid ?? failed.id} for ${sha} finished with state ${failed.readyState ?? failed.state}; skipping cleanup.`,
      )
      return null
    }

    if (now() + intervalMs > deadline) break
    await sleep(intervalMs)
  }

  log(`Timed out waiting for READY production deployment for ${sha}; skipping cleanup.`)
  return null
}

function parseKeepCount(raw) {
  const parsed = Number.parseInt(raw ?? String(DEFAULT_KEEP_PRODUCTION), 10)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`KEEP_PRODUCTION_DEPLOYMENTS must be a positive integer, got "${raw}".`)
  }
  return parsed
}

export async function pruneVercelDeployments(env = process.env, options = {}) {
  const log = options.log ?? console.log
  const token = env.VERCEL_TOKEN?.trim()
  const projectId = env.VERCEL_PROJECT_ID?.trim()
  const teamId = env.VERCEL_TEAM_ID?.trim() || undefined
  const targetSha = env.VERCEL_TARGET_SHA?.trim() || ''
  const keepProduction = parseKeepCount(env.KEEP_PRODUCTION_DEPLOYMENTS)
  const dryRun = env.DRY_RUN === 'true'

  if (!token) {
    throw new Error('VERCEL_TOKEN is required.')
  }
  if (!projectId) {
    throw new Error('VERCEL_PROJECT_ID is required.')
  }

  const client = createVercelClient({ token, teamId, fetchImpl: options.fetch })

  if (targetSha) {
    const ready = await waitForProductionDeployment(client, {
      projectId,
      sha: targetSha,
      timeoutMs: options.timeoutMs,
      intervalMs: options.intervalMs,
      sleep: options.sleep,
      now: options.now,
      log,
    })
    if (!ready) {
      return { skipped: true, deleted: 0, candidates: 0 }
    }
    log(`Production deployment ${ready.uid ?? ready.id} is READY for ${targetSha}.`)
  }

  const [aliases, deployments] = await Promise.all([
    client.listPaginated('/v4/aliases', 'aliases', { projectId }),
    client.listPaginated('/v6/deployments', 'deployments', { projectId }),
  ])

  const protectedIds = new Set(
    aliases
      .filter((entry) => isCustomDomain(entry.alias) && entry.deploymentId)
      .map((entry) => entry.deploymentId),
  )

  const candidates = selectDeploymentsToDelete(deployments, {
    keepProduction,
    protectedIds,
    targetSha,
  })

  log(
    `Found ${deployments.length} deployments (${protectedIds.size} custom-domain protected). ` +
      `Keeping newest ${keepProduction} READY production deployments; ${candidates.length} to delete.`,
  )

  if (dryRun) {
    for (const deployment of candidates) {
      log(
        `[dry-run] Would delete ${deployment.uid ?? deployment.id} (${deployment.url ?? 'no-url'})`,
      )
    }
    return { skipped: false, deleted: 0, candidates: candidates.length }
  }

  let deleted = 0
  for (const deployment of candidates) {
    const id = deployment.uid ?? deployment.id
    await client.request(`/v13/deployments/${encodeURIComponent(id)}`, { method: 'DELETE' })
    deleted += 1
    log(`Deleted ${id} (${deployment.url ?? 'no-url'})`)
  }

  return { skipped: false, deleted, candidates: candidates.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await pruneVercelDeployments()
}
