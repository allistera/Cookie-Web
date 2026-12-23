import { describe, expect, it, vi } from 'vitest'

import {
  pruneVercelDeployments,
  selectDeploymentsToDelete,
  waitForProductionDeployment,
} from '../pruneVercelDeployments.mjs'

function dep(id, { target = 'production', state = 'READY', created = 1, sha = '' } = {}) {
  return {
    uid: id,
    url: `${id}.vercel.app`,
    target,
    readyState: state,
    created,
    meta: sha ? { githubCommitSha: sha } : {},
  }
}

describe('selectDeploymentsToDelete', () => {
  it('keeps the newest READY production deployments and deletes older ones', () => {
    const deployments = [
      dep('d1', { created: 100 }),
      dep('d4', { created: 400 }),
      dep('d2', { created: 200 }),
      dep('d3', { created: 300 }),
      dep('d5', { created: 500 }),
    ]

    const result = selectDeploymentsToDelete(deployments, { keepProduction: 3 })
    expect(result.map((entry) => entry.uid)).toEqual(['d2', 'd1'])
  })

  it('protects custom-domain, in-flight, and target SHA deployments', () => {
    const deployments = [
      dep('current-target', { created: 400, sha: 'abc123' }),
      dep('building', { created: 350, state: 'BUILDING' }),
      dep('prod-2', { created: 300 }),
      dep('prod-3', { created: 200 }),
      dep('old-custom-domain', { created: 100 }),
      dep('old-error', { created: 50, state: 'ERROR' }),
      dep('old-preview', { created: 40, target: null }),
    ]

    const result = selectDeploymentsToDelete(deployments, {
      keepProduction: 2,
      protectedIds: new Set(['old-custom-domain']),
      targetSha: 'abc123',
    })

    expect(result.map((entry) => entry.uid)).toEqual(['prod-3', 'old-error', 'old-preview'])
  })
})

describe('waitForProductionDeployment', () => {
  it('returns the READY production deployment when it finishes polling', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ deployments: [dep('d-new', { state: 'BUILDING', sha: 'sha1' })] })
      .mockResolvedValueOnce({ deployments: [dep('d-new', { state: 'READY', sha: 'sha1' })] })

    let tick = 0
    const result = await waitForProductionDeployment(
      { request },
      {
        projectId: 'prj_1',
        sha: 'sha1',
        timeoutMs: 30_000,
        intervalMs: 10_000,
        now: () => tick,
        sleep: async (ms) => {
          tick += ms
        },
        log: () => {},
      },
    )

    expect(result?.uid).toBe('d-new')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('returns null without waiting when deployment errors', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ deployments: [dep('d-fail', { state: 'ERROR', sha: 'sha2' })] })

    const result = await waitForProductionDeployment(
      { request },
      {
        projectId: 'prj_1',
        sha: 'sha2',
        timeoutMs: 30_000,
        intervalMs: 10_000,
        log: () => {},
      },
    )

    expect(result).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('pruneVercelDeployments', () => {
  function mockFetch(responses) {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method ?? 'GET' })
      const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`
      const payload = responses[key]
      if (payload === undefined) {
        return new Response('not found', { status: 404 })
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return { fetchImpl, calls }
  }

  it('skips deletion if the pushed commit fails to deploy', async () => {
    const { fetchImpl, calls } = mockFetch({
      'GET /v6/deployments': { deployments: [dep('d-bad', { state: 'ERROR', sha: 'deadbeef' })] },
    })

    const result = await pruneVercelDeployments(
      {
        VERCEL_TOKEN: 'tok',
        VERCEL_PROJECT_ID: 'prj_1',
        VERCEL_TEAM_ID: 'team_1',
        VERCEL_TARGET_SHA: 'deadbeef',
        KEEP_PRODUCTION_DEPLOYMENTS: '3',
      },
      { fetch: fetchImpl, log: () => {} },
    )

    expect(result).toEqual({ skipped: true, deleted: 0, candidates: 0 })
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
  })

  it('deletes old deployments once the new commit is READY and respects dry run', async () => {
    const deployments = [
      dep('d4', { created: 400, sha: 'newsha' }),
      dep('d3', { created: 300 }),
      dep('d2', { created: 200 }),
      dep('d1', { created: 100 }),
    ]
    const responses = {
      'GET /v6/deployments': { deployments, pagination: { next: null } },
      'GET /v4/aliases': {
        aliases: [{ alias: 'mail.infinitywave.online', deploymentId: 'd4' }],
        pagination: { next: null },
      },
      'DELETE /v13/deployments/d1': { state: 'DELETED' },
    }

    const dry = mockFetch(responses)
    const dryResult = await pruneVercelDeployments(
      {
        VERCEL_TOKEN: 'tok',
        VERCEL_PROJECT_ID: 'prj_1',
        VERCEL_TEAM_ID: 'team_1',
        VERCEL_TARGET_SHA: 'newsha',
        KEEP_PRODUCTION_DEPLOYMENTS: '3',
        DRY_RUN: 'true',
      },
      { fetch: dry.fetchImpl, log: () => {} },
    )
    expect(dryResult).toEqual({ skipped: false, deleted: 0, candidates: 1 })
    expect(dry.calls.some((call) => call.method === 'DELETE')).toBe(false)

    const live = mockFetch(responses)
    const liveResult = await pruneVercelDeployments(
      {
        VERCEL_TOKEN: 'tok',
        VERCEL_PROJECT_ID: 'prj_1',
        VERCEL_TEAM_ID: 'team_1',
        VERCEL_TARGET_SHA: 'newsha',
        KEEP_PRODUCTION_DEPLOYMENTS: '3',
      },
      { fetch: live.fetchImpl, log: () => {} },
    )
    expect(liveResult).toEqual({ skipped: false, deleted: 1, candidates: 1 })
    expect(live.calls.filter((call) => call.method === 'DELETE')).toHaveLength(1)
    expect(live.calls.find((call) => call.method === 'DELETE').url).toContain(
      '/v13/deployments/d1?teamId=team_1',
    )
  })
})
