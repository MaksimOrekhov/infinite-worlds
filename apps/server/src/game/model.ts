import { createHash } from 'node:crypto'
import { type CampaignSeed } from '../storage/contracts.ts'
import {
  emptyNarrativeState,
  type CampaignDefinition,
  type NarrativeState,
} from './campaign-definition.ts'

export function stableId(namespace: string, key: string | number) {
  const hex = createHash('sha256')
    .update(JSON.stringify([namespace, key]))
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export type Scenario = {
  seed: Omit<CampaignSeed, 'id' | 'scene' | 'choicePlans' | 'storyBible'> & {
    storyBible?: CampaignSeed['storyBible']
  }
  generated?: CampaignDefinition
  introduction: string
  routes: readonly {
    from: string
    to: string
    requires?: string
    conditions?: CampaignDefinition['routes'][number]['requires']
  }[]
  inspections: readonly {
    locationId: string
    factId: string
    deferred?: string
  }[]
  topics: readonly {
    id: string
    npcId: string
    label: string
    factId: string
    reply: string
    requires?: string
    conditions?: CampaignDefinition['routes'][number]['requires']
  }[]
  leads: readonly {
    id: string
    locationId: string
    label: string
    requires: readonly string[]
    factId: string
    conditions?: CampaignDefinition['routes'][number]['requires']
  }[]
  tasks: readonly {
    id: string
    npcId: string
    label: string
    minutes: number
    origin: string
    factId: string
    requires?: string
    conditions?: CampaignDefinition['routes'][number]['requires']
  }[]
  effects: readonly (
    | {
        key: string
        delay: number
        npcId: string
        from: string
        type: 'relocate'
        to: string
      }
    | {
        key: string
        delay: number
        npcId: string
        from: string
        type: 'death'
      }
  )[]
  disclosures: Readonly<Record<string, string>>
}

export type LegacyScenario = Scenario & {
  seed: Omit<CampaignSeed, 'id' | 'scene' | 'choicePlans'>
}

export type Assignment = {
  id: string
  npcId: string
  taskKey: string | null
  summary: string
  status: 'active' | 'completed' | 'failed'
  dueTick: number
  originEventSeq: number
  resolvedEventSeq: number | null
}

export type ScheduledEvent = {
  id: string
  effectKey: string
  dueTick: number
  originEventSeq: number
  resolvedEventSeq: number | null
}

export type GameWorld = {
  campaign: {
    id: string
    gameTick: number
    worldVersion: number
    playerLocationId: string | null
  }
  locations: { id: string; name: string; knownToPlayer: boolean }[]
  npcs: {
    id: string
    name: string
    locationId: string
    status: 'active' | 'dead'
    knownToPlayer: boolean
  }[]
  facts: { id: string }[]
  npcKnowledge: {
    npcId: string
    factId: string
    learnedEventSeq: number | null
  }[]
  playerKnowledge: {
    factId: string
    disclosedText: string
    learnedEventSeq: number | null
  }[]
  assignments: Assignment[]
  scheduledEvents: ScheduledEvent[]
  narrative?: NarrativeState
  relationships?: CampaignSeed['relationships']
  lastEventSeq: number
}

export function initialWorld(
  seed: Omit<CampaignSeed, 'storyBible'> & {
    storyBible?: CampaignSeed['storyBible']
  },
  generated = false,
): GameWorld {
  return {
    campaign: {
      id: seed.id,
      gameTick: seed.startingGameTick,
      worldVersion: 0,
      playerLocationId: seed.playerLocationId,
    },
    locations: seed.locations,
    npcs: seed.npcs,
    facts: seed.facts,
    npcKnowledge: seed.npcKnowledge.map((knowledge) => ({
      ...knowledge,
      learnedEventSeq: null,
    })),
    playerKnowledge: seed.playerKnowledge.map((knowledge) => ({
      ...knowledge,
      learnedEventSeq: null,
    })),
    assignments: [],
    scheduledEvents: [],
    ...(generated && { narrative: emptyNarrativeState() }),
    relationships: structuredClone(seed.relationships),
    lastEventSeq: 0,
  }
}
