import { computed, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import {
  browserNotificationPermission,
  browserNotificationsEnabled,
  browserNotificationsSupported,
  requestBrowserNotificationPermission,
  saveBrowserNotificationsEnabled,
} from '../features/mail/browserNotifications'

export function useBrowserNotificationSettings(activeSection) {
  const store = useInboxStore()
  const notificationOwnerId = computed(() => store.userId)
  const browserPermission = ref(browserNotificationPermission())
  const browserNotificationsOn = ref(false)
  const isRequestingBrowserPermission = ref(false)

  function syncBrowserNotificationPreference() {
    browserPermission.value = browserNotificationPermission()
    browserNotificationsOn.value =
      browserPermission.value === 'granted' &&
      browserNotificationsEnabled(notificationOwnerId.value)
  }

  watch(notificationOwnerId, syncBrowserNotificationPreference, { immediate: true })
  watch(activeSection, syncBrowserNotificationPreference)

  const browserNotificationStatus = computed(() => {
    if (!browserNotificationsSupported()) return 'Browser notifications are not supported here.'
    if (browserPermission.value === 'denied') {
      return 'Notifications are blocked. Allow them in your browser site settings to enable this.'
    }
    if (browserNotificationsOn.value) {
      return 'Cookie will show the sender and subject when new mail arrives in a background tab.'
    }
    return 'Show the sender and subject when new mail arrives while Cookie is open in the background.'
  })

  async function toggleBrowserNotifications(event) {
    const enabled = event.target.checked
    if (!enabled) {
      browserNotificationsOn.value = false
      saveBrowserNotificationsEnabled(notificationOwnerId.value, false)
      return
    }

    isRequestingBrowserPermission.value = true
    let permission = browserNotificationPermission()
    try {
      permission = await requestBrowserNotificationPermission()
    } catch (error) {
      console.error('Failed to request browser notification permission:', error)
    } finally {
      isRequestingBrowserPermission.value = false
    }
    browserPermission.value = permission
    browserNotificationsOn.value = permission === 'granted'
    event.target.checked = browserNotificationsOn.value
    saveBrowserNotificationsEnabled(notificationOwnerId.value, browserNotificationsOn.value)
  }

  return {
    notificationOwnerId,
    browserPermission,
    browserNotificationsOn,
    isRequestingBrowserPermission,
    browserNotificationStatus,
    toggleBrowserNotifications,
  }
}
