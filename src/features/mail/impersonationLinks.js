import { parse } from 'tldts'
import { normalizeDisplayText } from './impersonationGuard'

// Only the visible site and actual host cross the warning UI. Never follow
// links, unwrap redirect parameters, or include paths and tokens in a notice.
// Keep private suffixes separate, e.g. two different sites on github.io.
const domainOptions = { allowPrivateDomains: true, extractHostname: false }
const visibleSite =
  /(?:^|[\s([<“‘"'])(https?:\/\/|\/\/)?((?:[\p{L}\p{N}-]+\.)+[\p{L}][\p{L}\p{N}-]{1,62})(?=$|[\s/:?#)\]>,!…“”’"']|\.(?:\s|$))/iu

export function checkLinks(links) {
  if (!Array.isArray(links)) return []
  const mismatches = new Map()
  for (const link of links.slice(0, 200)) {
    const match = normalizeDisplayText(String(link?.text ?? '').slice(0, 1000)).match(visibleSite)
    const host = String(link?.host ?? '')
    if (!match || !/^[a-z0-9.-]{1,253}$|^\[[a-f0-9:]+\]$/i.test(host)) continue
    try {
      const shown = new URL(`https://${match[2]}`).hostname
      const actual = host.toLowerCase().replace(/\.$/, '')
      const site = parse(shown, domainOptions)
      // Avoid interpreting filenames such as invoice.pdf as bare web addresses.
      if (
        !match[1] &&
        !site.isIcann &&
        !site.isPrivate &&
        !['example', 'test', 'invalid'].includes(site.publicSuffix)
      )
        continue
      if (!site.domain || site.domain === (parse(actual, domainOptions).domain ?? actual)) continue
      mismatches.set(`${shown} ${actual}`, { shown, actual })
    } catch {
      // Ignore malformed domains without losing other warnings.
    }
  }
  return [...mismatches.values()]
}
