import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { type WorldChange } from './contracts.ts'
import { StorageError } from './errors.ts'
import {
  assignments,
  campaigns,
  facts,
  locations,
  npcKnowledge,
  npcs,
  playerKnowledge,
  relationships,
} from './schema.ts'

function requireChanged(result: { changes: number }) {
  if (result.changes !== 1) {
    throw new StorageError('invalid_change')
  }
}

export function applyChange(
  db: Pick<BetterSQLite3Database, 'insert' | 'update'>,
  campaignId: string,
  change: WorldChange,
) {
  switch (change.type) {
    case 'npc.move':
      requireChanged(
        db
          .update(npcs)
          .set({ locationId: change.locationId })
          .where(
            and(eq(npcs.campaignId, campaignId), eq(npcs.id, change.npcId)),
          )
          .run(),
      )
      break
    case 'npc.setStatus':
      requireChanged(
        db
          .update(npcs)
          .set({ status: change.status })
          .where(
            and(eq(npcs.campaignId, campaignId), eq(npcs.id, change.npcId)),
          )
          .run(),
      )
      break
    case 'npc.reveal':
      requireChanged(
        db
          .update(npcs)
          .set({ knownToPlayer: true })
          .where(
            and(eq(npcs.campaignId, campaignId), eq(npcs.id, change.npcId)),
          )
          .run(),
      )
      break
    case 'location.reveal':
      requireChanged(
        db
          .update(locations)
          .set({ knownToPlayer: true })
          .where(
            and(
              eq(locations.campaignId, campaignId),
              eq(locations.id, change.locationId),
            ),
          )
          .run(),
      )
      break
    case 'player.move':
      requireChanged(
        db
          .update(campaigns)
          .set({ playerLocationId: change.locationId })
          .where(eq(campaigns.id, campaignId))
          .run(),
      )
      break
    case 'fact.establish':
      db.insert(facts)
        .values({
          campaignId,
          id: change.fact.id,
          statement: change.fact.statement,
          establishedEventSeq: change.eventSeq,
        })
        .run()
      break
    case 'npc.learnFact':
      db.insert(npcKnowledge)
        .values({
          campaignId,
          npcId: change.npcId,
          factId: change.factId,
          learnedEventSeq: change.eventSeq,
        })
        .onConflictDoNothing()
        .run()
      break
    case 'player.learnFact':
      db.insert(playerKnowledge)
        .values({
          campaignId,
          factId: change.factId,
          disclosedText: change.disclosedText,
          learnedEventSeq: change.eventSeq,
        })
        .onConflictDoNothing()
        .run()
      break
    case 'relationship.setTrust': {
      const { sourceNpcId, targetNpcId, trust } = change
      const target =
        targetNpcId === null
          ? [relationships.campaignId, relationships.sourceNpcId]
          : [
              relationships.campaignId,
              relationships.sourceNpcId,
              relationships.targetNpcId,
            ]
      db.insert(relationships)
        .values({ campaignId, sourceNpcId, targetNpcId, trust })
        .onConflictDoUpdate({
          target,
          targetWhere:
            targetNpcId === null
              ? isNull(relationships.targetNpcId)
              : isNotNull(relationships.targetNpcId),
          set: { trust },
        })
        .run()
      break
    }
    case 'assignment.create':
      db.insert(assignments)
        .values({
          campaignId,
          id: change.id,
          npcId: change.npcId,
          summary: change.summary,
          dueTick: change.dueTick,
          originEventSeq: change.originEventSeq,
        })
        .run()
      break
    case 'assignment.resolve':
      requireChanged(
        db
          .update(assignments)
          .set({
            status: change.status,
            resolvedEventSeq: change.resolvedEventSeq,
          })
          .where(
            and(
              eq(assignments.campaignId, campaignId),
              eq(assignments.id, change.id),
              eq(assignments.status, 'active'),
            ),
          )
          .run(),
      )
      break
  }
}
