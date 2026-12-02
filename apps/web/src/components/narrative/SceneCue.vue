<script setup lang="ts">
import { Radio, TriangleAlert } from '@lucide/vue'
import { visualEffects } from '../../presentation/effects'

defineProps<{
  playing?: boolean
  glitch?: boolean
  emergencyExample?: boolean
}>()
</script>

<template>
  <aside
    class="transmission"
    :class="[
      playing && visualEffects[emergencyExample ? 'emergency' : 'transmission'],
      playing && glitch && visualEffects['controlled-glitch'],
    ]"
    :aria-label="
      emergencyExample ? 'Образец аварийного акцента' : 'Входящая передача'
    "
  >
    <TriangleAlert
      v-if="emergencyExample"
      :size="19"
      aria-hidden="true"
    />
    <Radio
      v-else
      :size="19"
      aria-hidden="true"
    />
    <div>
      <p class="meta">
        {{
          emergencyExample ? 'Образец аварийного акцента' : 'Входящая передача'
        }}
      </p>
      <p>
        {{
          emergencyExample
            ? 'Демонстрация оформления на визуальном стенде.'
            : 'Получен отчёт по поручению.'
        }}
      </p>
    </div>
  </aside>
</template>

<style scoped>
.transmission {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.8rem 1rem;
  border: 1px solid var(--scene-edge, var(--border));
  border-inline-start: 3px double var(--accent);
  background: linear-gradient(
    105deg,
    var(--scene-paper, var(--surface-panel)),
    var(--surface-inset)
  );
  margin-block: 0 1rem;
}
.transmission svg,
.transmission .meta {
  color: var(--accent);
}
.transmission p {
  margin: 0;
}
.transmission p + p {
  margin-top: 0.2rem;
}
.effect-transmission::after {
  content: '';
  pointer-events: none;
  position: absolute;
  inset: 0;
  background: linear-gradient(
    115deg,
    transparent 42%,
    var(--scene-glow, var(--border)),
    transparent 62%
  );
  animation: receive var(--scene-cue-duration, 460ms) ease-out both;
}
.effect-offset::before {
  content: '';
  pointer-events: none;
  position: absolute;
  inset: 3px 4px;
  border: 1px solid var(--accent);
  animation: frame-offset 140ms ease-out both;
}
.effect-emergency {
  animation: emergency-frame 400ms ease-out both;
}
@keyframes emergency-frame {
  from {
    box-shadow: inset 0 0 0 0 transparent;
  }
  to {
    box-shadow: inset 0 0 0 1px var(--accent);
  }
}
@keyframes receive {
  from {
    transform: translateX(-58%);
    opacity: 0.8;
  }
  to {
    transform: translateX(58%);
    opacity: 0;
  }
}
@keyframes frame-offset {
  from {
    translate: 3px;
    opacity: 0.46;
  }
  to {
    translate: 0;
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .effect-emergency,
  .transmission::after,
  .transmission::before {
    animation: none;
  }
}
</style>
