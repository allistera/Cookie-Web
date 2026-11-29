// The services listed on Automations > Connections. Hard-coded for now: a
// card opens the page where that service is connected.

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
          'Mirrors your Todoist tasks and projects in Cookie on a schedule, and sends a task you complete or reopen here back to Todoist.',
        icons: [{ label: 'Todoist', icon: 'task_alt' }],
        // Connected, and disconnected, in Settings.
        to: '/settings/todoist',
      },
    ],
  },
]
