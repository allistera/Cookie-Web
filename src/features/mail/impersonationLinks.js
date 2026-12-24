import { parse } from 'tldts'
import { differingLinkHosts } from './impersonationGuard'

// Only the visible site and actual host cross the warning UI. Never follow
// links, unwrap redirect parameters, or include paths and tokens in a notice.
// Keep private suffixes separate, e.g. two different sites on github.io.
const domainOptions = { allowPrivateDomains: true, extractHostname: false }

export function checkLinks(links) {
  const mismatches = new Map()
  for (const { shown, actual, hasScheme } of differingLinkHosts(links)) {
    const site = parse(shown, domainOptions)
    // Avoid interpreting filenames such as invoice.pdf as bare web addresses.
    if (
      !hasScheme &&
      !site.isIcann &&
      !site.isPrivate &&
      !['example', 'test', 'invalid'].includes(site.publicSuffix)
    )
      continue
    if (!site.domain || site.domain === (parse(actual, domainOptions).domain ?? actual)) continue
    mismatches.set(`${shown} ${actual}`, { shown, actual })
  }
  return [...mismatches.values()]
}
