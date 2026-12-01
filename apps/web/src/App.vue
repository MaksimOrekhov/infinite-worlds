<script setup lang="ts">
import { useReducedMotion } from 'motion-v'
import { computed, watchEffect } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { usePreferences } from './stores/preferences'
import { useAdventure } from './stores/adventure'

const route = useRoute()
const preferences = usePreferences()
const reducedMotion = useReducedMotion()
const adventure = useAdventure()
const passport = computed(() =>
  adventure.view?.id === route.params.campaignId
    ? adventure.view?.visualPassport
    : undefined,
)
const override = computed(() =>
  typeof route.params.campaignId === 'string'
    ? preferences.overrides[route.params.campaignId]
    : undefined,
)
const theme = computed(() =>
  route.name === 'adventure-preview'
    ? preferences.theme
    : route.name === 'adventure'
      ? (override.value ?? passport.value?.presetId ?? 'neutral')
      : 'menu',
)

watchEffect(() => {
  document.documentElement.style.fontSize = preferences.scale + '%'
})
</script>

<template>
  <div
    class="world-shell"
    :data-theme="theme"
    :data-variant="
      route.name === 'adventure' && !override && passport?.schemaVersion === 2
        ? passport.variantId
        : undefined
    "
    :data-contrast="preferences.highContrast ? 'high' : undefined"
    :data-scale="preferences.scale"
    :data-motion="
      preferences.effects && preferences.speed !== 'instant' && !reducedMotion
        ? 'on'
        : 'off'
    "
  >
    <RouterView />
    <div id="world-overlays" />
  </div>
</template>
