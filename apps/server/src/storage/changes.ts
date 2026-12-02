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
  scheduledEvents,
} from './schema.ts'

function requireChanged(result: { changes: number }) {
  if (result.changes !== 1) {
    throw new StorageError('invalid_change')
  }
}

type TurnEventRange = { first: number; last: number }

function requireTurnEvent(seq: number, events: TurnEventRange) {
  if (seq < events.first || seq > events.last) {
    throw new StorageError('invalid_change')
  }
  return seq
}

export function applyChange(
  db: Pick<BetterSQLite3Database, 'insert' | 'update'>,
  campaignId: string,
  change: WorldChange,
  turnEvents: TurnEventRange,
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
          establishedEventSeq: requireTurnEvent(change.eventSeq, turnEvents),
        })
        .run()
      break
    case 'npc.learnFact':
      db.insert(npcKnowledge)
        .values({
          campaignId,
          npcId: change.npcId,
          factId: change.factId,
          learnedEventSeq: requireTurnEvent(change.eventSeq, turnEvents),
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
          learnedEventSeq: requireTurnEvent(change.eventSeq, turnEvents),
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
          taskKey: change.taskKey,
          dueTick: change.dueTick,
          originEventSeq: requireTurnEvent(change.originEventSeq, turnEvents),
        })
        .run()
      break
    case 'assignment.resolve':
      requireChanged(
        db
          .update(assignments)
          .set({
            status: change.status,
            resolvedEventSeq: requireTurnEvent(
              change.resolvedEventSeq,
              turnEvents,
            ),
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
    case 'schedule.create':
      db.insert(scheduledEvents)
        .values({
          campaignId,
          id: change.id,
          effectKey: change.effectKey,
          dueTick: change.dueTick,
          originEventSeq: requireTurnEvent(change.originEventSeq, turnEvents),
        })
        .run()
      break
    case 'schedule.reschedule':
      requireTurnEvent(change.eventSeq, turnEvents)
      requireChanged(
        db
          .update(scheduledEvents)
          .set({ dueTick: change.dueTick })
          .where(
            and(
              eq(scheduledEvents.campaignId, campaignId),
              eq(scheduledEvents.id, change.id),
              eq(scheduledEvents.dueTick, change.previousTick),
              isNull(scheduledEvents.resolvedEventSeq),
            ),
          )
          .run(),
      )
      break
    case 'schedule.resolve':
      requireChanged(
        db
          .update(scheduledEvents)
          .set({
            resolvedEventSeq: requireTurnEvent(
              change.resolvedEventSeq,
              turnEvents,
            ),
          })
          .where(
            and(
              eq(scheduledEvents.campaignId, campaignId),
              eq(scheduledEvents.id, change.id),
              isNull(scheduledEvents.resolvedEventSeq),
            ),
          )
          .run(),
      )
      break
  }
}
