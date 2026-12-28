<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { startTiming } from '../lib/performance'
import { lazyComponent } from '../router/chunkReload'

import { BRIDGE_SOURCE, RESIZE_INTERVAL_MS } from '../features/mail/emailBodyBridgeConstants'
import { hasBlockedRemoteImages, prepareReaderEmailHtml } from '../features/mail/readerEmailHtml'
import { markSegments } from '../features/mail/textMarks'
import {
  BRIDGE_HINT_SOURCE,
  selectPlainTextUnsubscribeTarget,
  selectUnsubscribeTarget,
} from '../features/mail/unsubscribeContent'

const ImpersonationGuard = lazyComponent(() => import('./ImpersonationGuard.vue'))
const props = defineProps({
  // Raw, untrusted, sender-controlled body_html (null until fetched / absent).
  html: { type: String, default: null },
  // Plain-text body, always available from the inbox list. Rendered instantly
  // and used as the permanent fallback when there is no HTML body.
  text: { type: String, default: '' },
  // The display name for the sender check and the plain-text sign-off.
  sender: { type: String, default: '' },
  // Only received mail participates. A missing address still allows link checks.
  fromAddress: { type: String, default: null },
  // Whether this message is known to have an HTML body (from the list
  // endpoint's cheap boolean), before its body_html has been fetched. Lets the
  // reader show a spinner during the fetch instead of flashing the text body.
  hasHtmlBody: { type: Boolean, default: false },
  // Whether the body fetch is currently in flight.
  loading: { type: Boolean, default: false },
  // True once the owned-message body request has resolved and header-derived
  // unsubscribe metadata is therefore known (including a confirmed null).
  bodyResolved: { type: Boolean, default: false },
  // Load remote images instead of behind "Show images". The reader sets this
  // for Important mail and mail from accepted senders, which the owner trusts
  // enough to read with its images in place.
  showImages: { type: Boolean, default: false },
  // Passages to highlight: the questions Reply Coverage found unanswered.
  highlights: { type: Array, default: () => [] },
})

const emit = defineEmits(['keydown', 'unsubscribe-link', 'mailto'])
const finishReaderTiming = startTiming('reader-ready')
let paintFrame
let paintDisposed = false
function recordBodyPaint() {
  if (paintDisposed || !globalThis.requestAnimationFrame) return
  cancelAnimationFrame(paintFrame)
  paintFrame = requestAnimationFrame(() => {
    paintFrame = requestAnimationFrame(finishReaderTiming)
  })
}
watch(
  () => props.bodyResolved,
  async (resolved) => {
    if (resolved && !props.html) {
      await nextTick()
      recordBodyPaint()
    }
  },
  { immediate: true },
)

// Hard cap on the iframe height so a hostile email can't force a multi-million
// pixel frame; taller bodies scroll inside the frame.
const MAX_FRAME_HEIGHT = 12000
const SCRIPT_CLOSE = '</scr' + 'ipt>'
// The bridge is cached for a day (vercel.json), so its URL carries the
// revision: bump ?v= here and "Bridge revision" in public/email-body-bridge.js
// together whenever that file changes, or a cached copy keeps running.
const emailBodyBridgeUrl = '/email-body-bridge.js?v=7'

function randomToken() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

// The reader's text and link colours inside the frame, per theme.
const LIGHT_COLORS = { fg: '#282a30', link: '#5e6ad2' }
const DARK_COLORS = { fg: '#f7f8f8', link: '#858df8' }

const frameRef = ref(null)
const frameHeight = ref(80)
const frameToken = randomToken()
const frameGeneration = ref(randomToken())
const scriptNonce = randomToken().replaceAll('-', '')
let lastResizeAt = Number.NEGATIVE_INFINITY
let pendingResizeHeight = null
let resizeTimer = null
let latestLinksRevision = 0
const linkSites = ref([])

