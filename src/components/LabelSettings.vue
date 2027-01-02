<script setup>
import { nextTick, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useInboxStore } from '../stores/inbox'
import { LABEL_PALETTE } from '../lib/labelPalette'

defineProps({ active: Boolean })
const store = useInboxStore()

const route = useRoute()
const router = useRouter()

const newLabel = reactive({ name: '', description: '', color: LABEL_PALETTE[3] })
const isSavingLabel = ref(false)
const editingLabelId = ref(null)
const editedLabelName = ref('')
const isRenamingLabel = ref(false)

async function submitLabel() {
  if (!newLabel.name.trim() || isSavingLabel.value) return
  isSavingLabel.value = true
  try {
    const created = await store.createLabel({
      name: newLabel.name.trim(),
      color: newLabel.color,
      description: newLabel.description.trim(),
    })
    if (created) {
      newLabel.name = ''
      newLabel.description = ''
      newLabel.color = LABEL_PALETTE[3]
    }
  } finally {
    isSavingLabel.value = false
  }
}

function startRenamingLabel(label) {
  editingLabelId.value = label.id
  editedLabelName.value = label.name
  nextTick(() => document.querySelector('.label-rename-input')?.focus())
}

function cancelRenamingLabel() {
  editingLabelId.value = null
  editedLabelName.value = ''
}

async function submitLabelRename(label) {
  const name = editedLabelName.value.trim()
  if (!name || isRenamingLabel.value) return
  if (name === label.name) {
    cancelRenamingLabel()
    return
  }

  const previousName = label.name
  isRenamingLabel.value = true
  let renamed
  try {
    renamed = await store.renameLabel(label, name)
  } finally {
    isRenamingLabel.value = false
  }

  if (renamed) {
    if (route.query.filter === 'label' && route.query.label === previousName) {
      await router.replace({ query: { ...route.query, label: name } })
    }
    cancelRenamingLabel()
  }
}
</script>

<template>
  <section v-if="active" class="settings-section">
    <h3 class="settings-section-title">Email labels</h3>
    <p class="settings-section-hint">
      Cookie AI uses enabled label descriptions to auto-tag new mail. Deleting a label removes it
      from every message.
    </p>

    <div class="label-table" v-if="store.labels.length">
      <div class="label-table-head">
        <span>Label</span>
        <span>Description</span>
        <span>Auto-tag</span>
        <span></span>
      </div>
      <div class="label-table-row" v-for="label in store.labels" :key="label.id">
        <input
          v-if="editingLabelId === label.id"
          v-model="editedLabelName"
          class="label-input label-rename-input"
          maxlength="50"
          :aria-label="`Rename ${label.name}`"
          :disabled="isRenamingLabel"
          @keydown.enter.prevent="submitLabelRename(label)"
          @keydown.esc.prevent="cancelRenamingLabel"
        />
        <span
          v-else
          class="ni-label-pill"
          :style="{ color: label.color, backgroundColor: label.color + '1f' }"
        >
          {{ label.name }}
        </span>
        <span class="label-description">{{ label.description || '—' }}</span>
        <input
          v-if="label.kind === 'user'"
          type="checkbox"
          class="settings-switch label-auto-tag-switch"
          :aria-label="`Auto-tag ${label.name}`"
          :checked="label.auto_apply"
          @change="store.setLabelAutoApply(label, $event.target.checked)"
        />
        <span v-else class="label-system-note">System</span>
        <div v-if="label.kind === 'user'" class="label-row-actions">
          <template v-if="editingLabelId === label.id">
            <button
              class="ni-action-btn label-save-btn"
              :title="`Save ${label.name}`"
              :aria-label="`Save ${label.name}`"
              :disabled="!editedLabelName.trim() || isRenamingLabel"
              @click="submitLabelRename(label)"
            >
              <span class="material-symbols-outlined">check</span>
            </button>
            <button
              class="ni-action-btn label-cancel-btn"
              :title="`Cancel renaming ${label.name}`"
              :aria-label="`Cancel renaming ${label.name}`"
              :disabled="isRenamingLabel"
              @click="cancelRenamingLabel"
            >
              <span class="material-symbols-outlined">close</span>
            </button>
          </template>
          <template v-else>
            <button
              class="ni-action-btn label-edit-btn"
              :title="`Rename ${label.name}`"
              :aria-label="`Rename ${label.name}`"
              @click="startRenamingLabel(label)"
            >
              <span class="material-symbols-outlined">edit</span>
            </button>
            <button
              class="ni-action-btn label-delete-btn"
              :title="`Delete ${label.name}`"
              :aria-label="`Delete ${label.name}`"
              @click="store.deleteLabel(label.id)"
            >
              <span class="material-symbols-outlined">delete</span>
            </button>
          </template>
        </div>
      </div>
    </div>
    <p v-else class="settings-section-hint">No labels yet — create your first below.</p>

    <form class="label-create-form" @submit.prevent="submitLabel">
      <div class="label-create-fields">
        <input
          v-model="newLabel.name"
          class="label-input"
          placeholder="Label name"
          maxlength="50"
        />
        <input
          v-model="newLabel.description"
          class="label-input label-input-desc"
          placeholder="Description (optional)"
          maxlength="200"
        />
      </div>
      <div class="label-create-actions">
        <div class="label-palette">
          <button
            v-for="color in LABEL_PALETTE"
            :key="color"
            type="button"
            class="label-color-swatch"
            :class="{ selected: newLabel.color === color }"
            :style="{ backgroundColor: color }"
            :title="color"
            :aria-label="`Use label colour ${color}`"
            @click="newLabel.color = color"
          ></button>
        </div>
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="!newLabel.name.trim() || isSavingLabel"
        >
          Create
        </button>
      </div>
    </form>
  </section>
</template>
