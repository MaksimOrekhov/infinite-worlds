import { defineStore } from 'pinia'
import { ref, watch } from 'vue'

export const themes = {
  'sci-fi': 'Научная фантастика',
  'psychological-horror': 'Психологический хоррор',
  neutral: 'Нейтральное оформление',
} as const
export type Theme = keyof typeof themes

export const speeds = {
  cinematic: 'Кинематографично',
  standard: 'Стандартно',
  fast: 'Быстро',
  instant: 'Мгновенно',
} as const
export type Speed = keyof typeof speeds
const scales = [100, 125, 150, 175, 200] as const
export { scales }

const storageKey = 'infinite-worlds.presentation.v1'

function isSetting<Choices extends Record<string, string>>(
  choices: Choices,
  value: unknown,
): value is keyof Choices {
  return typeof value === 'string' && Object.hasOwn(choices, value)
}

export const usePreferences = defineStore('presentation-preferences', () => {
  const theme = ref<Theme>('sci-fi')
  const speed = ref<Speed>('standard')
  const effects = ref(true)
  const highContrast = ref(false)
  const scale = ref<number>(100)
  const persistent = ref(true)

  try {
    const raw = localStorage.getItem(storageKey)
    if (raw) {
      const saved = JSON.parse(raw)
      if (saved && typeof saved === 'object') {
        if (isSetting(themes, saved.theme)) theme.value = saved.theme
        if (isSetting(speeds, saved.speed)) speed.value = saved.speed
        if (typeof saved.effects === 'boolean') effects.value = saved.effects
        if (typeof saved.highContrast === 'boolean')
          highContrast.value = saved.highContrast
        if (scales.some((value) => value === saved.scale))
          scale.value = saved.scale
      }
    }
  } catch {
    persistent.value = false
  }

  watch([theme, speed, effects, highContrast, scale], () => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          theme: theme.value,
          speed: speed.value,
          effects: effects.value,
          highContrast: highContrast.value,
          scale: scale.value,
        }),
      )
      persistent.value = true
    } catch {
      persistent.value = false
    }
  })

  return { theme, speed, effects, highContrast, scale, persistent }
})
