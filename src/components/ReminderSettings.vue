<script setup>
import { computed, onMounted, ref } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { invokeMailSettings } from '../features/mail/lazyMailSettings'

const store = useInboxStore()
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const settings = ref(null)
const busy = ref(false)
const error = ref('')
const zone = computed(() => settings.value?.timeZone || localZone)

async function load() {
  if (!store.userId) return
  busy.value = true
  error.value = ''
  try {
    settings.value = await invokeMailSettings(store, 'loadReminders', [])
  } catch {
    error.value = 'Could not load reminders.'
  } finally {
    busy.value = false
  }
}

onMounted(load)

async function save(change, input) {
  busy.value = true
  error.value = ''
  try {
    const saved = await invokeMailSettings(store, 'saveReminders', [
      {
        eventMinutes: settings.value.eventMinutes,
        taskDue: settings.value.taskDue,
        timeZone: zone.value,
        ...change,
      },
    ])
    if (saved) settings.value = saved
  } catch {
    error.value = 'Could not save reminders. Try again.'
  } finally {
    busy.value = false
    if (input?.type === 'checkbox') input.checked = settings.value.taskDue
    else if (input) input.value = settings.value.eventMinutes ?? ''
  }
}
</script>

<template>
  <h3 class="settings-section-title settings-subsection-title">Reminders</h3>
  <p class="settings-section-hint">
    Reminders include event and task titles. They appear in this browser while Cookie is open if
    browser notifications are on, and go to your ntfy topic if ntfy is on.
  </p>
  <label class="settings-row">
    <div class="settings-row-text">
      <span>Calendar events</span>
      <small>Timed events saved in Cookie use {{ zone }}.</small>
    </div>
    <select
      class="settings-select"
      aria-label="Event reminder"
      :disabled="busy || !settings"
      :value="settings?.eventMinutes ?? ''"
      @change="save({ eventMinutes: Number($event.target.value) || null }, $event.target)"
    >
      <option value="">Off</option>
      <option v-for="minutes in [5, 10, 15, 30, 60]" :key="minutes" :value="minutes">
        {{ minutes === 60 ? '1 hour' : minutes + ' minutes' }} before
      </option>
    </select>
  </label>
  <button
    v-if="settings && zone !== localZone"
    class="btn btn-secondary"
    :disabled="busy"
    @click="save({ timeZone: localZone })"
  >
    Use {{ localZone }} for events
  </button>
  <label class="settings-row">
    <div class="settings-row-text">
      <span>Task due times</span>
      <small>Alert when an incomplete task reaches its due time in its saved time zone.</small>
    </div>
    <input
      type="checkbox"
      class="settings-switch task-reminders-switch"
      :disabled="busy || !settings"
      :checked="settings?.taskDue === true"
      @change="save({ taskDue: $event.target.checked }, $event.target)"
    />
  </label>
  <p v-if="error" class="settings-error" role="alert">
    {{ error }}
    <button v-if="!settings" class="btn btn-secondary" @click="load">Retry</button>
  </p>
</template>
