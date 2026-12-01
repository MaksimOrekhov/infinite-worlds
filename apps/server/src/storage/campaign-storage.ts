import { createHash, randomUUID } from 'node:crypto'
import {
  turnRequestSchema,
  type PublicScene,
  type TurnRequest,
} from '@infinite-worlds/contracts'
import { and, eq, gt, lte, max } from 'drizzle-orm'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { z } from 'zod'
import { applyChange } from './changes.ts'
import {
  type CampaignSeed,
  type FailureCode,
  type TurnAttempt,
  type TurnCommit,
  campaignSeedSchema,
  failureCodeSchema,
  idSchema,
  nonnegative,
  turnAttemptSchema,
  turnCommitSchema,
} from './contracts.ts'
import { openMigratedDatabase, resolveDatabasePath } from './database.ts'
import { StorageError, storageOperation } from './errors.ts'
import { loadScene, projectScene, readPublicCampaign } from './projection.ts'
import {
  assignments,
  campaigns,
  facts,
  locations,
  npcKnowledge,
  npcs,
  playerKnowledge,
  relationships,
  scenes,
  storyBibles,
  turns,
  usageRecords,
  worldEvents,
} from './schema.ts'

type Reservation =
  | { status: 'reserved'; attempt: TurnAttempt; leaseUntil: number }
  | { status: 'pending' }
  | { status: 'committed'; scene: PublicScene }
  | { status: 'failed'; reason: 'rejected' }

type UsageReport = z.input<typeof usageReportSchema>

const usageFields = z.strictObject({
  campaignId: idSchema,
  turnId: idSchema,
  attemptNo: z.int().positive(),
  operationId: idSchema,
  provider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200).nullable(),
})
const usageReportSchema = z.discriminatedUnion('status', [
  usageFields.extend({ status: z.literal('unknown') }),
  usageFields.extend({
    status: z.literal('recorded'),
    inputTokens: nonnegative,
    cachedInputTokens: nonnegative.nullable(),
    outputTokens: nonnegative,
    reasoningTokens: nonnegative.nullable(),
  }),
])

function requestHash(request: TurnRequest) {
  const { action, expectedWorldVersion } = request
  const actionFields =
    action.type === 'choose'
      ? { type: action.type, choiceId: action.choiceId }
      : { type: action.type, text: action.text }
  return createHash('sha256')
    .update(
      JSON.stringify({ expectedWorldVersion, action: actionFields }),
      'utf8',
    )
    .digest('hex')
}

function currentEventSeq(
  db: Pick<BetterSQLite3Database, 'select'>,
  campaignId: string,
) {
  return (
    db
      .select({ seq: max(worldEvents.seq) })
      .from(worldEvents)
      .where(eq(worldEvents.campaignId, campaignId))
      .get()?.seq ?? 0
  )
}

function liveTurn(attempt: TurnAttempt, now: number) {
  return and(
    eq(turns.campaignId, attempt.campaignId),
    eq(turns.id, attempt.turnId),
    eq(turns.status, 'pending'),
    eq(turns.attemptNo, attempt.attemptNo),
    eq(turns.expectedVersion, attempt.expectedVersion),
    gt(turns.leaseUntil, now),
  )
}

