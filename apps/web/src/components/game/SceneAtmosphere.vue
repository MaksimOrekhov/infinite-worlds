<script setup lang="ts">
import { visualEffects } from '../../presentation/effects'
</script>
<template>
  <div
    class="scene-atmosphere"
    :class="visualEffects.vignette"
    aria-hidden="true"
  >
    <svg
      class="scene-geometry sci-fi"
      viewBox="0 0 1440 900"
      fill="none"
      focusable="false"
    >
      <defs>
        <pattern
          id="bridge-grid"
          width="31"
          height="31"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M31 0H0v31"
            stroke="#8bd3dd"
            stroke-opacity=".22"
          />
        </pattern>
        <linearGradient id="bridge-wash">
          <stop
            stop-color="#6cadae"
            stop-opacity=".85"
          />
          <stop
            offset="1"
            stop-color="#6cadae"
            stop-opacity="0"
          />
        </linearGradient>
      </defs>
      <path
        d="M0 508h420v392H0zM1054 0h386v306h-386z"
        fill="url(#bridge-grid)"
        opacity=".55"
      />
      <g
        stroke="#79c5cc"
        opacity=".5"
      >
        <path
          d="M1064 87h211l101 101v274M1239 89l106 106v190m-131-296 110 110v86"
        />
        <path d="M0 664h83l108 108h212M0 698h71l93 93h52M0 756h54l80 80h200" />
        <path
          d="M1398 71v81m-15-81v51m-15-51v32M30 816h92m-92 14h69m-69 14h39"
        />
        <path
          d="M1008 86h35m-18-18v36m220 634h28m-14-14v28M69 551h36m-18-18v36"
        />
        <circle
          cx="87"
          cy="551"
          r="44"
          stroke-dasharray="2 5"
        />
        <circle
          cx="1259"
          cy="738"
          r="49"
          stroke-dasharray="2 6"
        />
        <path d="M1300 555h68l44 46v112M953 780h219l89-90h179" />
      </g>
      <path
        d="M0 507h391M1054 305h386"
        stroke="url(#bridge-wash)"
      />
      <path
        d="M1130 134h116M14 745h68M1294 559h66"
        stroke="#81dde5"
        stroke-width="2"
        opacity=".46"
      />
    </svg>
    <svg
      class="scene-geometry horror"
      viewBox="0 0 1440 900"
      fill="none"
      focusable="false"
    >
      <defs>
        <linearGradient
          id="hall-ink"
          x1="1130"
          y1="31"
          x2="1097"
          y2="840"
          gradientUnits="userSpaceOnUse"
        >
          <stop
            stop-color="#d89a8a"
            stop-opacity=".45"
          />
          <stop
            offset=".52"
            stop-color="#854f61"
            stop-opacity=".23"
          />
          <stop
            offset="1"
            stop-color="#c89272"
            stop-opacity=".37"
          />
        </linearGradient>
      </defs>
      <g stroke="url(#hall-ink)">
        <path d="M1040 771V328c0-165 78-233 179-233s178 75 178 233v443" />
        <path d="M1072 755V338c0-142 65-208 147-208s143 77 143 208v417" />
        <path d="M1103 755V342c0-128 62-178 116-178 70 0 112 69 112 178v413" />
        <path d="M1131 755V352c0-102 44-152 88-152s91 52 91 152v403" />
        <path
          d="M1219 92v679m-179 0h357M975 803h465M920 840h520"
          opacity=".65"
        />
        <path
          d="M119 221v517m17-540v564m22-597v615m-91-30h215M41 773h256M69 794h199"
          opacity=".74"
        />
        <path
          d="m-20 518 341 289m-320-246 294 248m-308-180 171 163"
          opacity=".48"
        />
      </g>
      <path
        d="M1315 121h70v170m-318 489v35h156M69 240v-58h94"
        stroke="#ca9383"
        opacity=".34"
      />
    </svg>
    <svg
      class="scene-geometry neutral"
      viewBox="0 0 1440 900"
      fill="none"
      focusable="false"
    >
      <g
        stroke="#b09b78"
        opacity=".38"
      >
        <path
          d="M1130 111h254v551h-254zM1145 126h224v521h-224zM1174 188h170m-170 24h170m-170 24h144m-144 47h170m-170 25h141"
        />
        <path
          d="M37 629h230m-230 20h230m-230 20h183m-183 20h183m-183 20h133m-133 20h133"
        />
        <path d="M1176 458h165v100h-165zM1194 475h130v66h-130z" />
        <path d="M68 104v122m14-122v75m14-75v37M1302 718h80m-57 14h57" />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.scene-atmosphere {
  position: absolute;
  z-index: -1;
  inset: 0;
  overflow: clip;
  pointer-events: none;
}
.scene-geometry {
  position: absolute;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: none;
}
[data-theme='sci-fi'] .scene-atmosphere {
  background:
    radial-gradient(ellipse at 91% 13%, #1b3640, transparent 47%),
    radial-gradient(ellipse at 1% 90%, #112c35, transparent 36%);
}
[data-theme='sci-fi'] .sci-fi {
  display: block;
}
[data-theme='psychological-horror'] .scene-atmosphere {
  background:
    radial-gradient(ellipse at 86% 37%, #52303985, transparent 46%),
    radial-gradient(ellipse at 44% 17%, #312128, transparent 58%),
    radial-gradient(ellipse at 50% 50%, transparent 36%, #0e0a0e 98%);
}
[data-theme='psychological-horror'] .horror {
  display: block;
  transform: skewY(-2deg) translateX(1.5%);
}
[data-theme='neutral'] .scene-atmosphere {
  background: linear-gradient(115deg, #212323, #161819 47%, #2d2b24);
}
[data-theme='neutral'] .neutral {
  display: block;
  opacity: 0.54;
}
[data-theme='psychological-horror'] .effect-vignette::after {
  content: '';
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse at 42% 34%, transparent 32%, #0806099c 100%),
    repeating-linear-gradient(
      123deg,
      transparent 0 11px,
      #b27b7908 12px 13px,
      transparent 14px 21px
    );
}
[data-variant='relay'] .sci-fi,
[data-variant='echo'] .horror,
[data-variant='index'] .neutral {
  translate: 1.8% -1%;
  scale: 1.07;
}
[data-contrast='high'] .scene-atmosphere {
  opacity: 0.24;
}
@media (max-width: 56rem) {
  .scene-geometry {
    opacity: 0.48;
  }
}
</style>
