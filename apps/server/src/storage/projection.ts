import {
  publicCampaignSchema,
  publicSceneSchema,
  type PublicScene,
} from '@infinite-worlds/contracts'
import { and, eq } from 'drizzle-orm'
import { type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { type SceneDraft } from './contracts.ts'
import { StorageError } from './errors.ts'
import {
  campaigns,
  facts,
  locations,
  npcs,
  playerKnowledge,
  scenes,
} from './schema.ts'

type SceneLookups = {
  speaker(id: string): { name: string; knownToPlayer: boolean } | undefined
  location(id: string): { name: string; knownToPlayer: boolean } | undefined
  clue(id: string): { text: string | null } | undefined
}

export function projectSceneFromLookups(
  worldVersion: number,
  draft: SceneDraft,
  lookups: SceneLookups,
) {
  const blocks: PublicScene['blocks'] = []
  for (const block of draft.blocks) {
    switch (block.type) {
      case 'description':
        blocks.push({ type: 'description', text: block.text })
        break
      case 'dialogue': {
        const speaker = lookups.speaker(block.npcId)
        if (!speaker) {
          throw new StorageError('invalid_input')
        }
        if (speaker.knownToPlayer) {
          blocks.push({
            type: 'dialogue',
            speaker: speaker.name,
            text: block.text,
          })
        }
        break
      }
      case 'location': {
        const location = lookups.location(block.locationId)
        if (!location) {
          throw new StorageError('invalid_input')
        }
        if (location.knownToPlayer) {
          blocks.push({ type: 'location', name: location.name })
        }
        break
      }
      case 'clue': {
        const knowledge = lookups.clue(block.factId)
        if (!knowledge) {
          throw new StorageError('invalid_input')
        }
        if (knowledge.text !== null) {
          blocks.push({ type: 'clue', text: knowledge.text })
        }
        break
      }
    }
  }

  return publicSceneSchema.parse({
    schemaVersion: 1,
    worldVersion,
    title: draft.title,
    blocks,
    ...(draft.cue && { cue: draft.cue }),
    choices: draft.choices.map(({ id, label }) => ({ id, label })),
  })
}

export function projectScene(
  db: Pick<BetterSQLite3Database, 'select'>,
  campaignId: string,
  worldVersion: number,
  draft: SceneDraft,
) {
  return projectSceneFromLookups(worldVersion, draft, {
    speaker: (id) =>
      db
        .select({ name: npcs.name, knownToPlayer: npcs.knownToPlayer })
        .from(npcs)
        .where(and(eq(npcs.campaignId, campaignId), eq(npcs.id, id)))
        .get(),
    location: (id) =>
      db
        .select({
          name: locations.name,
          knownToPlayer: locations.knownToPlayer,
        })
        .from(locations)
        .where(and(eq(locations.campaignId, campaignId), eq(locations.id, id)))
        .get(),
    clue: (id) =>
      db
        .select({ text: playerKnowledge.disclosedText })
        .from(facts)
        .leftJoin(
          playerKnowledge,
          and(
            eq(playerKnowledge.campaignId, facts.campaignId),
            eq(playerKnowledge.factId, facts.id),
          ),
        )
        .where(and(eq(facts.campaignId, campaignId), eq(facts.id, id)))
        .get(),
  })
}

export function loadScene(
  db: Pick<BetterSQLite3Database, 'select'>,
  campaignId: string,
  worldVersion: number,
) {
  const row = db
    .select({ scene: scenes.publicScene })
    .from(scenes)
    .where(
      and(
        eq(scenes.campaignId, campaignId),
        eq(scenes.worldVersion, worldVersion),
      ),
    )
    .get()
  const scene = publicSceneSchema.safeParse(row?.scene)
  if (!scene.success || scene.data.worldVersion !== worldVersion) {
    throw new StorageError('unavailable')
  }
  return scene.data
}

export function readPublicCampaign(
  db: Pick<BetterSQLite3Database, 'select'>,
  campaignId: string,
) {
  const campaign = db
    .select({
      id: campaigns.id,
      worldVersion: campaigns.worldVersion,
      visualPassport: campaigns.visualPassport,
    })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId))
    .get()
  if (!campaign) {
    return null
  }
  const knowledge = db
    .select({ text: playerKnowledge.disclosedText })
    .from(playerKnowledge)
    .where(eq(playerKnowledge.campaignId, campaignId))
    .orderBy(playerKnowledge.learnedEventSeq, playerKnowledge.factId)
    .all()
  const result = publicCampaignSchema.safeParse({
    id: campaign.id,
    visualPassport: campaign.visualPassport,
    scene: loadScene(db, campaign.id, campaign.worldVersion),
    knowledge,
  })
  if (!result.success) {
    throw new StorageError('unavailable')
  }
  return result.data
}
