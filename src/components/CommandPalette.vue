<script setup>
import { computed, ref, nextTick, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'

import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import { useCommands } from '../composables/useCommands'
import {
  canConfirmPlan,
  executeCommandPlan,
  formatDuration,
  formatPlanDate,
  isNaturalLanguageQuery,
  planConfirmLabel,
  planIcon,
  requestCommandPlan,
  scopeLabel,
} from '../features/commands/naturalCommand'

const store = useInboxStore()
const toasts = useToastStore()
const router = useRouter()
const { commands, filterCommands } = useCommands()

const query = ref('')
const selectedIndex = ref(0)
const inputRef = ref(null)
const listRef = ref(null)

// Natural-language preview state: idle | loading | ready | executing | error
const planStatus = ref('idle')
const activePlan = ref(null)
const planError = ref('')
const selectedTaskIds = ref([])
const selectedSlotIndex = ref(0)
let planAbort = null

// Avoid recomputing and diffing ~60 commands on every email/route change while
// the palette is closed.
const visibleCommands = computed(() => {
  if (!store.isCommandPaletteOpen) return []
  const matches = filterCommands(commands.value, query.value)
  if (!isNaturalLanguageQuery(query.value)) return matches
  return [
    ...matches,
    {
      id: '__natural-language__',
      title: `Plan with Cookie: "${query.value.trim()}"`,
      icon: 'auto_awesome',
      keyHint: '⌘↵',
      isNaturalLanguage: true,
    },
  ]
})

const scheduleSlots = computed(() => {
  const plan = activePlan.value
  if (plan?.kind !== 'schedule_event' || !plan.event) return []
  return [
    {
      date: plan.event.date,
      start: plan.event.start,
      end: plan.event.end,
      duration: plan.event.duration,
    },
    ...(plan.alternatives ?? []),
  ]
})

const activeSlot = computed(
  () => scheduleSlots.value[selectedSlotIndex.value] ?? scheduleSlots.value[0] ?? null,
)

const canConfirm = computed(() => canConfirmPlan(activePlan.value, selectedTaskIds.value))
const confirmLabel = computed(() =>
  planConfirmLabel(activePlan.value, selectedTaskIds.value.length),
)

function resetPlan() {
  planAbort?.abort()
  planAbort = null
  planStatus.value = 'idle'
  activePlan.value = null
  planError.value = ''
  selectedTaskIds.value = []
  selectedSlotIndex.value = 0
}

watch(query, () => {
  selectedIndex.value = 0
  if (planStatus.value !== 'idle') resetPlan()
})

watch(
  () => store.isCommandPaletteOpen,
  (isOpen) => {
    if (!isOpen) {
      resetPlan()
      return
    }
    query.value = ''
    selectedIndex.value = 0
    resetPlan()
    nextTick(() => {
      if (store.isCommandPaletteOpen) inputRef.value?.focus()
    })
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  planAbort?.abort()
})

function close() {
  resetPlan()
  inputRef.value?.blur()
  store.isCommandPaletteOpen = false
}

// App.vue owns the '/' shortcut (it has to, since this component is lazy and
// not mounted until first use); it sets store.isCommandPaletteOpen, and the
// watcher above resets and focuses the palette. Close with Escape, the
// backdrop, or by running a command.

function move(delta) {
  const count = visibleCommands.value.length
  if (!count) return
  selectedIndex.value = (selectedIndex.value + delta + count) % count
  nextTick(() => {
    listRef.value?.querySelector('.cp-item.selected')?.scrollIntoView?.({ block: 'nearest' })
  })
}

async function startNaturalPlan(rawInstruction) {
  const instruction = String(rawInstruction ?? '').trim()
  if (!instruction) return
  planAbort?.abort()
  const controller = new AbortController()
  planAbort = controller
  planStatus.value = 'loading'
  activePlan.value = null
  planError.value = ''
  selectedTaskIds.value = []
  selectedSlotIndex.value = 0
  try {
    const email = store.openEmail
    const plan = await requestCommandPlan(
      {
        instruction,
        openEmailId: email?.id ?? null,
        openEmailSubject: email?.subject ?? '',
      },
      {
        authHeaders: (init) => store.authHeaders(init),
        signal: controller.signal,
      },
    )
    if (planAbort !== controller) return
    activePlan.value = plan
    selectedTaskIds.value =
      plan.kind === 'move_tasks' ? (plan.tasks ?? []).map((task) => task.id) : []
    selectedSlotIndex.value = 0
    planStatus.value = 'ready'
  } catch (error) {
    if (controller.signal.aborted || planAbort !== controller) return
    planError.value =
      error?.userMessage || error?.message || 'Could not plan that command right now.'
    planStatus.value = 'error'
  }
}

function toggleTaskSelection(taskId) {
  selectedTaskIds.value = selectedTaskIds.value.includes(taskId)
    ? selectedTaskIds.value.filter((id) => id !== taskId)
    : [...selectedTaskIds.value, taskId]
}

async function confirmPlan() {
  const plan = activePlan.value
  if (!plan || planStatus.value !== 'ready' || !canConfirm.value) return
  planStatus.value = 'executing'
  planError.value = ''
  try {
    const result = await executeCommandPlan(
      plan,
      {
        selectedTaskIds: selectedTaskIds.value,
        selectedSlot: activeSlot.value,
      },
      {
        authHeaders: (init) => store.authHeaders(init),
        notify: (message, kind) => toasts.notify(message, kind),
        navigate: (target) => router.push(target),
        async getDocumentsStore() {
          const { useDocumentsStore } = await import('../stores/documents')
          return useDocumentsStore()
        },
        async getTaskItemsStore() {
          const { useTaskItemsStore } = await import('../stores/taskItems')
          return useTaskItemsStore()
        },
        async refreshTasks() {
          const { useTaskItemsStore } = await import('../stores/taskItems')
          const tasks = useTaskItemsStore()
          if (tasks.loadedProject) {
            await tasks.loadItems(tasks.loadedProject, { force: true })
          }
          tasks.refreshProjectCounts()
        },
      },
    )
    if (result?.ok) {
      close()
    } else {
      planError.value = result?.error || 'Could not apply that action.'
      planStatus.value = 'ready'
    }
  } catch (error) {
    planError.value = error?.userMessage || error?.message || 'Could not apply that action.'
    planStatus.value = 'ready'
  }
}

function openInvoiceEmail(invoice) {
  if (!invoice?.id) return
  void router.push({ path: '/inbox', query: { open: invoice.id, linked: '1' } })
  close()
}

function runCommand(cmd) {
  if (!cmd) return
  if (cmd.isNaturalLanguage) {
    void startNaturalPlan(query.value)
    return
  }
  cmd.run()
  close()
}

function runSelected() {
  runCommand(visibleCommands.value[selectedIndex.value])
}

function onPaletteEscape(e) {
  // Escape backs out of a preview first, then closes only the palette —
  // never the reading panel or task panel behind it.
  e.preventDefault()
  e.stopPropagation()
  if (planStatus.value !== 'idle') {
    resetPlan()
    return
  }
  close()
}

function onInputKeydown(e) {
  if (e.key === 'Escape') {
    onPaletteEscape(e)
    return
  }

  if (planStatus.value === 'loading' || planStatus.value === 'executing') {
    if (e.key === 'Enter') e.preventDefault()
    return
  }

  if (planStatus.value === 'ready') {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (canConfirm.value) void confirmPlan()
    }
    return
  }

  if (planStatus.value === 'error') {
    if (e.key === 'Enter') {
      e.preventDefault()
      void startNaturalPlan(query.value)
    }
    return
  }

  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && query.value.trim()) {
    e.preventDefault()
    void startNaturalPlan(query.value)
    return
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault()
    move(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    move(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    runSelected()
  }
}
</script>

<template>
  <div class="cp-overlay" :class="{ active: store.isCommandPaletteOpen }" @click.self="close">
    <div
      v-if="store.isCommandPaletteOpen"
      class="cp-panel"
      role="dialog"
      aria-label="Command palette"
      @keydown.esc="onPaletteEscape"
    >
      <div class="cp-header">
        <span class="material-symbols-outlined">cookie</span>
        <span>Cookie Command</span>
        <span v-if="planStatus !== 'idle'" class="cp-header-badge">Preview</span>
      </div>
      <input
        ref="inputRef"
        v-model="query"
        class="cp-input"
        type="text"
        placeholder="Search commands or describe an action…"
        aria-label="Search commands"
        @keydown="onInputKeydown"
      />

      <!-- Natural-language action preview -->
      <div
        v-if="planStatus !== 'idle'"
        class="cp-preview"
        role="region"
        aria-label="Action preview"
      >
        <div v-if="planStatus === 'loading'" class="cp-preview-loading">
          <span class="material-symbols-outlined cp-spin" aria-hidden="true">sync</span>
          <span>Planning action…</span>
        </div>

        <div v-else-if="planStatus === 'error'" class="cp-preview-error">
          <p class="cp-preview-error-text">{{ planError }}</p>
          <div class="cp-preview-actions">
            <button type="button" class="cp-btn cp-btn-secondary" @click="resetPlan">Back</button>
            <button type="button" class="cp-btn cp-btn-primary" @click="startNaturalPlan(query)">
              Try again
            </button>
          </div>
        </div>

        <template v-else-if="activePlan">
          <div class="cp-preview-head">
            <span class="cp-item-icon cp-preview-icon">
              <span class="material-symbols-outlined" aria-hidden="true">{{
                planIcon(activePlan.kind)
              }}</span>
            </span>
            <div class="cp-preview-titles">
              <div class="cp-preview-title">{{ activePlan.title }}</div>
              <div class="cp-preview-summary">{{ activePlan.summary }}</div>
            </div>
          </div>

          <!-- Move tasks preview -->
          <div v-if="activePlan.kind === 'move_tasks'" class="cp-preview-body">
            <div v-if="!activePlan.tasks?.length" class="cp-preview-empty">
              No matching unfinished tasks to move.
            </div>
            <ul v-else class="cp-preview-list">
              <li v-for="task in activePlan.tasks" :key="task.id" class="cp-preview-row">
                <label class="cp-preview-check">
                  <input
                    type="checkbox"
                    :checked="selectedTaskIds.includes(task.id)"
                    :disabled="planStatus === 'executing'"
                    @change="toggleTaskSelection(task.id)"
                  />
                  <span class="cp-preview-row-main">
                    <span class="cp-preview-row-title">{{ task.content }}</span>
                    <span class="cp-preview-row-meta">
                      {{ task.projectName }} · {{ formatPlanDate(task.dueDate) }} →
                      {{ formatPlanDate(activePlan.toDate) }}
                    </span>
                  </span>
                </label>
              </li>
            </ul>
          </div>

          <!-- Find invoices preview -->
          <div v-else-if="activePlan.kind === 'find_invoices'" class="cp-preview-body">
            <div v-if="!activePlan.invoices?.length" class="cp-preview-empty">
              No invoices matched those filters. You can still open the date query in Search.
            </div>
            <ul v-else class="cp-preview-list">
              <li v-for="invoice in activePlan.invoices" :key="invoice.id" class="cp-preview-row">
                <button
                  type="button"
                  class="cp-preview-link-row"
                  @click="openInvoiceEmail(invoice)"
                >
                  <span class="cp-preview-row-main">
                    <span class="cp-preview-row-title">{{ invoice.subject }}</span>
                    <span class="cp-preview-row-meta">
                      {{ invoice.sender }}
                      <template v-if="invoice.sentAt">
                        · {{ formatPlanDate(invoice.sentAt) }}
                      </template>
                    </span>
                  </span>
                  <span v-if="invoice.amountDisplay" class="cp-preview-amount">{{
                    invoice.amountDisplay
                  }}</span>
                </button>
              </li>
            </ul>
          </div>

          <!-- Create document preview -->
          <div v-else-if="activePlan.kind === 'create_document'" class="cp-preview-body">
            <div class="cp-preview-meta-strip">
              <span>{{ activePlan.document?.blockCount ?? 0 }} blocks</span>
              <span v-if="activePlan.sourceMessageCount">
                From {{ activePlan.sourceMessageCount }} message{{
                  activePlan.sourceMessageCount === 1 ? '' : 's'
                }}
              </span>
            </div>
            <div class="cp-preview-doc">{{ activePlan.document?.preview }}</div>
          </div>

          <!-- Schedule event preview -->
          <div v-else-if="activePlan.kind === 'schedule_event'" class="cp-preview-body">
            <div v-if="!activePlan.event" class="cp-preview-empty">
              No open slot was found in that window.
            </div>
            <template v-else>
              <div class="cp-preview-event-card">
                <div class="cp-preview-row-title">{{ activePlan.event.title }}</div>
                <div class="cp-preview-row-meta">
                  {{ formatPlanDate(activeSlot?.date) }} · {{ activeSlot?.start }}–{{
                    activeSlot?.end
                  }}
                  ({{ formatDuration(activePlan.event.duration) }}) ·
                  {{ activePlan.event.calendarName }}
                </div>
              </div>
              <div v-if="scheduleSlots.length > 1" class="cp-preview-slots">
                <span class="cp-preview-slots-label">Available times:</span>
                <div class="cp-slot-chips">
                  <button
                    v-for="(slot, idx) in scheduleSlots"
                    :key="`${slot.date}-${slot.start}`"
                    type="button"
                    class="cp-slot-chip"
                    :class="{ active: idx === selectedSlotIndex }"
                    :disabled="planStatus === 'executing'"
                    @click="selectedSlotIndex = idx"
                  >
                    {{ formatPlanDate(slot.date) }} {{ slot.start }}
                  </button>
                </div>
              </div>
            </template>
          </div>

          <!-- Create task preview -->
          <div v-else-if="activePlan.kind === 'create_task'" class="cp-preview-body">
            <div class="cp-preview-event-card">
              <div class="cp-preview-row-title">{{ activePlan.task?.content }}</div>
              <div class="cp-preview-row-meta">
                {{ activePlan.task?.projectName }} · {{ formatPlanDate(activePlan.task?.dueDate) }}
              </div>
              <div v-if="activePlan.task?.description" class="cp-preview-row-desc">
                {{ activePlan.task.description }}
              </div>
            </div>
          </div>

          <!-- Search preview -->
          <div v-else-if="activePlan.kind === 'search'" class="cp-preview-body">
            <div class="cp-preview-event-card">
              <div class="cp-preview-row-title">{{ activePlan.query }}</div>
              <div class="cp-preview-row-meta">Scope: {{ scopeLabel(activePlan.scope) }}</div>
            </div>
          </div>

          <!-- Unsupported / clarification -->
          <div v-else class="cp-preview-body">
            <div class="cp-preview-empty">{{ activePlan.error }}</div>
          </div>

          <p v-if="planError" class="cp-preview-inline-error">{{ planError }}</p>

          <div class="cp-preview-actions">
            <button
              type="button"
              class="cp-btn cp-btn-secondary"
              :disabled="planStatus === 'executing'"
              @click="resetPlan"
            >
              Back
            </button>
            <button
              v-if="activePlan.kind !== 'unsupported'"
              type="button"
              class="cp-btn cp-btn-primary"
              :disabled="!canConfirm || planStatus === 'executing'"
              @click="confirmPlan"
            >
              {{ planStatus === 'executing' ? 'Applying…' : confirmLabel }}
            </button>
          </div>
        </template>
      </div>

      <!-- Opening under a stationary pointer must preserve keyboard selection. -->
      <div v-else class="cp-list" ref="listRef">
        <div
          v-for="(cmd, index) in visibleCommands"
          :key="cmd.id"
          class="cp-item"
          :class="{ selected: index === selectedIndex, 'cp-item-nl': cmd.isNaturalLanguage }"
          @mousemove="selectedIndex = index"
          @click="runCommand(cmd)"
        >
          <span class="cp-item-icon">
            <span
              class="material-symbols-outlined"
              :style="cmd.iconColor ? { color: cmd.iconColor } : undefined"
              >{{ cmd.icon }}</span
            >
          </span>
          <span class="cp-item-title">{{ cmd.title }}</span>
          <span class="cp-keycap" v-if="cmd.keyHint">{{ cmd.keyHint }}</span>
        </div>
        <div class="cp-no-results" v-if="!visibleCommands.length">
          <span>No matching commands</span>
          <button
            v-if="query.trim()"
            type="button"
            class="cp-nl-fallback-btn"
            @click="startNaturalPlan(query)"
          >
            Plan with Cookie (⌘↵)
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
