<script setup lang="ts">
import { useId } from 'vue'

defineProps<{ animate: boolean }>()
const id = useId()
const decks = [
  { y: 450, x: 353, width: 284, depth: 108, opacity: 0.3 },
  { y: 378, x: 381, width: 258, depth: 102, opacity: 0.54 },
  { y: 306, x: 410, width: 231, depth: 94, opacity: 0.85 },
].map(({ x, y, width, depth, opacity }) => ({
  y,
  position: `translate(${x} ${y})`,
  opacity,
  outline: `M0 ${-depth} ${width} 0 0 ${depth} ${-width} 0 Z`,
  edge: `M${-width} 0 0 ${depth} ${width} 0`,
  projection: `matrix(${width} ${depth} ${-width} ${depth} 0 ${-depth})`,
}))
const markers = Array.from({ length: 10 }, (_, offset) => ({
  x: 521 + offset * 13.4,
  y: 456 + offset * 5.2,
  height: 7 + ((offset * 13) % 18),
  opacity: offset % 3 === 0 ? 0.36 : 0.8,
}))
const mesh = Array.from({ length: 9 }, (_, index) => {
  const axis = (index + 1) / 10
  return `M${axis} 0V1M0 ${axis}H1`
}).join(' ')
</script>

<template>
  <svg
    class="telemetry"
    :data-moving="animate"
    viewBox="0 0 720 720"
    fill="none"
    focusable="false"
  >
    <defs>
      <radialGradient
        :id="id + '-volume'"
        cx=".56"
        cy=".46"
        r=".54"
      >
        <stop
          stop-color="#4ea4ae"
          stop-opacity=".38"
        />
        <stop
          offset=".46"
          stop-color="#16495c"
          stop-opacity=".4"
        />
        <stop
          offset="1"
          stop-color="#111b39"
          stop-opacity="0"
        />
      </radialGradient>
      <linearGradient
        :id="id + '-plane'"
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop
          stop-color="#78e0d1"
          stop-opacity=".29"
        />
        <stop
          offset=".57"
          stop-color="#227585"
          stop-opacity=".16"
        />
        <stop
          offset="1"
          stop-color="#0b1c2a"
          stop-opacity=".78"
        />
      </linearGradient>
      <linearGradient
        :id="id + '-curtain'"
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        <stop
          stop-color="#88f8ea"
          stop-opacity="0"
        />
        <stop
          offset=".73"
          stop-color="#79e3dd"
          stop-opacity=".09"
        />
        <stop
          offset="1"
          stop-color="#c1fff4"
          stop-opacity=".65"
        />
      </linearGradient>
      <linearGradient
        :id="id + '-beam'"
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop
          stop-color="#8ef8ed"
          stop-opacity="0"
        />
        <stop
          offset=".49"
          stop-color="#9bf8e8"
          stop-opacity=".06"
        />
        <stop
          offset=".79"
          stop-color="#9bf8e8"
          stop-opacity=".35"
        />
        <stop
          offset="1"
          stop-color="#b9fff4"
          stop-opacity=".78"
        />
      </linearGradient>
      <clipPath :id="id + '-volume-window'">
        <path d="M179 210 408 106l250 105v251L382 611 117 474Z" />
      </clipPath>
      <clipPath :id="id + '-top-window'">
        <path d="m410 212 231 94-231 94-231-94Z" />
      </clipPath>
    </defs>
    <ellipse
      cx="388"
      cy="346"
      rx="340"
      ry="298"
      :fill="'url(#' + id + '-volume)'"
    />
    <g
      class="telemetry-survey"
      stroke="#81cad3"
    >
      <path
        d="M95 461 405 164 672 313M40 497l363 167 291-156M147 197l253-111 224 87M109 468l243 105 316-190M400 76v551M67 419v74m608-237v88"
        opacity=".18"
      />
      <path
        d="M121 507 354 619 598 487M174 264l237-102 243 104"
        opacity=".46"
        stroke-dasharray="2 7"
      />
      <path
        d="M76 445h42m-27-9v17m511-256h34m-16-9v17M188 581v19h43m366-51h29v-23"
        opacity=".76"
      />
    </g>
    <g
      v-for="(deck, index) in decks"
      :key="deck.y"
      :transform="deck.position"
    >
      <g
        class="telemetry-deck"
        :style="{ '--deck-offset': index * -1.3 + 's', opacity: deck.opacity }"
      >
        <path
          :d="deck.outline"
          :fill="'url(#' + id + '-plane)'"
          stroke="#84e0df"
        />
        <g :transform="deck.projection">
          <path
            :d="mesh"
            vector-effect="non-scaling-stroke"
            stroke="#a2e3e7"
            stroke-opacity=".34"
          />
          <path
            d="M0 .5H1M.5 0V1"
            vector-effect="non-scaling-stroke"
            stroke="#c3ffed"
            stroke-opacity=".45"
          />
        </g>
        <path
          :d="deck.edge"
          stroke="#bafbf0"
          stroke-opacity=".72"
        />
      </g>
    </g>
    <g stroke="#91eadc">
      <path
        d="M179 306 123 378 69 450m341-50-29 80-28 78m288-252-2 72-2 72M410 212l-29 64-28 66m57-143v-93m0 307v96"
        opacity=".6"
        stroke-dasharray="3 7"
      />
      <path
        d="m253 296 20-9 24 10v17l-20 8-24-9Zm247 17 21-9 23 10v14l-21 10-23-9Z"
        opacity=".45"
      />
      <path
        d="M351 288h-17l-42 24h-55l-76 42H99m352-70h28l45-21h53l42-22h53m-251 156-37 47h-48l-46 27"
        opacity=".55"
      />
    </g>
    <g :clip-path="'url(#' + id + '-volume-window)'">
      <g class="telemetry-curtain">
        <path
          d="M113 105h559v112H113Z"
          :fill="'url(#' + id + '-curtain)'"
          opacity=".55"
        />
        <path
          d="M117 216h551m-472 9h377"
          stroke="#9cf9f1"
          stroke-opacity=".79"
          stroke-width="1.25"
        />
      </g>
    </g>
    <g :clip-path="'url(#' + id + '-top-window)'">
      <g class="telemetry-beam">
        <path
          d="m140 347 165-121 78 39-165 122Z"
          :fill="'url(#' + id + '-beam)'"
        />
        <path
          d="m218 387 165-122"
          stroke="#defff5"
          stroke-width="2.1"
        />
      </g>
    </g>
    <g
      class="telemetry-core"
      stroke="#b6ffeb"
    >
      <path
        d="m410 245 68 29v47l-68 31-68-29v-49Zm0 58 68-29m-68 29-68-29m68 29v49"
        fill="#326f79"
        fill-opacity=".29"
      />
      <path
        d="m410 229 84 37v64l-84 37-84-36v-65Z"
        opacity=".75"
        stroke-dasharray="53 8 4 9"
      />
      <path
        d="M410 273v32l-29 13m29-13 30 13m-30-13 0 35"
        opacity=".56"
      />
      <circle
        cx="410"
        cy="301"
        r="5"
        fill="#d0fff1"
      />
      <circle
        cx="410"
        cy="301"
        r="13"
        stroke-opacity=".57"
      />
    </g>
    <g
      class="telemetry-readout"
      fill="#9de4d9"
    >
      <path
        d="M102 354h19v3h-19zm27 0h8v3h-8zm469-110h24v3h-24zm30 0h11v3h-11z"
        opacity=".72"
      />
      <path
        d="m122 389 34-17h19m-51 26 33-16h30m425-92h29l26-13"
        stroke="#a9efe8"
        opacity=".45"
      />
      <rect
        v-for="marker in markers"
        :key="marker.x"
        v-bind="marker"
        width="2.2"
      />
      <circle
        cx="161"
        cy="354"
        r="4"
      />
      <circle
        cx="292"
        cy="312"
        r="2.8"
      />
      <circle
        cx="524"
        cy="263"
        r="3"
      />
      <circle
        cx="619"
        cy="241"
        r="3"
      />
    </g>
  </svg>
