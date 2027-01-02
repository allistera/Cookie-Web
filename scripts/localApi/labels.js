import { randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import { fixtureCategoryId } from './fixtures/ids.js'
import { readBody, json } from './http.js'

export const ensureStubLabels = async (state) => {
  if (!state.labels) {
    const { fixtureEmails } = await import('./fixtures/emails.js')
    const byName = new Map()
    for (const email of fixtureEmails()) {
      for (const label of email.labels || []) byName.set(label.name, label)
    }
    state.labels = [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((label, i) => ({
        id: `stub-label-${i + 1}`,
        name: label.name,
        color: label.color,
        kind: 'user',
        description: null,
        auto_apply: true,
        message_count: 0,
      }))
  }
  return state.labels
}

export const ensureStubCategories = (state) => {
  if (!state.categories) {
    state.categories = [
      {
        id: fixtureCategoryId(1),
        name: 'Projects',
        color: '#1a73e8',
        description: 'Active project mail',
        notifications_enabled: true,
        message_count: 1,
      },
      {
        id: fixtureCategoryId(2),
        name: 'Personal',
        color: '#7048e8',
        description: null,
        notifications_enabled: true,
        message_count: 0,
      },
    ]
  }
  return state.categories
}
export function createLabelsHandlers(fixtureMailboxState) {
  // cookie-web-labels: /labels, /labels/rules and /categories
  const handleWorkerLabelsApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const segments = url.pathname.split('/').filter(Boolean)
    const state = fixtureMailboxState(req, res)
    if (segments[0] === 'categories' && segments.length === 1) {
      const categories = ensureStubCategories(state)
      if (req.method === 'GET') return json(res, { categories })
      const body = await readBody(req)
      if (req.method === 'POST') {
        const category = {
          id: randomUUID(),
          name: body.name,
          color: body.color,
          description: body.description || null,
          notifications_enabled: true,
          message_count: 0,
        }
        categories.push(category)
        return json(res, { category }, 201)
      }
      const category = categories.find((item) => item.id === body.id)
      if (!category) return json(res, { error: 'Category not found' }, 404)
      if (req.method === 'PATCH') {
        if (Object.hasOwn(body, 'name')) category.name = body.name
        if (Object.hasOwn(body, 'color')) category.color = body.color
        if (Object.hasOwn(body, 'description')) category.description = body.description || null
        if (Object.hasOwn(body, 'notifications_enabled')) {
          category.notifications_enabled = body.notifications_enabled
        }
        for (const assigned of state.messageCategories.values()) {
          if (assigned?.id === category.id) Object.assign(assigned, category)
        }
        return json(res, { category })
      }
      if (req.method === 'DELETE') {
        state.categories = categories.filter((item) => item.id !== body.id)
        const { fixtureEmails } = await import('./fixtures/emails.js')
        for (const email of fixtureEmails()) {
          const assigned = state.messageCategories.has(email.id)
            ? state.messageCategories.get(email.id)
            : email.category
          if (assigned?.id === body.id) state.messageCategories.set(email.id, null)
        }
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments[0] !== 'labels') return json(res, { error: 'Not Found' }, 404)
    if (segments[1] === 'rules') {
      if (segments[2] === 'preview' && req.method === 'POST') {
        const { previewFixtureRule } = await import('./rulePreview.js')
        return json(
          res,
          previewFixtureRule(await readBody(req), state, await ensureStubLabels(state)),
        )
      }
      const { actionsFromLegacy, legacyColumns, parseActions, unownedError, validTimeZone } =
        await import('./ruleActions.js')
      // Rules made before actions existed (or by older fixtures) get theirs
      // from the legacy pair when they are read.
      const present = (rule) => {
        const actions = rule.actions ?? actionsFromLegacy(rule.action, rule.label_id)
        return { ...rule, actions, time_zone: rule.time_zone ?? 'UTC' }
      }
      if (req.method === 'GET') return json(res, { rules: state.rules.map(present) })
      const body = await readBody(req)
      const known = async () => ({
        labelIds: new Set((await ensureStubLabels(state)).map((label) => label.id)),
        categoryIds: new Set(ensureStubCategories(state).map((category) => category.id)),
      })
      const badTimeZone = () =>
        json(res, { error: 'time_zone must be an IANA time zone name' }, 400)
      if (req.method === 'POST') {
        const kind = body.kind === 'ai' ? 'ai' : 'conditions'
        let actions
        if (Object.hasOwn(body, 'actions')) {
          const parsed = parseActions(body.actions, await known())
          if (parsed.error) return json(res, { error: parsed.error }, parsed.status)
          actions = parsed.actions
        } else {
          const action = ['apply_label', 'mark_done'].includes(body.action)
            ? body.action
            : 'apply_label'
          const labelId = body.label_id || null
          if ((action === 'apply_label' && !labelId) || (action === 'mark_done' && labelId)) {
            return json(
              res,
              {
                error:
                  'A valid action (with label_id for apply_label) and either 1-10 valid conditions or an AI prompt (max 500 chars) are required',
              },
              400,
            )
          }
          actions = actionsFromLegacy(action, labelId)
          const unowned = unownedError(actions, await known())
          if (unowned) return json(res, { error: unowned.error }, unowned.status)
        }
        const timeZone = Object.hasOwn(body, 'time_zone') ? validTimeZone(body.time_zone) : 'UTC'
        if (!timeZone) return badTimeZone()
        const rule = {
          id: `stub-rule-${randomUUID()}`,
          name: body.name ?? null,
          ...legacyColumns(actions),
          actions,
          time_zone: timeZone,
          kind,
          prompt: kind === 'ai' ? (body.prompt ?? null) : null,
          match_type: body.match_type || 'all',
          enabled: body.enabled ?? true,
          conditions:
            kind === 'ai'
              ? []
              : body.conditions.map((condition, i) => ({ ...condition, position: i })),
        }
        state.rules.push(rule)
        return json(res, { rule }, 201)
      }
      const index = state.rules.findIndex((rule) => rule.id === body.id)
      if (index === -1) return json(res, { error: 'Rule not found' }, 404)
      if (req.method === 'DELETE') {
        state.rules.splice(index, 1)
        return json(res, { ok: true })
      }
      if (req.method === 'PATCH') {
        const current = present(state.rules[index])
        // body.id repeats the rule's own id, so spreading it changes nothing.
        const rule = { ...current, ...body }
        // Matches the real handler: actions replace the stored ones when
        // present, and a legacy action/label_id is translated into them. A
        // body with neither keeps what the rule has.
        if (Object.hasOwn(body, 'actions')) {
          const parsed = parseActions(body.actions, await known())
          if (parsed.error) return json(res, { error: parsed.error }, parsed.status)
          rule.actions = parsed.actions
        } else if (Object.hasOwn(body, 'action') || Object.hasOwn(body, 'label_id')) {
          const invalid = () => json(res, { error: 'id and a valid rule update are required' }, 400)
          const hasAction = Object.hasOwn(body, 'action')
          const hasLabelId = Object.hasOwn(body, 'label_id')
          if (hasAction && !['apply_label', 'mark_done'].includes(body.action)) return invalid()
          if (hasLabelId && !body.label_id) return invalid()
          const action = hasAction ? body.action : current.action
          // mark_done clears any label the rule carried.
          const labelId =
            action === 'mark_done' ? null : hasLabelId ? body.label_id : current.label_id
          if ((action === 'apply_label' && !labelId) || (action === 'mark_done' && hasLabelId)) {
            return json(
              res,
              { error: 'apply_label requires label_id; mark_done cannot set one' },
              400,
            )
          }
          rule.actions = actionsFromLegacy(action, labelId)
          const unowned = unownedError(rule.actions, await known())
          if (unowned) return json(res, { error: unowned.error }, unowned.status)
        }
        if (Object.hasOwn(body, 'time_zone')) {
          const timeZone = validTimeZone(body.time_zone)
          if (!timeZone) return badTimeZone()
          rule.time_zone = timeZone
        }
        Object.assign(rule, legacyColumns(rule.actions))
        // An AI rule keeps a prompt and no conditions (and vice versa), and
        // conditions are renumbered whenever they are replaced.
        if (rule.kind === 'ai') {
          rule.conditions = []
        } else {
          rule.kind = 'conditions'
          rule.prompt = null
          rule.conditions = (rule.conditions ?? []).map((condition, i) => ({
            ...condition,
            position: i,
          }))
        }
        state.rules[index] = rule
        return json(res, { rule })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments.length > 1) return json(res, { error: 'Not Found' }, 404)
    const labels = await ensureStubLabels(state)
    if (req.method === 'POST') {
      const body = await readBody(req)
      const label = {
        id: `stub-label-${Date.now()}`,
        name: body.name,
        color: body.color,
        kind: 'user',
        description: body.description || null,
        auto_apply: true,
        message_count: 0,
      }
      labels.push(label)
      return json(res, { label }, 201)
    }
    if (req.method === 'DELETE') {
      const body = await readBody(req)
      state.labels = labels.filter((l) => l.id !== body.id)
      return json(res, { ok: true })
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req)
      const label = labels.find((item) => item.id === body.id)
      if (label && Object.hasOwn(body, 'name')) label.name = body.name
      if (label && Object.hasOwn(body, 'auto_apply')) label.auto_apply = body.auto_apply
      return json(res, { label })
    }
    return json(res, { labels })
  }

  return { handleWorkerLabelsApi }
}
