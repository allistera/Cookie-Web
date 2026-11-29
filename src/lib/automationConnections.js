import { automationConnectionRoute } from './automations'

// The MCP servers listed on Automations > Connections. Hard-coded for now: a
// card opens that connection's details, where the person signs in and sees
// the tools the server offers. The ids are the ones the
// cookie-web-automations Worker knows the servers by (src/mcpServers.js).
export const CONNECTION_GROUPS = [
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
export const AUTOMATION_CONNECTIONS = CONNECTION_GROUPS.flatMap((group) => group.connections)

export function automationConnection(id) {
  return AUTOMATION_CONNECTIONS.find((connection) => connection.id === id) ?? null
}
