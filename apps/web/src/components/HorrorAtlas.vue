<script setup lang="ts">
import { useId } from 'vue'

defineProps<{ animate: boolean }>()
const id = useId()
</script>

<template>
  <svg
    class="horror-atlas"
    :data-moving="animate"
    viewBox="0 0 720 720"
    fill="none"
    focusable="false"
  >
    <defs>
      <radialGradient
        :id="id + '-sky'"
        cx=".56"
        cy=".44"
        r=".56"
      >
        <stop
          stop-color="#6c807a"
          stop-opacity=".73"
        />
        <stop
          offset=".43"
          stop-color="#425654"
          stop-opacity=".68"
        />
        <stop
          offset=".73"
          stop-color="#202e2c"
          stop-opacity=".46"
        />
        <stop
          offset="1"
          stop-color="#0b1010"
          stop-opacity="0"
        />
      </radialGradient>
      <radialGradient :id="id + '-opening'">
        <stop
          stop-color="#ffeece"
          stop-opacity=".79"
        />
        <stop
          offset=".14"
          stop-color="#ecccaa"
          stop-opacity=".58"
        />
        <stop
          offset=".39"
          stop-color="#ae886d"
          stop-opacity=".26"
        />
        <stop
          offset=".71"
          stop-color="#796b54"
          stop-opacity=".11"
        />
        <stop
          offset="1"
          stop-color="#504a3a"
          stop-opacity="0"
        />
      </radialGradient>
      <radialGradient :id="id + '-mist'">
        <stop
          stop-color="#a1b6ab"
          stop-opacity=".55"
        />
        <stop
          offset=".39"
          stop-color="#91a49c"
          stop-opacity=".35"
        />
        <stop
          offset=".72"
          stop-color="#778982"
          stop-opacity=".13"
        />
        <stop
          offset="1"
          stop-color="#60736e"
          stop-opacity="0"
        />
      </radialGradient>
      <linearGradient
        :id="id + '-west'"
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop
          offset=".14"
          stop-color="#080c0d"
        />
        <stop
          offset=".65"
          stop-color="#121a1a"
        />
        <stop
          offset="1"
          stop-color="#2a3531"
        />
      </linearGradient>
      <linearGradient
        :id="id + '-east'"
        x1="0"
        y1="1"
        x2="1"
        y2="0"
      >
        <stop stop-color="#48504a" />
        <stop
          offset=".33"
          stop-color="#252e2c"
        />
        <stop
          offset=".77"
          stop-color="#111719"
        />
        <stop
          offset="1"
          stop-color="#0b1111"
        />
      </linearGradient>
      <linearGradient
        :id="id + '-valley'"
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        <stop stop-color="#17201e" />
        <stop
          offset="1"
          stop-color="#101416"
          stop-opacity=".18"
        />
      </linearGradient>
      <linearGradient
        :id="id + '-rim'"
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        <stop
          stop-color="#7e8f83"
          stop-opacity="0"
        />
        <stop
          offset=".48"
          stop-color="#8f9b8a"
          stop-opacity=".32"
        />
        <stop
          offset=".73"
          stop-color="#c1a68b"
          stop-opacity=".61"
        />
        <stop
          offset="1"
          stop-color="#6b7066"
          stop-opacity="0"
        />
      </linearGradient>
    </defs>
    <ellipse
      cx="357"
      cy="359"
      rx="365"
      ry="319"
      :fill="'url(#' + id + '-sky)'"
    />
    <g
      class="horror-horizon"
      fill="#343f3a"
    >
      <path
        d="M37 386 87 317l52 24 33-64 32 41 30-120 44 108 22-38 29 37 40-109 32 104 56-30 37 28 34-103 32 80 46-17 73 97-10 91H50Z"
        opacity=".58"
      />
      <path
        d="m148 440 65-82 57 13 32-87 42 110 35-90 22 75 55-17 12-155 27 143 54 28 48-37 62 91v61H133Z"
        opacity=".65"
      />
    </g>
    <g
      class="horror-mist-back"
      :fill="'url(#' + id + '-mist)'"
    >
      <ellipse
        cx="321"
        cy="307"
        rx="313"
        ry="59"
        transform="rotate(-9 321 307)"
        opacity=".74"
      />
      <ellipse
        cx="440"
        cy="343"
        rx="265"
        ry="46"
        transform="rotate(13 440 343)"
        opacity=".42"
      />
    </g>
    <g class="horror-light">
      <ellipse
        cx="410"
        cy="357"
        rx="183"
        ry="153"
        :fill="'url(#' + id + '-opening)'"
      />
      <path
        d="m415 276-18 83 11 4-20 65 21-40 7-24-11-8Z"
        fill="#ead8b8"
        opacity=".76"
      />
      <path
        d="m403 357-35 42 21-11-35 56 52-29 12-47Z"
        fill="#c69d80"
        opacity=".28"
      />
    </g>
    <path
      d="M22 509 119 451l76-3 72-33 41 31 44-31 16 26 44-55 61 53 73-25 43 27 96 53-56 103H74Z"
      :fill="'url(#' + id + '-valley)'"
    />
    <g class="horror-walls">
      <path
        d="M32 132 81 90l49 29 34-11 38 63 39 15 34 85-11 79 30 39-12 37 39 31-31 80-17 86L71 570 20 486 12 377Z"
        :fill="'url(#' + id + '-west)'"
      />
      <path
        d="m91 105 27 110 38 66-15 93 47 91-50 73 148 24 35-105-39-31 12-37-30-39 11-79-34-85-39-15-38-63-34 11Z"
        fill="#121919"
        opacity=".63"
      />
      <path
        d="M714 145 670 113l-61-9-33 37-57 17-11 46-42 31 15 54-35 43 23 48-39 37 37 47-3 77 103 55 95-28 47-97Z"
        :fill="'url(#' + id + '-east)'"
      />
      <path
        d="m670 113-23 125-55 74 9 77-56 98 22 109 95-28 47-97 5-326Z"
        fill="#101819"
        opacity=".58"
      />
      <path
        d="m164 110 38 61 39 15 34 85-11 79 30 39-12 37 39 31-31 80M579 141l-60 17-11 46-42 31 15 54-35 43 23 48-39 37 37 47"
        :stroke="'url(#' + id + '-rim)'"
        stroke-width="1.8"
      />
      <path
        d="m275 271-40 58 16 31-33 51m46-61-61-26-26-77-34-4m151 146-24 34-49 14-17 61m277-209 48-6 28-44 66-19m-177 112 72 26 42 70 80 20m-210-31 63 11 31 53"
        stroke="#9e9a80"
        stroke-opacity=".23"
      />
      <path
        d="m288 426-29 40-15 64m211-196 20-20 24 4M481 391l31 26 11 45"
        stroke="#b09b7d"
        stroke-opacity=".36"
      />
    </g>
    <g
      class="horror-mist-middle"
      :fill="'url(#' + id + '-mist)'"
    >
      <ellipse
        cx="350"
        cy="462"
        rx="330"
        ry="78"
        transform="rotate(-10 350 462)"
        opacity=".82"
      />
      <ellipse
        cx="468"
        cy="426"
        rx="231"
        ry="40"
        transform="rotate(12 468 426)"
        opacity=".55"
      />
      <ellipse
        cx="267"
        cy="393"
        rx="161"
        ry="20"
        transform="rotate(-7 267 393)"
        opacity=".6"
      />
    </g>
    <g fill="#0c1213">
      <path
        d="M22 478 76 471l31 31 40-14 40 31 26-9 30 49 30 24-19 57-121-17-89-67Z"
      />
      <path
        d="m708 465-58 18-21-19-58 44-41-10-25 54-22 8-20 49 67 19 145-24 36-92Z"
      />
      <path
        d="m272 589 61-28 21 9 27-36 24 24 31 3 19 38-42 35H291Z"
        opacity=".65"
      />
    </g>
    <g
      class="horror-mist-front atlas-fog"
      :fill="'url(#' + id + '-mist)'"
    >
      <ellipse
        cx="300"
        cy="562"
        rx="294"
        ry="69"
        transform="rotate(10 300 562)"
        opacity=".64"
      />
      <ellipse
        cx="507"
        cy="551"
        rx="237"
        ry="67"
        transform="rotate(-13 507 551)"
        opacity=".84"
      />
      <ellipse
        cx="479"
        cy="589"
        rx="207"
        ry="30"
        transform="rotate(-7 479 589)"
        opacity=".56"
      />
    </g>
  </svg>
