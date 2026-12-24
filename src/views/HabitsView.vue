<script setup>
import TaskHabits from '../components/TaskHabits.vue'
import { useLocalToday } from '../composables/useLocalToday'

const today = useLocalToday()
</script>

<template>
  <div class="view-panel active habits-view">
    <TaskHabits manage :today="today" />
  </div>
</template>

<style scoped>
/* The same measure as the task lists. */
.habits-view {
  width: 100%;
  max-width: 900px;
  padding: var(--page-top) var(--page-gutter) 32px;
}
</style>
