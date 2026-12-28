// Runs inside the sandboxed email-body iframe. This file lives in public/ so
// Vite serves it byte-for-byte in development: transforming it as a worker
// injects an ES-module import that cannot run in an opaque-origin srcdoc frame.
// Configuration and per-message identifiers travel as data attributes on
// <body>, allowing one cacheable bridge file to serve every open message.
//
// Bridge revision: 7
// Browsers keep this file for a day (vercel.json). When it changes, bump the
// revision above and the ?v= on emailBodyBridgeUrl in
// src/components/EmailBody.vue together, so no reader runs a cached copy.
const source = document.body.dataset.bridgeSource
const token = document.body.dataset.bridgeToken
const generation = document.body.dataset.bridgeGeneration
const hintPattern = new RegExp(document.body.dataset.bridgeHintSource, 'i')
const resizeInterval = Number(document.body.dataset.bridgeResizeInterval)
const send = (type, detail) => parent.postMessage({ source, token, type, ...detail }, '*')

let lastHeight = 0
let resizeTimer = null
let linksRevision = 0

const measureContentHeight = () => {
  const root = document.getElementById('__cookie_email_root__')
  if (root) {
    const rectHeight = Math.ceil(root.getBoundingClientRect().height)
    const intrinsic = Math.max(rectHeight, root.scrollHeight)
    if (intrinsic > 0) return intrinsic
  }
  return Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)
}

const sendResize = () => {
  resizeTimer = null
  const height = measureContentHeight()
  if (height === lastHeight) return
  lastHeight = height
  send('resize', { height })
}

const scheduleResize = () => {
  if (resizeTimer !== null) return
  resizeTimer = setTimeout(sendResize, resizeInterval)
}

const decodedForMatching = (value) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function visibleLink(anchor) {
  const style = getComputedStyle(anchor)
  return (
    !anchor.closest('[hidden], [aria-hidden="true"]') &&
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    Number.parseFloat(style.opacity) !== 0 &&
    anchor.getClientRects().length > 0
  )
}

// Only this sandbox knows which words the reader actually sees. Send the
// destination host alone, without following a link or sharing its query.
function visibleSites(anchors, isVisible) {
  const sites = []
  for (const anchor of anchors) {
    if (!anchor.textContent.includes('.') || !isVisible(anchor)) continue
    const text = (anchor.innerText ?? anchor.textContent).trim()
    if (!text || text.length > 1000) continue
    try {
      const url = new URL(anchor.getAttribute('href'), document.baseURI)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      sites.push({ text, host: url.hostname })
      if (sites.length === 200) break
    } catch {
      // An unusable href must not prevent the rest of the checks.
    }
  }
  return sites
}

const collectLinkSnapshot = () => {
  const plausible = []
  const anchors = document.querySelectorAll('a[href]')
  const visibilityCache = new WeakMap()
  const isVisible = (anchor) => {
    if (visibilityCache.has(anchor)) return visibilityCache.get(anchor)
    const result = visibleLink(anchor)
    visibilityCache.set(anchor, result)
    return result
  }
  const sites = visibleSites(anchors, isVisible)
  const publish = (candidates) =>
    send('unsubscribe-links', { generation, revision: ++linksRevision, candidates, sites })
  for (const anchor of anchors) {
    const href = anchor.getAttribute('href') || ''
    if (!href || href.length > 4096) continue
    const imageAlt = Array.from(anchor.querySelectorAll('img[alt]'))
      .map((image) => image.getAttribute('alt') || '')
      .join(' ')
      .slice(0, 1000)
    const cheap = {
      href,
      text: (anchor.textContent || '').slice(0, 1000),
      ariaLabel: (anchor.getAttribute('aria-label') || '').slice(0, 1000),
      title: (anchor.getAttribute('title') || '').slice(0, 1000),
      imageAlt,
      context: (anchor.parentElement?.textContent || '').slice(0, 1000),
    }
    const haystack = [
      cheap.href,
      decodedForMatching(cheap.href),
      cheap.text,
      cheap.ariaLabel,
      cheap.title,
      cheap.imageAlt,
      cheap.context,
    ].join(' ')
    if (!hintPattern.test(haystack)) continue
    plausible.push({ anchor, cheap })
    if (plausible.length > 200) {
      publish([])
      return
    }
  }

  const candidates = plausible.flatMap(({ anchor, cheap }) => {
    if (!isVisible(anchor)) return []
    return [{ ...cheap, text: (anchor.innerText || cheap.text).slice(0, 1000) }]
  })
  publish(candidates)
}

