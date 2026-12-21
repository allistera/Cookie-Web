# API contracts and the fake API

The e2e suite never reaches a real Worker: `e2e/workerFixtures.js` routes every
Worker origin to the fake API in `scripts/localApi/plugin.js`, which answers
from fixtures. Nothing about that is checked against production unless
something checks it, so a Worker change could leave e2e green against a stale
fake.

Cookie-Worker publishes what its busiest routes return as JSON Schema
(`contracts/api.schema.json` there, generated from `shared/contracts/` by
`npm run contracts`; see its README, "API contracts"). Cookie-Web keeps a copy:

- `contracts/api.schema.json`: the bundle, byte for byte. Not formatted, not
  edited by hand.
- `contracts/api.schema.source.json`: the Cookie-Worker commit it was copied
  from, and its sha256.

`scripts/localApi/__tests__/contracts.test.js` serves the fake API in-process,
calls every route that has a response contract and validates each body (with
ajv, a dev dependency; nothing runs in the app). Its `CASES` table is the one
list of what is covered. Every response contract in the bundle needs a case
there, or an entry in `NOT_SERVED` saying why the fake has none, so a new
contract fails the suite until someone decides. Request bodies the cases send
are checked against the request contracts too.

## What CI can and cannot tell

CI has no Cookie-Worker checkout, so it checks the fake against the copy, not
against the Worker. It catches a fake that drifts from the copy, a copy edited
by hand (the sha256), and a contract with no case. It does not notice that the
Worker has moved on since the copy was taken: that takes a refresh.

## Refreshing the copy

When a Worker change touches `shared/contracts/` (its PR changes
`contracts/api.schema.json`), after it merges:

```sh
npm run contracts:sync                 # from ../Cookie-Worker, or $COOKIE_WORKER_DIR
npm run contracts:sync -- /path/to/Cookie-Worker   # or a checkout elsewhere
npx vitest run scripts/localApi        # what now fails is drift
```

Sync from a clean checkout of Cookie-Worker's main: the sidecar records the
commit and whether the file had local changes, and the suite refuses a copy
marked modified. Then fix the fake API or its fixtures until the suite passes,
and commit the bundle, the sidecar and the fixes together. If a contract looks
wrong rather than the fake, fix it in Cookie-Worker first.

## Key order of jsonb columns

Postgres returns jsonb objects with their keys sorted shortest first, then
bytewise, whatever order they were written in. The Workers hand document
blocks and properties, version blocks and message recipients back that way,
and so does the fake API (`scripts/localApi/jsonb.js`). A client that compares
what it saved with what it loaded has to compare content, not JSON text
(#262).
