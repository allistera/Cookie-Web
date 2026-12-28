import { automationConnectionRoute } from './automations'

// The MCP servers listed on Automations > Connections. Hard-coded for now: a
// card opens that connection's details, where the person signs in and sees
// the tools the server offers. The ids are the ones the
// cookie-web-automations Worker knows the servers by (src/mcpServers.js).
export const CONNECTION_GROUPS = [
  {
    id: 'built-in',
    title: 'Built in',
    connections: [
      {
        id: 'cookie',
        title: 'Cookie',
        description: 'Use your Cookie mail, calendar, tasks, and documents in automations.',
        icons: [{ label: 'Cookie', icon: 'smart_toy' }],
        builtIn: true,
        to: automationConnectionRoute('cookie'),
      },
    ],
  },
  {
    id: 'productivity',
    title: 'Productivity',
    description: 'Bring the tools you already plan your work in.',
    connections: [
      {
        id: 'todoist',
        title: 'Todoist',
        description:
          'Connects Cookie to Todoist’s MCP server, which finds, adds, completes and reschedules tasks and projects in your Todoist account.',
        icons: [{ label: 'Todoist', icon: 'task_alt' }],
        to: automationConnectionRoute('todoist'),
        // What the same service already does elsewhere in Cookie, so the two
        // are not taken for one.
        elsewhere: {
          text: 'Mirroring your Todoist tasks into Cookie’s Tasks app is set up separately.',
          label: 'Todoist sync settings',
          to: '/settings/todoist',
        },
      },
    ],
  },
]

// Every connection, in the order the directory lists them.
const AUTOMATION_CONNECTIONS = CONNECTION_GROUPS.flatMap((group) => group.connections)
export const EXTERNAL_AUTOMATION_CONNECTIONS = AUTOMATION_CONNECTIONS.filter(
  (connection) => !connection.builtIn,
)

export function automationConnection(id) {
  return AUTOMATION_CONNECTIONS.find((connection) => connection.id === id) ?? null
}

const CUSTOM_CONNECTION_ID = /^mcp_[0-9a-f]{8}$/

export function isCustomConnectionId(id) {
  return CUSTOM_CONNECTION_ID.test(String(id ?? ''))
}

export function customConnectionCard(connection) {
  return {
    id: connection.server,
    title: connection.name,
    description: connection.url,
    icons: [{ label: connection.name, icon: 'link' }],
    custom: true,
    to: automationConnectionRoute(connection.server),
  }
}