</template>

<style scoped>
.telemetry-curtain {
  transform: translateY(156px);
}
.telemetry-beam {
  transform: translateX(66px);
}
.telemetry-core {
  transform-origin: 410px 301px;
}
[data-moving='true'] .telemetry-curtain {
  animation: curtain 10s linear infinite;
}
[data-moving='true'] .telemetry-beam {
  animation: survey-beam 7s linear infinite -2.7s;
}
[data-moving='true'] .telemetry-deck {
  animation: deck 7.4s var(--film-ease) infinite var(--deck-offset);
}
[data-moving='true'] .telemetry-core {
  animation: core-assembly 7.4s var(--film-ease) infinite;
}
[data-moving='true'] .telemetry-readout {
  animation: signal-return 4.2s ease-in-out infinite;
}
@keyframes curtain {
  0% {
    opacity: 0;
    transform: translateY(-82px);
  }
  20%,
  76% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translateY(409px);
  }
}
@keyframes survey-beam {
  0% {
    opacity: 0;
    transform: translate(-75px, -20px);
  }
  21%,
  70% {
    opacity: 0.9;
  }
  100% {
    opacity: 0;
    transform: translate(272px, 88px);
  }
}
@keyframes deck {
  0%,
  100% {
    transform: translateY(15px) scale(0.94);
  }
  42%,
  71% {
    transform: translateY(-6px) scale(1.02);
  }
}
@keyframes core-assembly {
  0%,
  100% {
    transform: translateY(-12px) scale(0.86);
    opacity: 0.53;
  }
  48%,
  72% {
    transform: translateY(1px) scale(1.02);
    opacity: 1;
  }
}
@keyframes signal-return {
  47% {
    opacity: 0.42;
  }
}
</style>
