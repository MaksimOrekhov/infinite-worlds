<script setup lang="ts">
import { X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from 'reka-ui'

defineProps<{
  title: string
  description: string
  placement?: 'center' | 'side'
}>()
defineEmits<{ openChange: [open: boolean] }>()
</script>

<template>
  <DialogRoot @update:open="$emit('openChange', $event)">
    <DialogTrigger as-child><slot name="trigger" /></DialogTrigger>
    <DialogPortal to="#world-overlays">
      <DialogOverlay class="game-dialog-overlay" />
      <DialogContent
        class="game-dialog"
        :data-placement="placement ?? 'center'"
      >
        <header class="game-dialog-header">
          <div>
            <DialogTitle class="game-dialog-title">{{ title }}</DialogTitle>
            <DialogDescription class="game-dialog-description">
              {{ description }}
            </DialogDescription>
          </div>
          <DialogClose as-child>
            <button
              type="button"
              class="ui-button"
              aria-label="Закрыть окно"
            >
              <X
                :size="19"
                aria-hidden="true"
              />
            </button>
          </DialogClose>
        </header>
        <slot />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.game-dialog-overlay {
  position: fixed;
  z-index: 20;
  inset: 0;
  background: var(--backdrop);
}
.game-dialog {
  position: fixed;
  z-index: 21;
  color: var(--text-primary);
  background: var(--surface-panel);
  border: 1px solid var(--border);
  box-shadow: 0 1.5rem 5rem rgb(0 0 0 / 35%);
  width: min(37rem, calc(100vw - 2rem));
  max-height: calc(100dvh - 2rem);
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%);
  overflow: auto;
  overscroll-behavior: contain;
  padding: clamp(1.25rem, 3vw, 2rem);
}
.game-dialog[data-placement='side'] {
  inset: 0 0 0 auto;
  max-height: 100dvh;
  width: min(38rem, 100vw);
  transform: none;
}
.game-dialog-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1.75rem;
}
.game-dialog-title {
  margin: 0;
  font: 400 clamp(1.6rem, 4vw, 2.45rem)/1.07 var(--font-title);
}
.game-dialog-description {
  color: var(--text-muted);
  margin: 0.55rem 0 0;
  font-size: 0.9rem;
  line-height: 1.55;
}
.game-dialog-header button {
  aspect-ratio: 1;
  padding-inline: 0.62rem;
  flex-shrink: 0;
}
</style>
