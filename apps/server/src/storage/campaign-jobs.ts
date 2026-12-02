import { createHash } from 'node:crypto'
import { type Database } from 'better-sqlite3'
import {
  type CampaignCreationRequest,
  type CampaignCreationStatus,
  type TurnFailureCode,
  turnFailureCodeSchema,
  turnFailurePolicy,
} from '@infinite-worlds/contracts'
import {
  campaignDefinitionSchema,
  type CampaignDefinition,
} from '../game/campaign-definition.ts'
import { stableId } from '../game/model.ts'
import { type JobAttempt } from './finance.ts'
import { StorageError } from './errors.ts'

type CreationJob = {
  id: string
  campaign_id: string
  request_hash: string
  status: 'pending' | 'ready' | 'failed'
  attempt_no: number
  lease_until: number | null
  checkpoint_json: string | null
  error: string | null
}

export function createCampaignJobs(db: Database, clock: () => number) {
  const creation = db.prepare<[string], CreationJob>(
    "SELECT * FROM campaign_jobs WHERE id = ? AND kind = 'creation'",
  )

  function publicStatus(job: CreationJob): CampaignCreationStatus {
    if (job.status === 'ready')
      return { status: 'ready', campaignId: job.campaign_id }
    if (job.status === 'pending' && (job.lease_until ?? 0) > clock())
      return {
        status: 'pending',
        stage: job.checkpoint_json ? 'opening' : 'generating',
      }
    const code = turnFailureCodeSchema.catch('interrupted').parse(job.error)
    const sent = db
      .prepare(
        'SELECT 1 FROM usage_records WHERE job_id = ? AND operation = ? AND sent_at IS NOT NULL',
      )
      .get(job.id, job.checkpoint_json ? 'opening' : 'generate')
    return {
      status: 'failed',
      error: { code, retryable: turnFailurePolicy[code].retryable && !sent },
    }
  }

  return {
    creationStatus(id: string) {
      const job = creation.get(id)
      return job && publicStatus(job)
    },

    startCreation(
      { idempotencyKey, brief }: CampaignCreationRequest,
      leaseMs: number,
      authorize: (attempt: JobAttempt, resumed: boolean) => void,
    ) {
      const serialized = JSON.stringify(brief)
      const hash = createHash('sha256').update(serialized).digest('hex')
      return db
        .transaction(() => {
          const now = clock()
          const old = creation.get(idempotencyKey)
          if (old && old.request_hash !== hash)
            throw new StorageError('key_conflict')
          if (old) {
            const current = publicStatus(old)
            if (current.status !== 'failed' || !current.error.retryable)
              return { kind: 'existing' as const, status: current }
          }
          const campaignId = stableId('generated-campaign', idempotencyKey)
          const attempt: JobAttempt = {
            campaignId,
            jobId: idempotencyKey,
            kind: 'creation',
            attemptNo: (old?.attempt_no ?? 0) + 1,
          }
          const checkpoint = old?.checkpoint_json
            ? campaignDefinitionSchema.parse(JSON.parse(old.checkpoint_json))
            : undefined
          db.prepare(
            `
          INSERT INTO campaign_jobs (id, campaign_id, kind, input_json, request_hash, status, attempt_no, lease_until, created_at)
          VALUES (?, ?, 'creation', ?, ?, 'pending', ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = 'pending', attempt_no = excluded.attempt_no,
            lease_until = excluded.lease_until, error = NULL
        `,
          ).run(
            idempotencyKey,
            campaignId,
            serialized,
            hash,
            attempt.attemptNo,
            now + leaseMs,
            now,
          )
          authorize(attempt, checkpoint !== undefined)
          return { kind: 'started' as const, attempt, checkpoint }
        })
        .immediate()
    },

    renew(attempt: JobAttempt, leaseUntil: number) {
      const now = clock()
      if (
        leaseUntil <= now ||
        db
          .prepare(
            `
        UPDATE campaign_jobs SET lease_until = ?
        WHERE id = ? AND attempt_no = ? AND status = 'pending' AND lease_until > ?
      `,
          )
          .run(leaseUntil, attempt.jobId, attempt.attemptNo, now).changes !== 1
      )
        throw new StorageError('attempt_inactive')
    },

    saveDefinition(attempt: JobAttempt, definition: CampaignDefinition) {
      if (
        db
          .prepare(
            `
        UPDATE campaign_jobs SET checkpoint_json = ?
        WHERE id = ? AND attempt_no = ? AND status = 'pending' AND lease_until > ? AND checkpoint_json IS NULL
      `,
          )
          .run(
            JSON.stringify(definition),
            attempt.jobId,
            attempt.attemptNo,
            clock(),
          ).changes !== 1
      )
        throw new StorageError('attempt_inactive')
    },

    completeCreation(attempt: JobAttempt) {
      if (
        db
          .prepare(
            `
        UPDATE campaign_jobs SET status = 'ready', lease_until = NULL, checkpoint_json = NULL
        WHERE id = ? AND attempt_no = ? AND status = 'pending' AND lease_until > ? AND checkpoint_json IS NOT NULL
      `,
          )
          .run(attempt.jobId, attempt.attemptNo, clock()).changes !== 1
      )
        throw new StorageError('attempt_inactive')
    },

    fail(attempt: JobAttempt, error: TurnFailureCode) {
      db.prepare(
        `
        UPDATE campaign_jobs SET status = 'failed', error = ?, lease_until = NULL
        WHERE id = ? AND attempt_no = ? AND status = 'pending' AND lease_until > ?
      `,
      ).run(error, attempt.jobId, attempt.attemptNo, clock())
    },
  }
}
