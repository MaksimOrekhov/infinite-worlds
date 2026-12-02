<script setup lang="ts">
import { publicSceneSchema } from '@infinite-worlds/contracts'
import { Diamond, MapPin } from '@lucide/vue'
import { LazyMotion, domAnimation, m } from 'motion-v'
import { computed } from 'vue'
import { visualEffects, type PresentationCue } from '../../presentation/effects'

const props = defineProps<{
  blocks: readonly unknown[]
  playing: boolean
  sequence: number
  duration: number
  interval: number
  shift: number
  cues?: ReadonlySet<PresentationCue>
}>()
const knownTypes = new Set(['description', 'dialogue', 'clue', 'location'])
const blocks = computed(() =>
  props.blocks.map((input) => {
    if (
      typeof input === 'object' &&
      input !== null &&
      'type' in input &&
      typeof input.type === 'string' &&
      !knownTypes.has(input.type)
    )
      return { type: 'unknown' } as const
    const parsed = publicSceneSchema.shape.blocks.element.safeParse(input)
    return parsed.success ? parsed.data : ({ type: 'damaged' } as const)
  }),
)
</script>

<template>
  <div
    class="narrative-blocks"
    :class="playing && visualEffects['sequential-reveal']"
    :data-presentation="playing ? 'playing' : 'still'"
  >
    <LazyMotion :features="domAnimation">
      <m.div
        v-for="(block, index) in blocks"
        :key="sequence + ':' + index"
        :class="playing && index === 0 && visualEffects['fade-in']"
        :initial="playing ? { opacity: 0.88, y: shift } : false"
        :animate="{ opacity: 1, y: 0 }"
        :transition="
          playing
            ? { duration, delay: Math.min(index, 3) * interval }
            : { duration: 0 }
        "
      >
        <p
          v-if="block.type === 'description'"
          class="narrative-description"
        >
          {{ block.text }}
        </p>
        <figure
          v-else-if="block.type === 'dialogue'"
          class="narrative-dialogue"
          :data-presentation-cue="
            cues?.has('dialogue') ? 'dialogue' : undefined
          "
          :style="{ '--cue-delay': Math.min(index, 3) * interval + 's' }"
        >
          <figcaption class="meta">{{ block.speaker }}</figcaption>
          <blockquote>
            <p>{{ block.text }}</p>
          </blockquote>
        </figure>
        <aside
          v-else-if="block.type === 'clue'"
          class="narrative-clue"
          aria-label="Улика"
          :data-presentation-cue="cues?.has('clue') ? 'clue' : undefined"
          :style="{ '--cue-delay': Math.min(index, 3) * interval + 's' }"
        >
          <Diamond
            :size="16"
            :stroke-width="1.6"
            aria-hidden="true"
          />
          <div>
            <p class="meta">Улика</p>
            <p>{{ block.text }}</p>
          </div>
        </aside>
        <p
          v-else-if="block.type === 'location'"
          class="narrative-location"
        >
          <MapPin
            :size="17"
            aria-hidden="true"
          />
          {{ block.name }}
        </p>
        <p
          v-else-if="block.type === 'unknown'"
          class="narrative-notice"
        >
          Этот элемент сцены пока недоступен.
        </p>
        <p
          v-else
          class="narrative-notice"
          role="alert"
        >
          Часть данных сцены повреждена.
        </p>
      </m.div>
    </LazyMotion>
  </div>
</template>

