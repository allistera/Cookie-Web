import {
  defaultEnrichmentSettings,
  parseEnrichmentSettings,
} from '../features/mail/enrichmentSettings'
import { invokeMailSettings } from '../features/mail/lazyMailSettings'

export function mailPreferencesState() {
  return {
    // Personalisation topics for AI Today's news section, edited in settings.
    // Server-side (users.prefs) rather than localStorage, because the enricher
    // Worker reads them overnight with no browser running.
    interests: [],
    interestsLoaded: false,
    personaliseGithub: false,

    // Model and UK-local schedule for the server-side data enricher.
    enrichmentSettings: parseEnrichmentSettings(defaultEnrichmentSettings),
    enrichmentSettingsLoaded: false,

    // How many days spam is kept before the ingest cron deletes it. Stored
    // server-side (users.prefs) for the same reason as interests: the sweep
    // runs with no browser open. The bounds come from the server too.
    spamRetentionDays: 30,
    spamRetentionBounds: { defaultDays: 30, minDays: 1, maxDays: 365 },
    spamRetentionLoaded: false,
  }
}

export const mailPreferencesActions = {
  // Loads the personalisation topics. Best-effort and cached, like
  // loadTasks: a failure leaves the settings list empty rather than blocking
  // the modal.
  loadInterests(...args) {
    return invokeMailSettings(this, 'loadInterests', args)
  },

  // Replaces the stored personalisation topics. Throws on failure so the
  // settings pane can report it; the server's normalized list wins, so the
  // in-memory copy matches what the enricher will actually read.
  saveInterests(...args) {
    return invokeMailSettings(this, 'saveInterests', args)
  },

  loadEnrichmentSettings(...args) {
    return invokeMailSettings(this, 'loadEnrichmentSettings', args)
  },

  saveEnrichmentSettings(...args) {
    return invokeMailSettings(this, 'saveEnrichmentSettings', args)
  },

  loadSpamRetention(...args) {
    return invokeMailSettings(this, 'loadSpamRetention', args)
  },

  // Throws on failure so the settings pane can report it; the server's
  // normalized value wins, so the pane shows what the sweep will use.
  saveSpamRetention(...args) {
    return invokeMailSettings(this, 'saveSpamRetention', args)
  },

  applySpamRetention({ spamRetentionDays, defaultDays, minDays, maxDays }) {
    if (Number.isFinite(spamRetentionDays)) this.spamRetentionDays = spamRetentionDays
    if ([defaultDays, minDays, maxDays].every(Number.isFinite)) {
      this.spamRetentionBounds = { defaultDays, minDays, maxDays }
    }
    this.spamRetentionLoaded = true
  },
}
