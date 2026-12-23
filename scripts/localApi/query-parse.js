// Builds a prefix tsquery like `kitchen & tile:*` from free text: every word is
// required (AND) and the final word is a prefix match, so an in-progress last
// word ("invoi") still matches completed terms ("invoice"). Returns null when
// there is no alphanumeric word to match. Words are reduced to letters/digits,
// so the `:*` we append is the only tsquery operator — the value is safe to
// hand to to_tsquery without injection risk.
function buildPrefixQuery(text) {
  const words = text.match(/[\p{L}\p{N}]+/gu)
  if (!words || words.length === 0) return null
  return words.map((w, i) => (i === words.length - 1 ? `${w}:*` : w)).join(' & ')
}

// Documents accept only the two operators that map to real document columns
// (tag:, is:starred); everything else stays free text, including a bare "is:"
// with an unrecognized value. Mirrors Cookie-Worker's cookie-web-tasks
// queryParse.js — kept in sync by hand, and used here only by the local API plugin's
// e2e document-search fixture.
const DOCUMENT_OPERATOR_RE = /(tag|is):("[^"]*"|\S+)/gi

export function parseDocumentSearchQuery(raw) {
  const filters = {}
  const text = raw
    .replace(DOCUMENT_OPERATOR_RE, (match, key, rawValue) => {
      const value = rawValue.startsWith('"') ? rawValue.slice(1, -1).trim() : rawValue.trim()
      switch (key.toLowerCase()) {
        case 'tag':
          if (value) filters.tag = value
          break
        case 'is':
          if (/^starred$/i.test(value)) filters.starred = true
          else return match // unknown is: value — leave it as free text
          break
      }
      return ' '
    })
    .replace(/\s+/g, ' ')
    .trim()

  return { text, prefixQuery: buildPrefixQuery(text), filters }
}
