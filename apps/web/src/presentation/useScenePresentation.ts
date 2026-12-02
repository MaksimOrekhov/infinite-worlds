import { useReducedMotion } from 'motion-v'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { usePreferences } from '../stores/preferences'
import type { CommittedPresentation, PresentationCue } from './effects'

const timings = {
  cinematic: { duration: 0.46, interval: 0.15 },
  standard: { duration: 0.32, interval: 0.105 },
  fast: { duration: 0.19, interval: 0.04 },
  instant: { duration: 0, interval: 0 },
}

export function usePageVisibility() {
  const visible = ref(!document.hidden)
  function update() {
    visible.value = !document.hidden
  }
  document.addEventListener('visibilitychange', update)
  onScopeDispose(() => document.removeEventListener('visibilitychange', update))
  return visible
}

const noCues: ReadonlySet<PresentationCue> = new Set()

export function useScenePresentation() {
  const preferences = usePreferences()
  const reducedMotion = useReducedMotion()
  const visible = usePageVisibility()
  const allowed = computed(
    () =>
      preferences.effects &&
      preferences.speed !== 'instant' &&
      visible.value &&
      !reducedMotion.value,
  )
  const playing = ref(false)
  const sequence = ref(0)
  const timing = computed(() => timings[preferences.speed])
  const activeCues = shallowRef(noCues)
  const presented = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function showAll() {
    clearTimeout(timer)
    timer = undefined
    activeCues.value = noCues
    if (playing.value) {
      playing.value = false
      sequence.value++
    }
  }

  function play(cues: ReadonlySet<PresentationCue>) {
    showAll()
    if (!allowed.value) return
    activeCues.value = cues
    playing.value = true
    sequence.value++
    const total = timing.value.duration + timing.value.interval * 3
    timer = setTimeout(() => {
      timer = undefined
      playing.value = false
      activeCues.value = noCues
    }, total * 1000)
  }

  function present(commit: CommittedPresentation) {
    const { campaignId, worldVersion, cues } = commit
    if (worldVersion <= (presented.get(campaignId) ?? -1)) return
    presented.set(campaignId, worldVersion)
    play(cues)
  }

  function replay() {
    play(noCues)
  }

  watch([allowed, () => preferences.speed, () => preferences.theme], showAll)
  onScopeDispose(showAll)

  return {
    allowed,
    playing,
    sequence,
    timing,
    activeCues,
    present,
    replay,
    showAll,
  }
}
