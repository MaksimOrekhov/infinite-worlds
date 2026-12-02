import { type PublicScene } from '@infinite-worlds/contracts'
import { type PublicContext } from '../ai/wire.ts'
import { type GameWorld } from './model.ts'
import {
  creativeNarration,
  narrationInput,
  type CreativeDraft,
} from './narrative.ts'
import { type Outcome } from './resolve-turn.ts'

export function publicNarrativeContext(
  world: GameWorld,
  language: string,
  scene?: PublicScene,
): PublicContext {
  return {
    language,
    location:
      world.locations.find(
        ({ id, knownToPlayer }) =>
          knownToPlayer && world.campaign.playerLocationId === id,
      )?.name ?? null,
    recent:
      scene?.blocks
        .flatMap((block) => ('text' in block ? [block.text.slice(0, 130)] : []))
        .slice(-2) ?? [],
  }
}

export function preparePublicNarration(
  world: GameWorld,
  outcomes: readonly Outcome[],
  context: PublicContext,
  facts: readonly { id: string; statement: string }[],
) {
  const plan = narrationInput(outcomes)
  const locationId = world.campaign.playerLocationId
  const location = world.locations.find(
    ({ id, knownToPlayer }) => knownToPlayer && id === locationId,
  )?.name
  const knownFacts = new Set(world.playerKnowledge.map(({ factId }) => factId))
  const hiddenPhrases = [
    ...world.locations
      .filter(({ knownToPlayer }) => !knownToPlayer)
      .map(({ name }) => name),
    ...world.npcs
      .filter(({ knownToPlayer }) => !knownToPlayer)
      .map(({ name }) => name),
    ...facts
      .filter(({ id }) => !knownFacts.has(id))
      .map(({ statement }) => statement),
  ].filter((phrase) => phrase.trim().length >= 3)

  return {
    input: {
      context: { ...context, location: location ?? context.location },
      outcomes: plan.outcomes
        .slice(0, 40)
        .map(({ id, kind, required, templates, reference }) => ({
          id,
          kind,
          required,
          wording: templates[0].text,
          ...(reference?.type === 'dialogue'
            ? {
                speaker: world.npcs.find(
                  (npc) => npc.id === reference.npcId && npc.knownToPlayer,
                )?.name,
              }
            : {}),
        })),
    },
    render(draft: CreativeDraft) {
      const result = creativeNarration(
        plan,
        draft,
        locationId ? 1 : 0,
        hiddenPhrases,
      )
      if (locationId) result.blocks.unshift({ type: 'location', locationId })
      return result
    },
  }
}
