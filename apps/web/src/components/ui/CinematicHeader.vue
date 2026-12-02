<script setup lang="ts">
import { SlidersHorizontal } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import PresentationSettings from './PresentationSettings.vue'
import WorldMark from '../WorldMark.vue'

defineProps<{ home?: boolean }>()
</script>

<template>
  <header class="cinematic-header cinematic-frame">
    <RouterLink
      v-if="!home"
      :to="{ name: 'menu' }"
      class="wordmark"
      aria-label="Infinite Worlds, главное меню"
    >
      <WorldMark />
      <span>Infinite Worlds</span>
    </RouterLink>
    <div
      v-else
      class="wordmark"
    >
      <WorldMark />
      <span>Infinite Worlds</span>
    </div>
    <PresentationSettings>
      <button
        type="button"
        class="settings"
      >
        <SlidersHorizontal
          :size="17"
          aria-hidden="true"
        />
        Настройки
      </button>
    </PresentationSettings>
  </header>
</template>

<style scoped>
.cinematic-header {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
  min-height: var(--film-header-height);
  border-bottom: 1px solid var(--film-line);
}
.wordmark,
.settings {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  min-height: 2.75rem;
  white-space: normal;
}
.wordmark {
  font-family: var(--font-title);
  font-size: 1.04rem;
}
.wordmark svg {
  width: 2rem;
  color: var(--film-accent);
}
.settings {
  color: var(--film-muted);
  padding: 0.25rem 0;
  background: none;
  border: 0;
  font-size: 0.88rem;
}
.settings:hover,
a.wordmark:hover {
  color: var(--film-accent);
}
.wordmark svg,
.settings svg {
  flex: none;
}
@media (max-width: 500px) {
  .cinematic-header {
    min-height: 3.8rem;
  }
  .wordmark svg {
    width: 1.6rem;
  }
}
[data-scale='200'] .cinematic-header {
  flex-wrap: wrap;
  padding-block: 0.25rem;
}
@media (max-width: 440px) {
  [data-scale='200'] .cinematic-header {
    min-height: 0;
  }
  [data-scale='200'] .wordmark span {
    display: none;
  }
}
</style>
