<script setup lang="ts">
import type { CreationArt } from '../../presentation/creation-art'

defineProps<{ art: CreationArt }>()
</script>

<template>
  <svg
    :data-art="art"
    viewBox="0 0 64 64"
    fill="none"
    stroke="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path
      v-if="art === 'sci-fi'"
      d="M32 6 55 18v28L32 58 9 46V18Zm0 10 14 8v16l-14 8-14-8V24ZM2 32h18m12-29v18m0 22v18m12-29h18M23 32h5l4-7 4 14 4-7h4"
    />
    <path
      v-else-if="art === 'psychological-horror'"
      d="M8 49C3 23 19 9 33 8c14-1 24 6 25 21 2 17-11 27-27 27-8 0-17-1-23-7Zm23-38 4 14-9 10 8 8-7 12m-1-20-15-6m23 14 17-5M20 17l-2 12m29-9 3 19"
    />
    <path
      v-else-if="art === 'runes'"
      d="M32 4 56 32 32 60 8 32Zm0 8-11 28 11-5 11 5ZM32 9v43M19 29h26M12 32h-9m58 0h-9M32 3v6m0 46v6"
    />
    <path
      v-else
      d="M32 6 58 32 32 58 6 32Zm19 26c0 11-8 19-19 19S13 43 13 32s8-19 19-19 19 8 19 19ZM32 10v44M10 32h44m-27 5 5-15 5 5-5 15Z"
    />
  </svg>
</template>
