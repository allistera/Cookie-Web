<script setup>
import CommitmentTaskAction from './CommitmentTaskAction.vue'
import { commitmentPerson } from '../features/tasks/commitmentPerson'

defineProps({ item: { type: Object, required: true } })
defineEmits(['linked', 'refresh'])
</script>

<template>
  <article class="commitment-row">
    <div class="promise">
      <div class="party">
        <span class="material-symbols-outlined" aria-hidden="true">flag</span>
        {{ item.message.is_sent ? 'You promised' : 'Waiting on' }}
        {{ commitmentPerson(item.message) }}
      </div>
      <p>{{ item.quote }}</p>
      <RouterLink :to="{ path: '/inbox', query: { linked: '1', open: item.message.id } }">{{
        item.message.subject || '(no subject)'
      }}</RouterLink>
    </div>
    <CommitmentTaskAction
      :item="item"
      @created="$emit('linked', item.id)"
      @refresh="$emit('refresh')"
    />
  </article>
</template>

<style scoped>
.commitment-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 0;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.commitment-row + .commitment-row {
  border-top: 1px solid var(--border-color);
}
.promise {
  flex: 1 1 230px;
  min-width: 0;
}
.party,
a {
  color: var(--text-secondary);
  font-size: 13px;
}
.party {
  display: flex;
  align-items: center;
  gap: 5px;
}
.party span {
  font-size: 16px;
}
p {
  margin: 4px 0;
  line-height: 1.5;
}
</style>
