<script setup lang="ts">
import {
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useSpring,
} from 'motion-v'
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { usePreferences } from '../stores/preferences'
import TelemetryAtlas from './TelemetryAtlas.vue'
import HorrorAtlas from './HorrorAtlas.vue'
import type { CreationArt } from '../presentation/creation-art'

const props = withDefaults(
  defineProps<{ art?: CreationArt; mode?: 'hero' | 'formation' }>(),
  { art: 'neutral', mode: 'hero' },
)
const id = useId()
const preferences = usePreferences()
const reducedMotion = useReducedMotion()
const visible = ref(!document.hidden)
const animate = computed(
  () =>
    visible.value &&
    preferences.effects &&
    preferences.speed !== 'instant' &&
    !reducedMotion.value,
)

function updateVisibility() {
  visible.value = !document.hidden
}
onMounted(() => document.addEventListener('visibilitychange', updateVisibility))
onUnmounted(() =>
  document.removeEventListener('visibilitychange', updateVisibility),
)

const targetX = useMotionValue(0)
const targetY = useMotionValue(0)
const x = useSpring(targetX, { stiffness: 88, damping: 23, mass: 0.65 })
const y = useSpring(targetY, { stiffness: 88, damping: 23, mass: 0.65 })
const plane = ref<HTMLDivElement>()
function paintParallax() {
  if (plane.value)
    plane.value.style.transform = `translate3d(${x.get()}px,${y.get()}px,0)`
}
useMotionValueEvent(x, 'change', paintParallax)
useMotionValueEvent(y, 'change', paintParallax)

function resetParallax() {
  targetX.jump(0)
  targetY.jump(0)
  if (!animate.value) {
    x.jump(0)
    y.jump(0)
  }
}
watch(animate, (active) => {
  if (!active) resetParallax()
})

function follow(event: PointerEvent) {
  if (!animate.value || props.mode !== 'hero' || event.pointerType !== 'mouse')
    return
  const area = (event.currentTarget as HTMLElement).getBoundingClientRect()
  targetX.set(((event.clientX - area.left - area.width / 2) / area.width) * 38)
  targetY.set(((event.clientY - area.top - area.height / 2) / area.height) * 27)
}

const center = 360
function point(radius: number, angle: number, flatten = 1) {
  return [
    +(center + Math.cos(angle) * radius).toFixed(1),
    +(center + Math.sin(angle) * radius * flatten).toFixed(1),
  ] as const
}
const motes = Array.from({ length: 44 }, (_, index) => {
  const [cx, cy] = point(65 + ((index * 71 + 36) % 264), index * 2.39996323)
  return {
    cx,
    cy,
    r: index % 8 === 0 ? 2 : 0.85,
    opacity: 0.22 + ((index * 5) % 9) / 17,
  }
})

const contourPaths = Array.from({ length: 12 }, (_, ring) => {
  const radius = 43 + ring * 13.3
  return (
    Array.from({ length: 81 }, (_, index) => {
      const angle = (index * Math.PI) / 40
      const ripple =
        17 * Math.sin(angle * 2 - 0.8) +
        (8 + ring * 0.57) * Math.sin(angle * 3 + ring * 0.11) +
        4 * Math.cos(angle * 7 - ring * 0.1)
      const [px, py] = point(radius + ripple, angle, 0.9)
      return (index === 0 ? 'M' : 'L') + px + ' ' + py
    }).join(' ') + ' Z'
  )
})

const runes = Array.from({ length: 8 }, (_, index) => {
  const [rx, ry] = point(242, (index * Math.PI) / 4 - Math.PI / 2)
  return 'translate(' + rx + ' ' + ry + ') rotate(' + index * 45 + ')'
})
</script>

