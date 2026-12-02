<script setup lang="ts">
import { usePageVisibility } from '../../presentation/useScenePresentation'

const visible = usePageVisibility()
</script>

<template>
  <div
    class="scene-atmosphere"
    :data-background-motion="visible ? 'visible' : 'paused'"
    aria-hidden="true"
  >
    <svg
      class="scene-geometry chart"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      focusable="false"
    >
      <g
        class="chart-rings"
        transform="translate(179 624)"
      >
        <circle
          r="224"
          stroke-dasharray="1 9"
        />
        <circle r="198" />
        <circle
          r="151"
          stroke-dasharray="37 8 1 8"
        />
        <circle r="103" />
        <circle
          r="58"
          stroke-dasharray="2 7"
        />
        <path
          d="M-242 0h484M0-242v484M-150-150 150 150m0-300-300 300"
          opacity=".36"
        />
        <path
          class="chart-route"
          d="M-118 151Q25 169 99 40T278-108 432-80"
          stroke-dasharray="5 17"
        />
        <path
          d="m0-138 16 117 75 21-75 18L0 138-16 18-91 0l75-21Z"
          fill="currentColor"
          fill-opacity=".08"
        />
        <path
          d="m0-23 23 23L0 23-23 0Z"
          fill="currentColor"
          fill-opacity=".46"
        />
        <g
          class="chart-beacon"
          fill="currentColor"
          stroke="none"
        >
          <circle
            cx="99"
            cy="40"
            r="3"
          />
          <circle
            cx="278"
            cy="-108"
            r="2"
          />
          <circle
            cx="432"
            cy="-80"
            r="3"
          />
        </g>
      </g>
      <g class="chart-coast">
        <path
          d="M1670 118c-85-39-129 43-184 23s-78-54-132-14-20 112-76 169-114 21-105 98 97 25 86 137 11 202-57 252m468-620c-103-27-134 29-179 22s-106-22-132 49 1 91-50 144-42 97-12 117 22 107 3 178m359-500c-57 8-69 58-129 27s-122 17-120 77 9 110-43 139 5 65-19 127m221-285c-35-16-48 61-90 32s-40-8-35 47-30 106-45 128"
        />
        <path
          d="M1594 64c-165-30-148 32-234 5s-146 40-143 134-108 110-97 186-6 114 34 174 8 98-30 147"
          stroke-dasharray="3 7"
        />
        <circle
          cx="1378"
          cy="542"
          r="70"
          stroke-dasharray="1 7"
        />
        <path d="M1378 475v134m-67-67h134m-67-12 12 12-12 12-12-12Z" />
      </g>
      <path
        d="M60 350V86h176m1102 733h202V615M64 338h6m-6-11h11m1446 295h13m-8 12h8"
        opacity=".52"
      />
    </svg>
    <svg
      class="scene-geometry telemetry"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      focusable="false"
    >
      <g class="telemetry-floor">
        <path
          d="M783 471 1050 900m-205-429 397 429M896 471l580 429M941 471l837 429M746 471 714 900m-21-429L460 900m183-429L153 900m450-429L-175 900M505 493h564m-599 13h641m-696 20h741m-784 25h856m-903 35h995M181 638h1258M78 715h1510M0 832h1600"
        />
        <path
          d="M76 713h1489M178 637h1263"
          class="telemetry-pulse"
          stroke-width="2"
          stroke-dasharray="2 36 45 11 2 170"
        />
      </g>
      <g class="telemetry-frame">
        <path
          d="M1580 64h-279l-158 129v289l90 75h177l76-75h94m0-380h-259l-141 114v247l67 55h149l72-73h112"
        />
        <path
          d="M1180 272h46m-46 17h89m-89 17h56m-56 17h90m-91 86h37m240 84h72m-42 15h41m-27 14h30"
        />
        <path
          d="M1195 207h363v254h-363z"
          opacity=".27"
        />
        <path
          d="M1214 397h30l29-64h33l32 24 30-102h24l21 112h22l22-44h52l29 42h17"
          class="telemetry-pulse"
          stroke-width="2"
        />
        <path
          d="M1202 239h349m-349 45h349m-349 45h349m-349 45h349m-349 45h349M1232 219v235m43-235v235m43-235v235m43-235v235m43-235v235m43-235v235m43-235v235m43-235v235"
          opacity=".26"
        />
        <path
          d="M1196 219h360"
          class="telemetry-sweep"
          stroke-width="2"
        />
        <path
          d="M71 487H41v-59m0 134v65h92l72 86h118m-266-99h88l73 85h96m-156-52v-91H64m-16-20h35m-35-14h57"
        />
      </g>
      <path
        d="M1330 673h161l29 30h-160zM1428 734h63l29 30h-62zM100 260h103l46 46h-103z"
        fill="currentColor"
        fill-opacity=".09"
      />
    </svg>
    <div class="haze horror mist-back" />
    <svg
      class="scene-geometry horror silhouettes"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      focusable="false"
    >
      <path
        fill="#392f30"
        opacity=".72"
        d="m0 562 71-55 12-58 66 40 77 123 61 48 59 92 141-45 75 193H0zm1600-380-84 72-31-54-48 252-44-13-34-72-38 39-66 191-74 35-45 67-163 56 60 145h567Z"
      />
      <path
        fill="#19161c"
        d="m0 564 42-32 44 14 29-17 72 114 74 40 50 131 222 10V900H0zm1600-28-67-204-43 121-40 27-9 108-49-33-21 94-70 29-61 107-180 49v66h540Z"
      />
      <path
        fill="#100f15"
        d="m0 705 76-61 36 51 84 94 59 12 19 43 116 56H0zm1600-248-54 44-33 113-44 36-32 72-117 92-134 86h414Z"
      />
      <path
        class="horror-fracture"
        d="m1600 167-86 90-29-53-48 249-46-17-33-67-35 39-66 191-76 36-47 63-162 59m421-318-31 77-11 110-46 49-11 53m142-277 24 44-16 105m124-268-28 89 9 43m-1457 46 21-57 64 41 35 52"
      />
      <path
        d="m1553 496-40 113-46 39-27 68-34 25m-1261-23 30 54 42 21"
        stroke="#755052"
        opacity=".52"
      />
    </svg>
    <div class="haze horror mist-middle" />
    <div class="haze horror mist-front" />
  </div>