// Layer 1: sanitize, then take out the sender's tracking images. Those go
// whatever the image rule below says: trusted mail loads its images at once,
// and "Show images" loads them all, so the pixel would report the opening
// either way. Empty string when there is no usable HTML body, which switches
// the template to the plain-text fallback.
const readerContent = computed(() => prepareReaderEmailHtml(props.html))
const safeHtml = computed(() => readerContent.value.html)
const hasHtml = computed(() => safeHtml.value.trim().length > 0)
const trackingImagesBlocked = computed(() => readerContent.value.blocked)
const trackingNotice = computed(() => {
  const count = trackingImagesBlocked.value
  if (count === 1) return 'This email contained a tracking image, which was blocked.'
  return `This email contained ${count} tracking images, which were blocked.`
})

// Remote images are blocked by default (see the CSP in srcdoc below) so a
// sender's tracking pixel can't silently fire just by opening the message.
// The reader is remounted per message (v-key on openEmail.id), so this
// naturally resets to blocked for every new email rather than needing a watch.
// Trusted mail opts out via showImages. It can only widen: the sender
// decision may resolve after mount, but images are never re-blocked mid-read.
const imagesAllowed = ref(props.showImages)
watch(
  () => props.showImages,
  (show) => {
    if (show) imagesAllowed.value = true
  },
)
const remoteImagesBlocked = computed(
  () => !imagesAllowed.value && hasBlockedRemoteImages(safeHtml.value),
)

watch(safeHtml, () => {
  frameGeneration.value = randomToken()
  latestLinksRevision = 0
  linkSites.value = []
  emit('unsubscribe-link', null)
})

watch(
  () => [hasHtml.value, props.text, props.bodyResolved],
  ([htmlPresent, text, bodyResolved]) => {
    if (!bodyResolved || htmlPresent) return
    emit('unsubscribe-link', selectPlainTextUnsubscribeTarget(text))
  },
  { immediate: true },
)

