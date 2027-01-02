import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { fixtureMessageId } from './fixtures/ids.js'
import { readBody, json } from './http.js'
import { isTaskCalendarDate } from './taskValidation.js'
import { refreshTaskBlockers } from './taskItems.js'

// Held three hours back so AI Today's staleness line is deterministic. Built-in
// task rows carry no gathered_at (the Worker sends null for them), so the
// staleness comes from the email task, digest and news.
const fixtureTasksPayload = () => {
  const gatheredAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  return {
    tasks: [
      {
        id: 'stub-task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: 'Policy lapses on Friday — compare two quotes first.',
        due_date: null,
        due_time: null,
        duration_minutes: 30,
        time_zone: null,
        priority: null,
        url: null,
        message_id: null,
        gathered_at: null,
      },
      {
        id: 'stub-task-2',
        source: 'task',
        content: 'Book dentist appointment',
        description: 'Six-month check-up for the whole family.',
        due_date: null,
        due_time: null,
        duration_minutes: 30,
        time_zone: null,
        priority: null,
        url: null,
        message_id: null,
        gathered_at: null,
      },
      {
        id: 'stub-email-task-1',
        source: 'email',
        content: 'Confirm the revised floor plan',
        description: 'Follow up with City Construction before the framing crew is booked.',
        due_date: null,
        priority: 3,
        url: null,
        message_id: fixtureMessageId(1),
        reply_to: 'updates@cityconstruction.com',
        message_subject: 'Revised Floor Plan - Natural Light adjustments',
        gathered_at: gatheredAt,
      },
    ],
    digest: {
      overview: 'Two messages need action and one is worth reviewing.',
      created_at: gatheredAt,
      topics: [
        {
          emoji: '↩️',
          title: 'Reply Needed',
          items: [
            {
              message_id: fixtureMessageId(1),
              headline: 'Contractor needs the floor-plan choice',
              note: 'The bay-window option needs a decision. Suggested: confirm the revised plan.',
              unread: true,
              done: false,
            },
            {
              message_id: fixtureMessageId(3),
              headline: 'Marketplace buyer is waiting',
              note: 'The coat bundle sold. Suggested: contact the buyer within three days.',
              unread: true,
              done: false,
            },
          ],
        },
        {
          emoji: '👀',
          title: 'Review',
          items: [
            {
              message_id: fixtureMessageId(2),
              headline: 'Insurance claim was processed',
              note: 'The carrier expects to send the outcome within a week.',
              unread: false,
              done: false,
            },
            // Marked done within the last 24 hours: the Worker keeps it,
            // flagged, rather than dropping it.
            {
              message_id: fixtureMessageId(4),
              headline: 'Parcel delivered',
              note: 'The courier left it in the porch.',
              unread: false,
              done: true,
            },
          ],
        },
      ],
      noise: {
        count: 4,
        categories: [
          { category: 'marketing', count: 3 },
          { category: 'automated', count: 1 },
        ],
      },
    },
    news: {
      created_at: gatheredAt,
      sections: [
        {
          emoji: '📰',
          title: 'UK headlines',
          items: [
            {
              title: 'Rail strike talks resume',
              url: 'https://www.bbc.co.uk/news/uk-00000001',
              description: 'Unions and operators return to the table.',
              note: '',
              meta: '08:12',
            },
          ],
        },
        {
          emoji: '💻',
          title: 'GitHub',
          items: [
            {
              title: 'acme/rocket',
              url: 'https://github.com/acme/rocket',
              description: 'A tiny edge runtime.',
              note: 'Matches your interest in Cloudflare Workers.',
              meta: 'Rust · ★ 1200',
            },
          ],
        },
        {
          emoji: '🚀',
          title: 'Product Hunt',
          items: [
            {
              title: 'Hearth',
              url: 'https://www.producthunt.com/posts/hearth',
              description: 'Self-hosted dashboards without the yak-shaving.',
              note: 'You follow self-hosting.',
              meta: '▲ 340',
            },
          ],
        },
        {
          emoji: '✨',
          title: 'Picked for you',
          items: [
            {
              title: 'A faster way to build containers',
              url: 'https://news.example/containers',
              description:
                'The new builder reuses layers between projects, cutting builds by half.',
              note: '',
              meta: 'Hacker News · ▲ 412',
            },
          ],
        },
      ],
    },
    live: { codes: [], mail: [] },
  }
}

