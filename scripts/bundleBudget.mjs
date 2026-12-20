import { Buffer } from 'node:buffer'

// Count each statically imported chunk once, including shared chunks and
// cycles. Dynamic imports have their own feature budgets.
export function staticGraphBytes(bundle, fileName, visited = new Set()) {
  if (visited.has(fileName)) return 0
  const chunk = bundle[fileName]
  if (!chunk || chunk.type !== 'chunk') return 0
  visited.add(fileName)
  return (
    Buffer.byteLength(chunk.code) +
    chunk.imports.reduce(
      (bytes, dependency) => bytes + staticGraphBytes(bundle, dependency, visited),
      0,
    )
  )
}

export function bundleBudgetPlugin() {
  return {
    name: 'bundle-budgets',
    generateBundle(_, bundle) {
      const measurements = []
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        const id = (chunk.facadeModuleId ?? '').split('?')[0]
        // The entry carries the inbox store and, with it, the offline cache,
        // outbox and connectivity modules (about 8 KB) added in October 2026
        // when main sat 2 KB under the previous 500 KB. The Auth0 SPA SDK
        // (statically imported by @auth0/auth0-vue) grew by 8.6 KB between
        // auth0-vue 2.11 and 2.13, taking the entry from 516 KB past 520 KB
        // with no change on the app side. By November 2026 Vercel's build of
        // main sat about 190 bytes under 530 KB, and the Paper Trail sidebar
        // item (about 340 bytes of always-visible chrome) took it 146 over,
        // so both budgets that carry the entry moved up by 1 KB. The window
        // dock (tabs for several open messages and emails) added 1.7 KB to
        // the inbox store: parking a message has to be there, because an
        // undone send or an opened draft can displace the composer from
        // anywhere. That put Vercel's build about 0.9 KB over, so the entry
        // moved up by 2 KB. The Subscriptions sidebar item and its route
        // (about 410 bytes) found Vercel's build about 300 bytes under and
        // took it 110 over, so both budgets that carry the entry moved up by
        // 1 KB again. The fixes from the 26 November 2026 code review (the
        // logout check for unsent changes, the rejected-send message and the
        // composer's conflict and recovery handling, about 1.4 KB) put
        // Vercel's build about 0.3 KB over, so the entry moved up by 2 KB.
        // The Automations app (its switcher item, sidebar branch and route,
        // about 350 bytes) found Vercel's build about 280 bytes under and
        // took it about 70 over, so both budgets that carry the entry moved
        // up by 1 KB. DOMPurify 3.5 (the fix for GHSA-hrxw-jjj6-2g2j, which
        // the email sanitiser carries in the entry) is 2 KB larger than 3.4
        // with no change on the app side. It found Vercel's build about
        // 180 bytes under and took it 1.8 KB over, so both budgets that carry
        // the entry moved up by 3 KB. Telling Cookie Desktop the newest unread
        // mail for its notification (about 360 bytes beside the app badge)
        // found Vercel's build about 40 bytes under and took it 322 over, so
        // both budgets that carry the entry moved up by 1 KB. Inbox Pause (which
        // mail is held, shared by the list, the badges and the alerts) put
        // Vercel's build about 1 KB over, so the entry moved up by 2 KB. Daily
        // Capacity adds no code to the entry, but the Tasks view now shares the
        // calendar's event modules, and the entry's list of chunks grew by
        // about 250 bytes for it, which took Vercel's build over, so the entry
        // moved up by 1 KB.
        const budget = chunk.isEntry
          ? 544_000
          : // The inbox view statically imports the entry, so it carries the
            // same Auth0 growth: 646 KB plain, about 654 KB with Vercel's
            // Sentry debug IDs. With the window dock's share of the entry and
            // the reader's own minimise control it reached 662.5 KB, 1.5 KB
            // over, and moved up by 3 KB. The Feed's blog of open posts is
            // a lazy chunk of its own, but the view's share of it (the
            // branch that swaps the list for it, the shared image rule and
            // the keys it leaves to scrolling) is 0.9 KB, which put Vercel's
            // build about 0.3 KB over, so the view moved up by 2 KB. The
            // round of bug fixes across the app on 21 November 2026 added
            // about 6.7 KB, most of it to the entry. To keep the entry
            // inside its own budget, the bucket items, calendars and
            // attachment helpers then left it for four chunks the view
            // still imports, each with a 346-byte Sentry debug ID on
            // Vercel. That put Vercel's build 7.9 KB over, so the view
            // moved up by 10 KB. Blocking tracking images in the reader (the
            // detector and its notice, 1.7 KB) found Vercel's build 1.4 KB
            // under and took it 0.3 KB over, so the view moved up by 2 KB.
            // The fixes from the 26 November 2026 code review (its share of
            // the entry's growth, the wider tracking-image rule and the
            // reader's own fixes) put Vercel's build 1.3 KB over, so the view
            // moved up by 3 KB. The follow-up to that review (the send timeout
            // and pending rule that moved here from the retired Vercel
            // function, the paused recovery copy of the reply box and the
            // per-day event pieces of the today list) put Vercel's build
            // 2.7 KB over, so the view moved up by 4 KB. The Automations
            // app's share of the entry (about 350 bytes) found Vercel's
            // build about 30 bytes under and took it about 0.3 KB over, so
            // the view moved up by 1 KB. Creating and running automations is
            // all in lazy chunks, but the entry names each new chunk in its
            // preload map and carries the automations Worker's address
            // (about 270 bytes), which found Vercel's build about 230 bytes
            // under and took it about 50 over, so the view moved up by 1 KB.
            // DOMPurify 3.5's extra 2 KB in the entry found Vercel's build
            // about 0.5 KB under and took it 1.5 KB over, so the view moved up
            // by 3 KB. The reply box's Include signature checkbox (the
            // remembered choice and adding the signature on send) put
            // Vercel's build 1.1 KB over, so the view moved up by 2 KB. The
            // newest-unread report to Cookie Desktop (about 360 bytes in the
            // entry) moved the view up by 1 KB with the entry. Smart Send
            // Checks keep their rules and panel in lazy chunks; holding the
            // reply while a warning is answered is the view's share, which put
            // Vercel's build 1.4 KB over, so the view moved up by 3 KB. Inbox Pause (its
            // share of the entry and the pause button) moved it up by 3 KB.
            // Thread Changes (what is new in a conversation and the toggle for
            // it, 1.9 KB) found Vercel's build about 1.7 KB under and took it
            // 0.2 KB over, so the view moved up by 2 KB. Reply Coverage keeps
            // its client in the send checks' lazy chunk; marking the open
            // questions in the email body and holding the reply while Cookie
            // AI is asked are the view's share, which put Vercel's build
            // about 2.5 KB over, so the view moved up by 4 KB. Attach from
            // Cookie keeps its picker and its rules in lazy chunks and adds
            // 0.1 KB to the entry. The view's share is the Attach menu that
            // replaced the reply box's Attach button, and adding an email
            // attachment to a reply without copying it (2.8 KB together).
            // That found Vercel's build about 0.7 KB under and took it
            // 2.2 KB over, so the view moved up by 3 KB. Save to Documents
            // keeps its folder picker and the copying in a lazy chunk. The
            // view's share is the button beside each attachment of an open
            // email, with the list of chunks its picker loads (1 KB, after
            // the reader's two copies of the attachment row became one
            // component). That found Vercel's build about 0.8 KB under and
            // took it 0.1 KB over, so the view moved up by 1 KB. The two
            // Mentioned-in panels then added 804 bytes, taking Vercel's build
            // to 709,942, so it moved up by another 1 KB.
            id.endsWith('/views/TraditionalInboxView.vue')
            ? 711_000
            : // The editor carries the documents store. Document Properties
              // keeps its panel in a lazy chunk; its share of the store is
              // saving a tag's icon and colour without one save undoing
              // another, and keeping a saved style in the offline workspace.
              // That put Vercel's build 485 bytes over the 1,000,000 the
              // editor had held since it was set, so it moved up by 1 KB.
              // Loading the tag-style save lazily instead cost more than it
              // saved (631 bytes over). Document links then took Vercel's build
              // to 1,003,040: the Cookie link parser the sanitiser keeps links
              // with (765 bytes) and the `[[` autocomplete's hand-off to its
              // lazy chunk (1.3 KB; popup, suggester and insertion load on the
              // first `[[`), so it moved up to that plus about 0.5 KB. The
              // link chips then took it to 1,003,242 against 1,003,500.
              id.endsWith('/components/DocumentEditor.vue') || chunk.name === 'DocumentEditor'
              ? 1_003_500
              : chunk.name === 'facade' &&
                  chunk.moduleIds?.some((module) => module.includes('/@univerjs/'))
                ? 6_000_000
                : null
        if (budget === null) continue
        const bytes = staticGraphBytes(bundle, chunk.fileName)
        measurements.push({ file: chunk.fileName, bytes, budget })
        if (bytes > budget) {
          this.error(
            `${chunk.fileName} and its static imports total ${bytes} bytes, over the ${budget}-byte budget.`,
          )
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: 'bundle-budgets.json',
        source: JSON.stringify(measurements, null, 2),
      })
    },
  }
}
