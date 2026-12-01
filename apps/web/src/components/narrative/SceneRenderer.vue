<script setup lang="ts">
import { publicSceneSchema } from '@infinite-worlds/contracts'
import { Diamond, MapPin } from '@lucide/vue'
import { LazyMotion, domAnimation, m } from 'motion-v'
import { computed } from 'vue'
import { visualEffects } from '../../presentation/effects'

const props = defineProps<{
  blocks: readonly unknown[]
  playing: boolean
  sequence: number
  duration: number
  interval: number
  shift: number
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
        :initial="playing ? { opacity: 0.72, y: shift } : false"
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
</style>