export async function handleToday(req, res, state, url, segments) {
  const sub = segments[1]
  if (sub === 'evening') {
    const day = url.searchParams.get('date')
    if (!isTaskCalendarDate(day)) return json(res, { error: 'Invalid day' }, 400)
    const dateAfter = (offset) =>
      new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10)
    const tomorrow = dateAfter(1)
    refreshTaskBlockers(state)
    const { fixtureCommitments } = await import('./fixtures/commitments.js')
    state.commitments ??= fixtureCommitments()
    const promises = state.commitments.filter((item) => item.status === 'open')
    const open = state.taskItems.filter(
      (item) => item.kind === 'task' && !item.completedAt && item.dueDate,
    )
    const reminders = [
      ...open.map((task) => ({ title: task.content, date: task.dueDate })),
      ...promises.map((item) => ({ title: item.quote, date: item.dueOn })),
    ]
      .filter((item) => item.date >= tomorrow && item.date <= dateAfter(7))
      .sort((a, b) => a.date.localeCompare(b.date))
    return json(res, {
      completed: state.taskItems.filter((item) => item.completedAt?.slice(0, 10) === day).length,
      cleared: state.archived.size,
      outstanding: promises.length,
      reminder:
        reminders.find((item) => /bill|invoice|payment/i.test(item.title)) ?? reminders[0] ?? null,
      reserved: open
        .filter((task) => task.dueTime && [day, tomorrow].includes(task.dueDate))
        .map(({ dueDate, dueTime, durationMinutes }) => ({ dueDate, dueTime, durationMinutes })),
      candidates: open
        .filter(
          (task) =>
            task.dueDate <= tomorrow && !task.dueTime && !task.recurrence && !task.blockedBy.length,
        )
        .sort((a, b) => a.priority - b.priority || a.dueDate.localeCompare(b.dueDate))
        .slice(0, 50)
        .map(({ id, content, dueDate, durationMinutes }) => ({
          id,
          content,
          dueDate,
          durationMinutes,
        })),
    })
  }
  if (sub === 'todoist') {
    // Todoist sync (cookie-web-tasks/src/todoistSettings.js + todoistSync.js)
    // with the fixture standing in for Todoist: any token but "bad-token"
    // connects a fixture account, and each sync mirrors the same small
    // workspace — one project with a section, two tasks under it and one
    // Inbox task — upserting by todoistId the way the Worker does. A task
    // completed here stays completed across a sync: the Worker tells
    // Todoist about it (todoistPush.js), which then stops listing it as
    // open.
    const emptyTodoist = () => ({
      configured: true,
      connected: false,
      enabled: false,
      email: null,
      tokenHint: '',
      timeZone: null,
      lastSyncedAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      lastSyncSummary: null,
    })
    const connected = state.todoist?.connected ? state.todoist : null
    if (segments.length === 3 && segments[2] === 'sync') {
      if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
      if (!connected) return json(res, { error: 'Connect Todoist first' }, 404)
      const upsertProject = (todoistId, name) => {
        let project = state.projects.find((row) => row.todoistId === todoistId)
        if (!project) {
          project = {
            id: randomUUID(),
            parentId: null,
            name,
            description: null,
            createdAt: new Date().toISOString(),
            todoistId,
          }
          state.projects.push(project)
        }
        project.name = name
        return project
      }
      const upsertItem = (todoistId, fields) => {
        let item = state.taskItems.find((row) => row.todoistId === todoistId)
        if (!item) {
          item = {
            id: randomUUID(),
            kind: 'task',
            parentId: null,
            description: null,
            dueDate: null,
            dueTime: null,
            timeZone: null,
            labels: [],
            priority: 4,
            recurrence: null,
            todayPosition: null,
            completedAt: null,
            createdAt: new Date().toISOString(),
            todoistId,
          }
          state.taskItems.push(item)
        }
        Object.assign(item, fields)
        return item
      }
      const work = upsertProject('td-project-1', 'Todoist Work')
      upsertItem('td-task-1', {
        projectId: work.id,
        content: 'Write the quarterly report',
        priority: 1,
        labels: ['reports'],
        position: 1,
      })
      upsertItem('section:td-section-1', {
        kind: 'divider',
        projectId: work.id,
        content: 'Next up',
        position: 2,
      })
      upsertItem('td-task-2', {
        projectId: work.id,
        content: 'Book the team lunch',
        position: 3,
      })
      upsertItem('td-task-3', {
        projectId: null,
        content: 'Reply to the landlord',
        dueDate: new Date().toISOString().slice(0, 10),
        position: 1,
      })
      if (!state.taskLabels.some((row) => row.name === 'reports')) {
        state.taskLabels.push({
          id: randomUUID(),
          name: 'reports',
          color: '#64748b',
          createdAt: new Date().toISOString(),
        })
      }
      state.todoist = {
        ...connected,
        lastSyncedAt: new Date().toISOString(),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastSyncSummary: {
          projects: 1,
          sections: 1,
          tasks: 3,
          completed: 0,
          removed: 0,
          skipped: 0,
          pushed: 0,
        },
      }
      return json(res, { todoist: state.todoist })
    }
    if (segments.length !== 2) return json(res, { error: 'Not Found' }, 404)
    if (req.method === 'GET') return json(res, { todoist: connected ?? emptyTodoist() })
    if (req.method === 'DELETE') {
      if (!connected) return json(res, { error: 'Todoist is not connected' }, 404)
      state.todoist = null
      return json(res, { ok: true })
    }
    if (req.method !== 'PUT') return json(res, { error: 'Method not allowed' }, 405)
    const body = await readBody(req)
    const hasToken = Object.hasOwn(body, 'token')
    const hasEnabled = Object.hasOwn(body, 'enabled')
    // What a run mirrors, switched separately (Settings > Tasks > Todoist).
    const hasSyncTasks = Object.hasOwn(body, 'syncTasks')
    if (!hasToken && !hasEnabled && !hasSyncTasks) {
      return json(res, { error: 'A token or an enabled flag is required' }, 400)
    }
    if (hasToken) {
      const token = String(body.token ?? '').trim()
      if (!token || /\s/.test(token)) {
        return json(res, { error: 'That does not look like a Todoist API token' }, 400)
      }
      if (token === 'bad-token') return json(res, { error: 'Todoist rejected that token' }, 400)
      state.todoist = {
        ...emptyTodoist(),
        ...connected,
        connected: true,
        enabled: hasEnabled ? Boolean(body.enabled) : (connected?.enabled ?? true),
        email: 'person@example.com',
        tokenHint: token.slice(-4),
        timeZone: 'Europe/London',
        lastSyncStatus: null,
        lastSyncError: null,
      }
      return json(res, { todoist: state.todoist })
    }
    if (!connected) return json(res, { error: 'Connect Todoist first' }, 404)
    state.todoist = { ...connected }
    if (hasEnabled) state.todoist.enabled = Boolean(body.enabled)
    if (hasSyncTasks) state.todoist.syncTasks = Boolean(body.syncTasks)
    return json(res, { todoist: state.todoist })
  }
  if (sub === 'refresh') {
    // No enricher Worker locally: pretend the digest rebuild succeeded so
    // the refresh control still exercises its real path.
    return json(res, { ok: true })
  }
  if (sub === 'image-upload') {
    // Like the real Worker: a private-store URL the browser cannot load
    // directly, so the editor has to ask the API for the bytes (below).
    return json(res, {
      url: `https://fixture.private.blob.vercel-storage.com/documents/fixture-user/${randomUUID()}.png`,
    })
  }
  if (sub === 'document-image-content') {
    const requested = new URL(req.url, 'http://localhost').searchParams.get('url') ?? ''
    if (!requested.startsWith('https://fixture.private.blob.vercel-storage.com/documents/'))
      return json(res, { error: 'Image not found' }, 404)
    // Any stored image reads back as this 1x1 PNG.
    res.statusCode = 200
    res.setHeader('Content-Type', 'image/png')
    res.end(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
      ),
    )
    return
  }
  if (sub === 'interests') {
    state.interests ??= ['Cloudflare Workers', 'Vue', 'self-hosting']
    if (req.method === 'PUT') {
      const body = await readBody(req)
      state.interests = Array.isArray(body.interests) ? body.interests : []
    }
    return json(res, { interests: state.interests })
  }
  if (sub === 'enrichment-settings') {
    state.enrichmentSettings ??= {
      model: 'gpt-6-luna',
      schedule: {
        enabled: true,
        days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        startHour: 9,
        endHour: 19,
        intervalHours: 1,
        timezone: 'Europe/London',
      },
    }
    if (req.method === 'PUT') {
      const body = await readBody(req)
      state.enrichmentSettings = body.enrichmentSettings
    }
    return json(res, { enrichmentSettings: state.enrichmentSettings })
  }
  if (sub === 'daily-note-seed') {
    state.dailyNoteSeed ??= []
    if (req.method === 'PUT') {
      const body = await readBody(req)
      state.dailyNoteSeed = Array.isArray(body.blocks) ? body.blocks : []
    }
    return json(res, { blocks: state.dailyNoteSeed })
  }
  if (sub) return json(res, { error: 'Not Found' }, 404)
  if (req.method === 'POST') {
    // Completing/rescheduling a task: pretend the Tasks-app update succeeded.
    return json(res, { ok: true })
  }
  return json(res, fixtureTasksPayload())
}
