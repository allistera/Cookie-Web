import DOMPurify from 'dompurify'

import { CONFIG, installLinkHook, moveChildren, sanitize } from './sanitizeEmailHtml.js'
import { stripTrackingImages, stripTrackingImagesFromRoot } from './trackingImages.js'

// What only the email reader needs. Kept apart from sanitizeEmailHtml.js,
// which the compose store loads at startup, so that this and the tracking
// rules stay out of the entry bundle (docs/bundle-budgets.md).

// The reader's frame also takes the style sheets from the sender's <head>
// (see carryDocumentStyling in sanitizeEmailHtml.js). FORCE_BODY keeps a
// <style> that opens the content: without it the parser files the element
// under <head>, which is not part of what DOMPurify returns.
const READER_CONFIG = {
  ...CONFIG,
  FORBID_TAGS: CONFIG.FORBID_TAGS.filter((tag) => tag !== 'style'),
  FORCE_BODY: true,
}

// Returns a sanitized HTML string safe to embed in the reader iframe's
// srcdoc, style sheets from the sender's <head> included. Empty string for
// empty / missing input. Only for that sandboxed frame: use sanitizeEmailHtml
// for anything that ends up in the app's own page.
/** @internal */
export const sanitizeEmailHtmlForReader = (dirty) => sanitize(dirty, READER_CONFIG, true)

// Sanitizes reader HTML and removes tracking images in a single DOMParser
// pass + in-place DOMPurify pass, avoiding the triple parse/serialize chain.
export function prepareReaderEmailHtml(dirty) {
  const html = String(dirty ?? '')
  if (html === '') return { html: '', blocked: 0 }
  if (!globalThis.DOMParser) return stripTrackingImages(sanitizeEmailHtmlForReader(html))
  installLinkHook()
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const body = doc.body
  if (!body) return { html: '', blocked: 0 }
  const container = doc.createElement('div')
  for (const sheet of doc.querySelectorAll('head style')) {
    sheet.textContent = sheet.textContent.replaceAll(/<!--|-->/g, '')
    container.append(sheet)
  }
  const style = body.getAttribute('style')?.trim() ?? ''
  const bgcolor = body.getAttribute('bgcolor')?.trim() ?? ''
  if (style || bgcolor) {
    const background = bgcolor ? `background-color: ${bgcolor};` : ''
    const separator = background && style ? ' ' : ''
    const wrapper = doc.createElement('div')
    wrapper.setAttribute('style', `${background}${separator}${style}`)
    moveChildren(body, wrapper)
    container.append(wrapper)
  } else {
    moveChildren(body, container)
  }
  DOMPurify.sanitize(container, { ...READER_CONFIG, IN_PLACE: true })
  const blocked = stripTrackingImagesFromRoot(container)
  return { html: container.innerHTML, blocked }
}

// Whether this (already-sanitized) HTML references a remote image the
// reader's default img-src (data:/cid: only) will have blocked, so the
// "Show images" control only appears when there is actually something for
// it to unblock. Deliberately narrow to <img src> and CSS background-image/
// legacy background= (both governed by the img-src CSP directive) rather
// than any https?:// substring, so a plain link in the body text doesn't
// trigger a false positive.
const REMOTE_IMG_TAG_RE = /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:\/\//i
const REMOTE_SRCSET_RE = /<(?:img|source)\b[^>]*\bsrcset\s*=\s*["'][^"']*https?:\/\//i
const REMOTE_POSTER_RE = /<video\b[^>]*\bposter\s*=\s*["']?\s*https?:\/\//i
const REMOTE_BACKGROUND_URL_RE = /\burl\(\s*['"]?\s*https?:\/\//i
const REMOTE_BACKGROUND_ATTR_RE = /\bbackground\s*=\s*["']?\s*https?:\/\//i

export function hasBlockedRemoteImages(safeHtml) {
  const html = String(safeHtml ?? '')
  if (html === '') return false
  return (
    REMOTE_IMG_TAG_RE.test(html) ||
    REMOTE_SRCSET_RE.test(html) ||
    REMOTE_POSTER_RE.test(html) ||
    REMOTE_BACKGROUND_URL_RE.test(html) ||
    REMOTE_BACKGROUND_ATTR_RE.test(html)
  )
}
