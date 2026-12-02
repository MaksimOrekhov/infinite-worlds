import { type PublicScene } from '@infinite-worlds/contracts'
import { type PublicContext } from '../ai/wire.ts'
import { type GameWorld } from './model.ts'
import { type CampaignDefinition } from './campaign-definition.ts'
import { campaignEntity } from './compiled-campaign.ts'
import {
  creativeNarration,
  narrationInput,
  type CreativeDraft,
} from './narrative.ts'
import { type Outcome } from './resolve-turn.ts'

export function publicKnowledge(world: GameWorld) {
  return world.playerKnowledge
    .slice(-8)
    .map(({ disclosedText }) => disclosedText.slice(0, 320))
}

export function publicNarrativeContext(
  world: GameWorld,
  language: string,
  scene?: PublicScene,
  qualityFirst = false,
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
        .flatMap((block) =>
          'text' in block
            ? [block.text.slice(0, qualityFirst ? 320 : 130)]
            : [],
        )
        .slice(qualityFirst ? -6 : -2) ?? [],
    ...(qualityFirst && { publicKnowledge: publicKnowledge(world) }),
  }
}

export function preparePublicNarration(
  world: GameWorld,
  outcomes: readonly Outcome[],
  context: PublicContext,
  facts: readonly { id: string; statement: string }[],
  generated?: { definition: CampaignDefinition; playerAction?: string },
  qualityFirst = false,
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
    ...(generated?.definition.facts
      .filter(
        ({ key }) =>
          !knownFacts.has(campaignEntity(world.campaign.id, 'fact', key)),
      )
      .map(({ disclosure }) => disclosure) ?? []),
  ].filter((phrase) => phrase.trim().length >= 3)
  const normalize = (value: string) => value.normalize('NFC').toLowerCase()
  const shareable = (value: string) =>
    !hiddenPhrases.some((phrase) =>
      normalize(value).includes(normalize(phrase)),
    )
  const cast = generated?.definition.npcs.flatMap((actor) => {
    const id = campaignEntity(world.campaign.id, 'npc', actor.key)
    if (
      !world.npcs.some((npc) => npc.id === id && npc.knownToPlayer) ||
      !plan.outcomes.some(
        ({ reference }) =>
          reference?.type === 'dialogue' && reference.npcId === id,
      )
    )
      return []
    return [
      {
        name: actor.name,
        voice: shareable(actor.voice) ? actor.voice : '',
        demeanor: shareable(actor.demeanor) ? actor.demeanor : '',
        trust:
          world.relationships?.find(
            ({ sourceNpcId, targetNpcId }) =>
              sourceNpcId === id && targetNpcId === null,
          )?.trust ?? 0,
      },
    ]
  })
  const playerAction = generated?.playerAction
    ?.slice(0, qualityFirst ? 1800 : 900)
    .trim()
  const ending = plan.outcomes.filter(
    ({ kind }) => kind === 'epilogue' || kind === 'closingImage',
  )
  const ordinary = plan.outcomes.filter(
    ({ kind }) => kind !== 'epilogue' && kind !== 'closingImage',
  )

  return {
    input: {
      context: {
        ...context,
        location: location ?? context.location,
        ...(cast?.length && { cast }),
        ...(playerAction && shareable(playerAction) && { playerAction }),
      },
      outcomes: [...ordinary.slice(0, 40 - ending.length), ...ending].map(
        ({ id, kind, required, templates, reference }) => ({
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
        }),
      ),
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
