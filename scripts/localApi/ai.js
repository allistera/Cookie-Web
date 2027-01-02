import { URL } from 'node:url'
import { FIXTURE_EARLIER_MESSAGE_ID, fixtureMessageId, fixtureThreadId } from './fixtures/ids.js'

export function createAiHandlers(fixtureMailboxState) {
  // cookie-web-ai: /compose, /compose-suggest, /reply-coverage, /meeting-follow-through and /summarize. Fixture-only, like the other
  // migrated Workers — the real handlers live in Cookie-Worker now.
  const handleWorkerAiApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    res.setHeader('Content-Type', 'application/json')
    if (url.pathname === '/compose') {
      if (body.mode === 'snippet') {
        res.end(JSON.stringify({ snippet: { name: 'hello-world', text: 'Hello world!' } }))
        return
      }
      res.end(
        JSON.stringify({
          draft: { subject: 'AI draft', text: 'A reviewable AI-generated draft.' },
        }),
      )
      return
    }
    if (url.pathname === '/compose-suggest') {
      // One fixed continuation of one fixed phrase, so only a test that types
      // those words is ever offered a suggestion.
      const suggestion = String(body.text ?? '').endsWith('Thanks for') ? ' your email.' : ''
      res.end(JSON.stringify({ suggestion }))
      return
    }
    if (url.pathname === '/reply-coverage') {
      // The floor plan email asks one thing. Only a reply opening with the
      // e2e's own words is found to leave it open, and naming the placement
      // answers it, so every other test's reply goes straight out. The quote
      // runs across an <em> in the email's HTML.
      const reply = String(body.text ?? '')
      const open =
        body.replyToMessageId === fixtureMessageId(1) &&
        reply.startsWith('Thanks, this looks great.') &&
        !/placement/i.test(reply)
      res.end(
        JSON.stringify({
          unanswered: open ? ['Can you confirm the window placement by Friday?'] : [],
        }),
      )
      return
    }
    if (url.pathname === '/meeting-follow-through') {
      // Only notes that mention the e2e's own meeting get suggestions, so no
      // other test's document does. As the Worker does, it leaves out tasks
      // already made from the document and decisions the notes already hold.
      const text = JSON.stringify(body.document?.blocks ?? [])
      if (!text.includes('Thursday practice review')) {
        res.end(JSON.stringify({ tasks: [], decisions: [], emails: [] }))
        return
      }
      const added = new Set(
        (fixtureMailboxState(req, res).taskItems ?? [])
          .filter((item) => item.sourceDocument?.id === body.document.id)
          .map((item) => item.content),
      )
      res.end(
        JSON.stringify({
          tasks: [
            { title: 'Send the practice schedule', owner: null, mine: true, dueDate: null },
            { title: 'Confirm the pitch booking', owner: 'Coach Mike', mine: false, dueDate: null },
          ].filter((task) => !added.has(task.title)),
          decisions: ['Practice moves to Thursdays.'].filter(
            (decision) => !text.includes(decision),
          ),
          emails: [
            {
              to: ['Coach Mike', 'Dana'],
              subject: 'Practice moves to Thursdays',
              body: 'Hi Mike,\n\nWe agreed practice moves to Thursdays. Could you confirm the pitch booking?',
            },
          ],
        }),
      )
      return
    }
    if (url.pathname === '/summarize') {
      const summary =
        'City Construction shared a revised kitchen plan and needs approval for the updated room dimensions.'
      const { summaries } = fixtureMailboxState(req, res)
      const threadId = fixtureThreadId(body.id)
      const inFirstThread = [fixtureMessageId(1), FIXTURE_EARLIER_MESSAGE_ID].includes(body.id)
      const latestMessageId = inFirstThread ? fixtureMessageId(1) : body.id
      summaries.set(threadId, summary)
      res.end(
        JSON.stringify({
          summary,
          threadId,
          latestMessageId,
          messageCount: inFirstThread ? 2 : 1,
          model: 'fixture',
        }),
      )
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'Not Found' }))
  }
  // Same-origin adapters for the legacy /api/compose and /api/summarize
  // shapes (not-yet-refreshed SPA bundles) — production traffic goes straight
  // to the AI Worker.
  const handleCompose = (req, res) => {
    req.url = `/compose${new URL(req.url, 'http://localhost').search}`
    return handleWorkerAiApi(req, res)
  }
  const handleSummarize = (req, res) => {
    req.url = `/summarize${new URL(req.url, 'http://localhost').search}`
    return handleWorkerAiApi(req, res)
  }

  return { handleCompose, handleSummarize, handleWorkerAiApi }
}
