<script setup lang="ts">
import { BookOpen } from '@lucide/vue'
import { previewHistory } from '../../presentation/preview-scene'
import GameDialog from '../ui/GameDialog.vue'
</script>

<template>
  <GameDialog
    title="Журнал кампании"
    description="Южный створ · Подтверждённые сцены"
    placement="side"
  >
    <template #trigger>
      <button
        type="button"
        class="rail-button"
      >
        <BookOpen
          :size="18"
          :stroke-width="1.55"
          aria-hidden="true"
        />
        Журнал
      </button>
    </template>
    <ol class="journal-entries">
      <li
        v-for="entry in previewHistory"
        :key="entry.title"
      >
        <p class="meta">{{ entry.time }}</p>
        <h3>{{ entry.title }}</h3>
        <p>{{ entry.text }}</p>
      </li>
    </ol>
  </GameDialog>
</template>

<style scoped>
.journal-entries {
  list-style: none;
  padding: 0;
  margin: 0;
}
.journal-entries li {
  position: relative;
  padding: 0.2rem 0.65rem 1.65rem 1.35rem;
  border-inline-start: 1px solid var(--border);
  margin-inline-start: 0.25rem;
}
.journal-entries li::before {
  content: '';
  position: absolute;
  inset: 0.51rem auto auto -0.22rem;
  width: 0.38rem;
  height: 0.38rem;
  transform: rotate(45deg);
  background: var(--accent);
}
.journal-entries p {
  margin: 0;
}
.journal-entries h3 {
  margin: 0.35rem 0 0.45rem;
  font: 400 1.25rem/1.2 var(--font-title);
}
.journal-entries li > p:last-child {
  color: var(--text-muted);
  line-height: 1.6;
}
</style>