const scheduleLinkSnapshot = () => requestAnimationFrame(collectLinkSnapshot)

// Dark theme only (the reader passes its panel colour as data-bridge-surface).
// The frame is transparent, so an email that hard-codes dark text without
// painting a background of its own would render dark-on-dark. Text that sits
// directly on the reader's panel and lacks contrast against it is recoloured.
//
// On a background the email painted itself, text is left as authored, with
// one exception: text the email gave no colour at all. That text was written
// for a browser's black default but inherits the reader's light one, so on a
// pale background it takes the light theme's colours (data-bridge-ink) instead.
const MIN_TEXT_CONTRAST = 4.5
const SOLID_ALPHA = 0.5

const parseColor = (value) => {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value || '')
  if (hex) return { rgb: hex.slice(1).map((pair) => Number.parseInt(pair, 16)), alpha: 1 }
  const parts = /^rgba?\(([^)]+)\)$/
    .exec(value || '')?.[1]
    .split(/[\s,/]+/)
    .map(Number)
  if (!parts || parts.length < 3 || parts.some(Number.isNaN)) return null
  return { rgb: parts.slice(0, 3), alpha: parts[3] ?? 1 }
}

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrast = (one, other) => {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

const sameColor = (one, other) => one.every((channel, index) => channel === other[index])

const fixTextContrast = () => {
  const surface = parseColor(document.body.dataset.bridgeSurface)
  if (!surface) return
  const { bridgeText, bridgeLink, bridgeInk, bridgeInkLink } = document.body.dataset
  // The reader's own colours, each paired with its light-theme counterpart.
  const readerColors = [
    [parseColor(bridgeText), bridgeInk],
    [parseColor(bridgeLink), bridgeInkLink],
  ]

  // The solid colour behind an element's text: the reader's panel (the very
  // surface.rgb array, so callers can tell it apart) unless the email painted
  // one further in. Null behind an image or gradient, where it is unknown.
  const backdrops = new Map()
  const backdropOf = (element) => {
    if (!element) return surface.rgb
    if (backdrops.has(element)) return backdrops.get(element)
    const style = getComputedStyle(element)
    const background = parseColor(style.backgroundColor)
    let backdrop = null
    if (style.backgroundImage === 'none' && background) {
      backdrop =
        background.alpha >= SOLID_ALPHA ? background.rgb : backdropOf(element.parentElement)
    }
    backdrops.set(element, backdrop)
    return backdrop
  }

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const elements = new Set()
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement
    if (parent && walker.currentNode.nodeValue.trim() && !parent.closest('style, script')) {
      elements.add(parent)
    }
  }
  // Batch all computed-style reads before applying inline colour writes so the
  // browser does not force a synchronous style recalc per mutated node.
  const updates = []
  for (const element of elements) {
    const color = parseColor(getComputedStyle(element).color)
    const backdrop = backdropOf(element)
    if (!color || !backdrop || contrast(color.rgb, backdrop) >= MIN_TEXT_CONTRAST) continue
    const replacement =
      backdrop === surface.rgb
        ? element.closest('a')
          ? bridgeLink
          : bridgeText
        : readerColors.find(([reader]) => reader && sameColor(color.rgb, reader.rgb))?.[1]
    if (replacement) updates.push([element, replacement])
  }
  for (const [element, replacement] of updates) {
    element.style.setProperty('color', replacement, 'important')
  }
}

// --- Reply Coverage: the questions a reply being written leaves open ---
//
// The reader sends their text; each is found in the email, however it is
// spaced or split across elements, and wrapped in <mark>. Only text nodes
// are ever written, so nothing the reader sends can become markup. The same
// matching for plain-text emails is src/features/mail/textMarks.js.
const MARK_ATTRIBUTE = 'data-cookie-unanswered'
const foldChar = (char) => char.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase()
const squeezeText = (text) => {
  // By code unit, as the email's own text is walked below.
  let folded = ''
  for (let index = 0; index < text.length; index += 1) {
    if (!/\s/.test(text[index])) folded += foldChar(text[index])
  }
  return folded
}

const clearMarks = () => {
  for (const mark of document.querySelectorAll(`mark[${MARK_ATTRIBUTE}]`)) {
    const parent = mark.parentNode
    mark.replaceWith(...mark.childNodes)
    parent?.normalize()
  }
}

