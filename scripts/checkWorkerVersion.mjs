#!/usr/bin/env node
// Stops a release that would reach people before the API it needs. Cookie-Web
// publishes by itself and Cookie-Worker is deployed by hand, so this waits
// until every API Worker runs the Cookie-Worker commit in needed-worker.json,
// or a later one, and fails if that takes too long. CI's deploy job runs it
// (README, "Releasing after the Worker").
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import * as apiWorkers from '../src/lib/apiWorkers.js'

const COMPARE = 'https://api.github.com/repos/allistera/Cookie-Worker/compare'
const WAIT_MS = 10 * 60_000
const POLL_MS = 30_000

/**
 * @returns {Promise<string[]>} the Workers still without the needed commit,
 *   and what each answers with.
 * @internal
 */
export async function waitForWorkers({
  needed,
  origins,
  token,
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  log = console.log,
}) {
  const getJson = async (url, headers) => {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  }
  // Whether a live commit has the needed one in its history. Only an answer
  // is kept, so that a failed request is asked again.
  const answers = new Map()
  const hasNeeded = async (commit) => {
    if (!answers.has(commit)) {
      const { status } = await getJson(
        `${COMPARE}/${needed}...${commit}`,
        token ? { Authorization: `Bearer ${token}` } : {},
      )
      answers.set(commit, status === 'identical' || status === 'ahead')
    }
    return answers.get(commit)
  }
  const problem = async (origin) => {
    const { host } = new URL(origin)
    let commit
    try {
      ;({ commit } = await getJson(`${origin}/health`))
    } catch (error) {
      return `${host} did not answer: ${error.message}`
    }
    if (!commit) return `${host} does not say which commit it runs`
    try {
      return (await hasNeeded(commit)) ? null : `${host} runs ${commit}`
    } catch (error) {
      return `${host} runs ${commit}, which GitHub could not compare: ${error.message}`
    }
  }

  const deadline = now() + WAIT_MS
  while (true) {
    const behind = []
    // One at a time: Workers deployed together share one comparison.
    for (const origin of origins) {
      const found = await problem(origin)
      if (found) behind.push(found)
    }
    if (!behind.length || now() >= deadline) return behind
    log(`Waiting for Cookie-Worker ${needed}:\n  ${behind.join('\n  ')}`)
    await sleep(POLL_MS)
  }
}

async function main() {
  const { commit: needed } = JSON.parse(
    readFileSync(new URL('../needed-worker.json', import.meta.url), 'utf8'),
  )
  const behind = await waitForWorkers({
    needed,
    origins: Object.values(apiWorkers),
    token: process.env.GH_TOKEN,
  })
  if (!behind.length) {
    console.log(`Every API Worker has Cookie-Worker ${needed}.`)
    return
  }
  for (const line of behind) console.log(`::error title=Worker not ready::${line}`)
  console.log(
    `Nothing was published. This release needs Cookie-Worker ${needed} (needed-worker.json). Run Cookie-Worker's Deploy workflow for all Workers, then re-run this job.`,
  )
  process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