export function openCampaignStorage(
  path = resolveDatabasePath(),
  clock: () => number = Date.now,
) {
  const sqlite = storageOperation(() => openMigratedDatabase(path))
  const db = drizzle(sqlite)

  return {
    close() {
      sqlite.close()
    },

    createCampaign(input: CampaignSeed) {
      return storageOperation(() => {
        const seed = campaignSeedSchema.parse(input)
        const campaignId = seed.id
        const backdropIds = new Set(seed.facts.map(({ id }) => id))
        if (
          seed.storyBible.backdropFactIds.some((id) => !backdropIds.has(id))
        ) {
          throw new StorageError('invalid_input')
        }

        return db.transaction(
          (tx) => {
            const now = nonnegative.parse(clock())
            tx.insert(campaigns)
              .values({
                id: campaignId,
                settings: seed.settings,
                visualPassport: seed.visualPassport,
                gameTick: seed.startingGameTick,
                createdAt: now,
                updatedAt: now,
              })
              .run()
            for (const location of seed.locations) {
              tx.insert(locations)
                .values({ ...location, campaignId })
                .run()
            }
            tx.update(campaigns)
              .set({ playerLocationId: seed.playerLocationId })
              .where(eq(campaigns.id, campaignId))
              .run()
            for (const npc of seed.npcs) {
              tx.insert(npcs)
                .values({ ...npc, campaignId })
                .run()
            }
            for (const fact of seed.facts) {
              tx.insert(facts)
                .values({ ...fact, campaignId })
                .run()
            }
            const {
              backdropFactIds,
              planningNotes,
              mysteryFactId,
              schemaVersion,
            } = seed.storyBible
            tx.insert(storyBibles)
              .values({
                campaignId,
                mysteryFactId,
                schemaVersion,
                outline: { backdropFactIds, planningNotes },
              })
              .run()
            for (const knowledge of seed.npcKnowledge) {
              tx.insert(npcKnowledge)
                .values({ ...knowledge, campaignId })
                .run()
            }
            for (const knowledge of seed.playerKnowledge) {
              tx.insert(playerKnowledge)
                .values({ ...knowledge, campaignId })
                .run()
            }
            for (const relationship of seed.relationships) {
              tx.insert(relationships)
                .values({ ...relationship, campaignId })
                .run()
            }

            const scene = projectScene(tx, campaignId, 0, seed.scene)
            tx.insert(scenes)
              .values({
                campaignId,
                worldVersion: 0,
                publicScene: scene,
                createdAt: now,
              })
              .run()
            const campaign = readPublicCampaign(tx, campaignId)
            if (!campaign) {
              throw new StorageError('unavailable')
            }
            return campaign
          },
          { behavior: 'immediate' },
        )
      })
    },

    loadPublicCampaign(id: string) {
      return storageOperation(() =>
        db.transaction((tx) => readPublicCampaign(tx, idSchema.parse(id))),
      )
    },

    // Only server modules may use the private snapshot.
    loadWorld(id: string) {
      return storageOperation(() =>
        db.transaction((tx) => {
          const campaignId = idSchema.parse(id)
          const campaign = tx
            .select()
            .from(campaigns)
            .where(eq(campaigns.id, campaignId))
            .get()
          if (!campaign) {
            return null
          }
          const bible = tx
            .select()
            .from(storyBibles)
            .where(eq(storyBibles.campaignId, campaignId))
            .get()
          if (!bible) {
            throw new StorageError('unavailable')
          }
          return {
            campaign,
            storyBible: bible,
            locations: tx
              .select()
              .from(locations)
              .where(eq(locations.campaignId, campaignId))
              .all(),
            npcs: tx
              .select()
              .from(npcs)
              .where(eq(npcs.campaignId, campaignId))
              .all(),
            facts: tx
              .select()
              .from(facts)
              .where(eq(facts.campaignId, campaignId))
              .all(),
            npcKnowledge: tx
              .select()
              .from(npcKnowledge)
              .where(eq(npcKnowledge.campaignId, campaignId))
              .all(),
            playerKnowledge: tx
              .select()
              .from(playerKnowledge)
              .where(eq(playerKnowledge.campaignId, campaignId))
              .all(),
            relationships: tx
              .select()
              .from(relationships)
              .where(eq(relationships.campaignId, campaignId))
              .all(),
            assignments: tx
              .select()
              .from(assignments)
              .where(eq(assignments.campaignId, campaignId))
              .all(),
            lastEventSeq: currentEventSeq(tx, campaignId),
          }
        }),
      )
    },

    readJournal(id: string, afterSequence = 0) {
      return storageOperation(() =>
        db
          .select()
          .from(worldEvents)
          .where(
            and(
              eq(worldEvents.campaignId, idSchema.parse(id)),
              gt(worldEvents.seq, nonnegative.parse(afterSequence)),
            ),
          )
          .orderBy(worldEvents.seq)
          .limit(100)
          .all(),
      )
    },

    recoverExpiredTurns() {
      return storageOperation(() =>
        db.transaction(
          (tx) => {
            const now = nonnegative.parse(clock())
            return tx
              .update(turns)
              .set({
                status: 'failed',
                leaseUntil: null,
                failureCode: 'interrupted',
                updatedAt: now,
              })
              .where(
                and(eq(turns.status, 'pending'), lte(turns.leaseUntil, now)),
              )
              .run().changes
          },
          { behavior: 'immediate' },
        ),
      )
    },

    reserveTurn(
      id: string,
      rawRequest: TurnRequest,
      leaseMs: number,
    ): Reservation {
      return storageOperation(() => {
        const campaignId = idSchema.parse(id)
        const request = turnRequestSchema.parse(rawRequest)
        const leaseDuration = z.int().positive().parse(leaseMs)
        const hash = requestHash(request)

        return db.transaction(
          (tx) => {
            const now = nonnegative.parse(clock())
            const leaseUntil = nonnegative.parse(now + leaseDuration)
            const campaign = tx
              .select({ version: campaigns.worldVersion })
              .from(campaigns)
              .where(eq(campaigns.id, campaignId))
              .get()
            if (!campaign) {
              throw new StorageError('campaign_missing')
            }

            const turnCampaign = eq(turns.campaignId, campaignId)
            tx.update(turns)
              .set({
                status: 'failed',
                leaseUntil: null,
                failureCode: 'interrupted',
                updatedAt: now,
              })
              .where(
                and(
                  turnCampaign,
                  eq(turns.status, 'pending'),
                  lte(turns.leaseUntil, now),
                ),
              )
              .run()

            const existing = tx
              .select()
              .from(turns)
              .where(
                and(
                  turnCampaign,
                  eq(turns.idempotencyKey, request.idempotencyKey),
                ),
              )
              .get()
            if (existing) {
              if (existing.requestHash !== hash) {
                throw new StorageError('key_conflict')
              }
              if (
                existing.status === 'committed' &&
                existing.resultVersion !== null
              ) {
                return {
                  status: 'committed',
                  scene: loadScene(tx, campaignId, existing.resultVersion),
                }
              }
              if (existing.status === 'pending') {
                return { status: 'pending' }
              }
              if (existing.failureCode === 'rejected') {
                return { status: 'failed', reason: 'rejected' }
              }
            }
            if (campaign.version !== request.expectedWorldVersion) {
              throw new StorageError('version_conflict')
            }
            if (
              tx
                .select({ id: turns.id })
                .from(turns)
                .where(and(turnCampaign, eq(turns.status, 'pending')))
                .get()
            ) {
              throw new StorageError('campaign_busy')
            }

            const attempt: TurnAttempt = {
              campaignId,
              turnId: existing?.id ?? randomUUID(),
              attemptNo: nonnegative.parse((existing?.attemptNo ?? 0) + 1),
              expectedVersion: request.expectedWorldVersion,
            }
            const pending = {
              status: 'pending' as const,
              leaseUntil,
              updatedAt: now,
              failureCode: null,
            }
            if (existing) {
              tx.update(turns)
                .set({ ...pending, attemptNo: attempt.attemptNo })
                .where(and(turnCampaign, eq(turns.id, attempt.turnId)))
                .run()
            } else {
              tx.insert(turns)
                .values({
                  ...pending,
                  campaignId,
                  id: attempt.turnId,
                  attemptNo: attempt.attemptNo,
                  expectedVersion: attempt.expectedVersion,
                  idempotencyKey: request.idempotencyKey,
                  requestHash: hash,
                  createdAt: now,
                })
                .run()
            }
            return { status: 'reserved', attempt, leaseUntil }
          },
          { behavior: 'immediate' },
        )
      })
    },

    commitTurn(rawAttempt: TurnAttempt, input: TurnCommit) {
      return storageOperation(() => {
        const attempt = turnAttemptSchema.parse(rawAttempt)
        const commit = turnCommitSchema.parse(input)
        const { campaignId, turnId, expectedVersion } = attempt

        return db.transaction(
          (tx) => {
            const now = nonnegative.parse(clock())
            if (
              !tx
                .select({ id: turns.id })
                .from(turns)
                .where(liveTurn(attempt, now))
                .get()
            ) {
              throw new StorageError('attempt_inactive')
            }
            const campaign = tx
              .select({
                version: campaigns.worldVersion,
                tick: campaigns.gameTick,
              })
              .from(campaigns)
              .where(eq(campaigns.id, campaignId))
              .get()
            if (campaign?.version !== expectedVersion) {
              throw new StorageError('version_conflict')
            }
            if (commit.gameTick < campaign.tick) {
              throw new StorageError('invalid_change')
            }
            const worldVersion = nonnegative.parse(expectedVersion + 1)
            const updated = tx
              .update(campaigns)
              .set({
                worldVersion,
                gameTick: commit.gameTick,
                updatedAt: now,
              })
              .where(
                and(
                  eq(campaigns.id, campaignId),
                  eq(campaigns.worldVersion, expectedVersion),
                ),
              )
              .run()
            if (updated.changes !== 1) {
              throw new StorageError('version_conflict')
            }

            const previousEventSeq = currentEventSeq(tx, campaignId)
            let seq = previousEventSeq
            for (const event of commit.events) {
              seq = nonnegative.parse(seq + 1)
              tx.insert(worldEvents)
                .values({
                  ...event,
                  campaignId,
                  turnId,
                  seq,
                  gameTick: commit.gameTick,
                })
                .run()
            }
            const turnEvents = { first: previousEventSeq + 1, last: seq }
            for (const change of commit.changes) {
              applyChange(tx, campaignId, change, turnEvents)
            }
            const scene = projectScene(
              tx,
              campaignId,
              worldVersion,
              commit.scene,
            )
            const completedAt = nonnegative.parse(clock())
            const completed = tx
              .update(turns)
              .set({
                status: 'committed',
                resultVersion: worldVersion,
                leaseUntil: null,
                updatedAt: completedAt,
              })
              .where(liveTurn(attempt, completedAt))
              .run()
            if (completed.changes !== 1) {
              throw new StorageError('attempt_inactive')
            }
            tx.insert(scenes)
              .values({
                campaignId,
                worldVersion,
                turnId,
                publicScene: scene,
                createdAt: completedAt,
              })
              .run()
            return scene
          },
          { behavior: 'immediate' },
        )
      })
    },

    failTurn(rawAttempt: TurnAttempt, reason: FailureCode) {
      return storageOperation(() => {
        const attempt = turnAttemptSchema.parse(rawAttempt)
        const failureCode = failureCodeSchema.parse(reason)
        db.transaction(
          (tx) => {
            const now = nonnegative.parse(clock())
            const campaign = tx
              .select({ version: campaigns.worldVersion })
              .from(campaigns)
              .where(eq(campaigns.id, attempt.campaignId))
              .get()
            if (campaign?.version !== attempt.expectedVersion) {
              throw new StorageError('version_conflict')
            }
            const failed = tx
              .update(turns)
              .set({
                status: 'failed',
                leaseUntil: null,
                failureCode,
                updatedAt: now,
              })
              .where(liveTurn(attempt, now))
              .run()
            if (failed.changes !== 1) {
              throw new StorageError('attempt_inactive')
            }
          },
          { behavior: 'immediate' },
        )
      })
    },

    recordUsage(input: UsageReport) {
      return storageOperation(() => {
        const report = usageReportSchema.parse(input)
        const turn = db
          .select({ attemptNo: turns.attemptNo })
          .from(turns)
          .where(
            and(
              eq(turns.campaignId, report.campaignId),
              eq(turns.id, report.turnId),
            ),
          )
          .get()
        if (!turn || report.attemptNo > turn.attemptNo) {
          throw new StorageError('attempt_inactive')
        }
        return (
          db
            .insert(usageRecords)
            .values({
              ...report,
              id: randomUUID(),
              createdAt: nonnegative.parse(clock()),
            })
            .onConflictDoNothing({
              target: [usageRecords.campaignId, usageRecords.operationId],
            })
            .run().changes === 1
        )
      })
    },
  }
}
