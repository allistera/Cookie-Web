// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { BACKENDS } from '../../api/_lib/health.js'

const read = (name) => readFileSync(resolve(process.cwd(), name), 'utf8')
// wrangler.jsonc keeps its comments on their own lines.
const wrangler = JSON.parse(
  read('wrangler.jsonc')
    .replaceAll(/^\s*\/\/.*$/gmu, '')
    .replaceAll(/,(\s*[}\]])/gu, '$1'),
)

// The headers Cloudflare would send for a path: every matching rule applies in
// order, `! Name` drops a header and a repeated one is joined with a comma.
function cloudflareHeaders(pathname) {
  const headers = {}
  let matches = false
  for (const line of read('public/_headers').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    if (!line.startsWith(' ')) {
      matches = line.endsWith('*') ? pathname.startsWith(line.slice(0, -1)) : pathname === line
    } else if (matches && line.trim().startsWith('! ')) {
      delete headers[line.trim().slice(2)]
    } else if (matches) {
      const [, name, value] = /^\s+([^:]+): (.*)$/u.exec(line)
      headers[name] = headers[name] ? `${headers[name]}, ${value}` : value
    }
  }
  return headers
}

function vercelHeaders(pathname) {
  const rules = JSON.parse(read('vercel.json')).headers
  return Object.fromEntries(
    rules
      .filter((rule) => new RegExp(`^${rule.source}$`, 'u').test(pathname))
      .flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
  )
}

describe('public/_headers', () => {
  it.each([
    '/',
    '/inbox',
    '/today',
    '/mail',
    '/mail/inbox',
    '/plan',
    '/sw.js',
    '/assets/index-a.js',
    '/icons/icon-192.png',
    '/fonts/material-symbols-outlined.woff2',
    '/site.webmanifest',
    '/favicon.ico',
    '/apple-touch-icon.png',
    '/rose_avatar.webp',
    '/email-body-bridge.js',
  ])('gives %s the headers Vercel does', (pathname) => {
    const expected = vercelHeaders(pathname)
    expect(expected).toHaveProperty('Content-Security-Policy')
    expect(cloudflareHeaders(pathname)).toEqual(expected)
  })

  // Cloudflare turns the Link header into 103 Early Hints, ahead of the HTML.
  it.each(['/', '/inbox', '/today', '/mail', '/mail/inbox', '/plan'])(
    'sends the resource hints of index.html for %s',
    (pathname) => {
      const hints = [
        ...read('index.html').matchAll(/<link\s[^>]*rel="(preconnect|preload)"[^>]*>/gu),
      ]
      const expected = hints.map(([tag, rel]) => {
        const attribute = (name) => new RegExp(`${name}="([^"]+)"`, 'u').exec(tag)?.[1]
        const font = rel === 'preload' ? `; as=${attribute('as')}; type="${attribute('type')}"` : ''
        return `<${attribute('href')}>; rel=${rel}${font}; crossorigin`
      })
      expect(expected).toHaveLength(4)
      expect(cloudflareHeaders(pathname).Link).toBe(expected.join(', '))
    },
  )

  it('sends no hints with static files', () => {
    expect(cloudflareHeaders('/assets/index-a.js')).not.toHaveProperty('Link')
    expect(cloudflareHeaders('/sw.js')).not.toHaveProperty('Link')
  })

  it('stays within the 2,000 characters Cloudflare allows on a line', () => {
    const longest = Math.max(
      ...read('public/_headers')
        .split('\n')
        .map((line) => line.length),
    )
    expect(longest).toBeLessThanOrEqual(2000)
  })
})

describe('wrangler.jsonc', () => {
  // The only origin Auth0 and the API Workers accept.
  it('serves the production domain', () => {
    expect(wrangler.routes).toEqual([{ pattern: 'mail.infinitywave.online', custom_domain: true }])
  })

  it('sends the paths the fallback must not answer to the Worker first', () => {
    expect(wrangler.assets.not_found_handling).toBe('single-page-application')
    expect(wrangler.assets.run_worker_first).toEqual(['/api/*', '/monitoring', '/assets/*'])
  })

  it('binds every API Worker the health check probes', () => {
    expect(wrangler.services.map(({ binding }) => binding).toSorted()).toEqual(
      Object.keys(BACKENDS)
        .map((name) => name.toUpperCase())
        .toSorted(),
    )
  })

  // postgres.js v4 hangs on queries inside Workers.
  it('keeps postgres.js v3 for the Worker', () => {
    const lock = JSON.parse(read('package-lock.json'))
    expect(lock.packages['node_modules/postgres-v3'].version).toMatch(/^3\./u)
  })
})
