import { sanitizeEmailHtml } from './sanitizeEmailHtml'

// Apply the same restriction when rendering a saved link as when collecting it.
// Never resolve a relative URL against the app's origin.
export function articleUrl(value) {
  if (!value || value.length > 8192) return null
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
    return url.href.length <= 8192 ? url : null
  } catch {
    return null
  }
}

const generic =
  /^(?:read (?:more|on|the (?:full )?(?:story|article))|learn more|continue reading|click here)[. →»…]*$/i
const housekeeping =
  /unsubscrib|opt[-_ ]?out|manage (?:your )?(?:email )?(?:preferences|subscription)|view (?:this )?(?:email )?in (?:your )?browser|privacy policy/i

// Read inert markup, never injecting sender HTML into the app. Preserve signed
// URLs and fragments verbatim and use a later headline over a linked thumbnail.
export function articleLinks({ html, text }) {
  const links = new Map()
  function add(raw, label) {
    const url = articleUrl(raw)
    if (!url || housekeeping.test(url.href) || housekeeping.test(label)) return
    const title = label?.replace(/\s+/g, ' ').trim().slice(0, 500)
    const previous = links.get(url.href)
    if (previous && ((!generic.test(previous.title) && previous.title !== url.hostname) || !title))
      return
    links.set(url.href, { url: url.href, title: title || url.hostname, host: url.hostname })
  }
  if (html) {
    const template = document.createElement('template')
    template.innerHTML = sanitizeEmailHtml(html)
    let heading = ''
    for (const element of template.content.querySelectorAll('h1,h2,h3,h4,h5,h6,a[href]')) {
      if (element.localName !== 'a') {
        heading = element.textContent.trim()
        continue
      }
      const label =
        element.textContent.trim() ||
        element.getAttribute('aria-label') ||
        element.title ||
        element.querySelector('img')?.alt
      add(element.getAttribute('href'), heading && generic.test(label) ? heading : label)
    }
  }
  if (!links.size) {
    for (const line of (text || '').split('\n')) {
      for (const match of line.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
        let url = match[0].replace(/[.,;:!?\]]+$/, '')
        if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1)
        const label = line
          .slice(0, match.index)
          .trim()
          .replace(/[:—-]$/, '')
          .trim()
        add(url, label || url)
      }
    }
  }
  return [...links.values()]
}
