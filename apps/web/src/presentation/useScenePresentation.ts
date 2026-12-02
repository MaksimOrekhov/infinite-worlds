import { useReducedMotion } from 'motion-v'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { usePreferences } from '../stores/preferences'

const timings = {
  cinematic: { duration: 0.46, interval: 0.15 },
  standard: { duration: 0.32, interval: 0.105 },
  fast: { duration: 0.19, interval: 0.04 },
  instant: { duration: 0, interval: 0 },
}

export function useScenePresentation() {
  const preferences = usePreferences()
  const reducedMotion = useReducedMotion()
  const allowed = computed(
    () =>
      preferences.effects &&
      preferences.speed !== 'instant' &&
      !reducedMotion.value,
  )
  const playing = ref(false)
  const sequence = ref(0)
  const timing = computed(() => timings[preferences.speed])
  let timer: ReturnType<typeof setTimeout> | undefined

  function showAll() {
    clearTimeout(timer)
    timer = undefined
    if (playing.value) {
      playing.value = false
      sequence.value++
    }
  }

  function replay() {
    showAll()
    if (!allowed.value) return
    playing.value = true
    sequence.value++
    const total = timing.value.duration + timing.value.interval * 3
    timer = setTimeout(() => {
      timer = undefined
      playing.value = false
    }, total * 1000)
  }

  watch([allowed, () => preferences.speed, () => preferences.theme], showAll)
  onScopeDispose(showAll)

  return { allowed, playing, sequence, timing, replay, showAll }
}