<style scoped>
.narrative-blocks {
  display: grid;
  gap: var(--narrative-gap, 1.15rem);
  font-family: var(--font-narrative);
  font-size: var(--narrative-size, 1.25rem);
  line-height: 1.58;
  overflow-wrap: anywhere;
}
.narrative-description,
.narrative-dialogue,
.narrative-dialogue p,
.narrative-clue p {
  margin: 0;
}
.narrative-dialogue {
  margin-inline-start: var(--dialogue-offset, 0);
  padding-inline-start: 1.1rem;
  border-inline-start: var(--dialogue-rule, 2px solid var(--accent));
}
.narrative-dialogue figcaption {
  color: var(--accent);
  margin: 0 0 0.28rem;
  font-weight: 600;
}
.narrative-dialogue blockquote {
  margin: 0;
}
.narrative-clue {
  display: grid;
  align-items: start;
  grid-template-columns: auto 1fr;
  gap: 0.75rem;
  border-block: 1px solid var(--border);
  background: var(--surface-inset);
  padding: 0.65rem 0.8rem;
  font-size: 0.94rem;
  font-family: var(--font-ui);
}
.narrative-clue svg,
.narrative-clue .meta {
  color: var(--accent);
}
.narrative-clue svg {
  margin-top: 0.11rem;
}
.narrative-clue p + p {
  margin-top: 0.12rem;
}
.narrative-location {
  display: flex;
  gap: 0.6rem;
  align-items: center;
  color: var(--accent);
}
.narrative-notice {
  margin: 0;
  font: 0.9rem var(--font-ui);
  color: var(--text-muted);
}
[data-theme='sci-fi'] .narrative-blocks {
  --narrative-size: 1.16rem;
}
[data-theme='psychological-horror'] .narrative-blocks {
  --dialogue-offset: clamp(0.2rem, 3vw, 2rem);
  --dialogue-rule: 1px solid var(--accent);
  --narrative-gap: 1.4rem;
}
[data-theme='psychological-horror'] .narrative-clue {
  margin-inline-start: var(--dialogue-offset);
  background: transparent;
  border-block-end: 0;
}
[data-theme='neutral'] .narrative-dialogue {
  --dialogue-rule: 1px solid var(--border);
}

.scene-story .narrative-blocks {
  font-size: var(--scene-body-size, 1.25rem);
  gap: var(--scene-paragraph-gap, 1.45rem);
  line-height: 1.67;
}
.scene-story .narrative-dialogue {
  position: relative;
  padding: 0.5rem 1rem 0.55rem 1.45rem;
  border: 0;
  background: linear-gradient(90deg, var(--scene-paper), transparent);
}
.scene-story .narrative-dialogue::before,
.scene-story .narrative-dialogue::after {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 1px;
  background: var(--scene-edge);
  pointer-events: none;
}
.scene-story .narrative-dialogue::after {
  inset-block-end: auto;
  width: 0.36rem;
  height: 0.36rem;
  background: var(--accent);
  transform: translate(-40%, 0.82rem) rotate(45deg);
}
.scene-story .narrative-dialogue .meta {
  margin-bottom: 0.4rem;
}
.scene-story .narrative-clue {
  position: relative;
  isolation: isolate;
  overflow: clip;
  padding: 0.82rem 1.1rem;
  border: 1px solid var(--scene-edge);
  background: var(--scene-paper);
  line-height: 1.55;
}
.scene-story .narrative-clue::after {
  content: '';
  position: absolute;
  z-index: -1;
  pointer-events: none;
  inset: 0;
  opacity: 0;
  background: linear-gradient(
    110deg,
    transparent 20%,
    var(--scene-glow) 50%,
    transparent 80%
  );
}
[data-theme='sci-fi'] .scene-story .narrative-dialogue::after {
  transform: translate(-40%, 0.82rem);
}
[data-theme='psychological-horror'] .scene-story .narrative-clue {
  border-inline-end-color: transparent;
  background: linear-gradient(95deg, var(--scene-paper), transparent);
}
[data-motion='on'] [data-presentation-cue='dialogue']::before {
  transform-origin: top;
  animation: dialogue-rule var(--scene-cue-duration) ease-out var(--cue-delay)
    both;
}
[data-motion='on'] [data-presentation-cue='clue']::after {
  animation: clue-light var(--scene-cue-duration) ease-out var(--cue-delay) both;
}
@keyframes dialogue-rule {
  from {
    transform: scaleY(0.18);
    background: var(--accent);
  }
  to {
    transform: scaleY(1);
    background: var(--scene-edge);
  }
}
@keyframes clue-light {
  from {
    transform: translateX(-58%);
    opacity: 0.6;
  }
  to {
    transform: translateX(58%);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .scene-story :is(.narrative-dialogue, .narrative-clue)::before,
  .scene-story :is(.narrative-dialogue, .narrative-clue)::after {
    animation: none;
  }
}
</style>
