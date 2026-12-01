import {
  campaignListSchema,
  campaignViewSchema,
  publicJournalSchema,
} from '@infinite-worlds/contracts'
import { and, desc, eq, gt, isNotNull } from 'drizzle-orm'
import { type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { campaignSettingsSchema } from './contracts.ts'
import { readPublicCampaign } from './projection.ts'
import { assignments, campaigns, locations, npcs, scenes } from './schema.ts'

type Reader = Pick<BetterSQLite3Database, 'select'>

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
    campaigns: rows.slice(0, limit).map((row) => ({
      id: row.id,
      title: campaignSettingsSchema.parse(row.settings).title,
      worldVersion: row.worldVersion,
      updatedAt: row.updatedAt,
      visualPassport: row.visualPassport,
    })),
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
  return campaignViewSchema.parse({
    id: campaign.id,
    title: campaignSettingsSchema.parse(head.settings).title,
    scene: campaign.scene,
    visualPassport: campaign.visualPassport,
    knowledge: campaign.knowledge,
    gameTick: head.gameTick,
    location:
      knownLocations.find((item) => item.id === head.playerLocationId) ?? null,
    knownLocations,
    knownNpcs,
    assignments: publicAssignments,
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
