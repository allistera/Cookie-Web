import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'
import SettingsView from '../SettingsView.vue'
import ComposerEditor from '../../components/ComposerEditor.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { setAuth0Client } from '../../auth0-client'
import { AI_API_URL, EMAILS_API_URL, LABELS_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { SMART_COMPOSE_STORAGE_KEY } from '../../features/mail/smartCompose'
import { REPLY_COVERAGE_STORAGE_KEY } from '../../features/mail/replyCoverage'

enableAutoUnmount(afterEach)

// useAuth0() is inject()-based, so providing under its key feeds the page a
// signed-in user through the real interface.
const auth0Fake = (user) => ({
  user,
  getAccessTokenSilently: vi.fn().mockRejectedValue(new Error('consent_required')),
})

const FIXTURE_LABELS = [
  {
    id: 'l1',
    name: 'Finance',
    color: '#2f9e44',
    kind: 'user',
    description: 'Bills',
    auto_apply: true,
    message_count: 2,
  },
  {
    id: 'l2',
    name: 'Home',
    color: '#e5484d',
    kind: 'user',
    description: null,
    auto_apply: false,
    message_count: 5,
  },
]

const FIXTURE_CATEGORIES = [
  {
    id: 'c1',
    name: 'Projects',
    color: '#1a73e8',
    description: 'Active work',
    message_count: 2,
  },
]

const FIXTURE_RULES = [
  {
    id: 'r1',
    name: 'Bills',
    action: 'apply_label',
    label_id: 'l1',
    match_type: 'all',
    enabled: true,
    conditions: [{ id: 'c1', field: 'subject', operator: 'contains', value: 'invoice' }],
  },
]

const FIXTURE_CALENDARS = [
  { id: 'work', name: 'Work', color: '#4f7c6b' },
  { id: 'personal', name: 'Personal', color: '#2db985' },
]

describe('SettingsView', () => {
  let pinia
  let router
  let store
  let composePreferences
  let authUser

  beforeEach(async () => {
    pinia = createPinia()
    setActivePinia(pinia)
    // The store's authHeaders sees no Auth0 client, matching stubbed-auth mode.
    setAuth0Client(null)
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/inbox', component: { template: '<div />' } },
        {
          path: '/settings/:section?',
          name: 'settings',
          component: { template: '<div />' },
        },
      ],
    })
    await router.push('/settings/account')
    await router.isReady()
    store = useInboxStore()
    authUser = ref({
      sub: 'auth0|settings-user',
      name: 'Allister',
      email: 'allisteraall@gmail.com',
      picture: 'https://example.com/avatar.png',
    })
    localStorage.clear()
    composePreferences = { revision: 0, signatureHtml: '', snippets: [] }
    // The daily-notes pane mounts a real DocumentEditor (Editor.js), which
    // probes matchMedia during its async init — jsdom doesn't implement it.
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url, options = {}) => ({
        ok: true,
        json: async () => {
          if (url === `${EMAILS_API_URL}/emails/compose-preferences`) {
            if (options.method === 'PUT') {
              const next = JSON.parse(options.body)
              if (next.revision !== composePreferences.revision) {
                return { error: 'Conflict', current: composePreferences }
              }
              composePreferences = { ...next, revision: next.revision + 1 }
            }
            return composePreferences
          }
          if (url === `${LABELS_API_URL}/labels/rules`) {
            return {
              rules: FIXTURE_RULES.map((rule) => ({
                ...rule,
                conditions: rule.conditions.map((c) => ({ ...c })),
              })),
            }
          }
          if (String(url).split('?')[0] === `${LABELS_API_URL}/categories`) {
            return { categories: FIXTURE_CATEGORIES.map((category) => ({ ...category })) }
          }
          if (String(url).includes('/tasks/interests')) return { interests: [] }
          if (String(url).includes('/tasks/enrichment-settings')) {
            return {
              enrichmentSettings: {
                model: 'gpt-6-luna',
                schedule: {
                  enabled: true,
                  days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
                  startHour: 9,
                  endHour: 19,
                  intervalHours: 1,
                  timezone: 'Europe/London',
                },
              },
            }
          }
          if (String(url).includes('/emails/spam-retention')) {
            return { spamRetentionDays: 30, defaultDays: 30, minDays: 1, maxDays: 365 }
          }
          if (String(url).includes('/calendars')) {
            return { calendars: FIXTURE_CALENDARS.map((calendar) => ({ ...calendar })) }
          }
          if (
            String(url).includes(`${TASKS_API_URL}/documents`) &&
            String(url).includes('templates')
          ) {
            return { templates: [] }
          }
          if (String(url).includes('/tasks/daily-note-seed')) return { blocks: [] }
          return { labels: FIXTURE_LABELS.map((label) => ({ ...label })) }
        },
      })),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountView() {
    return mount(SettingsView, {
      global: {
        plugins: [pinia, router],
        provide: { [AUTH0_INJECTION_KEY]: auth0Fake(authUser) },
      },
    })
  }

  async function openView() {
    const wrapper = mountView()
    await vi.dynamicImportSettled()
    await flushPromises()
    await wrapper.vm.$nextTick()
    return wrapper
  }

  async function openPane(wrapper, section) {
    await router.push({ name: 'settings', params: { section } })
    await vi.dynamicImportSettled()
    await flushPromises()
    await wrapper.vm.$nextTick()
  }

  function deferComposePut() {
    const baseFetch = fetch.getMockImplementation()
    let complete
    let requestBody
    fetch.mockImplementation((url, options) => {
      if (url === `${EMAILS_API_URL}/emails/compose-preferences` && options?.method === 'PUT') {
        requestBody = JSON.parse(options.body)
        return new Promise((resolve) => {
          complete = resolve
        })
      }
      return baseFetch(url, options)
    })
    return {
      started: () => Boolean(complete),
      body: () => requestBody,
      finish: (saved) => {
        composePreferences = saved
        complete({ ok: true, status: 200, json: async () => saved })
      },
    }
  }

  async function openLabelsPane(wrapper) {
    await openPane(wrapper, 'labels')
  }

  async function openRulesPane(wrapper) {
    await openPane(wrapper, 'rules')
  }

  async function generateRule(wrapper, changes = {}) {
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        draft: {
          name: 'Generated rule',
          kind: 'conditions',
          prompt: null,
          actions: [{ type: 'apply_label', label_id: 'l1' }],
          match_type: 'all',
          conditions: [{ field: 'subject', operator: 'contains', value: 'invoice' }],
          ...changes,
        },
      }),
    })
    await wrapper.get('[aria-label="Describe your filter"]').setValue('Tag invoices Finance')
    await wrapper.get('.rule-generator-form').trigger('submit')
    await flushPromises()
  }

  it('loads section settings on demand after authentication supplies the owner', async () => {
    const signedInUser = authUser.value
    authUser.value = undefined
    await router.push({ name: 'settings', params: { section: 'rules' } })
    const wrapper = mountView()
    await flushPromises()
    expect(fetch).not.toHaveBeenCalled()

    authUser.value = signedInUser
    await vi.waitFor(() => expect(store.rules).toHaveLength(1))
    await vi.waitFor(() => expect(store.labels).toHaveLength(2))
    expect(wrapper.get('[title="Edit Bills"]').exists()).toBe(true)

    await openPane(wrapper, 'categories')
    await vi.waitFor(() => expect(store.categories).toHaveLength(1))

    await openPane(wrapper, 'signature')
    await vi.waitFor(() => expect(store.composePreferencesLoaded).toBe(true))
  })

  it('generates an editable draft without creating a rule', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    expect(wrapper.find('.rule-editor-form').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Rule type"]').exists()).toBe(false)
    await generateRule(wrapper)
    expect(fetch).toHaveBeenLastCalledWith(`${AI_API_URL}/rule-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: 'Tag invoices Finance' }),
      signal: expect.any(AbortSignal),
    })
    expect(store.rules).toHaveLength(1)
    expect(wrapper.get('.rule-editor-form > input').element.value).toBe('Generated rule')
    expect(wrapper.get('.rule-condition-row input').element.value).toBe('invoice')
    await wrapper.get('.rule-editor-form > input').setValue('Corrected name')
    expect(store.rules).toHaveLength(1)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Cancel')
      .trigger('click')
    expect(wrapper.find('.rule-editor-form').exists()).toBe(false)
    expect(store.rules).toHaveLength(1)
  })

  it('keeps the description and allows retry after generation fails', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    fetch.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ error: 'Rules cannot forward mail.' }),
    })
    await wrapper.get('[aria-label="Describe your filter"]').setValue('Forward mail')
    await wrapper.get('.rule-generator-form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Rules cannot forward mail.')
    expect(wrapper.get('[aria-label="Describe your filter"]').element.value).toBe('Forward mail')
    expect(wrapper.find('.rule-editor-form').exists()).toBe(false)
    await generateRule(wrapper)
    expect(wrapper.find('.rule-editor-form').exists()).toBe(true)
  })

  it.each(['cancel', 'edit'])('ignores a late generation response after %s', async (action) => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    let finish
    const pending = new Promise((resolve) => {
      finish = resolve
    })
    fetch.mockReturnValueOnce(pending)
    await wrapper.get('[aria-label="Describe your filter"]').setValue('Tag bills')
    await wrapper.get('.rule-generator-form').trigger('submit')
    await flushPromises()
    const calls = fetch.mock.calls.length
    expect(wrapper.get('.rule-generator-form button[type="submit"]').element.disabled).toBe(true)
    await wrapper.get('.rule-generator-form').trigger('submit')
    expect(fetch.mock.calls).toHaveLength(calls)
    if (action === 'edit') await wrapper.get('[title="Edit Bills"]').trigger('click')
    else
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Cancel')
        .trigger('click')
    finish({
      ok: true,
      json: async () => ({
        draft: { name: 'Late result', kind: 'ai', prompt: 'Bills', conditions: [] },
      }),
    })
    await flushPromises()
    expect(wrapper.find('.rule-editor-form').exists()).toBe(action === 'edit')
    expect(wrapper.element.querySelector('[aria-label="Rule name"]')?.value).toBe(
      action === 'edit' ? 'Bills' : undefined,
    )
    expect(store.rules).toHaveLength(1)
  })

  it('requires a tag selection when the generated tag is unresolved', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper, {
      actions: [{ type: 'apply_label', label_id: null }, { type: 'star' }],
    })
    const calls = fetch.mock.calls.length
    const save = wrapper.get('button[type="submit"].btn-primary')
    // The unresolved tag shows an empty picker, and Save waits for a choice.
    expect(wrapper.get('[aria-label="Action 1 tag"]').element.value).toBe('')
    expect(wrapper.get('.snippet-error[role="alert"]').text()).toBe('Choose a label to apply.')
    expect(save.element.disabled).toBe(true)
    await wrapper.get('.rule-editor-form').trigger('submit')
    expect(fetch.mock.calls).toHaveLength(calls)
    await wrapper.get('[aria-label="Action 1 tag"]').setValue('l2')
    expect(wrapper.find('.snippet-error').exists()).toBe(false)
    expect(save.element.disabled).toBe(false)
  })

  it('opens an older draft that still names one action', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper, { actions: undefined, action: 'mark_done', label_id: null })
    expect(wrapper.findAll('.rule-action-name').map((name) => name.text())).toEqual(['Mark done'])
  })

  it('preserves a corrected draft if saving fails', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await wrapper.get('[aria-label="Rule name"]').setValue('My correction')
    fetch.mockResolvedValueOnce({ ok: false, status: 500 })
    await wrapper.get('.rule-editor-form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Failed to save the rule.')
    expect(wrapper.get('[aria-label="Rule name"]').element.value).toBe('My correction')
    expect(store.rules).toHaveLength(1)
  })

  it('keeps a rule opened for editing while an earlier save finishes', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    let finish
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await wrapper.get('.rule-editor-form').trigger('submit')
    await flushPromises()
    await wrapper.get('[title="Edit Bills"]').trigger('click')
    finish({
      ok: true,
      json: async () => ({ rule: { ...FIXTURE_RULES[0], id: 'r2', name: 'Generated rule' } }),
    })
    await flushPromises()
    expect(store.rules).toHaveLength(2)
    expect(wrapper.get('[aria-label="Rule name"]').element.value).toBe('Bills')
    expect(wrapper.get('button[type="submit"].btn-primary').text()).toBe('Save rule')
  })

  it('renders as a full page with grouped navigation and the Account pane', async () => {
    const wrapper = await openView()

    const navItems = wrapper.findAll('.settings-nav-item').map((n) => n.text())
    expect(navItems).toHaveLength(21)
    for (const [i, name] of [
      'Account',
      'Appearance',
      'Notifications',
      'Personalisation',
      'AI Today',
      'Signature',
      'Snippets',
      'Out of office',
      'Senders and screening',
      'Subscriptions',
      'RSS feeds',
      'Labels',
      'Categories',
      'Rules',
      'Email Expiry',
      'Spam',
      'Calendars',
      'Task Labels',
      'Todoist',
      'Templates',
      'Time Management',
    ].entries()) {
      expect(navItems[i]).toContain(name)
    }
    expect(wrapper.findAll('.settings-nav-label').map((label) => label.text())).toEqual([
      'General',
      'Email',
      'Calendar',
      'Tasks',
      'Documents',
    ])
    expect(wrapper.find('.settings-page').exists()).toBe(true)
    expect(wrapper.find('.modal-overlay').exists()).toBe(false)
    expect(wrapper.get('.settings-page-header').text()).toBe('Account')
    expect(wrapper.find('.settings-account-name').text()).toBe('Allister')
    expect(wrapper.find('.settings-account-email').text()).toBe('allisteraall@gmail.com')
    expect(wrapper.find('.label-table').exists()).toBe(false)
  })

  it('sends the old MCP clients address to Automations, MCP Server', async () => {
    const wrapper = await openView()
    const replace = vi.spyOn(router, 'replace')

    await openPane(wrapper, 'mcp-clients')

    expect(replace).toHaveBeenCalledWith('/automations/mcp-server')
    expect(
      wrapper.findAll('.settings-nav-item').some((item) => item.text().includes('MCP clients')),
    ).toBe(false)
  })

  it('filters the grouped navigation by setting name', async () => {
    const wrapper = await openView()

    await wrapper.get('.settings-search input').setValue('rules')

    expect(wrapper.findAll('.settings-nav-label').map((label) => label.text())).toEqual(['Email'])
    expect(
      wrapper.findAll('.settings-nav-item').map((item) => item.find('span:last-child').text()),
    ).toEqual(['Rules'])
  })

  it('opens out-of-office settings from the Email group', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'out-of-office')
    await flushPromises()

    expect(wrapper.get('.settings-page-header').text()).toBe('Out of office')
    expect(wrapper.get('[data-testid="out-of-office-settings"]').text()).toContain(
      'Enable automatic replies',
    )
  })

  it('opens calendar management from the Calendar settings group', async () => {
    const wrapper = await openView()

    await openPane(wrapper, 'calendar')
    await flushPromises()

    expect(wrapper.get('.settings-page-header').text()).toBe('Calendars')
    expect(wrapper.get('#your-calendars-heading').text()).toBe('Your calendars')
    expect(wrapper.text()).toContain('Work')
    expect(wrapper.text()).toContain('Subscriptions')
  })

  it('opens sender screening with its off-default trust explanation', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'senders')
    await flushPromises()
    expect(wrapper.get('.settings-page-header').text()).toBe('Senders and screening')
    expect(wrapper.get('.sender-settings').text()).toContain(
      'Only senders you explicitly Accept are known',
    )
    expect(wrapper.get('.sender-settings input[type="checkbox"]').element.checked).toBe(false)
  })

  it('opens document template management from the Documents settings group', async () => {
    const wrapper = await openView()

    await openPane(wrapper, 'document-templates')
    await flushPromises()

    expect(wrapper.get('.settings-page-header').text()).toBe('Templates')
    expect(wrapper.text()).toContain('Document templates')
    expect(wrapper.text()).toContain('No templates yet')
  })

  it('opens the daily-notes editor from the Documents settings group', async () => {
    const wrapper = await openView()

    await openPane(wrapper, 'daily-notes')
    await flushPromises()

    expect(wrapper.get('.settings-page-header').text()).toBe('Time Management')
    expect(wrapper.text()).toContain('Time Management')
    expect(wrapper.text()).toContain('Today')
  })

  it('shows reminder controls alongside browser and ntfy notifications', async () => {
    const wrapper = await openView()

    await openPane(wrapper, 'notifications')

    // The stub email-summary / to-do / AI-suggestion toggles have been removed.
    const otherToggles = wrapper.findAll(
      '.settings-switch:not(.browser-notifications-switch):not(.ntfy-switch):not(.task-reminders-switch)',
    )
    expect(otherToggles).toHaveLength(0)
    await vi.waitFor(() => expect(wrapper.find('.task-reminders-switch').exists()).toBe(true))
    expect(wrapper.get('[aria-label="Event reminder"]').text()).toContain('10 minutes before')
    expect(wrapper.find('.browser-notifications-switch').exists()).toBe(true)

    const text = wrapper.text()
    expect(text).not.toContain('Email summaries')
    expect(text).not.toContain('To-do reminders')
    expect(text).not.toContain('AI suggestions')

    // Nothing writes the removed preference key anymore.
    expect(localStorage.getItem('cookie-settings-prefs')).toBeNull()
  })

  it('mounts the ntfy form in the Notifications pane', async () => {
    const wrapper = await openView()
    store.userId = 'user-1'

    await openPane(wrapper, 'notifications')
    await flushPromises()

    expect(wrapper.find('.ntfy-switch').exists()).toBe(true)
    expect(wrapper.find('[aria-label="ntfy topic"]').exists()).toBe(true)
  })

  it('persists the theme preference from the Appearance pane', async () => {
    const wrapper = await openView()

    await openPane(wrapper, 'appearance')

    expect(wrapper.get('.settings-section-title').text()).toBe('Theme')
    const rows = wrapper.findAll('.settings-row')
    expect(rows).toHaveLength(2)

    expect(rows[0].get('.settings-row-text span').text()).toBe('Theme')
    const themeSelect = rows[0].find('.settings-select')
    expect(themeSelect.findAll('option').map((o) => [o.element.value, o.text()])).toEqual([
      ['cookie', 'Cookie'],
      ['catppuccin', 'Catppuccin'],
    ])

    await themeSelect.setValue('catppuccin')
    expect(localStorage.getItem('cookie-color-theme')).toBe('catppuccin')
    expect(document.documentElement.getAttribute('data-color-theme')).toBe('catppuccin')

    await themeSelect.setValue('cookie')
    expect(localStorage.getItem('cookie-color-theme')).toBe('cookie')
    expect(document.documentElement.getAttribute('data-color-theme')).toBeNull()

    expect(rows[1].get('.settings-row-text span').text()).toBe('Mode')
    const select = rows[1].find('.settings-select')
    expect(select.exists()).toBe(true)
    const values = select.findAll('option').map((o) => o.element.value)
    expect(values).toEqual(['light', 'dark', 'system'])

    await select.setValue('dark')
    expect(localStorage.getItem('cookie-theme')).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })

  it('switches writing suggestions off and on for this browser', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'signature')

    const toggle = wrapper.get('[data-testid="writing-suggestions-switch"]')
    expect(toggle.element.checked).toBe(true)

    await toggle.setValue(false)
    expect(localStorage.getItem(SMART_COMPOSE_STORAGE_KEY)).toBe('1')

    await toggle.setValue(true)
    expect(localStorage.getItem(SMART_COMPOSE_STORAGE_KEY)).toBeNull()
  })

  it('switches reply coverage off and on for this browser', async () => {
    localStorage.clear()
    const wrapper = await openView()
    await openPane(wrapper, 'signature')

    const toggle = wrapper.get('[data-testid="reply-coverage-switch"]')
    expect(toggle.element.checked).toBe(true)

    await toggle.setValue(false)
    expect(localStorage.getItem(REPLY_COVERAGE_STORAGE_KEY)).toBe('1')

    await toggle.setValue(true)
    expect(localStorage.getItem(REPLY_COVERAGE_STORAGE_KEY)).toBeNull()
  })

  it('saves the personal signature to the account only after Save', async () => {
    localStorage.clear()
    const wrapper = await openView()

    await openPane(wrapper, 'signature')

    const editor = wrapper.findComponent(ComposerEditor)
    expect(editor.exists()).toBe(true)

    editor.vm.$emit('update:modelValue', '<p>Cheers, Allister</p>')
    await wrapper.vm.$nextTick()
    expect(store.signatureHtml).toBe('')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save signature')
      .trigger('click')
    await vi.waitFor(() => expect(store.signatureHtml).toBe('<p>Cheers, Allister</p>'))
    expect(store.signatureHtml).toBe('<p>Cheers, Allister</p>')
    expect(localStorage.getItem('cookie-signature-html')).toBeNull()
    expect(composePreferences.revision).toBe(1)
  })

  it('shows a signature already loaded by App when Settings mounts', async () => {
    store.setComposeOwner('auth0|settings-user')
    store.applyComposePreferences({
      revision: 2,
      signatureHtml: '<p>Already synced</p>',
      snippets: [],
    })
    const wrapper = mountView()
    await openPane(wrapper, 'signature')
    expect(wrapper.findComponent(ComposerEditor).props('modelValue')).toBe('<p>Already synced</p>')
    expect(
      wrapper.findAll('button').find((button) => button.text() === 'Save signature').element
        .disabled,
    ).toBe(true)
  })

  it('keeps a newer signature edit made while the previous save is pending', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'signature')
    const pending = deferComposePut()
    const editor = wrapper.findComponent(ComposerEditor)
    editor.vm.$emit('update:modelValue', '<p>First edit</p>')
    await wrapper.vm.$nextTick()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save signature')
      .trigger('click')
    await vi.waitFor(() => expect(pending.started()).toBe(true))
    editor.vm.$emit('update:modelValue', '<p>Newer edit</p>')
    pending.finish({ revision: 1, signatureHtml: '<p>First edit</p>', snippets: [] })
    await flushPromises()
    expect(store.signatureHtml).toBe('<p>First edit</p>')
    expect(editor.props('modelValue')).toBe('<p>Newer edit</p>')
    expect(
      wrapper.findAll('button').find((button) => button.text() === 'Save signature').element
        .disabled,
    ).toBe(false)
  })

  it('saves a synced compose snippet from the Snippets pane', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'snippets')

    await wrapper.find('.snippet-editor-form > .label-input').setValue('Hello World')
    wrapper
      .findComponent(ComposerEditor)
      .vm.$emit('update:modelValue', '<p>Hello <strong>there</strong></p>')
    await wrapper.find('.snippet-editor-form').trigger('submit')
    await vi.waitFor(() => expect(store.snippets).toHaveLength(1))

    expect(store.snippets).toEqual([
      expect.objectContaining({ name: 'hello-world', html: '<p>Hello <strong>there</strong></p>' }),
    ])
    expect(localStorage.getItem('cookie-compose-snippets')).toBeNull()
    expect(composePreferences.snippets[0].name).toBe('hello-world')
  })

  it('keeps a newer snippet form edit made while a save is pending', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'snippets')
    const pending = deferComposePut()
    const name = wrapper.find('.snippet-editor-form > .label-input')
    const editor = wrapper.findComponent(ComposerEditor)
    await name.setValue('hello')
    editor.vm.$emit('update:modelValue', '<p>First</p>')
    await wrapper.find('.snippet-editor-form').trigger('submit')
    await vi.waitFor(() => expect(pending.started()).toBe(true))
    await name.setValue('goodbye')
    editor.vm.$emit('update:modelValue', '<p>Newer</p>')
    pending.finish({ ...pending.body(), revision: 1 })
    await flushPromises()
    expect(store.snippets[0].name).toBe('hello')
    expect(name.element.value).toBe('goodbye')
    expect(editor.props('modelValue')).toBe('<p>Newer</p>')
  })

  it('updates the created snippet after its body changes during the first save', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'snippets')
    const normalFetch = fetch.getMockImplementation()
    const pending = deferComposePut()
    const name = wrapper.find('.snippet-editor-form > .label-input')
    const editor = wrapper.findComponent(ComposerEditor)
    await name.setValue('hello')
    editor.vm.$emit('update:modelValue', '<p>First</p>')
    await wrapper.find('.snippet-editor-form').trigger('submit')
    await vi.waitFor(() => expect(pending.started()).toBe(true))

    editor.vm.$emit('update:modelValue', '<p>Changed while saving</p>')
    const createdId = pending.body().snippets[0].id
    pending.finish({ ...pending.body(), revision: 1 })
    await flushPromises()
    fetch.mockImplementation(normalFetch)

    expect(name.element.value).toBe('hello')
    expect(editor.props('modelValue')).toBe('<p>Changed while saving</p>')
    await wrapper.find('.snippet-editor-form').trigger('submit')
    await vi.waitFor(() => expect(store.composePreferencesRevision).toBe(2))
    expect(store.snippets).toEqual([
      { id: createdId, name: 'hello', html: '<p>Changed while saving</p>' },
    ])
    expect(wrapper.find('.snippet-error').exists()).toBe(false)
  })

  it('does not assign a saved snippet ID to a newer AI draft', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'snippets')
    const normalFetch = fetch.getMockImplementation()
    fetch.mockImplementation((url, options) => {
      if (url === `${AI_API_URL}/compose`)
        return Promise.resolve({
          ok: true,
          json: async () => ({ snippet: { name: 'fresh', text: 'AI draft' } }),
        })
      return normalFetch(url, options)
    })
    const pending = deferComposePut()
    const name = wrapper.find('.snippet-editor-form > .label-input')
    await name.setValue('hello')
    wrapper.findComponent(ComposerEditor).vm.$emit('update:modelValue', '<p>First</p>')
    await wrapper.find('.snippet-editor-form').trigger('submit')
    await vi.waitFor(() => expect(pending.started()).toBe(true))

    await wrapper.find('.snippet-ai-row input').setValue('Draft something different')
    await wrapper.find('.snippet-ai-row button').trigger('click')
    await vi.waitFor(() => expect(name.element.value).toBe('fresh'))
    const createdId = pending.body().snippets[0].id
    pending.finish({ ...pending.body(), revision: 1 })
    await flushPromises()
    fetch.mockImplementation(normalFetch)

    expect(wrapper.find('.snippet-editor-form button[type="submit"]').text()).toBe('Add snippet')
    await wrapper.find('.snippet-editor-form').trigger('submit')
    await vi.waitFor(() => expect(store.composePreferencesRevision).toBe(2))
    expect(store.snippets).toHaveLength(2)
    expect(store.snippets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: createdId, name: 'hello' }),
        expect.objectContaining({ name: 'fresh' }),
      ]),
    )
  })

  it('offers a reviewed import and clears only the selected old key after saving', async () => {
    localStorage.setItem('cookie-signature-html', '<p>Old signature</p>')
    localStorage.setItem(
      'cookie-compose-snippets',
      JSON.stringify([{ id: 'old', name: 'greeting', html: '<p>Hello</p>' }]),
    )
    const wrapper = await openView()
    await openPane(wrapper, 'signature')
    expect(wrapper.find('.settings-legacy-import').text()).toContain('Old signature')
    expect(store.signatureHtml).toBe('')
    await wrapper.find('.settings-legacy-option input').setValue(true)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Import selected values')
      .trigger('click')
    await vi.waitFor(() => expect(store.signatureHtml).toBe('<p>Old signature</p>'))
    expect(localStorage.getItem('cookie-signature-html')).toBeNull()
    expect(localStorage.getItem('cookie-compose-snippets')).not.toBeNull()
    expect(store.snippets).toEqual([])
  })

  it('clears only the legacy key selected when a delayed import began', async () => {
    localStorage.setItem('cookie-signature-html', '<p>Old signature</p>')
    localStorage.setItem(
      'cookie-compose-snippets',
      JSON.stringify([{ id: 'old', name: 'greeting', html: '<p>Hello</p>' }]),
    )
    const wrapper = await openView()
    await openPane(wrapper, 'signature')
    const pending = deferComposePut()
    const choices = wrapper.findAll('.settings-legacy-option input')
    await choices[0].setValue(true)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Import selected values')
      .trigger('click')
    await vi.waitFor(() => expect(pending.started()).toBe(true))
    await choices[0].setValue(false)
    await choices[1].setValue(true)
    pending.finish({ ...pending.body(), revision: 1 })
    await flushPromises()
    expect(localStorage.getItem('cookie-signature-html')).toBeNull()
    expect(localStorage.getItem('cookie-compose-snippets')).not.toBeNull()
    expect(store.snippets).toEqual([])
  })

  it('discards an AI snippet result after switching accounts', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'snippets')
    const baseFetch = fetch.getMockImplementation()
    let completeAi
    fetch.mockImplementation((url, options) => {
      if (url === `${AI_API_URL}/compose`)
        return new Promise((resolve) => {
          completeAi = resolve
        })
      return baseFetch(url, options)
    })
    await wrapper.find('.snippet-ai-row input').setValue('Draft a greeting')
    await wrapper.find('.snippet-ai-row button').trigger('click')
    await vi.waitFor(() => expect(completeAi).toBeTypeOf('function'))
    authUser.value = { ...authUser.value, sub: 'auth0|another-user' }
    await wrapper.vm.$nextTick()
    completeAi({ ok: true, json: async () => ({ snippet: { name: 'late', text: 'Private' } }) })
    await flushPromises()
    expect(wrapper.find('.snippet-ai-row input').element.value).toBe('')
    expect(wrapper.find('.snippet-editor-form > .label-input').element.value).toBe('')
    expect(store.composeOwnerSub).toBe('auth0|another-user')
  })

  it('keeps the signature draft visible when another browser saved a newer revision', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'signature')
    const baseFetch = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) => {
      if (url === `${EMAILS_API_URL}/emails/compose-preferences` && options?.method === 'PUT') {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            error: 'Conflict',
            current: { revision: 1, signatureHtml: '<p>Other browser</p>', snippets: [] },
          }),
        }
      }
      return baseFetch(url, options)
    })
    const editor = wrapper.findComponent(ComposerEditor)
    editor.vm.$emit('update:modelValue', '<p>My unsaved draft</p>')
    await wrapper.vm.$nextTick()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save signature')
      .trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Save my draft over latest'))
    expect(editor.props('modelValue')).toBe('<p>My unsaved draft</p>')
    expect(store.signatureHtml).toBe('<p>Other browser</p>')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Use latest')
      .trigger('click')
    expect(editor.props('modelValue')).toBe('<p>Other browser</p>')
  })

  it('requests browser permission and enables new-mail notifications for the current user', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted')
    vi.stubGlobal('Notification', { permission: 'default', requestPermission })
    const wrapper = await openView()
    store.userId = '11111111-1111-1111-1111-111111111111'

    await openPane(wrapper, 'notifications')
    await wrapper.find('.browser-notifications-switch').setValue(true)
    await vi.waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1))

    expect(wrapper.find('.browser-notifications-switch').element.checked).toBe(true)
    expect(
      JSON.parse(
        localStorage.getItem('cookie-browser-notifications:11111111-1111-1111-1111-111111111111'),
      ),
    ).toEqual({ enabled: true })
    expect(wrapper.find('.browser-notifications-status').text()).toContain('sender and subject')
  })

  it('keeps browser notifications off when permission is denied', async () => {
    const requestPermission = vi.fn().mockImplementation(async () => {
      Notification.permission = 'denied'
      return 'denied'
    })
    vi.stubGlobal('Notification', { permission: 'default', requestPermission })
    const wrapper = await openView()
    store.userId = '11111111-1111-1111-1111-111111111111'

    await openPane(wrapper, 'notifications')
    await wrapper.find('.browser-notifications-switch').setValue(true)
    await vi.waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1))

    expect(wrapper.find('.browser-notifications-switch').element.checked).toBe(false)
    expect(wrapper.find('.browser-notifications-switch').element.disabled).toBe(true)
    expect(wrapper.find('.browser-notifications-status').text()).toContain('blocked')
  })

  describe('Spam pane', () => {
    it('sits in the Email group and shows the stored retention', async () => {
      const wrapper = await openView()

      const emailGroup = wrapper
        .findAll('.settings-nav-group')
        .find((group) => group.text().includes('Email'))
      expect(emailGroup.text()).toContain('Spam')

      await openPane(wrapper, 'spam')
      await vi.waitFor(() => expect(store.spamRetentionLoaded).toBe(true))
      const pane = wrapper.find('[data-testid="spam-section"]')
      expect(pane.exists()).toBe(true)
      expect(pane.text()).toContain('Delete spam and blocked mail automatically')
      expect(pane.find('input[type="number"]').element.value).toBe('30')
      expect(pane.find('button[type="submit"]').attributes('disabled')).toBeDefined()
    })

    it('saves a new retention and confirms it', async () => {
      const wrapper = await openView()
      await openPane(wrapper, 'spam')
      await vi.waitFor(() => expect(store.spamRetentionLoaded).toBe(true))
      const pane = wrapper.find('[data-testid="spam-section"]')
      fetch.mockImplementation(async () => ({
        ok: true,
        json: async () => ({ spamRetentionDays: 14, defaultDays: 30, minDays: 1, maxDays: 365 }),
      }))

      await pane.find('input[type="number"]').setValue('14')
      expect(pane.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
      await pane.find('form').trigger('submit')
      await flushPromises()

      expect(fetch).toHaveBeenCalledWith(
        `${EMAILS_API_URL}/emails/spam-retention`,
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ spamRetentionDays: 14 }),
        }),
      )
      expect(store.spamRetentionDays).toBe(14)
      expect(useToastStore().toasts.at(-1).message).toBe(
        'Spam and blocked mail will be deleted after 14 days.',
      )
    })

    it('refuses an out-of-range value without calling the server', async () => {
      const wrapper = await openView()
      await openPane(wrapper, 'spam')
      await vi.waitFor(() => expect(store.spamRetentionLoaded).toBe(true))
      const pane = wrapper.find('[data-testid="spam-section"]')
      fetch.mockClear()

      await pane.find('input[type="number"]').setValue('0')
      await pane.find('form').trigger('submit')
      await flushPromises()

      expect(pane.find('[role="alert"]').text()).toBe('Enter a whole number of days from 1 to 365.')
      expect(fetch).not.toHaveBeenCalled()
      expect(store.spamRetentionDays).toBe(30)
    })
  })

  it('lists labels with colors and descriptions in the Labels pane', async () => {
    const wrapper = await openView()
    await openLabelsPane(wrapper)

    const rows = wrapper.findAll('.label-table-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].find('.ni-label-pill').text()).toBe('Finance')
    expect(rows[0].find('.label-description').text()).toBe('Bills')
    expect(rows[1].find('.label-description').text()).toBe('—')
    expect(rows[0].find('.label-auto-tag-switch').element.checked).toBe(true)
    expect(rows[1].find('.label-auto-tag-switch').element.checked).toBe(false)
  })

  it('updates whether a label can be auto-tagged', async () => {
    const wrapper = await openView()
    await openLabelsPane(wrapper)
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ label: {} }) })

    await wrapper.findAll('.label-auto-tag-switch')[1].setValue(true)

    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'l2', auto_apply: true }),
        signal: expect.any(AbortSignal),
      }),
    )
    expect(store.labels[1].auto_apply).toBe(true)
  })

  it('renames a user label inline', async () => {
    const wrapper = await openView()
    await openLabelsPane(wrapper)
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ label: { ...FIXTURE_LABELS[0], name: 'Money' } }),
    })

    await wrapper.find('.label-edit-btn').trigger('click')
    const input = wrapper.find('.label-rename-input')
    expect(input.element.value).toBe('Finance')
    await input.setValue('Money')
    await input.trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() =>
      expect(store.labels.find((label) => label.id === 'l1')?.name).toBe('Money'),
    )
    await wrapper.vm.$nextTick()

    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/labels`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'l1', name: 'Money' }),
      signal: expect.any(AbortSignal),
    })
    expect(wrapper.find('.label-rename-input').exists()).toBe(false)
    expect(wrapper.findAll('.ni-label-pill').some((pill) => pill.text() === 'Money')).toBe(true)
  })

  it('creates a label from the form and resets it', async () => {
    const wrapper = await openView()
    await openLabelsPane(wrapper)

    fetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        label: {
          id: 'l3',
          name: 'Receipts',
          color: '#1a73e8',
          kind: 'user',
          description: null,
          message_count: 0,
        },
      }),
    })

    await wrapper.find('.label-input').setValue('Receipts')
    await wrapper.find('.label-create-form').trigger('submit')
    await vi.waitFor(() => expect(store.labels).toHaveLength(3))
    await wrapper.vm.$nextTick()

    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/labels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Receipts', color: '#1a73e8', description: '' }),
      signal: expect.any(AbortSignal),
    })
    expect(wrapper.findAll('.label-table-row')).toHaveLength(3)
    expect(wrapper.find('.label-input').element.value).toBe('')
  })

  it('deletes a label from its row', async () => {
    const wrapper = await openView()
    await openLabelsPane(wrapper)

    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
    await wrapper.find('.label-delete-btn').trigger('click')
    await vi.waitFor(() => expect(store.labels).toHaveLength(1))

    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/labels`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'l1' }),
      signal: expect.any(AbortSignal),
    })
  })

  it('opens the Task Labels pane under Tasks', async () => {
    const wrapper = mountView()
    await openPane(wrapper, 'task-labels')
    await flushPromises()

    expect(wrapper.find('.task-label-settings').exists()).toBe(true)
    expect(wrapper.get('.task-label-settings .settings-section-title').text()).toBe('Task labels')
  })

  it('lists, creates and edits single-value Categories', async () => {
    const wrapper = await openView()
    await openPane(wrapper, 'categories')

    expect(wrapper.find('.ni-category-pill').text()).toBe('Projects')
    expect(wrapper.find('.label-description').text()).toBe('Active work')

    fetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        category: {
          id: 'c2',
          name: 'Clients',
          color: '#1a73e8',
          description: null,
          message_count: 0,
        },
      }),
    })
    await wrapper.find('input[placeholder="Category name"]').setValue('Clients')
    await wrapper.find('.category-settings .label-create-form').trigger('submit')
    await vi.waitFor(() => expect(store.categories).toHaveLength(2))

    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        category: {
          ...FIXTURE_CATEGORIES[0],
          name: 'Building projects',
          description: 'Current construction work',
        },
      }),
    })
    await wrapper.get('[title="Edit Projects"]').trigger('click')
    const name = wrapper.get('[aria-label="Edit name for Projects"]')
    const description = wrapper.get('[aria-label="Edit description for Projects"]')
    expect(description.element.value).toBe('Active work')
    await name.setValue('Building projects')
    await description.setValue('Current construction work')
    await description.trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() =>
      expect(store.categories.find((category) => category.id === 'c1')?.name).toBe(
        'Building projects',
      ),
    )

    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/categories`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'c1',
        name: 'Building projects',
        description: 'Current construction work',
      }),
      signal: expect.any(AbortSignal),
    })
    expect(wrapper.find('.label-description').text()).toBe('Current construction work')
  })

  it('lists rules with their target label and condition summary', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)

    const rows = wrapper.findAll('.rule-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].find('.rule-row-name').text()).toBe('Bills')
    expect(rows[0].find('.ni-label-pill').text()).toBe('Tag Finance')
    expect(rows[0].find('.rule-row-summary').text()).toContain('Subject contains "invoice"')
    expect(rows[0].find('input[type="checkbox"]').element.checked).toBe(true)
  })

  it('rules list shows "Tag Receipts · Star · Push"', async () => {
    const baseFetch = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) => {
      if (url === `${LABELS_API_URL}/labels/rules`) {
        return Response.json({
          rules: [
            {
              ...FIXTURE_RULES[0],
              label_id: 'l3',
              actions: [
                { type: 'apply_label', label_id: 'l3' },
                { type: 'star' },
                { type: 'send_push' },
              ],
            },
          ],
        })
      }
      if (String(url).split('?')[0] === `${LABELS_API_URL}/labels`) {
        return Response.json({
          labels: [...FIXTURE_LABELS, { ...FIXTURE_LABELS[0], id: 'l3', name: 'Receipts' }],
        })
      }
      return baseFetch(url, options)
    })
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await vi.waitFor(() =>
      expect(wrapper.get('.rule-row .ni-label-pill').text()).toBe('Tag Receipts · Star · Push'),
    )
  })

  it('a rule whose only tag was deleted shows "No actions"', async () => {
    const baseFetch = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) => {
      if (url === `${LABELS_API_URL}/labels/rules`) {
        // Deleting the label nulled the mirror and removed the action row.
        return Response.json({ rules: [{ ...FIXTURE_RULES[0], label_id: null, actions: [] }] })
      }
      return baseFetch(url, options)
    })
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await vi.waitFor(() =>
      expect(wrapper.get('.rule-row .ni-label-pill').text()).toBe('No actions'),
    )
  })

  it('editing a legacy rule shows its single action', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    // FIXTURE_RULES[0] predates actions: only action/label_id.
    await wrapper.get('[title="Edit Bills"]').trigger('click')
    expect(wrapper.findAll('.rule-action-name').map((name) => name.text())).toEqual(['Add tag'])
    expect(wrapper.get('[aria-label="Action 1 tag"]').element.value).toBe('l1')
  })

  it('loads categories for the category picker and sorts them by name', async () => {
    const baseFetch = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) =>
      String(url).split('?')[0] === `${LABELS_API_URL}/categories`
        ? Response.json({
            categories: [
              { id: 'c2', name: 'Work' },
              { id: 'c1', name: 'Projects' },
            ],
          })
        : baseFetch(url, options),
    )
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await wrapper.get('[aria-label="Add action"]').setValue('set_category')
    expect(
      wrapper
        .findAll('[aria-label="Action 2 category"] option')
        .filter((option) => option.element.value)
        .map((option) => option.text()),
    ).toEqual(['Projects', 'Work'])
  })

  it('loads categories on the Rules pane', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await vi.waitFor(() => expect(store.categories).toHaveLength(1))
    expect(wrapper.exists()).toBe(true)
  })

  it('warns when a rule sets an expiry type that is off in Email expiry', async () => {
    const baseFetch = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) => {
      if (url === `${EMAILS_API_URL}/emails/expiry`) {
        return Response.json({
          expiry: {
            code: { enabled: false, days: 1 },
            promotion: { enabled: true, days: 14 },
            other: { enabled: false, days: 3 },
          },
          minDays: 1,
          maxDays: 365,
        })
      }
      return baseFetch(url, options)
    })
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await wrapper.get('[aria-label="Add action"]').setValue('set_expiry')
    await wrapper.get('[aria-label="Action 2 expiry type"]').setValue('other')
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(
        "Short-lived expiry is off in Settings → Email expiry, so this won't delete anything.",
      ),
    )
    expect(
      fetch.mock.calls.filter(([url]) => url === `${EMAILS_API_URL}/emails/expiry`),
    ).toHaveLength(1)
  })

  it('reads Email expiry again each time a draft gains an expiry', async () => {
    const baseFetch = fetch.getMockImplementation()
    let otherEnabled = false
    fetch.mockImplementation(async (url, options) => {
      if (url === `${EMAILS_API_URL}/emails/expiry`) {
        return Response.json({
          expiry: {
            code: { enabled: true, days: 1 },
            promotion: { enabled: true, days: 14 },
            other: { enabled: otherEnabled, days: 3 },
          },
          minDays: 1,
          maxDays: 365,
        })
      }
      return baseFetch(url, options)
    })
    const warning =
      "Short-lived expiry is off in Settings → Email expiry, so this won't delete anything."
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await wrapper.get('[aria-label="Add action"]').setValue('set_expiry')
    await wrapper.get('[aria-label="Action 2 expiry type"]').setValue('other')
    await vi.waitFor(() => expect(wrapper.text()).toContain(warning))

    // The owner turns Short-lived expiry on elsewhere, then adds the expiry again.
    otherEnabled = true
    await wrapper.get('[aria-label="Remove action 2"]').trigger('click')
    await wrapper.get('[aria-label="Add action"]').setValue('set_expiry')
    await wrapper.get('[aria-label="Action 2 expiry type"]').setValue('other')
    await vi.waitFor(() =>
      expect(
        fetch.mock.calls.filter(([url]) => url === `${EMAILS_API_URL}/emails/expiry`),
      ).toHaveLength(2),
    )
    await flushPromises()
    expect(wrapper.text()).not.toContain(warning)
  })

  it('reads Email expiry again when a new draft replaces one that also has an expiry', async () => {
    const baseFetch = fetch.getMockImplementation()
    let otherEnabled = false
    fetch.mockImplementation(async (url, options) => {
      if (url === `${EMAILS_API_URL}/emails/expiry`) {
        return Response.json({
          expiry: {
            code: { enabled: true, days: 1 },
            promotion: { enabled: true, days: 14 },
            other: { enabled: otherEnabled, days: 3 },
          },
          minDays: 1,
          maxDays: 365,
        })
      }
      return baseFetch(url, options)
    })
    const warning =
      "Short-lived expiry is off in Settings → Email expiry, so this won't delete anything."
    const expiryDraft = {
      actions: [
        { type: 'apply_label', label_id: 'l1' },
        { type: 'set_expiry', expiry_type: 'other' },
      ],
    }
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper, expiryDraft)
    await vi.waitFor(() => expect(wrapper.text()).toContain(warning))

    // Short-lived expiry is turned on elsewhere; a fresh draft also sets expiry.
    otherEnabled = true
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Back to description')
      .trigger('click')
    await generateRule(wrapper, expiryDraft)
    await vi.waitFor(() =>
      expect(
        fetch.mock.calls.filter(([url]) => url === `${EMAILS_API_URL}/emails/expiry`),
      ).toHaveLength(2),
    )
    await flushPromises()
    expect(wrapper.text()).not.toContain(warning)
  })

  it('lists each action and Paper Trail under each preview match', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await vi.dynamicImportSettled()
    await wrapper.get('[aria-label="Add action"]').setValue('set_expiry')
    // Adding an expiry reads the owner's Email expiry settings first.
    await flushPromises()
    fetch.mockResolvedValueOnce(
      Response.json({
        total: 2,
        affected: 2,
        matches: [
          {
            id: 'm1',
            sentAt: '2026-03-01T10:00:00Z',
            fromAddress: 'a@example.test',
            subject: 'Receipt',
            alreadyApplied: false,
            paper_trail: true,
          },
          {
            id: 'm2',
            sentAt: '2026-03-01T10:00:00Z',
            fromAddress: 'b@example.test',
            subject: 'Sale',
            alreadyApplied: false,
            paper_trail: false,
          },
        ],
      }),
    )
    await wrapper.get('.sim-header button').trigger('click')
    await vi.waitFor(() => expect(wrapper.findAll('.rule-simulator li')).toHaveLength(2))
    const [first, second] = wrapper.findAll('.rule-simulator li')
    expect(first.findAll('.sim-action').map((action) => action.text())).toEqual([
      'Tag Finance',
      'Expire as promotion',
    ])
    expect(first.text()).toContain("won't expire: Paper Trail")
    expect(second.text()).not.toContain('Paper Trail')
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).actions).toEqual([
      { type: 'apply_label', label_id: 'l1' },
      { type: 'set_expiry', expiry_type: 'promotion' },
    ])
  })

  it('aborts a stale preview and ignores late replies after changes to the draft or account', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await vi.dynamicImportSettled()
    let finish
    const preview = () => wrapper.get('.sim-header button').trigger('click')
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await preview()
    await vi.waitFor(() => expect(finish).toBeDefined())
    const [url, options] = fetch.mock.calls.at(-1)
    expect(url).toBe(`${LABELS_API_URL}/labels/rules/preview`)
    expect(options.signal.aborted).toBe(false)
    await wrapper.get('[aria-label="Condition 1 value"]').setValue('new draft')
    expect(options.signal.aborted).toBe(true)

    fetch.mockResolvedValueOnce(Response.json({ total: 0, affected: 0, matches: [] }))
    await preview()
    await vi.waitFor(() => expect(wrapper.get('.sim-summary').text()).toBe('No matching emails.'))
    finish(Response.json({ total: 5, affected: 5, matches: [] }))
    await flushPromises()
    expect(wrapper.get('.sim-summary').text()).toBe('No matching emails.')
    const pending = Promise.withResolvers()
    fetch.mockReturnValueOnce(pending.promise)
    await preview()
    await flushPromises()
    const { signal } = fetch.mock.calls.at(-1)[1]
    store.composeGeneration++
    await flushPromises()
    expect(signal.aborted).toBe(true)
    pending.resolve(Response.json({ total: 5, affected: 5, matches: [] }))
    await flushPromises()
    expect(wrapper.find('.rule-editor-form').exists()).toBe(false)
  })

  it('keeps the original totals while paging matching emails without saving', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)
    await vi.dynamicImportSettled()
    const first = {
      id: 'm1',
      sentAt: '2026-03-01T10:00:00.123456Z',
      fromAddress: 'billing@example.test',
      subject: 'March invoice',
      alreadyApplied: true,
    }
    const second = { ...first, id: 'm2', subject: 'February invoice', alreadyApplied: false }
    fetch.mockResolvedValueOnce(
      Response.json({ matches: [first], nextCursor: 'next', total: 2, affected: 1 }),
    )
    await wrapper.get('.sim-header button').trigger('click')
    await vi.waitFor(() => expect(wrapper.findAll('.rule-simulator li')).toHaveLength(1))
    fetch.mockResolvedValueOnce(Response.json({ matches: [second], nextCursor: null }))
    await wrapper.get('.rule-simulator > button').trigger('click')
    await vi.waitFor(() => expect(wrapper.findAll('.rule-simulator li')).toHaveLength(2))
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).after).toBe('next')
    expect(wrapper.get('.sim-summary').text()).toBe('2 matching emails · 1 would change')
    expect(wrapper.find('.rule-simulator > button').exists()).toBe(false)
    expect(store.rules).toHaveLength(1)
  })

  it('switches a rule to mark_done and drops its tag', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)

    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        rule: {
          ...FIXTURE_RULES[0],
          action: 'mark_done',
          label_id: null,
          actions: [{ type: 'mark_done' }],
        },
      }),
    })

    await wrapper.find('.rule-row .ni-action-btn').trigger('click')
    await wrapper.get('[aria-label="Add action"]').setValue('mark_done')
    await wrapper.get('[aria-label="Remove action 1"]').trigger('click')
    expect(wrapper.text()).toContain('Matching mail will be archived and marked read.')
    await wrapper.find('.rule-editor-form').trigger('submit')

    await vi.waitFor(() => expect(store.rules[0].action).toBe('mark_done'))

    const [url, options] = fetch.mock.calls.at(-1)
    expect(url).toBe(`${LABELS_API_URL}/labels/rules`)
    expect(options.method).toBe('PATCH')
    expect(JSON.parse(options.body)).toEqual({
      id: 'r1',
      name: 'Bills',
      kind: 'conditions',
      match_type: 'all',
      conditions: [{ id: 'c1', field: 'subject', operator: 'contains', value: 'invoice' }],
      actions: [{ type: 'mark_done' }],
      time_zone: expect.any(String),
    })
  })

  it('toggles whether a rule is enabled', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ rule: { ...FIXTURE_RULES[0], enabled: false } }),
    })

    await wrapper.find('.rule-row input[type="checkbox"]').setValue(false)

    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels/rules`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'r1', enabled: false }),
        signal: expect.any(AbortSignal),
      }),
    )
    expect(store.rules[0].enabled).toBe(false)
  })

  it('creates a rule from the form and resets it', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)

    fetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        rule: {
          id: 'r2',
          name: 'Newsletters',
          action: 'apply_label',
          label_id: 'l2',
          match_type: 'all',
          enabled: true,
          conditions: [{ field: 'from', operator: 'contains', value: 'news@', position: 0 }],
        },
      }),
    })

    await wrapper.find('.rule-editor-form > input.label-input').setValue('Newsletters')
    await wrapper.find('.rule-condition-row select').setValue('from')
    await wrapper.find('.rule-condition-row input.label-input').setValue('news@')
    await wrapper.get('[aria-label="Action 1 tag"]').setValue('l2')
    await wrapper.get('[aria-label="Add action"]').setValue('star')
    await wrapper.get('[aria-label="Add action"]').setValue('send_push')
    await wrapper.find('.rule-editor-form').trigger('submit')

    await vi.waitFor(() => expect(store.rules).toHaveLength(2))

    const [url, options] = fetch.mock.calls.at(-1)
    expect(url).toBe(`${LABELS_API_URL}/labels/rules`)
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({
      name: 'Newsletters',
      kind: 'conditions',
      match_type: 'all',
      conditions: [{ field: 'from', operator: 'contains', value: 'news@' }],
      actions: [{ type: 'apply_label', label_id: 'l2' }, { type: 'star' }, { type: 'send_push' }],
      time_zone: expect.any(String),
    })
    expect(wrapper.find('.rule-editor-form').exists()).toBe(false)
  })

  it('creates a Cookie AI rule from a plain-language prompt', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper, { kind: 'ai', prompt: 'Shop receipts', conditions: [] })

    fetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        rule: {
          id: 'r2',
          name: 'Receipts',
          kind: 'ai',
          prompt: 'Receipts and order confirmations from online shops',
          action: 'apply_label',
          label_id: 'l2',
          match_type: 'all',
          enabled: true,
          conditions: [],
        },
      }),
    })

    await wrapper.find('.rule-editor-form > input.label-input').setValue('Receipts')
    expect(wrapper.find('.rule-condition-row').exists()).toBe(false)
    await wrapper
      .find('[aria-label="AI prompt"]')
      .setValue('Receipts and order confirmations from online shops')
    await wrapper.get('[aria-label="Action 1 tag"]').setValue('l2')
    await wrapper.find('.rule-editor-form').trigger('submit')

    await vi.waitFor(() => expect(store.rules).toHaveLength(2))

    const [, options] = fetch.mock.calls.at(-1)
    expect(JSON.parse(options.body)).toEqual({
      name: 'Receipts',
      kind: 'ai',
      prompt: 'Receipts and order confirmations from online shops',
      actions: [{ type: 'apply_label', label_id: 'l2' }],
      time_zone: expect.any(String),
    })
    const row = wrapper.findAll('.rule-row').find((node) => node.text().includes('Receipts'))
    expect(row.find('.rule-row-summary').text()).toContain(
      'Cookie AI: "Receipts and order confirmations from online shops"',
    )
  })

  it('refuses to save an AI rule with an empty prompt', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper, { kind: 'ai', prompt: 'Shop receipts', conditions: [] })
    const calls = fetch.mock.calls.length

    await wrapper.get('[aria-label="AI prompt"]').setValue('')
    await wrapper.get('[aria-label="Action 1 tag"]').setValue('l2')
    await wrapper.find('.rule-editor-form').trigger('submit')

    expect(wrapper.find('.snippet-error').text()).toBe('Describe the mail this rule should catch.')
    expect(fetch.mock.calls).toHaveLength(calls)
  })

  it('creates a mark_done rule without a label', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)
    await generateRule(wrapper)

    fetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        rule: {
          id: 'r2',
          name: 'Spam',
          action: 'mark_done',
          label_id: null,
          match_type: 'all',
          enabled: true,
          conditions: [{ field: 'from', operator: 'contains', value: 'noreply@', position: 0 }],
        },
      }),
    })

    await wrapper.find('.rule-editor-form > input.label-input').setValue('Spam')
    await wrapper.find('.rule-condition-row select').setValue('from')
    await wrapper.find('.rule-condition-row input.label-input').setValue('noreply@')
    await wrapper.get('[aria-label="Add action"]').setValue('mark_done')
    await wrapper.get('[aria-label="Remove action 1"]').trigger('click')
    await wrapper.find('.rule-editor-form').trigger('submit')

    await vi.waitFor(() => expect(store.rules).toHaveLength(2))

    const [, options] = fetch.mock.calls.at(-1)
    expect(JSON.parse(options.body)).toEqual({
      name: 'Spam',
      kind: 'conditions',
      match_type: 'all',
      conditions: [{ field: 'from', operator: 'contains', value: 'noreply@' }],
      actions: [{ type: 'mark_done' }],
      time_zone: expect.any(String),
    })
  })

  it('deletes a rule from its row', async () => {
    const wrapper = await openView()
    await openRulesPane(wrapper)

    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
    await wrapper.find('.rule-row .label-delete-btn').trigger('click')
    await vi.waitFor(() => expect(store.rules).toHaveLength(0))

    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'r1' }),
      signal: expect.any(AbortSignal),
    })
  })

  it('keeps the link back to Mail when Today is the default', async () => {
    const wrapper = await openView()

    expect(wrapper.get('.settings-back-link').attributes('href')).toBe('/inbox')
  })

  describe('Personalisation pane', () => {
    beforeEach(() => {
      // Preloaded preferences belong to the account initialized by App before this route mounts.
      store.setComposeOwner(authUser.value.sub)
    })

    async function openPersonalisationPane(wrapper) {
      await openPane(wrapper, 'personalisation')
    }

    it('lists the stored topics and explains what they affect', async () => {
      store.interests = ['Cloudflare Workers', 'Postgres']
      store.interestsLoaded = true

      const wrapper = await openView()
      await openPersonalisationPane(wrapper)

      const section = wrapper.get('[data-testid="personalisation-section"]')
      expect(section.text()).toContain('UK headlines are never filtered')
      const chips = wrapper
        .get('[data-testid="interest-chips"]')
        .findAll('.interest-chip > span:first-child')
      expect(chips.map((c) => c.text())).toEqual(['Cloudflare Workers', 'Postgres'])
    })

    it('defaults GitHub personalisation off and saves an opt-in', async () => {
      store.interestsLoaded = true
      store.interests = ['Rust']
      const save = vi.spyOn(store, 'saveInterests').mockImplementation(async (_, enabled) => {
        store.personaliseGithub = enabled
        return store.interests
      })
      const wrapper = await openView()
      await openPersonalisationPane(wrapper)
      const checkbox = wrapper.get('[data-testid="personalisation-section"] input[type="checkbox"]')
      expect(checkbox.element.checked).toBe(false)
      await checkbox.setValue(true)
      await flushPromises()
      expect(save).toHaveBeenCalledWith(['Rust'], true)
      expect(checkbox.element.checked).toBe(true)
      save.mockRejectedValue(new Error('offline'))
      await checkbox.setValue(false)
      await flushPromises()
      expect(checkbox.element.checked).toBe(true)
    })

    it('adds a topic and persists the whole list', async () => {
      store.interests = ['Postgres']
      store.interestsLoaded = true
      const saveInterests = vi.spyOn(store, 'saveInterests').mockResolvedValue(['Postgres', 'Vue'])

      const wrapper = await openView()
      await openPersonalisationPane(wrapper)
      await wrapper.get('.interest-add input').setValue('Vue')
      await wrapper.get('.interest-add').trigger('submit')
      await flushPromises()

      expect(saveInterests).toHaveBeenCalledWith(['Postgres', 'Vue'], false)
    })

    it('refuses a duplicate without calling the API', async () => {
      store.interests = ['Vue']
      store.interestsLoaded = true
      const saveInterests = vi.spyOn(store, 'saveInterests')

      const wrapper = await openView()
      await openPersonalisationPane(wrapper)
      await wrapper.get('.interest-add input').setValue('vue')
      await wrapper.get('.interest-add').trigger('submit')
      await flushPromises()

      expect(saveInterests).not.toHaveBeenCalled()
      expect(wrapper.get('.snippet-error').text()).toContain('Already on the list')
    })

    it('removes a topic', async () => {
      store.interests = ['Vue', 'Postgres']
      store.interestsLoaded = true
      const saveInterests = vi.spyOn(store, 'saveInterests').mockResolvedValue(['Postgres'])

      const wrapper = await openView()
      await openPersonalisationPane(wrapper)
      await wrapper.get('.interest-chip .interest-remove').trigger('click')
      await flushPromises()

      expect(saveInterests).toHaveBeenCalledWith(['Postgres'], false)
    })

    it('reports a failed save', async () => {
      store.interests = []
      store.interestsLoaded = true
      vi.spyOn(store, 'saveInterests').mockRejectedValue(new Error('boom'))

      const wrapper = await openView()
      await openPersonalisationPane(wrapper)
      await wrapper.get('.interest-add input').setValue('Vue')
      await wrapper.get('.interest-add').trigger('submit')
      await flushPromises()

      expect(wrapper.get('.snippet-error').text()).toContain('Could not save')
    })
  })
})
