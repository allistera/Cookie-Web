import { singleSlip, PUBLIC_DOMAINS, TYPO_DOMAINS } from './addressSimilarity'

const VISIBLE_SITE_RE =
  /(?:^|[\s([<“‘"'])(https?:\/\/|\/\/)?((?:[\p{L}\p{N}-]+\.)+[\p{L}][\p{L}\p{N}-]{1,62})(?=$|[\s/:?#)\]>,!…“”’"']|\.(?:\s|$))/iu

const HOST_RE = /^[a-z0-9.-]{1,253}$|^\[[a-f0-9:]+\]$/i

// The links whose text shows a host other than the one they open. Lets
// ImpersonationGuard skip loading the tldts public suffix list when there are
// none; checkLinks (impersonationLinks.js) then compares these pairs by site.
export function differingLinkHosts(links) {
  if (!Array.isArray(links)) return []
  const pairs = []
  for (const link of links.slice(0, 200)) {
    const match = normalizeDisplayText(String(link?.text ?? '').slice(0, 1000)).match(
      VISIBLE_SITE_RE,
    )
    const host = String(link?.host ?? '')
    if (!match || !HOST_RE.test(host)) continue
    try {
      const shown = new URL(`https://${match[2]}`).hostname
      const actual = host.toLowerCase().replace(/\.$/, '')
      if (shown !== actual) pairs.push({ shown, actual, hasScheme: Boolean(match[1]) })
    } catch {
      // Ignore malformed domains without losing other warnings.
    }
  }
  return pairs
}

// Keep what is shown in the warning separate from sender-controlled formatting.
const normalizeDisplayText = (text) =>
  String(text ?? '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
const generic = new Set([
  'admin',
  'billing',
  'contact',
  'customer service',
  'help',
  'info',
  'news',
  'newsletter',
  'notifications',
  'sales',
  'support',
  'team',
])

function mailbox(value) {
  // Display-name normalization must not merge distinct mailbox names.
  const address = String(value ?? '')
    .trim()
    .toLowerCase()
  if (!/^[^\s@]+@[^\s@/\\:?#%]+$/u.test(address)) return null
  const [local, raw] = address.split('@')
  const visibleLocal = local.replace(/\p{Cf}/gu, '\uFFFD')
  try {
    const domain = new URL(`https://${raw}`).hostname.replace(/\.$/, '')
    if (!domain.includes('.')) return null
    return { address: `${visibleLocal}@${domain}`, domain }
  } catch {
    return null
  }
}

// The store replaces this array wholesale on load and on account changes.
// Normalize it once for all the messages in a conversation or in The Feed.
const directories = new WeakMap()
function familiarContacts(contacts) {
  const cached = directories.get(contacts)
  if (cached) return cached
  const addresses = new Set()
  const domains = new Set()
  const names = new Map()
  for (const contact of contacts) {
    if (contact?.familiar !== true) continue
    const known = mailbox(contact.address)
    if (!known || addresses.has(known.address)) continue
    addresses.add(known.address)
    domains.add(known.domain)
    const name = normalizeDisplayText(contact.name).toLowerCase()
    if (name.length < 2 || name.includes('@') || generic.has(name)) continue
    if (!names.has(name)) names.set(name, [])
    names.get(name).push(known)
  }
  const directory = { addresses, domains, names }
  directories.set(contacts, directory)
  return directory
}

// Compare the whole normalized name, and never flag a known alternate address.
export function checkSender(sender, address, contacts = []) {
  const from = mailbox(address)
  if (!from) return []
  const { addresses, domains, names } = familiarContacts(contacts)
  if (addresses.has(from.address)) return []
  const name = normalizeDisplayText(sender)
  const namesakes = names.get(name.toLowerCase()) ?? []
  const warnings = []
  if (namesakes.length) {
    warnings.push({
      kind: 'name',
      name,
      address: from.address,
      known: namesakes[0].address,
      others: namesakes.length - 1,
    })
  }
  if (!domains.has(from.domain) && !PUBLIC_DOMAINS.has(from.domain)) {
    for (const known of [
      ...namesakes.map((contact) => contact.domain),
      ...domains,
      ...TYPO_DOMAINS,
    ]) {
      const change = singleSlip(from.domain, known)
      if (!change) continue
      warnings.push({ kind: 'domain', domain: from.domain, known, change })
      break
    }
  }
  return warnings
}