</template>

<style scoped>
.horror-horizon {
  transform-origin: 50% 50%;
}
.horror-light {
  opacity: 0.88;
}
.horror-mist-front {
  opacity: 0.74;
}
[data-moving='true'] .horror-horizon {
  animation: horizon-recede 37s ease-in-out infinite alternate;
}
[data-moving='true'] .horror-mist-back {
  animation: fog-distant 29s ease-in-out infinite alternate;
}
[data-moving='true'] .horror-mist-middle {
  animation: fog-between 23s ease-in-out infinite alternate;
}
[data-moving='true'] .horror-mist-front {
  animation: fog-near 19s ease-in-out infinite alternate;
}
[data-moving='true'] .horror-light {
  animation: hidden-light 17s ease-in-out infinite;
}
@keyframes horizon-recede {
  to {
    transform: translate(-12px, -6px) scale(1.05);
    opacity: 0.79;
  }
}
@keyframes fog-distant {
  from {
    transform: translate(-26px, -14px);
    opacity: 0.69;
  }
  to {
    transform: translate(32px, 8px);
    opacity: 0.86;
  }
}
@keyframes fog-between {
  from {
    transform: translate(33px, 19px);
    opacity: 0.49;
  }
  to {
    transform: translate(-49px, -8px);
    opacity: 0.95;
  }
}
@keyframes fog-near {
  from {
    transform: translate(-43px, 16px);
    opacity: 0.55;
  }
  to {
    transform: translate(53px, -11px);
    opacity: 0.88;
  }
}
@keyframes hidden-light {
  0%,
  100% {
    opacity: 0.79;
  }
  31% {
    opacity: 0.47;
  }
  57% {
    opacity: 0.91;
  }
  73% {
    opacity: 0.74;
  }
}
</style>
