<script setup>
defineProps({
  title: { type: String, default: 'No emails in your inbox.' },
  subtitle: {
    type: String,
    default: 'Nothing to do here but nap. New mail that needs you will show up on its own.',
  },
})
</script>

<template>
  <div class="empty-inbox-state" role="status" aria-live="polite">
    <svg
      class="empty-inbox-art"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 480 360"
      role="img"
      aria-label="A cookie in a nightcap, asleep in an open envelope"
    >
      <ellipse class="empty-inbox-shadow" cx="240" cy="330" rx="184" ry="13" fill="#d7e1dc" />
      <path
        d="M84 184 L226 62 Q240 50 254 62 L396 184 Z"
        fill="#bbcdc3"
        stroke="#bbcdc3"
        stroke-width="12"
        stroke-linejoin="round"
      />
      <path d="M88 184 H392 V224 H88 Z" fill="#1c4636" />
      <path
        d="M316 135 A80 80 0 1 1 278 90 A15 15 0 0 0 281 112 A14 14 0 0 0 296 130 A14 14 0 0 0 316 135 Z"
        fill="#d29a3e"
      />
      <g fill="#143427">
        <ellipse cx="190" cy="140" rx="8" ry="7" />
        <ellipse cx="252" cy="118" rx="9" ry="7.5" transform="rotate(-18 252 118)" />
        <ellipse cx="299" cy="158" rx="7" ry="8" />
        <ellipse cx="178" cy="186" rx="6" ry="7" />
        <ellipse cx="290" cy="194" rx="7" ry="6" />
        <ellipse cx="240" cy="140" rx="5.5" ry="5" />
      </g>
      <g
        fill="none"
        stroke="#0e271d"
        stroke-width="4.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M203 163 Q213 173 223 163" />
        <path d="M255 163 Q265 173 275 163" />
        <path d="M231 178 Q239 187 247 178" />
      </g>
      <ellipse cx="200" cy="180" rx="9" ry="5.5" fill="#c75a4c" opacity=".55" />
      <ellipse cx="278" cy="180" rx="9" ry="5.5" fill="#c75a4c" opacity=".55" />
      <path
        d="M172 118 C168 76 142 58 112 78 C132 36 212 34 246 88 Q204 84 172 118 Z"
        fill="#327056"
        stroke="#327056"
        stroke-width="6"
        stroke-linejoin="round"
      />
      <path
        d="M146 71 Q144 58 154 47 M168 90 Q172 66 196 52"
        fill="none"
        stroke="#b6d3c5"
        stroke-width="9"
      />
      <path
        d="M170 122 Q204 88 248 88"
        fill="none"
        stroke="#b6d3c5"
        stroke-width="18"
        stroke-linecap="round"
      />
      <circle cx="110" cy="84" r="15" fill="#b6d3c5" />
      <path
        d="M78 184 L226 222 Q240 226 254 222 L402 184 V308 Q402 326 384 326 H96 Q78 326 78 308 Z"
        fill="#e8efea"
      />
      <path
        d="M86 320 L206 246 M394 320 L274 246"
        fill="none"
        stroke="#bbcdc3"
        stroke-width="4"
        stroke-linecap="round"
      />
      <path
        d="M78 184 L226 222 Q240 226 254 222 L402 184"
        fill="none"
        stroke="#9db6a8"
        stroke-width="4"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <ellipse cx="190" cy="212" rx="15" ry="11" fill="#d29a3e" transform="rotate(14 190 212)" />
      <ellipse cx="290" cy="212" rx="15" ry="11" fill="#d29a3e" transform="rotate(-14 290 212)" />
      <g fill="none" stroke="#327056" stroke-linecap="round" stroke-linejoin="round">
        <path d="M326 104 h14 l-14 16 h14" stroke-width="5" />
        <path d="M354 68 h19 l-19 22 h19" stroke-width="6" />
        <path d="M390 24 h25 l-25 29 h25" stroke-width="7" />
      </g>
      <g fill="#d29a3e">
        <circle cx="426" cy="322" r="6" />
        <circle cx="442" cy="329" r="4" />
        <circle cx="419" cy="333" r="3.5" />
      </g>
    </svg>
    <h2 class="empty-inbox-title">{{ title }}</h2>
    <p v-if="subtitle" class="empty-inbox-subtitle">{{ subtitle }}</p>
  </div>
</template>

<style scoped>
.empty-inbox-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: clamp(32px, 8vh, 88px) var(--space-3);
  margin: auto;
  width: 100%;
}

.empty-inbox-art {
  width: clamp(220px, 28vw, 340px);
  max-width: 100%;
  height: auto;
  margin-bottom: var(--space-3);
}

.empty-inbox-title {
  margin: 0;
  font-size: clamp(24px, 2.4vw, 30px);
  font-weight: 700;
  letter-spacing: var(--heading-tracking);
  line-height: 1.2;
  color: var(--text-primary);
}

.empty-inbox-subtitle {
  margin: 12px 0 0;
  max-width: 44ch;
  font-size: var(--font-body);
  line-height: 1.55;
  color: var(--text-secondary);
  text-wrap: balance;
}

:global([data-theme='dark']) .empty-inbox-shadow {
  opacity: 0.18;
}
</style>
