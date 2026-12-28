// Settings navigation, shared by SettingsView and the command palette so a
// section added here is reachable from both.
export const settingsSectionGroups = [
  {
    label: 'General',
    sections: [
      { id: 'account', label: 'Account', icon: 'person' },
      { id: 'appearance', label: 'Appearance', icon: 'palette' },
      { id: 'notifications', label: 'Notifications', icon: 'notifications' },
      { id: 'personalisation', label: 'Personalisation', icon: 'interests' },
      { id: 'ai-today', label: 'AI Today', icon: 'auto_awesome' },
    ],
  },
  {
    label: 'Email',
    sections: [
      { id: 'signature', label: 'Signature', icon: 'draw' },
      { id: 'snippets', label: 'Snippets', icon: 'bookmark' },
      { id: 'out-of-office', label: 'Out of office', icon: 'schedule' },
      { id: 'senders', label: 'Senders and screening', icon: 'person' },
      { id: 'subscriptions', label: 'Subscriptions', icon: 'unsubscribe' },
      { id: 'feeds', label: 'RSS feeds', icon: 'auto_stories' },
      { id: 'labels', label: 'Labels', icon: 'label' },
      { id: 'categories', label: 'Categories', icon: 'folder' },
      { id: 'rules', label: 'Rules', icon: 'rule' },
      { id: 'email-expiry', label: 'Email Expiry', icon: 'schedule' },
      { id: 'spam', label: 'Spam', icon: 'report' },
    ],
  },
  {
    label: 'Calendar',
    sections: [{ id: 'calendar', label: 'Calendars', icon: 'calendar_month' }],
  },
  {
    label: 'Tasks',
    sections: [
      { id: 'task-labels', label: 'Task Labels', icon: 'label' },
      { id: 'todoist', label: 'Todoist', icon: 'sync' },
    ],
  },
  {
    label: 'Documents',
    sections: [
      { id: 'document-templates', label: 'Templates', icon: 'description' },
      { id: 'daily-notes', label: 'Time Management', icon: 'today' },
    ],
  },
]

export const settingsSections = settingsSectionGroups.flatMap((group) => group.sections)