<template>
  <div
    class="cinematic-atlas"
    :data-atlas="art"
    :data-atlas-mode="mode"
    :data-animate="animate"
    aria-hidden="true"
    @pointermove="follow"
    @pointerleave="resetParallax"
  >
    <div
      v-if="art === 'neutral' || art === 'runes'"
      class="atlas-halo"
    />
    <div
      ref="plane"
      class="atlas-plane"
    >
      <TelemetryAtlas
        v-if="art === 'sci-fi'"
        :animate="animate"
      />
      <HorrorAtlas
        v-else-if="art === 'psychological-horror'"
        :animate="animate"
      />
      <svg
        v-else
        viewBox="0 0 720 720"
        fill="none"
        focusable="false"
      >
        <defs>
          <radialGradient :id="id + '-halo'">
            <stop
              stop-color="var(--film-lumen)"
              stop-opacity=".48"
            />
            <stop
              offset=".46"
              stop-color="var(--film-aura)"
              stop-opacity=".25"
            />
            <stop
              offset="1"
              stop-color="var(--film-aura)"
              stop-opacity="0"
            />
          </radialGradient>
          <radialGradient
            :id="id + '-terrain'"
            cx=".45"
            cy=".35"
            r=".72"
          >
            <stop
              stop-color="var(--film-lumen)"
              stop-opacity=".6"
            />
            <stop
              offset=".51"
              stop-color="var(--film-aura)"
              stop-opacity=".35"
            />
            <stop
              offset="1"
              stop-color="var(--film-base)"
              stop-opacity=".38"
            />
          </radialGradient>
          <radialGradient :id="id + '-spark'">
            <stop
              stop-color="var(--film-lumen)"
              stop-opacity=".84"
            />
            <stop
              offset="1"
              stop-color="var(--film-lumen)"
              stop-opacity="0"
            />
          </radialGradient>
        </defs>

        <circle
          cx="360"
          cy="360"
          r="340"
          :fill="'url(#' + id + '-halo)'"
          opacity=".68"
        />
        <path
          class="atlas-reference"
          d="M360 22v676M22 360h676M123 123l474 474m0-474L123 597"
          stroke="currentColor"
        />
        <g
          class="atlas-motes"
          fill="currentColor"
        >
          <circle
            v-for="(mote, index) in motes"
            :key="index"
            v-bind="mote"
          />
        </g>

        <g>
          <g
            class="atlas-dial"
            stroke="currentColor"
          >
            <circle
              cx="360"
              cy="360"
              r="318"
              opacity=".32"
            />
            <circle
              cx="360"
              cy="360"
              r="302"
              opacity=".61"
              stroke-dasharray="1 9"
            />
            <circle
              cx="360"
              cy="360"
              r="265"
              opacity=".3"
            />
            <circle
              cx="360"
              cy="360"
              r="223"
              opacity=".35"
              stroke-dasharray="48 6 3 6"
            />
            <rect
              x="162"
              y="162"
              width="396"
              height="396"
              transform="rotate(45 360 360)"
              opacity=".29"
            />
            <path
              d="M360 95c146 0 265 119 265 265M95 360c0 146 119 265 265 265"
              stroke-width="2"
              stroke-dasharray="120 35 14 95"
              opacity=".67"
            />
          </g>
          <circle
            cx="360"
            cy="360"
            r="181"
            :fill="'url(#' + id + '-terrain)'"
          />
          <g
            class="atlas-land"
            stroke="currentColor"
          >
            <path
              v-for="(path, index) in contourPaths"
              :key="index"
              :d="path"
              :opacity="0.21 + index * 0.039"
            />
          </g>
          <g
            class="atlas-orbits"
            stroke="currentColor"
          >
            <ellipse
              cx="360"
              cy="360"
              rx="295"
              ry="104"
              transform="rotate(-27 360 360)"
              opacity=".62"
            />
            <ellipse
              cx="360"
              cy="360"
              rx="282"
              ry="117"
              transform="rotate(31 360 360)"
              opacity=".37"
            />
            <ellipse
              cx="360"
              cy="360"
              rx="241"
              ry="83"
              transform="rotate(-61 360 360)"
              opacity=".46"
            />
            <circle
              cx="563"
              cy="251"
              r="43"
              :fill="'url(#' + id + '-spark)'"
              stroke="none"
            />
            <path
              d="M563 231v40m-20-20h40"
              opacity=".75"
            />
            <circle
              cx="563"
              cy="251"
              r="4"
              fill="currentColor"
              stroke="none"
            />
            <circle
              cx="174"
              cy="424"
              r="3"
              fill="currentColor"
              stroke="none"
            />
          </g>
          <g
            v-if="art === 'runes'"
            class="atlas-runes"
            stroke="currentColor"
          >
            <path
              v-for="transform in runes"
              :key="transform"
              :transform="transform"
              d="M-9 9 0-13 9 9 0 5Zm9-22V14m-5-13h10"
              stroke-width="1.4"
            />
          </g>
          <path
            class="atlas-trace"
            pathLength="100"
            d="M197 411 255 335l58 20 57-79 60-10 45 42 79-32M313 355l-24 80 81-79 60 41 45-89"
            stroke="currentColor"
            stroke-width="1.6"
          />
          <g fill="currentColor">
            <circle
              cx="255"
              cy="335"
              r="2"
            />
            <circle
              cx="313"
              cy="355"
              r="3"
            />
            <circle
              cx="370"
              cy="276"
              r="3"
            />
            <circle
              cx="430"
              cy="266"
              r="2"
            />
            <circle
              cx="475"
              cy="308"
              r="3"
            />
          </g>
        </g>
      </svg>
    </div>
  </div>
