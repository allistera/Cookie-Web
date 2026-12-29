<script setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DocumentIcon from '../components/DocumentIcon.vue'
import SpaceWorkspace from '../components/SpaceWorkspace.vue'
import { BUCKET_DEFAULT_ICON } from '../lib/bucketStorage'
import { spaceBody, spaceRequest } from '../lib/spaces'
import { useBucketsStore } from '../stores/buckets'

const route = useRoute()
const router = useRouter()
const buckets = useBucketsStore()
const spaces = ref([])
const space = ref(null)
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const creating = computed(() => !route.params.spaceId && route.query.new === '1')
const name = ref('')
const saving = ref(false)
const createError = ref('')

async function createSpace() {
  if (!name.value.trim() || saving.value) return
  saving.value = true
  createError.value = ''
  const from = router.currentRoute.value
  try {
    const result = await spaceRequest('', {
      method: 'POST',
      body: spaceBody({ title: name.value, icon: BUCKET_DEFAULT_ICON, items: [] }),
    })
    if (router.currentRoute.value === from)
      await router.replace({ name: 'spaces', params: { spaceId: result.id } })
  } catch (err) {
    if (router.currentRoute.value === from)
      createError.value = err.userMessage || 'Couldn’t create the space. Try again.'
  } finally {
    saving.value = false
  }
}

watch(creating, () => {
  name.value = ''
  createError.value = ''
})

watch(
  [() => route.params.spaceId, retry, creating],
  async ([id], _, onCleanup) => {
    if (creating.value) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    space.value = null
    spaces.value = []
    error.value = ''
    loading.value = true
    try {
      const result = await spaceRequest(id ? '/' + encodeURIComponent(id) : '', { signal })
      if (signal.aborted) return
      if (id) space.value = result
      else spaces.value = result.spaces
    } catch (err) {
      if (!signal.aborted) error.value = err.userMessage || 'Could not load Spaces.'
    } finally {
      if (!signal.aborted) loading.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="spaces-view">
    <div class="page page-wide">
      <router-link v-if="route.params.spaceId" class="back" to="/spaces">
        <span aria-hidden="true" class="material-symbols-outlined">arrow_back</span>All Spaces
      </router-link>
      <form v-if="creating" class="new-space-form" @submit.prevent="createSpace">
        <h1 class="page-title">New space</h1>
        <label for="space-name">Space name</label>
        <input id="space-name" v-model="name" required maxlength="120" :disabled="saving" />
        <p v-if="createError" role="alert">{{ createError }}</p>
        <div>
          <button class="btn btn-primary" :disabled="saving || !name.trim()" type="submit">
            {{ saving ? 'Creating…' : 'Create space' }}
          </button>
          <RouterLink v-if="!saving" class="btn btn-text" to="/spaces">Cancel</RouterLink>
        </div>
      </form>
      <p v-else-if="loading" role="status" class="page-subtitle">Loading…</p>
      <div v-else-if="error" role="alert">
        {{ error }} <button class="btn btn-secondary" @click="retry++">Try again</button>
      </div>
      <SpaceWorkspace
        v-else-if="space"
        :key="space.id"
        :initial="space"
        @reload="retry++"
        @deleted="router.replace('/spaces')"
      />
      <template v-else>
        <header class="page-header">
          <div class="ni-title">
            <span class="material-symbols-outlined ni-title-icon" aria-hidden="true"
              >grid_view</span
            >
            <h1 class="page-title">Spaces</h1>
          </div>
          <p class="page-subtitle">
            Keep related mail, files, events and tasks together across your devices.
          </p>
        </header>
        <div class="space-grid">
          <router-link
            v-for="entry in spaces"
            :key="entry.id"
            :to="'/spaces/' + entry.id"
            class="space-card"
          >
            <DocumentIcon :value="entry.icon" fallback="ms:work" />
            <strong>{{ entry.title }}</strong>
            <span>{{ entry.count }} {{ entry.count === 1 ? 'item' : 'items' }}</span>
          </router-link>
        </div>
        <div class="guide">
          <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
          <div>
            <h2 class="section-title">
              {{ spaces.length ? 'Start another Space' : 'Create your first Space' }}
            </h2>
            <p class="page-subtitle">
              Press <kbd>B</kbd> on an open item to pin it. Open the Bucket, give it a name and
              choose <strong>Turn into Space</strong>.
            </p>
          </div>
          <button v-if="buckets.hasBucket" class="btn btn-secondary" @click="buckets.open()">
            Open Bucket
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.new-space-form {
  display: grid;
  gap: var(--space-2);
  max-width: 440px;
  margin: var(--space-4) auto;
}

.new-space-form input {
  min-width: 0;
  padding: var(--space-1) var(--space-2);
  font-size: var(--font-body);
  border-radius: var(--radius-control);
  border: 1px solid var(--border-color);
  background: var(--bg-card);
  color: var(--text-primary);
}

.new-space-form :is(input, .btn) {
  min-height: var(--target-size);
}

.new-space-form :focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.spaces-view {
  height: 100%;
  overflow: auto;
}
.back,
.space-card {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
  color: var(--text-primary);
}
.back {
  width: fit-content;
  color: var(--text-secondary);
  font-size: 14px;
  margin-bottom: 22px;
}
.back:hover {
  color: var(--accent);
}
.back span {
  font-size: 18px;
}
.space-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr));
  gap: 16px;
}
.space-card,
.guide {
  padding: 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
}
.space-card {
  align-items: flex-start;
  flex-direction: column;
  background: var(--bg-card);
  overflow-wrap: anywhere;
}
.space-card:hover {
  border-color: var(--accent);
  background: var(--bg-hover);
}
.space-card .document-icon {
  font-size: 26px;
  color: var(--accent);
}
.space-card > span:last-child {
  color: var(--text-secondary);
  font-size: 13px;
}
.guide {
  margin-top: 24px;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.guide > div {
  flex: 1;
  min-width: min(100%, 220px);
}
.guide > span {
  color: var(--accent);
}
</style>