// Reserve the reader while loading, but only show an indicator for slower
// requests. Never delay publishing content to make an indicator visible.
const waitingForBody = computed(() => !hasHtml.value && props.hasHtmlBody && props.loading)
const showSpinner = ref(false)
watch(
  waitingForBody,
  (waiting, _, onCleanup) => {
    showSpinner.value = false
    if (!waiting) return
    const timer = setTimeout(() => {
      showSpinner.value = true
    }, 150)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)

const paragraphs = computed(() =>
  (props.text || '').split('\n\n').map((paragraph) => markSegments(paragraph, props.highlights)),
)

function currentTheme() {
  if (globalThis.document === undefined) return 'light'
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

const theme = ref(currentTheme())
let themeObserver = null

// Reloading srcdoc (Show images or theme switch) resets the bridge's
// linksRevision back to 0 while keeping the same frameGeneration; reset our
// watermark so post-load unsubscribe-link snapshots are not silently dropped.
watch([imagesAllowed, theme], () => {
  latestLinksRevision = 0
})

// The iframe document. Its only dynamic input is the already-sanitized body;
// the surrounding chrome (doctype, base CSS) is a fixed string we control.
//
// The frame is as tall as its content, so the html:root rule keeps the
// email's own style sheet from tying the page's height back to the frame's
// (the common "html, body { height: 100% }" reset). Left alone, every
// measurement would come back a little taller than the last, without end.
const srcdoc = computed(() => {
  if (!hasHtml.value) return ''
  const dark = theme.value === 'dark'
  const { fg, link } = dark ? DARK_COLORS : LIGHT_COLORS
  // Dark theme only: the reader panel's colour (--bg-card), in the rgb() form
  // computed styles use, so the bridge can recolour text an email hard-coded
  // too dark to read on it, and the light theme's colours for text the email
  // left uncoloured on a pale background of its own.
  const contrast = dark
    ? ` data-bridge-surface="rgb(16, 17, 19)" data-bridge-text="${fg}" data-bridge-link="${link}" data-bridge-ink="${LIGHT_COLORS.fg}" data-bridge-ink-link="${LIGHT_COLORS.link}"`
    : ''
  // Widened only once the reader clicks "Show images" for this message.
  const imgSrc = imagesAllowed.value ? 'data: cid: https: http:' : 'data: cid:'
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${scriptNonce}'; connect-src 'none'; img-src ${imgSrc}; media-src data: cid:; object-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; font-src data:">
<style>
:root { color-scheme: ${dark ? 'dark' : 'light'}; }
html, body { margin: 0; padding: 0; background: transparent; }
html:root, html:root > body { height: auto !important; min-height: 0 !important; }
body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 14px; line-height: 1.55; color: ${fg};
  word-wrap: break-word; overflow-wrap: break-word;
}
img { max-width: 100%; height: auto; }
table { max-width: 100%; border-collapse: collapse; }
a { color: ${link}; }
</style></head><body data-bridge-source="${BRIDGE_SOURCE}" data-bridge-token="${frameToken}" data-bridge-generation="${frameGeneration.value}" data-bridge-hint-source="${BRIDGE_HINT_SOURCE}" data-bridge-resize-interval="${RESIZE_INTERVAL_MS}"${contrast}><div id="__cookie_email_root__" style="display: flow-root;">${safeHtml.value}</div>
<script nonce="${scriptNonce}" src="${emailBodyBridgeUrl}">${SCRIPT_CLOSE}</body></html>`
})

function applyFrameHeight(height) {
  pendingResizeHeight = null
  lastResizeAt = Date.now()
  if (frameHeight.value !== height) frameHeight.value = height
}

function scheduleFrameResize(height) {
  const nextHeight = Math.min(height + 8, MAX_FRAME_HEIGHT)
  const elapsed = Date.now() - lastResizeAt
  if (elapsed >= RESIZE_INTERVAL_MS) {
    applyFrameHeight(nextHeight)
    return
  }
  pendingResizeHeight = nextHeight
  if (resizeTimer !== null) return
  resizeTimer = setTimeout(() => {
    resizeTimer = null
    if (pendingResizeHeight !== null) applyFrameHeight(pendingResizeHeight)
  }, RESIZE_INTERVAL_MS - elapsed)
}

// The message carries no token: the frame knows its parent, and a token sent
// in could be read by any page the frame was ever navigated to.
// The frame is told what to highlight whenever that changes, and again each
// time its document is (re)loaded: Show images and a theme switch replace it.
function sendHighlights() {
  frameRef.value?.contentWindow?.postMessage(
    { source: BRIDGE_SOURCE, type: 'highlight', quotes: [...props.highlights] },
    '*',
  )
}
watch(() => props.highlights, sendHighlights, { deep: true })

function onFrameLoad() {
  recordBodyPaint()
  if (props.highlights.length) sendHighlights()
}

const bodyRef = ref(null)

// Brings a highlight into view. The frame is as tall as its email, so it is
// the reader around it that scrolls.
function showHighlight(index) {
  const frame = frameRef.value
  if (frame) {
    // The frame brings it into its own view and answers with where it is.
    frame.contentWindow?.postMessage(
      { source: BRIDGE_SOURCE, type: 'show-highlight', index: Number(index) },
      '*',
    )
    return
  }
  bodyRef.value
    ?.querySelector(`[data-cookie-unanswered="${Number(index)}"]`)
    ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

// `top` is how far down the frame's window the highlight now sits; without
// one (the email does not contain the words) the email's start is shown.
function scrollReaderTo(top) {
  const frame = frameRef.value
  if (!frame) return
  if (!Number.isFinite(top)) {
    frame.scrollIntoView({ block: 'start', behavior: 'smooth' })
    return
  }
  let scroller = frame.parentElement
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement
  }
  const target = frame.getBoundingClientRect().top + top
  if (scroller) {
    const box = scroller.getBoundingClientRect()
    scroller.scrollBy({ top: target - box.top - box.height / 3, behavior: 'smooth' })
  } else {
    scrollBy({ top: target - innerHeight / 3, behavior: 'smooth' })
  }
}
defineExpose({ showHighlight })

function onFrameMessage(event) {
  const frame = frameRef.value
  const data = event.data
  if (
    !frame ||
    event.source !== frame.contentWindow ||
    data?.source !== BRIDGE_SOURCE ||
    data?.token !== frameToken
  ) {
    return
  }
  if (data.type === 'highlight-shown') {
    scrollReaderTo(data.top)
    return
  }
  if (data.type === 'resize' && Number.isFinite(data.height) && data.height > 0) {
    scheduleFrameResize(data.height)
    return
  }
  if (
    data.type === 'unsubscribe-links' &&
    data.generation === frameGeneration.value &&
    Number.isInteger(data.revision) &&
    data.revision > latestLinksRevision
  ) {
    latestLinksRevision = data.revision
    linkSites.value = Array.isArray(data.sites) ? data.sites.slice(0, 200) : []
    emit('unsubscribe-link', selectUnsubscribeTarget(data.candidates))
    return
  }
  if (data.type === 'mailto') {
    const href = String(data.href ?? '')
    if (href) emit('mailto', href)
    return
  }
  const key = String(data.key ?? '')
  if (data.type === 'keydown' && key) {
    emit(
      'keydown',
      new KeyboardEvent('keydown', {
        key,
        code: String(data.code ?? ''),
        repeat: Boolean(data.repeat),
        metaKey: Boolean(data.metaKey),
        ctrlKey: Boolean(data.ctrlKey),
        altKey: Boolean(data.altKey),
        shiftKey: Boolean(data.shiftKey),
        bubbles: true,
        cancelable: true,
      }),
    )
  }
}

onMounted(() => {
  window.addEventListener('message', onFrameMessage)
  theme.value = currentTheme()
  if (globalThis.document === undefined) return
  themeObserver = new MutationObserver(() => {
    theme.value = currentTheme()
  })
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
})
onBeforeUnmount(() => {
  paintDisposed = true
  if (paintFrame !== undefined) cancelAnimationFrame(paintFrame)
  window.removeEventListener('message', onFrameMessage)
  themeObserver?.disconnect()
  themeObserver = null
  if (resizeTimer !== null) clearTimeout(resizeTimer)
})
</script>

<template>
  <ImpersonationGuard
    v-if="fromAddress !== null"
    :sender="sender"
    :address="fromAddress"
    :links="linkSites"
  />
  <div
    v-if="trackingImagesBlocked > 0"
    class="ni-email-images-notice ni-email-trackers-notice"
    role="status"
  >
    <span class="material-symbols-outlined" aria-hidden="true">block</span>
    <span>{{ trackingNotice }}</span>
  </div>
  <div v-if="remoteImagesBlocked" class="ni-email-images-notice">
    <span class="material-symbols-outlined" aria-hidden="true">visibility_off</span>
    <span>Images are hidden to protect your privacy.</span>
    <button type="button" class="btn btn-secondary" @click.stop="imagesAllowed = true">
      Show images
    </button>
  </div>
  <iframe
    v-if="hasHtml"
    ref="frameRef"
    class="ni-email-frame"
    title="Email content"
    sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
    referrerpolicy="no-referrer"
    :data-bridge-token="frameToken"
    :data-bridge-generation="frameGeneration"
    :srcdoc="srcdoc"
    @load="onFrameLoad"
    :style="{ height: frameHeight + 'px' }"
  />
  <div v-else-if="waitingForBody" class="ni-email-loading" role="status" aria-label="Loading email">
    <div v-if="showSpinner" class="spinner ni-email-spinner"></div>
  </div>
  <div v-else ref="bodyRef" class="ni-email-body">
    <p v-for="(paragraph, i) in paragraphs" :key="i" style="white-space: pre-wrap">
      <template v-for="(segment, j) in paragraph" :key="j">
        <mark
          v-if="segment.index !== null"
          class="ni-email-unanswered"
          :data-cookie-unanswered="segment.index"
          >{{ segment.text }}</mark><template v-else>{{ segment.text }}</template>
      </template>
    </p>
    <p class="ni-email-signoff">Kind regards,<br />{{ sender }}</p>
  </div>
</template>

<style scoped>
.ni-email-unanswered {
  border-radius: 2px;
  background: #ffe58a;
  color: #1a1a1a;
}

.ni-email-frame {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
}

/* Reuses the app's global .spinner (main.css) for visual consistency, sized
   down and centred for the reading panel. */
.ni-email-loading {
  display: flex;
  justify-content: center;
  padding: 32px 0;
}

.ni-email-spinner {
  width: 28px;
  height: 28px;
  border-width: 3px;
  margin-bottom: 0;
}

.ni-email-images-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  background: var(--bg-input);
  color: var(--text-secondary);
  font-size: 13px;
}

.ni-email-images-notice .material-symbols-outlined {
  font-size: 18px;
}

.ni-email-images-notice span:nth-child(2) {
  flex: 1;
}
</style>