// Indexes visible, unmarked text nodes once per highlight pass so multiple
// quotes avoid re-walking the DOM and re-measuring client rects.
const buildTextIndex = () => {
  const root = document.getElementById('__cookie_email_root__') || document.body
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const measure = document.createRange()
  const places = []
  let folded = ''
  while (walker.nextNode()) {
    const node = walker.currentNode
    const element = node.parentElement
    // Text that cannot hold a <mark>, or is not shown (a hidden preheader).
    // The text is measured, not its element, which has no box of its own
    // under display: contents.
    if (!element || element.closest(`script, style, svg, mark[${MARK_ATTRIBUTE}]`)) continue
    measure.selectNodeContents(node)
    if (!measure.getClientRects().length) continue
    const value = node.nodeValue
    for (let offset = 0; offset < value.length; offset += 1) {
      if (/\s/.test(value[offset])) continue
      for (const char of foldChar(value[offset])) {
        folded += char
        places.push([node, offset])
      }
    }
  }
  return { folded, places }
}

// Wraps the quote where it is found. Text already marked for an earlier quote
// is passed over, so of two quotes that overlap the first is kept.
const markQuote = (quote, index, textIndex) => {
  const wanted = squeezeText(quote)
  if (wanted.length < 8) return false
  const at = textIndex.folded.indexOf(wanted)
  if (at === -1) return false
  const spans = new Map()
  for (const [node, offset] of textIndex.places.slice(at, at + wanted.length)) {
    const span = spans.get(node)
    if (span) span[1] = offset + 1
    else spans.set(node, [offset, offset + 1])
  }
  for (const [node, [start, end]] of spans) {
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    const mark = document.createElement('mark')
    mark.setAttribute(MARK_ATTRIBUTE, String(index))
    mark.style.cssText =
      'background: #ffe58a !important; color: #1a1a1a !important; border-radius: 2px;'
    range.surroundContents(mark)
  }
  return true
}

// Brings a marked quote into view. A long email scrolls inside its frame, so
// that is moved first; the reader then moves itself by where the mark ended
// up, which is null when the email does not contain the quote.
const showMark = (index) => {
  const mark = document.querySelector(`mark[${MARK_ATTRIBUTE}="${Number(index)}"]`)
  if (mark) scrollBy(0, mark.getBoundingClientRect().top - innerHeight / 3)
  send('highlight-shown', { top: mark ? Math.round(mark.getBoundingClientRect().top) : null })
}

addEventListener('message', (event) => {
  const data = event.data
  if (event.source !== parent || data?.source !== source) return
  if (data.type === 'show-highlight') {
    showMark(data.index)
    return
  }
  if (data.type !== 'highlight' || !Array.isArray(data.quotes)) return
  clearMarks()
  const quotes = data.quotes.slice(0, 10)
  if (!quotes.length) return
  let textIndex = buildTextIndex()
  quotes.forEach((quote, index) => {
    try {
      if (markQuote(String(quote ?? ''), index, textIndex) && index < quotes.length - 1) {
        textIndex = buildTextIndex()
      }
    } catch {
      // A quote that cannot be marked is left unmarked.
    }
  })
})

addEventListener('keydown', (event) => {
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('input, textarea, select, [contenteditable]')) return
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    (event.key === 'd' || event.key === '/' || event.key === 'Escape')
  ) {
    event.preventDefault()
  }
  send('keydown', {
    key: event.key,
    code: event.code,
    repeat: event.repeat,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  })
})

// mailto links belong to Cookie's composer, not the sandbox's navigation or
// a new tab. Hand them to the reader, which opens the message with them.
addEventListener(
  'click',
  (event) => {
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    const href = target?.closest?.('a[href]')?.getAttribute('href')?.trim() ?? ''
    if (!/^mailto:/i.test(href)) return
    event.preventDefault()
    send('mailto', { href: href.slice(0, 32768) })
  },
  true,
)

document.documentElement.dataset.cookieEmailBridge = 'ready'

const scanBody = () => {
  fixTextContrast()
  sendResize()
  scheduleLinkSnapshot()
}

// The body is parsed by the time this script runs. Scan it now rather than on
// load, which waits for every image, then again once their sizes are known.
scanBody()
if (document.readyState !== 'complete') addEventListener('load', scanBody, { once: true })

new ResizeObserver(scheduleResize).observe(
  document.getElementById('__cookie_email_root__') || document.documentElement,
)