</template>

<style scoped>
.scene-atmosphere {
  position: fixed;
  inset: 0;
  overflow: clip;
  z-index: -1;
  pointer-events: none;
  background: var(--scene-horizon);
}
.scene-atmosphere::after {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--scene-scrim);
}
.scene-geometry {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  color: var(--scene-light);
  stroke: currentColor;
  display: none;
}
.chart-rings {
  opacity: 0.62;
}
.chart-coast {
  opacity: 0.43;
}
.chart-route {
  stroke-width: 1.8;
}
.chart-beacon {
  opacity: 0.74;
}
.telemetry-floor {
  opacity: 0.33;
}
.telemetry-frame {
  opacity: 0.58;
}
.telemetry-sweep {
  opacity: 0.6;
  filter: drop-shadow(0 0 6px currentColor);
}
.haze {
  position: absolute;
  inset: 0;
}
.horror {
  display: none;
}
.silhouettes {
  stroke: none;
}
.horror-fracture {
  stroke: #bd9880;
  stroke-width: 1.2;
  opacity: 0.46;
}
.mist-back {
  background:
    radial-gradient(ellipse at 86% 37%, #d2a08342, transparent 29%),
    radial-gradient(ellipse at 14% 64%, #815e584a, transparent 26%);
}
.mist-middle {
  background:
    radial-gradient(ellipse at 84% 61%, #ad877450, transparent 30%),
    radial-gradient(ellipse at 13% 70%, #a28e8652, transparent 26%);
}
.mist-front {
  background:
    radial-gradient(ellipse at 70% 91%, #876f6254, transparent 31%),
    radial-gradient(ellipse at 4% 91%, #7560696e, transparent 32%);
}
[data-theme='neutral'] .scene-atmosphere {
  --scene-light: #b69062;
  --scene-horizon:
    radial-gradient(ellipse at 8% 67%, #524032, transparent 43%),
    radial-gradient(ellipse at 92% 23%, #382a25, transparent 36%), #171818;
  --scene-scrim:
    radial-gradient(
      ellipse at 49% 41%,
      #111415 5%,
      #141616f0 28%,
      #14161600 70%
    ),
    linear-gradient(#101111eb, transparent 18% 80%, #110f0dc7);
}
[data-theme='sci-fi'] .scene-atmosphere {
  --scene-light: #6dc3d5;
  --scene-horizon:
    radial-gradient(ellipse at 84% 30%, #193f50, transparent 48%),
    radial-gradient(ellipse at 17% 83%, #214555, transparent 45%), #09131d;
  --scene-scrim:
    radial-gradient(
      ellipse at 49% 39%,
      #08121b 13%,
      #08111bf2 31%,
      #0c202a00 66%
    ),
    linear-gradient(#080e17ec, transparent 21% 80%, #070b13b8);
}
[data-theme='psychological-horror'] .scene-atmosphere {
  --scene-horizon:
    radial-gradient(ellipse at 87% 45%, #6f5444, transparent 40%),
    radial-gradient(ellipse at 9% 44%, #463840, transparent 32%), #110e14;
  --scene-scrim:
    radial-gradient(
      ellipse at 48% 39%,
      #140f15 19%,
      #140f15e8 33%,
      #140f1500 67%
    ),
    radial-gradient(ellipse at 52% 46%, transparent 33%, #0a080dc4 100%),
    linear-gradient(#0b0910ea, transparent 23% 68%, #0c090dd4);
}
[data-theme='neutral'] .chart,
[data-theme='sci-fi'] .telemetry,
[data-theme='psychological-horror'] .horror {
  display: block;
}
[data-variant='relay'] .telemetry,
[data-variant='echo'] .silhouettes,
[data-variant='index'] .chart {
  translate: 1.8% -1%;
  scale: 1.07;
}
[data-motion='on'] .chart-beacon {
  animation: breathe 9s ease-in-out infinite alternate;
}
[data-motion='on'] .telemetry-pulse {
  animation: breathe 6s ease-in-out infinite alternate;
}
[data-motion='on'] .telemetry-sweep {
  animation: sweep 13s linear infinite;
}
[data-motion='on'] .mist-back {
  animation: drift 46s ease-in-out infinite alternate-reverse;
}
[data-motion='on'] .mist-middle {
  animation: drift 31s ease-in-out infinite alternate;
}
[data-motion='on'] .mist-front {
  animation: drift 38s ease-in-out -13s infinite alternate-reverse;
}
[data-background-motion='paused']
  :is(.chart-beacon, .telemetry-pulse, .telemetry-sweep, .haze) {
  animation-play-state: paused;
}
[data-contrast='high'] .scene-atmosphere {
  opacity: 0.2;
}
@keyframes breathe {
  from {
    opacity: 0.36;
  }
  to {
    opacity: 0.9;
  }
}
@keyframes sweep {
  0%,
  15% {
    transform: translateY(0);
    opacity: 0;
  }
  21% {
    opacity: 0.88;
  }
  76% {
    opacity: 0.55;
  }
  85%,
  100% {
    transform: translateY(231px);
    opacity: 0;
  }
}
@keyframes drift {
  from {
    transform: translateX(-6%) scale(1.09);
    opacity: 0.57;
  }
  to {
    transform: translateX(6%) scale(1.17);
    opacity: 0.94;
  }
}
@media (max-width: 56rem) {
  .scene-geometry {
    opacity: 0.48;
  }
}
@media (prefers-reduced-motion: reduce) {
  .scene-atmosphere
    :is(.chart-beacon, .telemetry-pulse, .telemetry-sweep, .haze) {
    animation: none;
  }
}
</style>
