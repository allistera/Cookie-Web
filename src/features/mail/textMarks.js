// Finding a quoted passage in text that may be spaced, wrapped or cased
// differently from the quote. Used to highlight the questions Reply Coverage
// found unanswered in a plain-text email; public/email-body-bridge.js does
// the same inside the frame an HTML email is shown in.

const fold = (char) => char.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase()

// The text without whitespace, and for each character left where it came from.
function squeeze(text) {
  let folded = ''
  const positions = []
  for (let index = 0; index < text.length; index += 1) {
    if (/\s/.test(text[index])) continue
    for (const char of fold(text[index])) {
      folded += char
      positions.push(index)
    }
  }
  return { folded, positions }
}

/**
 * Splits `text` into the stretches that belong to one of `quotes` and those
 * that do not. A quote that is not in the text, or is too short to place
 * safely, marks nothing.
 *
 * @param {string} text
 * @param {string[]} quotes
 * @returns {{ text: string, index: number | null }[]} `index` is the quote's
 *   place in `quotes`, null for unmarked text.
 */
export function markSegments(text, quotes) {
  const { folded, positions } = squeeze(text)
  const ranges = []
  quotes.forEach((quote, index) => {
    const wanted = squeeze(String(quote ?? '')).folded
    if (wanted.length < 8) return
    const at = folded.indexOf(wanted)
    if (at === -1) return
    ranges.push({ start: positions[at], end: positions[at + wanted.length - 1] + 1, index })
  })
  ranges.sort((a, b) => a.start - b.start)
  const segments = []
  let cursor = 0
  for (const { start, end, index } of ranges) {
    if (start < cursor) continue
    if (start > cursor) segments.push({ text: text.slice(cursor, start), index: null })
    segments.push({ text: text.slice(start, end), index })
    cursor = end
  }
  if (cursor < text.length || !segments.length) {
    segments.push({ text: text.slice(cursor), index: null })
  }
  return segments
}
