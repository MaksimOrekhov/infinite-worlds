import type { ClientCampaignView } from '@infinite-worlds/contracts'

// CSS classes are owned by the application, never by scene text or server input.
export const visualEffects = {
  'fade-in': 'effect-fade-in',
  'sequential-reveal': 'effect-sequential',
  transmission: 'effect-transmission',
  emergency: 'effect-emergency',
  'controlled-glitch': 'effect-offset',
} as const

export type PresentationCue =
  'dialogue' | 'clue' | 'location' | 'transmission' | 'completed'

export type CommittedPresentation = {
  campaignId: string
  worldVersion: number
  cues: ReadonlySet<PresentationCue>
}

export function committedPresentation(
  previous: ClientCampaignView | undefined,
  current: ClientCampaignView,
): CommittedPresentation {
  const { scene } = current
  const cues = new Set<PresentationCue>()
  for (const block of scene.blocks) {
    if (block.type === 'dialogue' || block.type === 'clue') cues.add(block.type)
  }
  if (previous?.id === current.id) {
    if (current.location && current.location.id !== previous.location?.id)
      cues.add('location')
    if (previous.status === 'active' && current.status === 'completed')
      cues.add('completed')
  }
  if (scene.cue?.effect === 'transmission') cues.add('transmission')
  return { campaignId: current.id, worldVersion: scene.worldVersion, cues }
}
