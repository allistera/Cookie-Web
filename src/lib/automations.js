// The Automations app's pages, in sidebar order. The first is the app's home
// (/automations); the others sit at /automations/<id>.
export const AUTOMATION_SECTIONS = [
  { id: 'dashboard', label: 'Dashboard', icon: 'grid_view' },
  { id: 'connections', label: 'Connections', icon: 'link' },
  { id: 'mcp-server', label: 'MCP Server', icon: 'code' },
  { id: 'templates', label: 'Templates', icon: 'content_copy' },
  { id: 'chat', label: 'Chat', icon: 'chat_bubble' },
]

// Reached from the sidebar's Create Automation button rather than a nav row.
export const NEW_AUTOMATION_SECTION = { id: 'new', label: 'Create Automation' }

// One automation's settings, reached from its Dashboard row:
// /automations/job?id=<id>.
const JOB_SETTINGS_SECTION = { id: 'job', label: 'Automation settings' }

// One connection's details, reached from its Connections card:
// /automations/connection?id=<id>. A sign-in at the service comes back to
// the same page, as /automations/connection?code=...&state=....
const CONNECTION_SECTION = { id: 'connection', label: 'Connection' }

const HOME = AUTOMATION_SECTIONS[0]

// The page a route's :section names; anything unknown is the home page.
export function automationSection(id) {
  return (
    [...AUTOMATION_SECTIONS, NEW_AUTOMATION_SECTION, JOB_SETTINGS_SECTION, CONNECTION_SECTION].find(
      (section) => section.id === id,
    ) ?? HOME
  )
}

export function automationRoute(section) {
  return section.id === HOME.id ? '/automations' : `/automations/${section.id}`
}

export function automationSettingsRoute(id) {
  return { path: automationRoute(JOB_SETTINGS_SECTION), query: { id } }
}

export function automationConnectionRoute(id) {
  return { path: automationRoute(CONNECTION_SECTION), query: { id } }
}
