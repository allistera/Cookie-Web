<script setup>
import { ref } from 'vue'
import { useTaskItemsStore } from '../stores/taskItems'
import { useToastStore } from '../stores/toasts'

const props = defineProps({
  item: { type: Object, required: true },
  disabled: Boolean,
})
const emit = defineEmits(['created', 'refresh', 'creating'])
const tasks = useTaskItemsStore()
const toasts = useToastStore()
const creating = ref(false)

async function create() {
  if (creating.value || props.disabled || props.item.taskId) return
  creating.value = true
  emit('creating', true)
  let task
  try {
    task = await tasks.createItem({
      content: props.item.quote,
      dueDate: props.item.dueOn,
      sourceCommitmentId: props.item.id,
    })
  } finally {
    creating.value = false
    emit('creating', false)
  }
  if (!task) {
    // Another tab may have converted or closed it already.
    emit('refresh')
    return
  }
  emit('created', task)
  toasts.notify('Task created in Inbox.', 'info')
}
</script>

<template>
  <RouterLink
    v-if="item.taskId"
    class="btn btn-secondary"
    :to="{ path: '/tasks', query: { project: 'inbox', task: item.taskId } }"
    >Open task</RouterLink
  >
  <button
    v-else
    type="button"
    class="btn btn-secondary"
    :disabled="disabled || creating"
    @click="create"
  >
    {{ creating ? 'Creating…' : 'Turn into task' }}
  </button>
</template>
