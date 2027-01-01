// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { waitForWorkers } from '../checkWorkerVersion.mjs'

const NEEDED = 'a'.repeat(40)
const NEWER = 'b'.repeat(40)
const OLDER = 'c'.repeat(40)
const origins = ['https://tasks.test', 'https://send.test']

// What each commit is, compared with the needed one, as GitHub answers.
const HISTORY = { [NEEDED]: 'identical', [NEWER]: 'ahead', [OLDER]: 'behind' }

/** `live` maps an origin to its commit, or to a list of its answers in turn. */
function setup(live, history = HISTORY) {
  let clock = 0
  const fetch = vi.fn(async (url) => {
    const { origin, pathname } = new URL(url)
    if (origin === 'https://api.github.com') {
      const status = history[pathname.split('...')[1]]
      return status ? Response.json({ status }) : new Response('{}', { status: 404 })
    }
    const answer = Array.isArray(live[origin])
      ? live[origin].length > 1
        ? live[origin].shift()
        : live[origin][0]
      : live[origin]
    if (answer instanceof Error) throw answer
    return Response.json({ status: 'ok', commit: answer })
  })
  const sleep = vi.fn(async (ms) => {
    clock += ms
  })
  const run = () =>
    waitForWorkers({ needed: NEEDED, origins, fetch, sleep, now: () => clock, log: () => {} })
  return { run, fetch, sleep }
}

describe('the check before a release', () => {
  it('passes at once when every Worker has the needed commit or a later one', async () => {
    const { run, sleep } = setup({ [origins[0]]: NEEDED, [origins[1]]: NEWER })
    expect(await run()).toEqual([])
    expect(sleep).not.toHaveBeenCalled()
  })

  it('waits for a deploy that is under way', async () => {
    const { run, sleep } = setup({ [origins[0]]: NEWER, [origins[1]]: [OLDER, OLDER, NEWER] })
    expect(await run()).toEqual([])
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['an older commit', OLDER],
    ['a commit that is not on GitHub', 'd'.repeat(40)],
    ['no commit', undefined],
    ['nothing', new Error('down')],
  ])('gives up on a Worker that keeps answering with %s, and names it', async (_label, answer) => {
    const { run, sleep } = setup({ [origins[0]]: NEWER, [origins[1]]: answer })
    const behind = await run()
    expect(behind).toHaveLength(1)
    expect(behind[0]).toContain('send.test')
    expect(sleep.mock.calls.length).toBeGreaterThan(5)
  })

  it('does not accept a commit from a branch that lacks the needed one', async () => {
    const { run } = setup(
      { [origins[0]]: NEWER, [origins[1]]: OLDER },
      {
        ...HISTORY,
        [OLDER]: 'diverged',
      },
    )
    expect(await run()).toHaveLength(1)
  })

  it('is given a whole commit', () => {
    const { commit } = JSON.parse(
      readFileSync(new URL('../../needed-worker.json', import.meta.url), 'utf8'),
    )
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
  })
})
