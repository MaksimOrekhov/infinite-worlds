<template>
  <svg
    class="world-atlas"
    viewBox="0 0 900 860"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <radialGradient
        id="atlas-veil"
        cx="52%"
        cy="48%"
        r="54%"
      >
        <stop stop-color="#323348" />
        <stop
          offset=".46"
          stop-color="#222233"
        />
        <stop
          offset=".8"
          stop-color="#15151f"
        />
        <stop
          offset="1"
          stop-color="#101015"
          stop-opacity="0"
        />
      </radialGradient>
      <radialGradient
        id="atlas-world"
        cx="27%"
        cy="24%"
        r="77%"
      >
        <stop stop-color="#464354" />
        <stop
          offset=".25"
          stop-color="#282839"
        />
        <stop
          offset=".68"
          stop-color="#141620"
        />
        <stop
          offset="1"
          stop-color="#0d0e16"
        />
      </radialGradient>
      <linearGradient
        id="atlas-metal"
        x1="120"
        y1="110"
        x2="680"
        y2="750"
        gradientUnits="userSpaceOnUse"
      >
        <stop
          stop-color="#ba9369"
          stop-opacity=".85"
        />
        <stop
          offset=".4"
          stop-color="#846c61"
          stop-opacity=".38"
        />
        <stop
          offset=".66"
          stop-color="#656777"
          stop-opacity=".22"
        />
        <stop
          offset="1"
          stop-color="#e0b27a"
          stop-opacity=".62"
        />
      </linearGradient>
      <linearGradient
        id="atlas-limb"
        x1="257"
        y1="231"
        x2="649"
        y2="664"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="#f6c897" />
        <stop
          offset=".33"
          stop-color="#ba937f"
          stop-opacity=".58"
        />
        <stop
          offset=".67"
          stop-color="#73697a"
          stop-opacity=".13"
        />
        <stop
          offset="1"
          stop-color="#c1a08a"
          stop-opacity=".35"
        />
      </linearGradient>
      <radialGradient id="atlas-star">
        <stop stop-color="#ffe9a8" />
        <stop
          offset=".12"
          stop-color="#e6b781"
          stop-opacity=".9"
        />
        <stop
          offset=".4"
          stop-color="#d99165"
          stop-opacity=".25"
        />
        <stop
          offset="1"
          stop-color="#d99165"
          stop-opacity="0"
        />
      </radialGradient>
      <pattern
        id="atlas-points"
        width="22"
        height="22"
        patternUnits="userSpaceOnUse"
      >
        <circle
          cx="1"
          cy="1"
          r=".7"
          fill="#b5acaf"
          opacity=".23"
        />
      </pattern>
      <clipPath id="atlas-disc">
        <circle
          cx="460"
          cy="407"
          r="196"
        />
      </clipPath>
    </defs>
    <ellipse
      cx="474"
      cy="421"
      rx="434"
      ry="365"
      fill="url(#atlas-veil)"
    />
    <path
      d="M104 159h725v531H104z"
      fill="url(#atlas-points)"
      opacity=".55"
    />
    <g
      class="atlas-orbits"
      stroke="url(#atlas-metal)"
    >
      <circle
        cx="460"
        cy="407"
        r="314"
        opacity=".62"
      />
      <circle
        cx="460"
        cy="407"
        r="286"
        stroke-dasharray="1 9"
      />
      <circle
        cx="460"
        cy="407"
        r="254"
      />
      <circle
        cx="460"
        cy="407"
        r="233"
        stroke-dasharray="2 12"
        opacity=".53"
      />
      <path
        d="M460 44v725M85 407h741M205 152l510 510M179 689l563-563"
        opacity=".55"
      />
      <path
        d="M468 94a314 314 0 0 1 257 145m39 100a314 314 0 0 1-44 245M164 515A314 314 0 0 1 171 284m58-98a314 314 0 0 1 143-75"
        stroke-width="2"
      />
      <path
        d="M460 154v24m0 458v24M207 407h24m458 0h24M279 226l14 14m334 334 14 14m0-362-14 14M293 574l-14 14"
        stroke-width="2"
      />
      <path
        d="m460 108 299 299-299 299-299-299Z"
        opacity=".42"
      />
      <path
        d="M107 340V180h160m348 454h185V428"
        opacity=".44"
      />
    </g>
    <circle
      cx="460"
      cy="407"
      r="196"
      fill="url(#atlas-world)"
      stroke="url(#atlas-limb)"
      stroke-width="1.15"
    />
    <g
      clip-path="url(#atlas-disc)"
      stroke="#d8ad92"
      opacity=".3"
    >
      <ellipse
        cx="460"
        cy="407"
        rx="138"
        ry="196"
        transform="rotate(-27 460 407)"
      />
      <ellipse
        cx="460"
        cy="407"
        rx="75"
        ry="196"
        transform="rotate(-27 460 407)"
      />
      <ellipse
        cx="460"
        cy="407"
        rx="196"
        ry="68"
        transform="rotate(-27 460 407)"
      />
      <ellipse
        cx="460"
        cy="407"
        rx="196"
        ry="120"
        transform="rotate(-27 460 407)"
      />
      <path
        d="m261 461 405-194M347 232l185 371m-252-222 104-55 73 38 63-31 81 30 55-16m-350 142 89-62 68 9 77-46 95 22"
      />
    </g>
    <ellipse
      cx="470"
      cy="410"
      rx="341"
      ry="84"
      transform="rotate(-26 470 410)"
      stroke="url(#atlas-metal)"
    />
    <ellipse
      cx="470"
      cy="410"
      rx="341"
      ry="77"
      transform="rotate(-26 470 410)"
      stroke="url(#atlas-metal)"
      opacity=".55"
    />
    <path
      d="M164 503c87 4 282-66 480-181 73-43 123-83 140-108"
      stroke="#d3a778"
      opacity=".53"
    />
    <circle
      cx="643"
      cy="324"
      r="51"
      class="atlas-glow"
      fill="url(#atlas-star)"
    />
    <path
      d="M643 306v36m-18-18h36m-25-7 14 14m0-14-14 14"
      stroke="#e9c59a"
    />
    <circle
      cx="643"
      cy="324"
      r="3"
      fill="#fff0bd"
    />
    <g fill="#e1b992">
      <circle
        cx="165"
        cy="503"
        r="2.3"
      />
      <circle
        cx="460"
        cy="154"
        r="2"
      />
      <circle
        cx="713"
        cy="407"
        r="2.1"
      />
      <circle
        cx="460"
        cy="660"
        r="2"
      />
      <circle
        cx="207"
        cy="407"
        r="1.9"
      />
      <circle
        cx="574"
        cy="135"
        r="2.1"
      />
      <circle
        cx="553"
        cy="642"
        r="2"
      />
      <circle
        cx="353"
        cy="299"
        r="1.5"
      />
      <circle
        cx="756"
        cy="540"
        r="1.5"
      />
      <circle
        cx="702"
        cy="192"
        r="1.5"
      />
    </g>
    <g
      stroke="#c99070"
      opacity=".58"
    >
      <path d="M694 187h16m-8-8v16M244 569h14m-7-7v14M751 540h10m-5-5v10" />
      <path d="M633 715h14m-7-7v14M295 114h14m-7-7v14" />
    </g>
  </svg>
</template>

<style scoped>
.atlas-orbits {
  transform-origin: 460px 407px;
}
.atlas-glow {
  transform-origin: 643px 324px;
}
.main-menu .atlas-orbits {
  animation: orbit-drift 54s ease-in-out 2 alternate;
}
.main-menu .atlas-glow {
  animation: node-light 8s ease-in-out 3 alternate;
}
@keyframes orbit-drift {
  from {
    transform: rotate(0);
  }
  to {
    transform: rotate(8deg);
  }
}
@keyframes node-light {
  from {
    transform: scale(0.93);
    opacity: 0.76;
  }
  to {
    transform: scale(1.09);
    opacity: 1;
  }
}
[data-motion='off'] .atlas-orbits,
[data-motion='off'] .atlas-glow {
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  .main-menu .atlas-orbits,
  .main-menu .atlas-glow {
    animation: none;
  }
}
</style>
