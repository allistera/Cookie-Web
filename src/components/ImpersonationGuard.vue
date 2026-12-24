<script setup>
import { computed, shallowRef, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { checkSender, hasPotentialLinkMismatch } from '../features/mail/impersonationGuard'

const props = defineProps({
  sender: { type: String, required: true },
  address: { type: String, required: true },
  links: { type: Array, required: true },
})
const store = useInboxStore()
if (props.address) void store.loadContacts()
const senderWarnings = computed(() => checkSender(props.sender, props.address, store.contacts))
// Keep the public suffix list off the sender check's loading path and skip
// loading it altogether when every visible site matches its destination host.
// Always evaluate the current snapshot, even if it changed while the chunk loaded.
const compareLinks = shallowRef(null)
watch(
  () => hasPotentialLinkMismatch(props.links),
  async (needed) => {
    if (!needed || compareLinks.value) return
    try {
      compareLinks.value = (await import('../features/mail/impersonationLinks')).checkLinks
    } catch {
      // Offline readers can still show sender warnings.
    }
  },
  { immediate: true },
)
const links = computed(() => compareLinks.value?.(props.links) ?? [])
const title = computed(() => {
  if (!senderWarnings.value.length)
    return links.value.length === 1 ? 'Check this link' : 'Check these links'
  return links.value.length ? 'Check the sender and links' : 'Check the sender'
})
</script>

<template>
  <aside
    v-if="senderWarnings.length || links.length"
    class="impersonation-guard"
    role="status"
    aria-label="Impersonation Guard"
    aria-atomic="true"
  >
    <span class="material-symbols-outlined" aria-hidden="true">warning_amber</span>
    <div>
      <strong>{{ title }}</strong>
      <p v-for="warning in senderWarnings" :key="warning.kind">
        <template v-if="warning.kind === 'name'">
          You know <bdi>{{ warning.name }}</bdi> as <bdi dir="ltr">{{ warning.known }}</bdi
          ><template v-if="warning.others">
            and {{ warning.others }} other
            {{ warning.others === 1 ? 'address' : 'addresses' }}</template
          >. This message came from <bdi dir="ltr">{{ warning.address }}</bdi>.
        </template>
        <template v-else>
          The sender’s domain
          <bdi dir="ltr"
            >{{ warning.change.prefix
            }}<mark v-if="warning.change.left">{{ warning.change.left }}</mark
            >{{ warning.change.suffix }}</bdi
          >
          looks like
          <bdi dir="ltr"
            >{{ warning.change.prefix
            }}<mark v-if="warning.change.right">{{ warning.change.right }}</mark
            >{{ warning.change.suffix }}</bdi
          >.
        </template>
      </p>
      <p v-for="link in links.slice(0, 2)" :key="link.shown + ' ' + link.actual">
        A link says <bdi dir="ltr">{{ link.shown }}</bdi> but opens
        <bdi dir="ltr">{{ link.actual }}</bdi>.
      </p>
      <details v-if="links.length > 2">
        <summary>
          Show {{ links.length - 2 }} more {{ links.length === 3 ? 'link' : 'links' }}
        </summary>
        <p v-for="link in links.slice(2)" :key="link.shown + ' ' + link.actual">
          <bdi dir="ltr">{{ link.shown }}</bdi> opens <bdi dir="ltr">{{ link.actual }}</bdi>.
        </p>
      </details>
      <p class="guard-advice">Verify the sender another way before replying or following links.</p>
    </div>
  </aside>
</template>

<style scoped>
.impersonation-guard {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 16px;
  padding: 12px 14px;
  background: var(--warning-soft);
  border: 1px solid color-mix(in srgb, var(--warning) 36%, var(--border-color));
  border-radius: var(--radius-card);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.material-symbols-outlined {
  flex: none;
  color: var(--warning);
  font-size: 20px;
}
.impersonation-guard > div {
  min-width: 0;
}
strong {
  font-size: 15px;
  font-weight: 700;
}
p,
details {
  margin-top: 4px;
}
bdi {
  font-weight: 600;
}
bdi[dir] {
  font-family: var(--font-mono);
}
mark {
  color: inherit;
  background: color-mix(in srgb, var(--warning) 24%, transparent);
  text-decoration: underline 2px var(--warning);
  text-underline-offset: 2px;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.guard-advice {
  margin-top: 8px;
}
</style>
