// Shared by strangers, so two people on one of these are not colleagues.
export const PUBLIC_DOMAINS = new Set(
  'gmail.com googlemail.com outlook.com hotmail.com hotmail.co.uk live.com live.co.uk msn.com yahoo.com yahoo.co.uk ymail.com icloud.com me.com mac.com aol.com proton.me protonmail.com pm.me gmx.com mail.com fastmail.com btinternet.com sky.com'.split(
    ' ',
  ),
)

// Short provider domains are one letter from too many real ones to compare
// without a match in the user's own contacts.
export const TYPO_DOMAINS = [...PUBLIC_DOMAINS].filter((domain) => domain.length >= 9)

export function oneSlipApart(a, b) {
  return singleSlip(a, b) !== null
}

// Keep the differing letters so the reader can highlight a subtle change.
export function singleSlip(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return null
  let start = 0
  while (start < a.length && a[start] === b[start]) start += 1
  let end = 0
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)]
  const swapped = x.length === 2 && y.length === 2 && x === y[1] + y[0]
  if (!swapped && (x.length > 1 || y.length > 1)) return null
  return { prefix: a.slice(0, start), left: x, right: y, suffix: a.slice(a.length - end) }
}
