import {
  campaignListSchema,
  campaignViewSchema,
  publicJournalSchema,
  type CampaignStatus,
} from '@infinite-worlds/contracts'
import { and, desc, eq, gt, isNotNull } from 'drizzle-orm'
import { type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { z } from 'zod'
import { findScenario } from '../game/fixtures.ts'
import { stableId } from '../game/model.ts'
import { conflictResolved } from '../game/rules.ts'
import {
  campaignDefinitionSchema,
  narrativeStateSchema,
} from '../game/campaign-definition.ts'
import { campaignSettingsSchema } from './contracts.ts'
import { readPublicCampaign } from './projection.ts'
import {
  assignments,
  campaignDefinitions,
  campaigns,
  locations,
  npcs,
  playerKnowledge,
  scenes,
} from './schema.ts'

type Reader = Pick<BetterSQLite3Database, 'select'>

function readStatus(
  db: Reader,
  campaignId: string,
  settings: z.infer<typeof campaignSettingsSchema>,
): CampaignStatus {
  const generated = db
    .select()
    .from(campaignDefinitions)
    .where(eq(campaignDefinitions.campaignId, campaignId))
    .get()
  if (generated) {
    const definition = campaignDefinitionSchema.safeParse(generated.definition)
    const narrative = narrativeStateSchema.safeParse(generated.narrative)
    if (!definition.success || !narrative.success) return 'unsupported'
    return narrative.data.ending ? 'completed' : 'active'
  }
  const pinned = settings.scenario
  const scenario = pinned && findScenario(pinned.key, pinned.version)
  if (!scenario) return 'unsupported'
  const knowledge = db
    .select({ factId: playerKnowledge.factId })
    .from(playerKnowledge)
    .where(
      and(
        eq(playerKnowledge.campaignId, campaignId),
        eq(playerKnowledge.factId, scenario.seed.storyBible.mysteryFactId),
      ),
    )
    .all()
  return conflictResolved({ playerKnowledge: knowledge }, scenario)
    ? 'completed'
    : 'active'
}

export function readCampaignList(db: Reader, offset: number, limit: number) {
  const rows = db
    .select({
      id: campaigns.id,
      settings: campaigns.settings,
      worldVersion: campaigns.worldVersion,
      updatedAt: campaigns.updatedAt,
      visualPassport: campaigns.visualPassport,
    })
    .from(campaigns)
    .orderBy(desc(campaigns.updatedAt), campaigns.id)
    .limit(limit + 1)
    .offset(offset)
    .all()
  return campaignListSchema.parse({
    campaigns: rows.slice(0, limit).map((row) => {
      const settings = campaignSettingsSchema.parse(row.settings)
      return {
        id: row.id,
        title: settings.title,
        worldVersion: row.worldVersion,
        updatedAt: row.updatedAt,
        visualPassport: row.visualPassport,
        status: readStatus(db, row.id, settings),
      }
    }),
    nextOffset: rows.length > limit ? offset + limit : null,
  })
}

export function readCampaignView(db: Reader, id: string) {
  const campaign = readPublicCampaign(db, id)
  if (!campaign) return null
  const head = db
    .select({
      settings: campaigns.settings,
      gameTick: campaigns.gameTick,
      playerLocationId: campaigns.playerLocationId,
    })
    .from(campaigns)
    .where(eq(campaigns.id, id))
    .get()!
  const knownLocations = db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.campaignId, id), eq(locations.knownToPlayer, true)))
    .orderBy(locations.id)
    .all()
  const knownNpcs = db
    .select({ id: npcs.id, name: npcs.name })
    .from(npcs)
    .where(and(eq(npcs.campaignId, id), eq(npcs.knownToPlayer, true)))
    .orderBy(npcs.id)
    .all()
  const publicAssignments = db
    .select({
      id: assignments.id,
      npcName: npcs.name,
      summary: assignments.summary,
      dueTick: assignments.dueTick,
      status: assignments.status,
    })
    .from(assignments)
    .innerJoin(
      npcs,
      and(
        eq(npcs.campaignId, assignments.campaignId),
        eq(npcs.id, assignments.npcId),
      ),
    )
    .where(
      and(
        eq(assignments.campaignId, id),
        isNotNull(assignments.taskKey),
        eq(npcs.knownToPlayer, true),
      ),
    )
    .orderBy(assignments.originEventSeq, assignments.id)
    .all()
  const settings = campaignSettingsSchema.parse(head.settings)
  const archiveEntry =
    settings.scenario?.key === 'municipal-archive' &&
    settings.scenario.version === 1
      ? db
          .select({ text: playerKnowledge.disclosedText })
          .from(playerKnowledge)
          .where(
            and(
              eq(playerKnowledge.campaignId, id),
              eq(playerKnowledge.factId, stableId('municipal-archive', 'lead')),
            ),
          )
          .get()
      : undefined
  return campaignViewSchema.parse({
    id: campaign.id,
    title: settings.title,
    status: readStatus(db, id, settings),
    scene: campaign.scene,
    visualPassport: campaign.visualPassport,
    knowledge: campaign.knowledge,
    gameTick: head.gameTick,
    location:
      knownLocations.find((item) => item.id === head.playerLocationId) ?? null,
    knownLocations,
    knownNpcs,
    assignments: publicAssignments,
    ...(archiveEntry && {
      artifacts: [
        {
          id: 'archive-register',
          kind: 'document',
          title: 'Лист регистрации описи',
          sections: [
            { title: 'Опись', text: archiveEntry.text },
            { title: 'Реквизиты', text: 'Место обнаружения — читальный зал.' },
          ],
        },
      ],
    }),
  })
}

export function readPublicJournal(
  db: Reader,
  id: string,
  afterVersion: number,
  limit: number,
) {
  if (
    !db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(eq(campaigns.id, id))
      .get()
  )
    return null
  const rows = db
    .select({ version: scenes.worldVersion, scene: scenes.publicScene })
    .from(scenes)
    .where(
      and(eq(scenes.campaignId, id), gt(scenes.worldVersion, afterVersion)),
    )
    .orderBy(scenes.worldVersion)
    .limit(limit + 1)
    .all()
  return publicJournalSchema.parse({
    scenes: rows.slice(0, limit).map((row) => row.scene),
    nextAfterVersion: rows.length > limit ? rows[limit - 1].version : null,
  })
}
