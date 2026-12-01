<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { usePreferences } from './stores/preferences'

const route = useRoute()
const preferences = usePreferences()
const theme = computed(() =>
  route.name === 'adventure-preview' ? preferences.theme : 'menu',
)

watchEffect(() => {
  document.documentElement.style.fontSize = preferences.scale + '%'
})
</script>

<template>
  <div
    class="world-shell"
    :data-theme="theme"
    :data-contrast="preferences.highContrast ? 'high' : undefined"
    :data-scale="preferences.scale"
    :data-motion="
      preferences.effects && preferences.speed !== 'instant' ? 'on' : 'off'
    "
  >
    <RouterView />
    <div id="world-overlays" />
  </div>
</template>
