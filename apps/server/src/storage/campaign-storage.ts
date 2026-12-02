import { createHash, randomUUID } from 'node:crypto'
import {
  failedTurn,
  turnFailureCodeSchema,
  turnFailurePolicy,
  turnRequestSchema,
  type PublicScene,
  type TurnFailureCode,
  type TurnRequest,
  type TurnStatus,
} from '@infinite-worlds/contracts'
import { and, eq, gt, isNull, lte, max } from 'drizzle-orm'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { z } from 'zod'
import { applyChange } from './changes.ts'
import {
  type CampaignSeed,
  type GeneratedSeed,
  type FailureCode,
  type TurnAttempt,
  type TurnCommit,
  campaignSeedSchema,
  generatedSeedSchema,
  choicePlansSchema,
  failureCodeSchema,
  idSchema,
  nonnegative,
  turnAttemptSchema,
  turnCommitSchema,
} from './contracts.ts'
import { openMigratedDatabase, resolveDatabasePath } from './database.ts'
import { StorageError, storageOperation } from './errors.ts'
import { createFinance } from './finance.ts'
import { createBackgroundGenerations } from './background-generation.ts'
import { createCampaignJobs } from './campaign-jobs.ts'
import {
  campaignDefinitionSchema,
  checkDefinitionReferences,
  emptyNarrativeState,
  narrativeStateSchema,
  type CampaignDefinition,
} from '../game/campaign-definition.ts'
import { compileCampaign } from '../game/compiled-campaign.ts'
import { loadScene, projectScene, readPublicCampaign } from './projection.ts'
import {
  readCampaignList,
  readCampaignView,
  readPublicJournal,
} from './game-reads.ts'
import {
  assignments,
  campaignDefinitions,
  campaigns,
  facts,
  locations,
  npcKnowledge,
  npcs,
  playerKnowledge,
  relationships,
  scheduledEvents,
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
  | { status: 'failed'; reason: 'rejected'; code?: TurnFailureCode }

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

function normalizedRequest(request: TurnRequest) {
  const { action, expectedWorldVersion } = request
  const actionFields =
    action.type === 'choose'
      ? { type: action.type, choiceId: action.choiceId }
      : { type: action.type, text: action.text }
  return JSON.stringify({ expectedWorldVersion, action: actionFields })
}

function checkChoicePlans(
  scene: PublicScene,
  plans?: z.infer<typeof choicePlansSchema>,
) {
  if (!plans) return
  const ids = new Set(plans.map(({ id }) => id))
  if (
    ids.size !== plans.length ||
    ids.size !== scene.choices.length ||
    scene.choices.some(({ id }) => !ids.has(id))
  ) {
    throw new StorageError('invalid_input')
  }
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
  gameRecovery = false,
) {
  const sqlite = storageOperation(() => openMigratedDatabase(path))
  const db = drizzle(sqlite)
  const finance = createFinance(sqlite, clock, gameRecovery)
  const jobs = createCampaignJobs(sqlite, clock, finance.creationBillingStatus)

  return {
    finance,
    jobs,
    background: createBackgroundGenerations(sqlite, clock, finance, jobs),
    close() {
      sqlite.close()
    },

    createCampaign(
      input: CampaignSeed | GeneratedSeed,
      definition?: CampaignDefinition,
      published?: () => void,
    ) {
      return storageOperation(() => {
        const generated =
          definition && campaignDefinitionSchema.parse(definition)
        if (generated) {
          try {
            checkDefinitionReferences(generated)
          } catch {
            throw new StorageError('invalid_input')
          }
        }
        const seed = generated
          ? {
              ...generatedSeedSchema.parse({
                ...compileCampaign(input.id, generated, input.settings.language)
                  .seed,
                id: input.id,
                scene: input.scene,
                choicePlans: input.choicePlans,
              }),
              storyBible: undefined,
            }
          : campaignSeedSchema.parse(input)
        const campaignId = seed.id
        const backdropIds = new Set(seed.facts.map(({ id }) => id))
        if (
          seed.storyBible?.backdropFactIds.some((id) => !backdropIds.has(id))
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
            if (seed.storyBible) {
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
            }
            if (generated)
              tx.insert(campaignDefinitions)
                .values({
                  campaignId,
                  definition: generated,
                  narrative: emptyNarrativeState(),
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
            checkChoicePlans(scene, seed.choicePlans)
            tx.insert(scenes)
              .values({
                campaignId,
                worldVersion: 0,
                publicScene: scene,
                choicePlans: seed.choicePlans,
                createdAt: now,
              })
              .run()
            const campaign = readPublicCampaign(tx, campaignId)
            if (!campaign) {
              throw new StorageError('unavailable')
            }
            published?.()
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

    loadCampaignView(id: string) {
      return storageOperation(() =>
        db.transaction((tx) => readCampaignView(tx, idSchema.parse(id))),
      )
    },

    listCampaigns(offset: number, limit: number) {
      return storageOperation(() =>
        db.transaction((tx) => readCampaignList(tx, offset, limit)),
      )
    },

    loadPublicJournal(id: string, afterVersion: number, limit: number) {
      return storageOperation(() =>
        db.transaction((tx) =>
          readPublicJournal(tx, idSchema.parse(id), afterVersion, limit),
        ),
      )
    },

    loadTurnProgress(rawId: string, rawKey: string) {
      return storageOperation(() => {
        const turn = db
          .select({
            attempt: turns.attemptNo,
            status: turns.status,
            lease: turns.leaseUntil,
          })
          .from(turns)
          .where(
            and(
              eq(turns.campaignId, idSchema.parse(rawId)),
              eq(turns.idempotencyKey, idSchema.parse(rawKey)),
            ),
          )
          .get()
        return (
          turn && {
            attempt: turn.attempt,
            pending: turn.status === 'pending' && (turn.lease ?? 0) > clock(),
          }
        )
      })
    },

    loadTurnStatus(id: string, rawKey: string): TurnStatus | null {
      return storageOperation(() =>
        db.transaction((tx) => {
          const campaignId = idSchema.parse(id)
          const key = idSchema.parse(rawKey)
          const turn = tx
            .select()
            .from(turns)
            .where(
              and(
                eq(turns.campaignId, campaignId),
                eq(turns.idempotencyKey, key),
              ),
            )
            .get()
          if (!turn) return null
          if (turn.status === 'committed' && turn.resultVersion !== null) {
            return {
              status: 'committed',
              scene: loadScene(tx, campaignId, turn.resultVersion),
            }
          }
          if (turn.status === 'pending') {
            return (turn.leaseUntil ?? 0) <= clock()
              ? failedTurn('interrupted')
              : { status: 'pending' }
          }
          if (turn.failureCode) {
            const detail = turn.aiFailureDetail ?? turn.failureDetail
            const code =
              detail === null
                ? turn.failureCode === 'rejected'
                  ? 'action_rejected'
                  : turn.failureCode
                : turnFailureCodeSchema.parse(detail)
            return failedTurn(code)
          }
          throw new StorageError('unavailable')
        }),
      )
    },

    // Only server modules may use the private snapshot.
    loadWorld(id: string, liveAttempt?: TurnAttempt) {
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
          if (
            liveAttempt &&
            (liveAttempt.campaignId !== campaignId ||
              campaign.worldVersion !== liveAttempt.expectedVersion ||
              !tx
                .select({ id: turns.id })
                .from(turns)
                .where(liveTurn(liveAttempt, clock()))
                .get())
          ) {
            throw new StorageError('attempt_inactive')
          }
          const bible = tx
            .select()
            .from(storyBibles)
            .where(eq(storyBibles.campaignId, campaignId))
            .get()
          const generated = tx
            .select()
            .from(campaignDefinitions)
            .where(eq(campaignDefinitions.campaignId, campaignId))
            .get()
          if (!bible && !generated) {
            throw new StorageError('unavailable')
          }
          return {
            campaign,
            storyBible: bible,
            ...(generated && {
              definition: campaignDefinitionSchema.parse(generated.definition),
              narrative: narrativeStateSchema.parse(generated.narrative),
              advice: jobs.advice(campaignId, campaign.worldVersion),
            }),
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
            scheduledEvents: tx
              .select()
              .from(scheduledEvents)
              .where(eq(scheduledEvents.campaignId, campaignId))
              .all(),
            confirmedScene: tx
              .select({
                scene: scenes.publicScene,
                choicePlans: scenes.choicePlans,
              })
              .from(scenes)
              .where(
                and(
                  eq(scenes.campaignId, campaignId),
                  eq(scenes.worldVersion, campaign.worldVersion),
                ),
              )
              .get(),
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
                failureDetail: null,
                aiFailureDetail: null,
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
      authorize?: (attempt: TurnAttempt) => void,
    ): Reservation {
      return storageOperation(() => {
        const campaignId = idSchema.parse(id)
        const request = turnRequestSchema.parse(rawRequest)
        const leaseDuration = z.int().positive().parse(leaseMs)
        const requestJson = normalizedRequest(request)
        const hash = createHash('sha256')
          .update(requestJson, 'utf8')
          .digest('hex')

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
                failureDetail: null,
                aiFailureDetail: null,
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
                return (existing.aiFailureDetail ?? existing.failureDetail) ===
                  null
                  ? { status: 'failed', reason: 'rejected' }
                  : {
                      status: 'failed',
                      reason: 'rejected',
                      code: turnFailureCodeSchema.parse(
                        existing.aiFailureDetail ?? existing.failureDetail,
                      ),
                    }
              }
            }
            const narrative = tx
              .select({ state: campaignDefinitions.narrative })
              .from(campaignDefinitions)
              .where(eq(campaignDefinitions.campaignId, campaignId))
              .get()
            if (narrative && narrativeStateSchema.parse(narrative.state).ending)
              return {
                status: 'failed',
                reason: 'rejected',
                code: 'action_rejected',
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
              failureDetail: null,
              aiFailureDetail: null,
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
                  request: requestJson,
                  createdAt: now,
                })
                .run()
            }
            authorize?.(attempt)
            return { status: 'reserved', attempt, leaseUntil }
          },
          { behavior: 'immediate' },
        )
      })
    },

    renewTurn(attempt: TurnAttempt, leaseMs: number, deadline: number) {
      return storageOperation(() =>
        db.transaction(
          (tx) => {
            const now = clock()
            const leaseUntil = Math.min(now + leaseMs, deadline)
            if (leaseUntil <= now) throw new StorageError('attempt_inactive')
            const world = tx
              .select({ version: campaigns.worldVersion })
              .from(campaigns)
              .where(eq(campaigns.id, attempt.campaignId))
              .get()
            if (world?.version !== attempt.expectedVersion)
              throw new StorageError('attempt_inactive')
            const updated = tx
              .update(turns)
              .set({ leaseUntil, updatedAt: now })
              .where(liveTurn(attempt, now))
              .run()
            if (updated.changes !== 1)
              throw new StorageError('attempt_inactive')
            return leaseUntil
          },
          { behavior: 'immediate' },
        ),
      )
    },

    commitTurn(rawAttempt: TurnAttempt, input: TurnCommit, deadline?: number) {
      return storageOperation(() => {
        const attempt = turnAttemptSchema.parse(rawAttempt)
        const commit = turnCommitSchema.parse(input)
        const { campaignId, turnId, expectedVersion } = attempt

        return db.transaction(
          (tx) => {
            const now = nonnegative.parse(clock())
            if (deadline !== undefined && now >= deadline) {
              throw new StorageError('attempt_inactive')
            }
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
            let lastTick = campaign.tick
            for (const event of commit.events) {
              const gameTick = event.gameTick ?? commit.gameTick
              if (gameTick < lastTick || gameTick > commit.gameTick) {
                throw new StorageError('invalid_change')
              }
              lastTick = gameTick
              seq = nonnegative.parse(seq + 1)
              tx.insert(worldEvents)
                .values({
                  ...event,
                  campaignId,
                  turnId,
                  seq,
                  gameTick,
                })
                .run()
            }
            if (commit.directorAdviceId) {
              if (!commit.narrative || commit.narrative.ending)
                throw new StorageError('invalid_change')
              const advice = jobs.consumeAdvice(
                campaignId,
                expectedVersion,
                commit.directorAdviceId,
              )
              const proposal = advice.proposal
              if (proposal) {
                if (
                  !commit.events.some(
                    ({ type, causeEventSeq, payload }) =>
                      type === 'director.' + proposal.action &&
                      causeEventSeq === advice.cause &&
                      JSON.stringify(payload) === JSON.stringify(proposal),
                  )
                )
                  throw new StorageError('invalid_change')
              } else
                tx.insert(worldEvents)
                  .values({
                    campaignId,
                    turnId,
                    seq: ++seq,
                    gameTick: commit.gameTick,
                    type: 'director.highlighted',
                    payload: { opportunity: advice.opportunity },
                    causeEventSeq: advice.cause,
                  })
                  .run()
            }
            const turnEvents = { first: previousEventSeq + 1, last: seq }
            if (commit.narrative) {
              const {
                markers,
                offers,
                promises,
                decisions,
                directed,
                threats,
                commitments,
              } = commit.narrative
              if (
                [
                  ...Object.values(markers),
                  ...Object.values(offers).map(({ eventSeq }) => eventSeq),
                  ...Object.values(promises).map(({ eventSeq }) => eventSeq),
                  ...Object.values(decisions ?? {}),
                  ...Object.values(directed ?? {}),
                  ...Object.values(threats ?? {}),
                  ...Object.values(commitments ?? {}).flatMap(
                    ({ eventSeq, resolvedSeq }) =>
                      resolvedSeq === null
                        ? [eventSeq]
                        : [eventSeq, resolvedSeq],
                  ),
                ].some((reference) => reference > seq)
              )
                throw new StorageError('invalid_change')
              const state = tx
                .update(campaignDefinitions)
                .set({ narrative: commit.narrative })
                .where(eq(campaignDefinitions.campaignId, campaignId))
                .run()
              if (state.changes !== 1) throw new StorageError('invalid_change')
              jobs.staleDirector(campaignId, worldVersion)
              if (commit.enableDirector && !commit.narrative.ending) {
                const trigger = commit.events.findIndex(({ type }) =>
                  [
                    'conversation.counter',
                    'conversation.refuse',
                    'promise.kept',
                    'promise.broken',
                    'fact.disclosed',
                    'assignment.completed',
                  ].includes(type),
                )
                if (trigger !== -1)
                  jobs.queueDirector(
                    campaignId,
                    worldVersion,
                    previousEventSeq + trigger + 1,
                    commit.events[trigger].type,
                  )
              }
            }
            for (const change of commit.changes) {
              applyChange(tx, campaignId, change, turnEvents)
            }
            const scene = projectScene(
              tx,
              campaignId,
              worldVersion,
              commit.scene,
            )
            checkChoicePlans(scene, commit.choicePlans)
            const completedAt = nonnegative.parse(clock())
            if (deadline !== undefined && completedAt >= deadline) {
              throw new StorageError('attempt_inactive')
            }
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
                choicePlans: commit.choicePlans,
                createdAt: completedAt,
              })
              .run()
            return scene
          },
          { behavior: 'immediate' },
        )
      })
    },

    failTurn(rawAttempt: TurnAttempt, code: FailureCode | TurnFailureCode) {
      return storageOperation(() => {
        const attempt = turnAttemptSchema.parse(rawAttempt)
        const failureDetail =
          code === 'rejected' ? null : turnFailureCodeSchema.parse(code)
        const legacyDetail =
          failureDetail &&
          [
            'action_rejected',
            'unsupported_campaign',
            'turn_limit',
            'invalid_provider_response',
            'temporary',
            'storage_unavailable',
            'interrupted',
          ].includes(failureDetail)
        const failureCode =
          failureDetail === null
            ? failureCodeSchema.parse(code)
            : turnFailurePolicy[failureDetail].reason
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
                failureDetail: legacyDetail ? failureDetail : null,
                aiFailureDetail: legacyDetail ? null : failureDetail,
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
      return storageOperation(() =>
        db.transaction(
          (tx) => {
            const report = usageReportSchema.parse(input)
            const turn = tx
              .select({ attemptNo: turns.attemptNo })
              .from(turns)
              .where(
                and(
                  eq(turns.campaignId, report.campaignId),
                  eq(turns.id, report.turnId),
                ),
              )
              .get()
            if (!turn || report.attemptNo > turn.attemptNo)
              throw new StorageError('attempt_inactive')
            const identity = and(
              eq(usageRecords.campaignId, report.campaignId),
              eq(usageRecords.operationId, report.operationId),
            )
            const previous = tx
              .select()
              .from(usageRecords)
              .where(identity)
              .get()
            if (!previous) {
              tx.insert(usageRecords)
                .values({
                  ...report,
                  id: randomUUID(),
                  createdAt: nonnegative.parse(clock()),
                })
                .run()
              return true
            }
            if (
              previous.billingState !== null ||
              previous.turnId !== report.turnId ||
              previous.attemptNo !== report.attemptNo ||
              previous.provider !== report.provider ||
              previous.model !== report.model
            )
              throw new StorageError('conflict')
            if (
              Object.entries(report).every(
                ([name, value]) =>
                  previous[name as keyof typeof previous] === value,
              )
            )
              return false
            if (previous.status !== 'unknown' || report.status !== 'recorded')
              throw new StorageError('conflict')
            tx.update(usageRecords)
              .set(report)
              .where(and(identity, isNull(usageRecords.billingState)))
              .run()
            return true
          },
          { behavior: 'immediate' },
        ),
      )
    },
  }
}
