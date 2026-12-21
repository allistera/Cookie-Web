// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { jsonbOrder } from '../jsonb.js'
import { localApiPlugin } from '../plugin.js'
import { FIXTURE_SCRATCHPAD_DOCUMENT_ID } from '../fixtures/documents.js'
import { Readable } from 'node:stream'

describe('jsonbOrder', () => {
  it('sorts keys shortest first, then bytewise', () => {
    expect(Object.keys(jsonbOrder({ style: 1, meta: 2, items: 3, id: 4 }))).toEqual([
      'id',
      'meta',
      'items',
      'style',
    ])
    // Length is in UTF-8 bytes and ties are broken on bytes, not UTF-16
    // units: 'é' is two bytes, as long as 'ab' and after it.
    expect(Object.keys(jsonbOrder({ é: 1, ab: 2, z: 3, B: 4 }))).toEqual(['B', 'z', 'ab', 'é'])
  })

  it('orders nested objects and keeps array order', () => {
    const value = jsonbOrder([
      { type: 'list', data: { style: 'x', items: [{ meta: {}, content: 'b' }] } },
    ])
    expect(JSON.stringify(value)).toBe(
      '[{"data":{"items":[{"meta":{},"content":"b"}],"style":"x"},"type":"list"}]',
    )
  })

  it('leaves scalars alone and drops undefined, as JSON would', () => {
    expect(jsonbOrder('text')).toBe('text')
    expect(jsonbOrder(null)).toBe(null)
    expect(jsonbOrder({ b: undefined, a: 1 })).toEqual({ a: 1 })
  })
})

// What #262 needed and the fake did not do: blocks saved in Editor.js's key
// order come back in jsonb's.
describe('document blocks through the fake API', () => {
  const handler = () => {
    const routes = new Map()
    localApiPlugin().configureServer({
      middlewares: { use: (path, handle) => routes.set(path, handle) },
    })
    return routes.get('/__e2e__/tasks-api')
  }
  const request = async (handle, method, url, body) => {
    const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)])
    Object.assign(req, { method, url, headers: { cookie: 'cookie_fixture_session=jsonb-test' } })
    let text = ''
    const res = {
      statusCode: 200,
      setHeader() {},
      end(chunk = '') {
        text += chunk
      },
    }
    await handle(req, res)
    return { status: res.statusCode, body: JSON.parse(text) }
  }

  it('are stored and returned in jsonb key order', async () => {
    const handle = handler()
    const blocks = [
      {
        id: 'l1',
        type: 'list',
        data: { style: 'unordered', meta: {}, items: [{ content: 'Tiles', meta: {}, items: [] }] },
      },
    ]
    const saved = await request(handle, 'PATCH', '/documents', {
      id: FIXTURE_SCRATCHPAD_DOCUMENT_ID,
      blocks,
      properties: [{ value: 'x', type: 'text', name: 'Owner', id: 'p1' }],
    })
    expect(saved.status).toBe(200)
    expect(Object.keys(saved.body.document.properties[0])).toEqual(['id', 'name', 'type', 'value'])

    const { body } = await request(handle, 'GET', `/documents?id=${FIXTURE_SCRATCHPAD_DOCUMENT_ID}`)
    const [block] = body.document.blocks
    expect(block).toEqual(blocks[0])
    expect(Object.keys(block)).toEqual(['id', 'data', 'type'])
    expect(Object.keys(block.data)).toEqual(['meta', 'items', 'style'])
    expect(Object.keys(block.data.items[0])).toEqual(['meta', 'items', 'content'])
  })
})
