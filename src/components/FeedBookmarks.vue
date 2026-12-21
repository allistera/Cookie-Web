<script setup>
import { computed, ref } from 'vue'
import { articleLinks } from '../features/mail/articleLinks'

const props = defineProps({
  email: { type: Object, required: true },
  body: { type: Object, default: null },
  saved: { type: Function, required: true },
  busy: Boolean,
})
const emit = defineEmits(['toggle'])
const expanded = ref(false)
const articles = computed(() => (props.body ? articleLinks(props.body) : []))
const bookmarked = computed(() => Boolean(props.saved(props.email.id)))
</script>

<template>
  <div class="feed-bookmarks">
    <button
      type="button"
      class="save"
      :aria-pressed="bookmarked"
      :disabled="busy"
      :aria-label="
        bookmarked
          ? `Remove ${email.subject} from Read Later`
          : `Save ${email.subject} to Read Later`
      "
      @click="emit('toggle', email.id)"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{
        bookmarked ? 'check' : 'bookmark'
      }}</span>
      {{ bookmarked ? 'Saved' : 'Save newsletter' }}
    </button>
    <button
      v-if="articles.length"
      type="button"
      :aria-expanded="expanded"
      :aria-controls="`links-${email.id}`"
      @click="expanded = !expanded"
    >
      Save article
      <span class="material-symbols-outlined" aria-hidden="true">{{
        expanded ? 'expand_less' : 'expand_more'
      }}</span>
    </button>
  </div>
  <ul
    v-if="expanded"
    :id="`links-${email.id}`"
    class="article-options"
    aria-label="Articles in this newsletter"
  >
    <li v-for="article of articles" :key="article.url">
      <a :href="article.url" target="_blank" rel="noopener noreferrer">
        {{ article.title }}
        <small>{{ article.host }}</small>
      </a>
      <button
        type="button"
        :aria-pressed="Boolean(saved(email.id, article.url))"
        :disabled="busy"
        :aria-label="
          saved(email.id, article.url)
            ? `Remove ${article.title} from Read Later`
            : `Save ${article.title} to Read Later`
        "
        @click="emit('toggle', email.id, article)"
      >
        <span class="material-symbols-outlined" aria-hidden="true">{{
          saved(email.id, article.url) ? 'check' : 'bookmark'
        }}</span>
        {{ saved(email.id, article.url) ? 'Saved' : 'Save' }}
      </button>
    </li>
  </ul>
</template>

<style scoped>
.feed-bookmarks {
  display: flex;
  align-items: center;
  gap: 4px 18px;
  flex-wrap: wrap;
  margin: -16px 0 16px;
}
button {
  background: none;
  border: none;
  padding: 6px 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
button:hover,
button[aria-pressed='true'],
button[aria-expanded='true'],
a:hover {
  color: var(--text-blue);
}
button:disabled {
  opacity: 0.65;
  cursor: wait;
}
.material-symbols-outlined {
  font-size: 18px;
}
.article-options {
  list-style: none;
  margin: -6px 0 20px;
  border-block: 1px solid var(--border-color);
  max-height: min(45vh, 360px);
  overflow-y: auto;
  padding: 0 4px;
}
li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
}
li + li {
  border-top: 1px solid var(--border-color);
}
a {
  color: var(--text-primary);
  font-size: 14px;
  text-decoration: none;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
small {
  display: block;
  color: var(--text-secondary);
  font-size: 12px;
  margin-top: 3px;
}
</style>
