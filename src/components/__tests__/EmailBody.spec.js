import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'

import { afterEach, describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'

import EmailBody from '../EmailBody.vue'

const HOSTILE = `
  <h1>Title</h1>
  <p>Body <strong>text</strong></p>
  <script>window.evil = 1</script>
  <img src="x" onerror="alert(1)">
  <a href="https://example.com/p">link</a>`

afterEach(() => vi.useRealTimers())

describe('EmailBody', () => {
  // Browsers keep the bridge for a day, so the reader addresses it by the
  // revision the file declares; the two are bumped together.
  it('loads the bridge script by its declared revision', () => {
    const bridge = readFileSync(resolve(process.cwd(), 'public/email-body-bridge.js'), 'utf8')
    const revision = bridge.match(/^\/\/ Bridge revision: (\d+)$/m)?.[1]
    expect(revision).toBeDefined()

    const wrapper = mount(EmailBody, { props: { html: '<p>Hello</p>' } })
    expect(wrapper.find('iframe').attributes('srcdoc')).toContain(
      `src="/email-body-bridge.js?v=${revision}"`,
    )
  })

  it('renders untrusted HTML inside a no-script sandboxed iframe', () => {
    const wrapper = mount(EmailBody, { props: { html: HOSTILE, text: 'fallback', sender: 'Ada' } })

    const frame = wrapper.find('iframe')
    expect(frame.exists()).toBe(true)

    // Layer 2: the fixed bridge may execute, but the frame stays on an opaque
    // origin so even a sanitizer bypass cannot reach parent DOM or storage.
    const sandbox = frame.attributes('sandbox')
    expect(sandbox).toBeDefined()
    expect(sandbox).toContain('allow-scripts')
    expect(sandbox).not.toContain('allow-same-origin')

    // Layer 1: the srcdoc the frame renders is already sanitized. Only the one
    // nonce-restricted, app-owned bridge script survives.
    const srcdoc = frame.attributes('srcdoc')
    expect(srcdoc.match(/<script/g)).toHaveLength(1)
    expect(srcdoc).not.toContain('<script type="module"')
    expect(srcdoc).toContain('data-bridge-source="cookie-email-body"')
    expect(srcdoc).toContain("script-src 'nonce-")
    expect(srcdoc).not.toContain('window.evil')
    expect(srcdoc.toLowerCase()).not.toContain('onerror')
    // Benign content survives, and links are forced to a safe new tab.
    expect(srcdoc).toContain('<strong>text</strong>')
    expect(srcdoc).toContain('target="_blank"')
    expect(srcdoc).toContain('rel="noopener noreferrer"')
  })

  it("renders the email's head style sheet without letting it size the page to the frame", () => {
    const wrapper = mount(EmailBody, {
      props: {
        html:
          '<html><head><style>html,body{height:100%!important}.preheader{display:none}</style>' +
          '</head><body><p class="preheader">Preview</p><p>Hello</p></body></html>',
      },
    })

    const srcdoc = wrapper.find('iframe').attributes('srcdoc')
    expect(srcdoc).toContain('.preheader{display:none}')
    // The reader's rule outranks the email's reset on specificity, wherever
    // the two sheets fall in the document.
    expect(srcdoc).toContain(
      'html:root, html:root > body { height: auto !important; min-height: 0 !important; }',
    )
  })

  it('blocks sender-controlled remote resources while preserving embedded content', () => {
    const wrapper = mount(EmailBody, {
      props: {
        html:
          '<img src="https://tracker.example/open.gif">' +
          '<img src="data:image/png;base64,iVBORw0KGgo=">' +
          '<p style="background-image:url(https://tracker.example/style.gif)">Body</p>',
      },
    })

    const srcdoc = wrapper.find('iframe').attributes('srcdoc')
    const csp = srcdoc.match(/Content-Security-Policy" content="([^"]+)/)?.[1]
    expect(csp).toBeDefined()
    expect(csp).not.toMatch(/(?:default|style|font)-src[^;]*https?:/)
    expect(csp).toContain('img-src data: cid:')
    expect(csp).toContain("style-src 'unsafe-inline'")
  })

  it('shows a "Show images" control only when remote images were actually blocked, and unblocks them on click', async () => {
    const withRemote = mount(EmailBody, {
      props: { html: '<img src="https://tracker.example/logo.png">' },
    })
    const notice = withRemote.find('.ni-email-images-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('Show images')

    let csp = withRemote
      .find('iframe')
      .attributes('srcdoc')
      .match(/Content-Security-Policy" content="([^"]+)/)?.[1]
    expect(csp).toContain('img-src data: cid:')
    expect(csp).not.toContain('https:')

    // Regression guard: the reader closes on any document click that lands
    // outside .ni-reader (TraditionalInboxView's onDocumentClick), so this
    // button must never let its click bubble past the component.
    const onDocumentClick = vi.fn()
    document.addEventListener('click', onDocumentClick)
    await notice.find('button').trigger('click')
    document.removeEventListener('click', onDocumentClick)
    expect(onDocumentClick).not.toHaveBeenCalled()

    expect(withRemote.find('.ni-email-images-notice').exists()).toBe(false)
    csp = withRemote
      .find('iframe')
      .attributes('srcdoc')
      .match(/Content-Security-Policy" content="([^"]+)/)?.[1]
    expect(csp).toContain('img-src data: cid: https: http:')

    const withoutRemote = mount(EmailBody, {
      props: { html: '<p>No images here, just <a href="https://example.com">a link</a>.</p>' },
    })
    expect(withoutRemote.find('.ni-email-images-notice').exists()).toBe(false)

    const embeddedOnly = mount(EmailBody, {
      props: { html: '<img src="data:image/png;base64,iVBORw0KGgo=">' },
    })
    expect(embeddedOnly.find('.ni-email-images-notice').exists()).toBe(false)
  })

  it('takes tracking images out of the frame and says so, even when images are shown', () => {
    const wrapper = mount(EmailBody, {
      props: {
        html:
          '<p>Hello</p><img src="https://news.example/logo.png" width="600" height="120">' +
          '<img src="https://news.example/track/open.php?u=1" width="1" height="1" alt="">',
        showImages: true,
      },
    })

    const notice = wrapper.find('.ni-email-trackers-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('This email contained a tracking image, which was blocked.')
    // Trusted mail still loads its real images.
    expect(wrapper.find('.ni-email-images-notice:not(.ni-email-trackers-notice)').exists()).toBe(
      false,
    )
    const srcdoc = wrapper.find('iframe').attributes('srcdoc')
    expect(srcdoc).toContain('logo.png')
    expect(srcdoc).not.toContain('track/open.php')
    expect(srcdoc).toMatch(/img-src data: cid: https: http:/)

    const several = mount(EmailBody, {
      props: {
        html:
          '<img src="https://t.example/a" width="1" height="1">' +
          '<img src="https://t.example/b" style="width:0px;height:0px">' +
          '<p>Body</p>',
      },
    })
    expect(several.find('.ni-email-trackers-notice').text()).toContain(
      'This email contained 2 tracking images, which were blocked.',
    )
  })

  it('offers no "Show images" when the only remote image was a tracker', () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<p>Hello</p><img src="https://t.example/o.gif" width="1" height="1">' },
    })
    expect(wrapper.find('.ni-email-trackers-notice').exists()).toBe(true)
    expect(wrapper.find('.ni-email-images-notice:not(.ni-email-trackers-notice)').exists()).toBe(
      false,
    )
    expect(wrapper.find('iframe').attributes('srcdoc')).not.toContain('o.gif')
  })

  it('shows no tracking notice for ordinary images', () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<img src="https://news.example/logo.png" width="600" height="120">' },
    })
    expect(wrapper.find('.ni-email-trackers-notice').exists()).toBe(false)
    expect(wrapper.find('.ni-email-images-notice').exists()).toBe(true)
  })

  it('loads remote images from the start when showImages is set', () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<img src="https://tracker.example/logo.png">', showImages: true },
    })
    expect(wrapper.find('.ni-email-images-notice').exists()).toBe(false)
    const csp = wrapper
      .find('iframe')
      .attributes('srcdoc')
      .match(/Content-Security-Policy" content="([^"]+)/)?.[1]
    expect(csp).toContain('img-src data: cid: https: http:')
  })

  it('loads remote images once showImages turns on after mount, and never re-blocks them', async () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<img src="https://tracker.example/logo.png">', showImages: false },
    })
    const csp = () =>
      wrapper
        .find('iframe')
        .attributes('srcdoc')
        .match(/Content-Security-Policy" content="([^"]+)/)?.[1]
    expect(csp()).not.toContain('https:')
    await wrapper.setProps({ showImages: true })
    expect(wrapper.find('.ni-email-images-notice').exists()).toBe(false)
    expect(csp()).toContain('img-src data: cid: https: http:')
    await wrapper.setProps({ showImages: false })
    expect(csp()).toContain('img-src data: cid: https: http:')
  })

  it('forwards key presses from the iframe document to the reader', async () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<p><a href="https://example.com">link</a></p>', text: 'fallback' },
    })
    const frame = wrapper.find('iframe')
    Object.defineProperty(frame.element, 'contentWindow', { value: window })
    const token = frame.attributes('data-bridge-token')

    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: { source: 'cookie-email-body', token, type: 'keydown', key: 'd' },
      }),
    )

    const forwarded = wrapper.emitted('keydown')
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0][0].key).toBe('d')

    wrapper.unmount()
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: { source: 'cookie-email-body', token, type: 'keydown', key: 'd' },
      }),
    )
    expect(forwarded).toHaveLength(1)
  })

  it('emits mailto links handed over by the bridge from the current frame', () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<a href="mailto:ada@example.org?subject=Hi">Ada</a>', text: 'fallback' },
    })
    const frame = wrapper.find('iframe')
    Object.defineProperty(frame.element, 'contentWindow', { value: window })
    const token = frame.attributes('data-bridge-token')

    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: {
          source: 'cookie-email-body',
          token,
          type: 'mailto',
          href: 'mailto:ada@example.org?subject=Hi',
        },
      }),
    )
    expect(wrapper.emitted('mailto')).toEqual([['mailto:ada@example.org?subject=Hi']])

    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: {
          source: 'cookie-email-body',
          token: 'other-token',
          type: 'mailto',
          href: 'mailto:stale@example.org',
        },
      }),
    )
    expect(wrapper.emitted('mailto')).toHaveLength(1)

    wrapper.unmount()
  })

  it('emits authoritative unsubscribe-link snapshots from the current iframe generation', () => {
    const wrapper = mount(EmailBody, {
      props: {
        html: '<a href="https://news.example/unsubscribe">Unsubscribe</a>',
        bodyResolved: true,
      },
    })
    const frame = wrapper.find('iframe')
    Object.defineProperty(frame.element, 'contentWindow', { value: window })
    const token = frame.attributes('data-bridge-token')
    const generation = frame.attributes('data-bridge-generation')
    const send = (revision, candidates) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: {
            source: 'cookie-email-body',
            token,
            type: 'unsubscribe-links',
            generation,
            revision,
            candidates,
          },
        }),
      )

    send(1, [{ href: 'https://news.example/unsubscribe', text: 'Unsubscribe' }])
    expect(wrapper.emitted('unsubscribe-link').at(-1)[0]?.url).toBe(
      'https://news.example/unsubscribe',
    )

    send(2, [])
    expect(wrapper.emitted('unsubscribe-link').at(-1)).toEqual([null])

    send(1, [{ href: 'https://stale.example/unsubscribe', text: 'Unsubscribe' }])
    expect(wrapper.emitted('unsubscribe-link').at(-1)).toEqual([null])
  })

  it('only displays link warnings for the current received body and snapshot', async () => {
    const wrapper = mount(EmailBody, {
      global: { plugins: [createPinia()] },
      props: { html: '<a href="https://other.example">site.example</a>', fromAddress: '' },
    })
    await vi.dynamicImportSettled()
    const frame = wrapper.get('iframe')
    Object.defineProperty(frame.element, 'contentWindow', { value: window })
    const token = frame.attributes('data-bridge-token')
    const generation = frame.attributes('data-bridge-generation')
    const send = async (revision, sites, nonce = token) => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: {
            source: 'cookie-email-body',
            token: nonce,
            type: 'unsubscribe-links',
            generation,
            revision,
            sites,
            candidates: [],
          },
        }),
      )
      await wrapper.vm.$nextTick()
    }
    const sites = [{ text: 'site.example', host: 'other.example' }]
    const notice = () => wrapper.find('.impersonation-guard')
    await send(2, sites, 'unrelated')
    expect(notice().exists()).toBe(false)
    await send(2, sites)
    await vi.dynamicImportSettled()
    expect(notice().text()).toContain('other.example')
    await send(1, [])
    expect(notice().exists()).toBe(true)
    await wrapper.setProps({ html: '<p>Next message</p>' })
    await send(3, sites)
    expect(notice().exists()).toBe(false)
    wrapper.unmount()
  })

  it('rate-limits and deduplicates resize bursts from hostile animated content', async () => {
    vi.useFakeTimers()
    const wrapper = mount(EmailBody, { props: { html: '<p>animated</p>' } })
    const frame = wrapper.find('iframe')
    Object.defineProperty(frame.element, 'contentWindow', { value: window })
    const token = frame.attributes('data-bridge-token')
    const sendResize = (height) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: { source: 'cookie-email-body', token, type: 'resize', height },
        }),
      )

    sendResize(100)
    sendResize(200)
    sendResize(300)
    await wrapper.vm.$nextTick()
    expect(frame.attributes('style')).toContain('height: 108px')

    await vi.advanceTimersByTimeAsync(250)
    await wrapper.vm.$nextTick()
    expect(frame.attributes('style')).toContain('height: 308px')

    sendResize(300)
    await vi.advanceTimersByTimeAsync(250)
    await wrapper.vm.$nextTick()
    expect(frame.attributes('style')).toContain('height: 308px')

    wrapper.unmount()
  })

  it('updates srcdoc color-scheme when data-theme changes to dark', async () => {
    document.documentElement.setAttribute('data-theme', 'light')
    const wrapper = mount(EmailBody, { props: { html: '<p>Hi</p>' } })

    expect(wrapper.find('iframe').attributes('srcdoc')).toContain('color-scheme: light')
    // The bridge only recolours unreadable text when given the dark panel colour.
    expect(wrapper.find('iframe').attributes('srcdoc')).not.toContain('data-bridge-surface')

    document.documentElement.setAttribute('data-theme', 'dark')
    await vi.waitFor(() => {
      expect(wrapper.find('iframe').attributes('srcdoc')).toContain('color-scheme: dark')
    })
    const darkSrcdoc = wrapper.find('iframe').attributes('srcdoc')
    expect(darkSrcdoc).toContain('data-bridge-surface="rgb(16, 17, 19)"')
    expect(darkSrcdoc).toContain('data-bridge-text="#f7f8f8"')
    expect(darkSrcdoc).toContain('data-bridge-link="#858df8"')
    // The light theme's colours, for uncoloured text on a pale background the
    // email painted itself.
    expect(darkSrcdoc).toContain('data-bridge-ink="#282a30"')
    expect(darkSrcdoc).toContain('data-bridge-ink-link="#5e6ad2"')

    wrapper.unmount()
    document.documentElement.removeAttribute('data-theme')
  })

  it('falls back to plain-text paragraphs when there is no HTML body', () => {
    const wrapper = mount(EmailBody, {
      props: { html: null, text: 'First para.\n\nSecond para.', sender: 'Ada' },
    })

    expect(wrapper.find('iframe').exists()).toBe(false)
    const paras = wrapper.findAll('.ni-email-body p')
    expect(paras[0].text()).toBe('First para.')
    expect(paras[1].text()).toBe('Second para.')
    expect(wrapper.find('.ni-email-signoff').text()).toContain('Ada')
  })

  it('preserves single line breaks in a plain-text email', () => {
    const wrapper = mount(EmailBody, {
      props: {
        html: null,
        text: 'Dear Customer,\nYour services expire soon.\nRenew them in the control panel.',
      },
    })

    expect(wrapper.find('.ni-email-body p').element.style.whiteSpace).toBe('pre-wrap')
  })

  it('falls back to text when the HTML sanitizes down to nothing', () => {
    const wrapper = mount(EmailBody, {
      props: { html: '<script>bad()</script>', text: 'plain', sender: 'Ada' },
    })
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.find('.ni-email-body').exists()).toBe(true)
  })

  it('delays the spinner while reserving the reader for an HTML body', async () => {
    vi.useFakeTimers()
    const wrapper = mount(EmailBody, {
      props: {
        html: null,
        text: 'plain fallback',
        sender: 'Ada',
        hasHtmlBody: true,
        loading: true,
      },
    })

    const spinner = wrapper.find('[role="status"]')
    expect(spinner.exists()).toBe(true)
    expect(spinner.find('.spinner').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(150)
    expect(spinner.find('.spinner').exists()).toBe(true)
    // Neither the text fallback nor the iframe render during the fetch window.
    expect(wrapper.find('.ni-email-body').exists()).toBe(false)
    expect(wrapper.find('iframe').exists()).toBe(false)
  })

  it('renders text instantly with no spinner for a text-only email, regardless of loading', () => {
    const wrapper = mount(EmailBody, {
      props: { html: null, text: 'plain body', sender: 'Ada', hasHtmlBody: false, loading: true },
    })

    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.find('.ni-email-body p').text()).toBe('plain body')
  })

  it('renders the iframe once HTML is present, regardless of the loading prop', () => {
    const wrapper = mount(EmailBody, {
      props: { html: HOSTILE, text: 'fallback', sender: 'Ada', hasHtmlBody: true, loading: true },
    })

    expect(wrapper.find('iframe').exists()).toBe(true)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.find('.ni-email-body').exists()).toBe(false)
  })

  describe('highlighted passages', () => {
    const QUOTE = 'Can you do Thursday at 3pm?'

    it('marks them in a plain-text email and takes the marks away again', async () => {
      const wrapper = mount(EmailBody, {
        props: {
          text: 'Hi Sam,\n\nCan you do Thursday\nat 3pm? Thanks.',
          bodyResolved: true,
          highlights: [QUOTE],
        },
      })
      const mark = wrapper.get('mark')
      expect(mark.text()).toBe('Can you do Thursday\nat 3pm?')
      expect(mark.attributes('data-cookie-unanswered')).toBe('0')
      expect(wrapper.text()).toContain('Hi Sam,')
      expect(wrapper.text()).toContain('Thanks.')

      await wrapper.setProps({ highlights: [] })
      expect(wrapper.find('mark').exists()).toBe(false)
      expect(wrapper.text()).toContain('Can you do Thursday')
    })

    it('brings a plain-text mark into view', () => {
      const wrapper = mount(EmailBody, {
        props: { text: 'Can you do Thursday at 3pm?', bodyResolved: true, highlights: [QUOTE] },
      })
      const scrollIntoView = vi.fn()
      wrapper.get('mark').element.scrollIntoView = scrollIntoView
      wrapper.vm.showHighlight(0)
      expect(scrollIntoView).toHaveBeenCalledOnce()
      // Nothing to show is not an error.
      wrapper.vm.showHighlight(3)
    })

    it('tells the frame what to mark, on each load and each change, as text only', async () => {
      const wrapper = mount(EmailBody, {
        props: { html: '<p>Can you do <b>Thursday</b> at 3pm?</p>', highlights: [QUOTE] },
      })
      const frame = wrapper.get('iframe')
      const postMessage = vi.fn()
      Object.defineProperty(frame.element, 'contentWindow', { value: { postMessage } })
      // The quote never goes into the frame's markup.
      expect(frame.attributes('srcdoc')).not.toContain('<mark')

      await frame.trigger('load')
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'highlight',
          quotes: [QUOTE],
        }),
        '*',
      )
      expect(postMessage.mock.calls[0][0]).not.toHaveProperty('token')
      await wrapper.setProps({ highlights: [] })
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'highlight', quotes: [] }),
        '*',
      )
      expect(postMessage).toHaveBeenCalledTimes(2)
    })

    it('asks the frame to show a mark', () => {
      const wrapper = mount(EmailBody, { props: { html: '<p>Hello</p>', highlights: [QUOTE] } })
      const postMessage = vi.fn()
      Object.defineProperty(wrapper.get('iframe').element, 'contentWindow', {
        value: { postMessage },
      })
      wrapper.vm.showHighlight(1)
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'show-highlight', index: 1 }),
        '*',
      )
    })

    it('says nothing to a frame with nothing to mark', async () => {
      const wrapper = mount(EmailBody, { props: { html: '<p>Hello</p>' } })
      const postMessage = vi.fn()
      Object.defineProperty(wrapper.get('iframe').element, 'contentWindow', {
        value: { postMessage },
      })
      await wrapper.get('iframe').trigger('load')
      expect(postMessage).not.toHaveBeenCalled()
    })
  })
})
