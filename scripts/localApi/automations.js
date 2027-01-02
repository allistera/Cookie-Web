import { randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import { readBody, json } from './http.js'

export function createAutomationsHandlers(fixtureMailboxState, handleWorkerTasksApi) {
  // cookie-web-automations: the person's automations and their runs
  // (Cookie-Worker/workers/cookie-web-automations). An automation is a name,
  // an AI Task (`instruction`) and a cron trigger read in its own time zone,
  // refused with the Worker's own words for the mistakes the tests make.
  // Nothing here runs on a schedule: a run happens only through
  // POST /automations/run, and the model is stood in for by the AI Task's
  // words: "overdue" moves overdue tasks the way the Worker's job does (today
  // is the date in the automation's zone, and a Todoist mirror is left alone
  // while the connection syncs tasks), "Todoist" syncs the fixture account
  // and "AI Today" rebuilds it.
  //
  // The two automations Cookie sets up itself are listed after the person's
  // own: one for a connected Todoist account and one for AI Today (the
  // fixture mailbox is the owner). They start on the Worker's schedules, can
  // be changed like any other, and cannot be deleted.
  const MAX_AUTOMATIONS = 20
  const KEPT_BY_COOKIE = 'Cookie sets this automation up itself. Switch it off instead.'
  const CRON_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  class FixtureTriggerError extends Error {}
  // The numbers one cron field names, as the Worker's schedule.js reads them.
  const cronField = (field, name, min, max, words = []) => {
    const refuse = () => new FixtureTriggerError(`The ${name} "${field}" is not a cron value`)
    const number = (text) => {
      if (words.includes(text)) return min + words.indexOf(text)
      if (!/^\d{1,2}$/.test(text)) throw refuse()
      return Number(text)
    }
    const values = new Set()
    for (const part of field.split(',')) {
      const [range, stepText, ...rest] = part.split('/')
      if (rest.length || stepText === '') throw refuse()
      const step = stepText === undefined ? 1 : number(stepText)
      let [low, high] = [min, max]
      if (range !== '*') {
        const ends = range.split('-')
        if (ends.length > 2) throw refuse()
        low = number(ends[0])
        high = ends.length === 2 ? number(ends[1]) : stepText === undefined ? low : max
      }
      if (step < 1 || low < min || high > max || low > high) throw refuse()
      for (let value = low; value <= high; value += step) values.add(value)
    }
    return values
  }
  const parseFixtureCron = (expression) => {
    const fields = expression.split(' ')
    if (fields.length !== 5) {
      throw new FixtureTriggerError(
        'A schedule is five cron fields: minute, hour, day of month, month and day of week',
      )
    }
    const [minute, hour, dayOfMonth, month, dayOfWeek] = fields
    if (!/^\d{1,2}$/.test(minute) || Number(minute) > 59) {
      throw new FixtureTriggerError(
        'The minute must be one number from 0 to 59: an automation runs at most once an hour',
      )
    }
    return {
      minute: Number(minute),
      hours: cronField(hour, 'hour', 0, 23),
      daysOfMonth: cronField(dayOfMonth, 'day of the month', 1, 31),
      months: cronField(month, 'month', 1, 12),
      daysOfWeek: new Set(
        [...cronField(dayOfWeek, 'day of the week', 0, 7, CRON_DAYS)].map((day) => day % 7),
      ),
      anyDayOfMonth: dayOfMonth.startsWith('*'),
      anyDayOfWeek: dayOfWeek.startsWith('*'),
    }
  }
  // The first instant after now that the trigger falls on: the first minute
  // whose wall clock shows the cron minute, then forward an hour at a time.
  // Close enough for a "Next run" line; the Worker also handles clock
  // changes exactly.
  const fixtureNextRun = (trigger, after = new Date()) => {
    const cron = parseFixtureCron(trigger.expression)
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: trigger.timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
    const wall = (instant) =>
      Object.fromEntries(
        format
          .formatToParts(instant)
          .filter((part) => part.type !== 'literal')
          .map((part) => [part.type, Number(part.value)]),
      )
    let instant = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000
    for (let step = 0; step < 60 && wall(instant).minute !== cron.minute; step += 1) {
      instant += 60_000
    }
    // Four years and a day reaches 29 February from any date.
    for (let step = 0; step < (4 * 366 + 1) * 24; step += 1, instant += 3_600_000) {
      const { year, month, day, hour } = wall(instant)
      const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
      const dayOfMonth = cron.daysOfMonth.has(day)
      const dayOfWeek = cron.daysOfWeek.has(weekday)
      const runs =
        cron.anyDayOfMonth || cron.anyDayOfWeek ? dayOfMonth && dayOfWeek : dayOfMonth || dayOfWeek
      if (cron.months.has(month) && runs && cron.hours.has(hour)) {
        return new Date(instant).toISOString()
      }
    }
    throw new FixtureTriggerError('That schedule never falls on a real date')
  }
  const isFixtureEventTrigger = (trigger) => trigger?.type === 'event'
  const isFixtureChainTrigger = (trigger) =>
    isFixtureEventTrigger(trigger) && trigger?.event === 'automation_succeeded'
  const fixtureTrigger = (input) => {
    if (input?.type === 'event') {
      const timeZone = String(input.timeZone ?? '').trim()
      try {
        new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'invalid' })
      } catch {
        throw new FixtureTriggerError(
          'trigger.timeZone must be an IANA time zone such as Europe/London',
        )
      }
      if (input.event === 'automation_succeeded') {
        const sourceAutomationId = String(input.sourceAutomationId ?? '').trim()
        if (!sourceAutomationId) {
          throw new FixtureTriggerError('Choose the automation that triggers this one')
        }
        return {
          type: 'event',
          event: 'automation_succeeded',
          sourceAutomationId,
          timeZone,
        }
      }
      if (input.event !== 'email_received') {
        throw new FixtureTriggerError(
          'trigger.event must be email_received or automation_succeeded',
        )
      }
      const trigger = { type: 'event', event: 'email_received', timeZone }
      const from = String(input.from ?? '').trim()
      const subject = String(input.subject ?? '').trim()
      const label = String(input.label ?? '').trim()
      if (from) trigger.from = from
      if (subject) trigger.subject = subject
      if (label) trigger.label = label
      return trigger
    }
    const expression = String(input?.expression ?? '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .join(' ')
    if (input?.type !== 'cron' || !expression) {
      throw new FixtureTriggerError('trigger must be a cron schedule')
    }
    const timeZone = String(input.timeZone ?? '').trim()
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'invalid' })
    } catch {
      throw new FixtureTriggerError(
        'trigger.timeZone must be an IANA time zone such as Europe/London',
      )
    }
    const trigger = { type: 'cron', expression, timeZone }
    fixtureNextRun(trigger)
    return trigger
  }
  const validateFixtureChain = (state, selfId, sourceAutomationId) => {
    if (selfId && sourceAutomationId === selfId) {
      throw new FixtureTriggerError('An automation cannot trigger itself')
    }
    const byId = new Map(state.automations.map((row) => [row.id, row.trigger]))
    if (!byId.has(sourceAutomationId)) {
      throw new FixtureTriggerError('The selected automation could not be found')
    }
    const visited = new Set(selfId ? [selfId] : [])
    let current = sourceAutomationId
    let depth = 0
    while (current) {
      if (visited.has(current)) {
        throw new FixtureTriggerError('That would create a loop between automations')
      }
      visited.add(current)
      depth += 1
      if (depth > 5) {
        throw new FixtureTriggerError('Automations can be chained at most 5 steps deep')
      }
      const trigger = byId.get(current)
      current = isFixtureChainTrigger(trigger) ? trigger.sourceAutomationId : null
    }
  }
  const cleanName = (value) =>
    String(value ?? '')
      .trim()
      .slice(0, 120)
  const cleanInstruction = (value) => {
    const text = String(value ?? '').trim()
    return text && text.length <= 2000 ? text : null
  }
  const INSTRUCTION_RULE = 'instruction must be 1 to 2000 characters'
  const MCP_SERVERS_RULE = 'mcpServers must be a list of servers from Connections'
  const COOKIE_MCP_RULE = 'useCookieMcp must be a boolean'
  // The MCP connections a request gives an automation, each once: Todoist
  // plus any custom MCP servers the fixture session added.
  const fixtureMcpServers = (value, state) => {
    if (!Array.isArray(value)) return null
    const customIds = new Set((state?.customMcpServers ?? []).map((row) => row.id))
    return value.every((id) => id === 'todoist' || customIds.has(id)) ? [...new Set(value)] : null
  }
  const SYSTEM_JOBS = {
    todoist_sync: {
      id: 'system-todoist-sync',
      name: 'Todoist Sync',
      instruction: 'Sync my Todoist account with Cookie.',
      expression: '0 7-20 * * *',
    },
    ai_today: {
      id: 'system-ai-today',
      name: 'AI Today Refresh',
      instruction: 'Rebuild AI Today.',
      expression: '0 9-19 * * *',
    },
    news_picks: {
      id: 'system-news-picks',
      name: 'News Picks',
      instruction: 'Refresh my news picks.',
      expression: '0 * * * *',
    },
  }
  // Added once there is a reason for it and kept as the person changes it;
  // the Todoist one goes with the connection.
  const fixtureSystemAutomations = (state) => {
    state.systemAutomations ??= {}
    const wanted = [...(state.todoist?.connected ? ['todoist_sync'] : []), 'ai_today', 'news_picks']
    for (const handler of Object.keys(state.systemAutomations)) {
      if (!wanted.includes(handler)) delete state.systemAutomations[handler]
    }
    for (const handler of wanted) {
      if (state.systemAutomations[handler]) continue
      const job = SYSTEM_JOBS[handler]
      const timeZone =
        handler === 'todoist_sync' ? state.todoist.timeZone || 'Europe/London' : 'Europe/London'
      const trigger = { type: 'cron', expression: job.expression, timeZone }
      // News Picks starts switched off.
      const enabled =
        handler === 'todoist_sync' ? state.todoist.enabled !== false : handler === 'ai_today'
      state.systemAutomations[handler] = {
        id: job.id,
        name: job.name,
        handler,
        instruction: job.instruction,
        trigger,
        enabled,
        nextRunAt: enabled ? fixtureNextRun(trigger) : null,
        createdAt: '2026-01-01T00:00:00.000Z',
        system: true,
      }
    }
    return wanted.map((handler) => state.systemAutomations[handler])
  }
  // Runs another fixture route for the same session and hands back its
  // answer, the way the Worker's jobs call cookie-web-tasks.
  const callTasksFixture = async (req, method, path) => {
    let status = 200
    let raw = ''
    const answer = {
      get statusCode() {
        return status
      },
      set statusCode(value) {
        status = value
      },
      setHeader() {},
      end(chunk = '') {
        raw = String(chunk)
      },
    }
    const call = { url: path, method, headers: req.headers, async *[Symbol.asyncIterator]() {} }
    await handleWorkerTasksApi(call, answer)
    return { status, body: raw ? JSON.parse(raw) : null }
  }
  const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`
  // The overdue job: today is the date in the automation's own zone.
  const rescheduleOverdue = (state, automation) => {
    // en-CA writes a date as YYYY-MM-DD.
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: automation.trigger.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    const overdue = state.taskItems.filter(
      (item) =>
        item.kind !== 'divider' && !item.completedAt && item.dueDate && item.dueDate < today,
    )
    const syncsTasks = Boolean(state.todoist?.connected) && state.todoist.syncTasks !== false
    const mirrored = overdue.filter((item) => item.todoistId && syncsTasks)
    const own = overdue.filter((item) => !mirrored.includes(item))
    for (const item of own) item.dueDate = today
    const moved = own.length
      ? `I moved ${counted(own.length, 'overdue task')} to today.`
      : 'Nothing was overdue.'
    if (!mirrored.length) return moved
    const left = mirrored.length === 1 ? 'it is' : 'they are'
    return `${moved} I left ${counted(mirrored.length, 'Todoist task')} as ${left}.`
  }
  const previewOverdue = (state, automation) => {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: automation.trigger.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    const overdue = state.taskItems.filter(
      (item) =>
        item.kind !== 'divider' && !item.completedAt && item.dueDate && item.dueDate < today,
    )
    const syncsTasks = Boolean(state.todoist?.connected) && state.todoist.syncTasks !== false
    const mirrored = overdue.filter((item) => item.todoistId && syncsTasks)
    const own = overdue.filter((item) => !mirrored.includes(item))
    const lead = own.length
      ? `Would move ${counted(own.length, 'overdue task')} to today (${today}).`
      : 'Nothing is overdue, so no tasks would be moved.'
    if (!mirrored.length) return lead
    const left = mirrored.length === 1 ? 'it is' : 'they are'
    return `${lead} Would leave ${counted(mirrored.length, 'Todoist task')} as ${left}.`
  }
  const dryRunAutomationFixture = (state, automation, automationId) => {
    const task = automation.instruction.toLowerCase()
    const said = []
    const logs = []
    const plannedActions = []
    if (task.includes('overdue')) {
      const preview = previewOverdue(state, automation)
      said.push(preview)
      logs.push({ tool: 'cookie_reschedule_overdue_tasks', failed: false, simulated: true })
      plannedActions.push({
        tool: 'cookie_reschedule_overdue_tasks',
        arguments: {},
        preview,
      })
    }
    if (task.includes('todoist')) {
      said.push('Would sync your Todoist account with Cookie.')
      logs.push({ tool: 'cookie_sync_todoist', failed: false, simulated: true })
      plannedActions.push({ tool: 'cookie_sync_todoist', arguments: {} })
    }
    if (task.includes('ai today')) {
      said.push('Would rebuild AI Today.')
      logs.push({ tool: 'cookie_refresh_ai_today', failed: false, simulated: true })
      plannedActions.push({ tool: 'cookie_refresh_ai_today', arguments: {} })
    }
    if (task.includes('news picks')) {
      said.push('Would refresh your news picks.')
      logs.push({ tool: 'cookie_refresh_news_picks', failed: false, simulated: true })
      plannedActions.push({ tool: 'cookie_refresh_news_picks', arguments: {} })
    }
    if (!said.length) said.push('Would make no changes.')
    const nowIso = new Date().toISOString()
    const chainedAutomations = automationId
      ? state.automations
          .filter(
            (row) =>
              row.enabled &&
              isFixtureChainTrigger(row.trigger) &&
              row.trigger.sourceAutomationId === automationId,
          )
          .map((row) => ({ id: row.id, name: row.name }))
      : []
    const details = {
      output: '',
      logs,
      plannedActions,
      model: 'gpt-6-luna',
      inputs: {
        instruction: automation.instruction,
        trigger: 'dry_run',
        timeZone: automation.trigger?.timeZone,
        connections: automation.useCookieMcp === false ? [] : ['Cookie'],
      },
    }
    if (chainedAutomations.length) details.chainedAutomations = chainedAutomations
    return {
      dryRun: true,
      automationId,
      automationName: automation.name,
      trigger: 'dry_run',
      status: 'succeeded',
      summary: said.join(' '),
      model: 'gpt-6-luna',
      startedAt: nowIso,
      finishedAt: nowIso,
      details,
    }
  }
  // What the model would do with the AI Task, worked out from its words.
  const runAutomation = async (req, state, automation, depth = 0) => {
    const task = automation.instruction.toLowerCase()
    const said = []
    const logs = []
    let failed = false
    if (task.includes('overdue')) {
      said.push(rescheduleOverdue(state, automation))
      logs.push({ tool: 'cookie_reschedule_overdue_tasks', failed: false })
    }
    if (task.includes('todoist')) {
      const sync = await callTasksFixture(req, 'POST', '/tasks/todoist/sync')
      if (sync.status === 200) {
        const { tasks = 0, projects = 0 } = sync.body.todoist.lastSyncSummary ?? {}
        said.push(
          `I synced ${counted(tasks, 'task')} and ${counted(projects, 'project')} from Todoist.`,
        )
      } else {
        failed = true
        said.push(`The Todoist sync failed: ${sync.body?.error ?? 'Todoist did not answer.'}`)
      }
      logs.push({ tool: 'cookie_sync_todoist', failed })
    }
    if (task.includes('ai today')) {
      said.push('I rebuilt AI Today.')
      logs.push({ tool: 'cookie_refresh_ai_today', failed: false })
    }
    if (task.includes('news picks')) {
      said.push('Picked 8 stories.')
      logs.push({ tool: 'cookie_refresh_news_picks', failed: false })
    }
    if (!said.length) said.push('I read your tasks and found nothing that needed doing.')
    const run = {
      id: randomUUID(),
      automationId: automation.id,
      automationName: automation.name,
      trigger: 'manual',
      status: failed ? 'failed' : 'succeeded',
      summary: said.join(' '),
      model: 'gpt-6-luna',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    }
    state.automationRuns.unshift({
      ...run,
      details: {
        output: '',
        logs,
        model: 'gpt-6-luna',
        inputs: {
          instruction: automation.instruction,
          trigger: 'manual',
          timeZone: automation.trigger?.timeZone,
          connections: automation.useCookieMcp === false ? [] : ['Cookie'],
        },
      },
    })
    if (!failed && depth < 5) {
      const followers = state.automations.filter(
        (row) =>
          row.enabled &&
          isFixtureChainTrigger(row.trigger) &&
          row.trigger.sourceAutomationId === automation.id,
      )
      for (const child of followers) {
        await runAutomation(req, state, child, depth + 1)
      }
    }
    return run
  }
  // At most five runs per automation and thirty in all, newest first.
  const listedRuns = (state) => {
    const seen = new Map()
    return state.automationRuns
      .filter((run) => {
        const count = (seen.get(run.automationId) ?? 0) + 1
        seen.set(run.automationId, count)
        return count <= 5
      })
      .slice(0, 30)
      .map(({ details: _details, ...run }) => run)
  }
  // The MCP connection routes of cookie-web-automations (src/mcpConnections.js).
  // Todoist is the one server, and it offers an OAuth sign-in. No service is
  // reached: the sign-in address leads straight back to the connection page
  // with a code, as Todoist would send the person back after they agree.
  const FIXTURE_MCP_TOOLS = [
    {
      name: 'find-tasks',
      title: '',
      description: 'Finds tasks by text, project or date.',
      readOnly: true,
    },
    { name: 'add-tasks', title: '', description: 'Adds tasks to a project.', readOnly: false },
    { name: 'complete-tasks', title: '', description: 'Completes tasks.', readOnly: false },
  ]
  const FIXTURE_CUSTOM_MCP_TOOLS = [
    {
      name: 'search-docs',
      title: 'Search docs',
      description: 'Searches documentation.',
      readOnly: true,
    },
  ]
  const handleWorkerMcpConnectionsApi = async (req, res, url, state) => {
    state.customMcpServers ??= []
    const connection = (server) => {
      const saved = state.mcpConnections[server]
      return {
        server: 'todoist',
        name: 'Todoist',
        url: 'https://ai.todoist.net/mcp',
        configured: true,
        auth: 'oauth',
        connected: Boolean(saved?.connectedAt),
        connectedAt: saved?.connectedAt ?? null,
        tools: saved?.connectedAt ? FIXTURE_MCP_TOOLS : null,
        toolsError: null,
      }
    }
    const customConnection = (custom) => {
      const saved = state.mcpConnections[custom.id]
      const isConnected = custom.auth === 'none' || Boolean(saved?.connectedAt)
      return {
        server: custom.id,
        name: custom.name,
        url: custom.url,
        custom: true,
        configured: true,
        auth: custom.auth,
        connected: isConnected,
        connectedAt: saved?.connectedAt ?? null,
        tools: isConnected ? FIXTURE_CUSTOM_MCP_TOOLS : null,
        toolsError: null,
      }
    }
    if (url.pathname === '/mcp-connections/custom') {
      const body = await readBody(req)
      if (req.method === 'POST') {
        const rawUrl = String(body.url ?? '').trim()
        let parsed
        try {
          parsed = new URL(rawUrl)
        } catch {
          return json(res, { error: 'Enter a valid public https:// MCP server address.' }, 400)
        }
        if (
          parsed.protocol !== 'https:' ||
          parsed.username ||
          parsed.password ||
          !parsed.hostname.includes('.') ||
          parsed.hostname.endsWith('.local') ||
          parsed.hostname.endsWith('.localhost')
        ) {
          return json(res, { error: 'Enter a valid public https:// MCP server address.' }, 400)
        }
        parsed.hash = ''
        const normalizedUrl = parsed.href
        if (state.customMcpServers.some((row) => row.url === normalizedUrl)) {
          return json(res, { error: 'This MCP server is already added.' }, 409)
        }
        const name =
          String(body.name ?? '')
            .trim()
            .slice(0, 80) || parsed.hostname.replace(/^(?:www|mcp)\./i, '')
        const id = `mcp_${randomUUID().replaceAll('-', '').slice(0, 8)}`
        const auth = parsed.pathname.includes('token') ? 'token' : 'none'
        const created = { id, name, url: normalizedUrl, auth }
        state.customMcpServers.push(created)
        return json(res, { connection: customConnection(created) }, 201)
      }
      if (req.method === 'DELETE') {
        const before = state.customMcpServers.length
        state.customMcpServers = state.customMcpServers.filter((row) => row.id !== body.server)
        if (state.customMcpServers.length === before) {
          return json(res, { error: 'Unknown server' }, 404)
        }
        delete state.mcpConnections[body.server]
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (url.pathname === '/mcp-connections' && req.method === 'GET') {
      const server = url.searchParams.get('server')
      if (server === null) {
        const { connected } = connection('todoist')
        return json(res, {
          connections: [
            { server: 'cookie', name: 'Cookie', connected: true },
            { server: 'todoist', name: 'Todoist', connected },
            ...state.customMcpServers.map((custom) => ({
              server: custom.id,
              name: custom.name,
              url: custom.url,
              custom: true,
              auth: custom.auth,
              connected:
                custom.auth === 'none' || Boolean(state.mcpConnections[custom.id]?.connectedAt),
            })),
          ],
        })
      }
      if (server === 'cookie') {
        return json(res, {
          connection: {
            server: 'cookie',
            name: 'Cookie',
            configured: true,
            auth: 'none',
            connected: true,
            tools: [{ name: 'cookie_list_emails', title: 'List emails', readOnly: true }],
          },
        })
      }
      if (server === 'todoist') return json(res, { connection: connection(server) })
      const custom = state.customMcpServers.find((row) => row.id === server)
      if (!custom) return json(res, { error: 'Unknown server' }, 404)
      return json(res, { connection: customConnection(custom) })
    }
    const body = await readBody(req)
    if (url.pathname === '/mcp-connections' && req.method === 'PUT') {
      const custom = state.customMcpServers.find((row) => row.id === body.server)
      if (!custom) return json(res, { error: 'Unknown server' }, 404)
      const token = String(body.token ?? '').trim()
      if (!token)
        return json(res, { error: 'token must be 1 to 500 characters without spaces' }, 400)
      state.mcpConnections[custom.id] = { connectedAt: new Date().toISOString() }
      return json(res, { connection: customConnection(custom) })
    }
    if (url.pathname === '/mcp-connections/oauth/start' && req.method === 'POST') {
      if (body.server !== 'todoist') return json(res, { error: 'Unknown server' }, 404)
      const pendingState = randomUUID()
      state.mcpConnections.todoist = { ...state.mcpConnections.todoist, pendingState }
      return json(res, {
        authorizationUrl: `/automations/connection?code=fixture-code&state=${pendingState}`,
      })
    }
    if (url.pathname === '/mcp-connections/oauth/finish' && req.method === 'POST') {
      const saved = state.mcpConnections.todoist
      if (!body.code || !saved?.pendingState || saved.pendingState !== body.state) {
        return json(
          res,
          { error: 'This sign-in is not one Cookie started, or it was already used. Start again.' },
          400,
        )
      }
      state.mcpConnections.todoist = { connectedAt: new Date().toISOString() }
      return json(res, { server: 'todoist' })
    }
    if (url.pathname === '/mcp-connections' && req.method === 'DELETE') {
      delete state.mcpConnections[body.server]
      return json(res, { ok: true })
    }
    return json(res, { error: 'Method not allowed' }, 405)
  }
  const handleWorkerAutomationsApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const state = fixtureMailboxState(req, res)
    if (url.pathname.startsWith('/mcp-connections')) {
      return handleWorkerMcpConnectionsApi(req, res, url, state)
    }
    const system = fixtureSystemAutomations(state)
    if (url.pathname === '/automation-runs') {
      if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405)
      // A system automation whose reason is gone takes its runs with it.
      const listed = new Set([...state.automations, ...system].map((row) => row.id))
      state.automationRuns = state.automationRuns.filter((run) => listed.has(run.automationId))
      const id = url.searchParams.get('id')
      if (id !== null) {
        const run = state.automationRuns.find((row) => row.id === id)
        return run ? json(res, { run }) : json(res, { error: 'Run not found' }, 404)
      }
      const automationId = url.searchParams.get('automationId')
      if (automationId !== null) {
        return json(res, {
          runs: state.automationRuns
            .filter((row) => row.automationId === automationId)
            .slice(0, 10),
        })
      }
      return json(res, { runs: listedRuns(state) })
    }
    if (url.pathname === '/automations/run') {
      if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
      const { id } = await readBody(req)
      const automation = [...state.automations, ...system].find((row) => row.id === id)
      if (!automation) return json(res, { error: 'Automation not found' }, 404)
      return json(res, { run: await runAutomation(req, state, automation) })
    }
    if (url.pathname === '/automations/dry-run') {
      if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
      const body = await readBody(req)
      if (body.id) {
        const automation = [...state.automations, ...system].find((row) => row.id === body.id)
        if (!automation) return json(res, { error: 'Automation not found' }, 404)
        return json(res, { run: dryRunAutomationFixture(state, automation, automation.id) })
      }
      const instruction = cleanInstruction(body.instruction)
      if (!instruction) return json(res, { error: INSTRUCTION_RULE }, 400)
      try {
        const trigger = fixtureTrigger(body.trigger)
        const draft = {
          name: cleanName(body.name) || 'Draft automation',
          instruction,
          trigger,
        }
        return json(res, { run: dryRunAutomationFixture(state, draft, null) })
      } catch (error) {
        if (error instanceof FixtureTriggerError) return json(res, { error: error.message }, 400)
        throw error
      }
    }
    if (url.pathname !== '/automations') return json(res, { error: 'Not Found' }, 404)
    if (req.method === 'GET') {
      return json(res, {
        automations: [...state.automations.map((row) => ({ ...row, system: false })), ...system],
      })
    }
    if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) {
      return json(res, { error: 'Method not allowed' }, 405)
    }
    const body = await readBody(req)
    try {
      if (
        req.method !== 'DELETE' &&
        Object.hasOwn(body, 'useCookieMcp') &&
        ![true, false].includes(body.useCookieMcp)
      ) {
        return json(res, { error: COOKIE_MCP_RULE }, 400)
      }
      if (req.method === 'POST') {
        const name = cleanName(body.name)
        if (!name) return json(res, { error: 'name cannot be empty' }, 400)
        const instruction = cleanInstruction(body.instruction)
        if (!instruction) return json(res, { error: INSTRUCTION_RULE }, 400)
        const trigger = fixtureTrigger(body.trigger)
        if (isFixtureChainTrigger(trigger)) {
          validateFixtureChain(state, null, trigger.sourceAutomationId)
        }
        if (state.automations.length >= MAX_AUTOMATIONS) {
          return json(res, { error: `An account can have ${MAX_AUTOMATIONS} automations` }, 409)
        }
        const automation = {
          id: randomUUID(),
          name,
          handler: 'agent',
          instruction,
          trigger,
          enabled: true,
          nextRunAt: isFixtureEventTrigger(trigger) ? null : fixtureNextRun(trigger),
          createdAt: new Date().toISOString(),
          mcpServers: fixtureMcpServers(body.mcpServers ?? [], state),
          useCookieMcp: body.useCookieMcp ?? true,
        }
        if (!automation.mcpServers) return json(res, { error: MCP_SERVERS_RULE }, 400)
        state.automations.push(automation)
        return json(res, { automation: { ...automation, system: false } }, 201)
      }
      const automation = [...state.automations, ...system].find((row) => row.id === body.id)
      if (!automation) return json(res, { error: 'Automation not found' }, 404)
      if (req.method === 'DELETE') {
        if (automation.system) return json(res, { error: KEPT_BY_COOKIE }, 409)
        state.automations = state.automations.filter((row) => row !== automation)
        state.automationRuns = state.automationRuns.filter(
          (run) => run.automationId !== automation.id,
        )
        res.statusCode = 204
        return res.end()
      }
      // Field by field, as the Worker writes it: the next run moves only when
      // the schedule changes or the automation is switched back on.
      const has = (field) => Object.hasOwn(body, field)
      if (!['name', 'instruction', 'enabled', 'trigger', 'mcpServers', 'useCookieMcp'].some(has)) {
        return json(res, { error: 'At least one change is required' }, 400)
      }
      if (has('name') && !cleanName(body.name)) {
        return json(res, { error: 'name cannot be empty' }, 400)
      }
      if (has('instruction') && !cleanInstruction(body.instruction)) {
        return json(res, { error: INSTRUCTION_RULE }, 400)
      }
      if (has('mcpServers') && !fixtureMcpServers(body.mcpServers, state)) {
        return json(res, { error: MCP_SERVERS_RULE }, 400)
      }
      const trigger = has('trigger') ? fixtureTrigger(body.trigger) : null
      if (trigger && isFixtureChainTrigger(trigger)) {
        validateFixtureChain(state, automation.id, trigger.sourceAutomationId)
      }
      const wasEnabled = automation.enabled
      if (has('mcpServers')) automation.mcpServers = fixtureMcpServers(body.mcpServers, state)
      if (has('useCookieMcp')) automation.useCookieMcp = body.useCookieMcp
      if (has('name')) automation.name = cleanName(body.name)
      if (has('instruction')) automation.instruction = cleanInstruction(body.instruction)
      if (has('enabled')) automation.enabled = Boolean(body.enabled)
      if (trigger) automation.trigger = trigger
      if (!automation.enabled || isFixtureEventTrigger(automation.trigger)) {
        automation.nextRunAt = null
      } else if (trigger || !wasEnabled) {
        automation.nextRunAt = fixtureNextRun(automation.trigger)
      }
      return json(res, { automation: { ...automation, system: Boolean(automation.system) } })
    } catch (error) {
      if (error instanceof FixtureTriggerError) return json(res, { error: error.message }, 400)
      throw error
    }
  }

  return { handleWorkerAutomationsApi }
}