</template>

<style scoped>
.cinematic-atlas {
  position: relative;
  isolation: isolate;
  color: var(--film-accent);
  width: 100%;
  aspect-ratio: 1;
  overflow: clip;
}
.atlas-plane,
.atlas-halo {
  position: absolute;
  inset: 0;
}
.atlas-plane,
.atlas-halo,
svg {
  pointer-events: none;
}
svg {
  display: block;
  width: 100%;
  height: auto;
}
.atlas-halo {
  background:
    radial-gradient(
      ellipse at 63% 46%,
      color-mix(in srgb, var(--film-aura) 42%, transparent),
      transparent 49%
    ),
    radial-gradient(
      ellipse at 39% 66%,
      color-mix(in srgb, var(--film-trail) 26%, transparent),
      transparent 48%
    );
}
.atlas-reference {
  opacity: 0.14;
}
.atlas-trace {
  opacity: 0.65;
}
.atlas-orbits,
.atlas-dial,
.atlas-land,
.atlas-motes {
  transform-origin: 50% 50%;
}
[data-animate='true'] .atlas-halo {
  animation: light-drift 29s ease-in-out infinite alternate;
}
[data-animate='true'] .atlas-motes {
  animation: particles 28s ease-in-out infinite alternate;
}
[data-animate='true'] .atlas-orbits {
  animation: orbit 58s linear infinite;
}
[data-animate='true'] .atlas-dial {
  animation: orbit 115s linear infinite reverse;
}
[data-animate='true'] .atlas-land {
  animation: contour 17s var(--film-ease) infinite alternate;
}
[data-animate='true'] .atlas-trace {
  animation: trace 14s var(--film-ease) infinite;
}
[data-animate='true'] .atlas-runes {
  animation: ember 13s ease-in-out infinite;
}
[data-atlas-mode='hero'] .atlas-orbits {
  animation-duration: 74s;
}
@keyframes orbit {
  to {
    transform: rotate(360deg);
  }
}
@keyframes light-drift {
  to {
    transform: translate(-4%, 4%) scale(1.1);
    opacity: 0.62;
  }
}
@keyframes particles {
  to {
    transform: translate(4%, -3%) rotate(9deg) scale(1.06);
    opacity: 0.68;
  }
}
@keyframes contour {
  from {
    transform: scale(0.91) rotate(-5deg);
    opacity: 0.56;
  }
  to {
    transform: scale(1.05) rotate(5deg);
    opacity: 0.97;
  }
}
@keyframes trace {
  0%,
  100% {
    stroke-dasharray: 2 98;
    stroke-dashoffset: 0;
    opacity: 0.23;
  }
  42%,
  65% {
    stroke-dasharray: 100 0;
    stroke-dashoffset: 0;
    opacity: 0.88;
  }
}
@keyframes ember {
  0%,
  100% {
    opacity: 0.69;
  }
  24% {
    opacity: 0.32;
  }
  61% {
    opacity: 0.87;
  }
  80% {
    opacity: 0.49;
  }
}
@media (prefers-reduced-motion: reduce) {
  .cinematic-atlas :is(div, g, path) {
    animation: none;
  }
}
</style>
