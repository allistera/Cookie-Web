// Postgres jsonb keeps no key order of its own. It stores an object's keys
// sorted shortest first, then bytewise, and hands them back in that order;
// arrays keep theirs, and of a repeated key the last one wins. The Workers
// return jsonb columns (document blocks and properties, version blocks,
// message recipients) as they come out of the database, so the fake API
// stores them the same way: a client that compares what it sent with what it
// got back sees production's order, not its own (#262).
import { Buffer } from 'node:buffer'

const byJsonbKeyOrder = (a, b) =>
  Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b))

/**
 * `value` as a jsonb column would return it. One limit of a JavaScript
 * object: keys that look like array indexes ("0", "12") always come first,
 * whatever order they are set in, so those cannot be placed as jsonb would.
 */
export function jsonbOrder(value) {
  if (Array.isArray(value)) return value.map(jsonbOrder)
  // A string, number, boolean or null: nothing to order.
  if (Object(value) !== value) return value
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort(byJsonbKeyOrder)
      .map((key) => [key, jsonbOrder(value[key])]),
  )
}
