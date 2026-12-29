<script setup>
import { computed, onUnmounted, watch } from 'vue'
import { useTodayCalendarEvents } from '../composables/useTodayCalendarEvents'

const { now, todayEvents } = useTodayCalendarEvents()

const nextEvent = computed(() => {
  const upcoming = todayEvents.value
    .filter((event) => !event.allDay)
    .map((event) => ({ ...event, startsAt: new Date(`${event.date}T${event.start}`) }))
    .sort((a, b) => a.startsAt - b.startsAt)
    .find((event) => event.startsAt > now.value)
  if (!upcoming) return null
  return {
    id: upcoming.id,
    title: upcoming.title,
    date: upcoming.date,
    start: upcoming.start,
  }
})

let lastKey = ''
watch(
  nextEvent,
  (event) => {
    const key = event ? `${event.id}|${event.date}|${event.start}|${event.title}` : ''
    if (key === lastKey) return
    lastKey = key
    globalThis.__cookieDesktop?.setNextEvent?.(event)
  },
  { immediate: true },
)

onUnmounted(() => {
  globalThis.__cookieDesktop?.setNextEvent?.(null)
})
</script>

<template>
  <span hidden />
</template>
