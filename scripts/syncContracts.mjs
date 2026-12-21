#!/usr/bin/env node
// Copies Cookie-Worker's API contract bundle (contracts/api.schema.json) into
// contracts/, with a sidecar naming the Worker commit it came from. The fake
// API's contract tests (scripts/localApi/__tests__/contracts.test.js) check
// against the copy; see docs/api-contracts.md.
//
//   npm run contracts:sync                     # ../Cookie-Worker, or $COOKIE_WORKER_DIR
//   npm run contracts:sync -- <worker checkout or api.schema.json>
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = 'contracts/api.schema.json'

const given =
  process.argv[2] ?? process.env.COOKIE_WORKER_DIR ?? path.join(root, '../Cookie-Worker')
const resolved = path.resolve(given)
const source =
  existsSync(resolved) && statSync(resolved).isDirectory() ? path.join(resolved, BUNDLE) : resolved
if (!existsSync(source)) {
  console.error(`No contract bundle at ${source}. Pass a Cookie-Worker checkout or the file.`)
  process.exit(1)
}

const text = readFileSync(source, 'utf8')
const bundle = JSON.parse(text)
if (!bundle.routes || !bundle.$defs) {
  console.error(`${source} is not a Cookie Worker contract bundle (no routes or $defs).`)
  process.exit(1)
}

// The commit is what makes the copy traceable; a bundle with local edits is
// recorded as such rather than passed off as that commit's.
const git = (...args) =>
  execFileSync('git', ['-C', path.dirname(source), ...args], { encoding: 'utf8' }).trim()
let commit = null
let modified = false
try {
  commit = git('rev-parse', 'HEAD')
  modified = git('status', '--porcelain', '--', path.basename(source)) !== ''
} catch {
  console.warn('Not in a git checkout: the source commit is not recorded.')
}
if (modified) console.warn(`${source} has uncommitted changes; recording them as such.`)

writeFileSync(path.join(root, BUNDLE), text)
const sidecar = {
  source: 'Cookie-Worker contracts/api.schema.json',
  commit,
  modified,
  sha256: createHash('sha256').update(text).digest('hex'),
}
writeFileSync(
  path.join(root, 'contracts/api.schema.source.json'),
  `${JSON.stringify(sidecar, null, 2)}\n`,
)
console.log(
  `Copied ${Object.keys(bundle.routes).length} contracts from ${commit ?? 'an unknown commit'}${modified ? ' (modified)' : ''}.`,
)
