import { createHash } from 'node:crypto'
import { type Database } from 'better-sqlite3'
import {
  type CampaignCreationRequest,
  type CampaignCreationStatus,
  type TurnFailureCode,
  campaignCreationDiagnosticSchema,
  turnFailureCodeSchema,
  turnFailurePolicy,
} from '@infinite-worlds/contracts'
import { type CreationDiagnostic } from '../ai/creation-diagnostics.ts'
import {
  campaignDefinitionSchema,
  type CampaignDefinition,
} from '../game/campaign-definition.ts'
import { stableId } from '../game/model.ts'
import {
  futureEventProposal,
  type FutureEventProposal,
} from '../game/future-events.ts'
import { type createFinance, type JobAttempt } from './finance.ts'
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
type DirectorAdvice = {
  id: string
  cause: number
  opportunity?: string
  proposal?: FutureEventProposal
}

export function createCampaignJobs(
  db: Database,
  clock: () => number,
  creationBillingStatus: ReturnType<
    typeof createFinance
  >['creationBillingStatus'],
) {
  const creation = db.prepare<[string], CreationJob>(
    "SELECT * FROM campaign_jobs WHERE id = ? AND kind = 'creation'",
  )

  const background = db.prepare<
    [string, number],
    {
      state: string
      remote_status: string | null
      deadline_at: number
      recover_until: number
      auto_polls: number
      manual_polls: number
      candidate_available: number
      candidate_expires_at: number | null
    }
  >(`
    SELECT g.state, g.remote_status, COALESCE(g.auto_deadline_at, g.deadline_at) AS deadline_at, g.recover_until, g.auto_polls, g.manual_polls,
      g.candidate_json IS NOT NULL AS candidate_available,
      COALESCE(g.candidate_expires_at, u.completed_at + 86400000) AS candidate_expires_at
    FROM background_generations g JOIN usage_records u
      ON u.campaign_id = g.campaign_id AND u.operation_id = g.operation_id
    WHERE g.job_id = ? AND u.attempt_no = ?
  `)

  function publicStatus(job: CreationJob): CampaignCreationStatus {
    const code = turnFailureCodeSchema.catch('interrupted').parse(job.error)
    if (job.status === 'ready')
      return { status: 'ready', campaignId: job.campaign_id }
    const remote = background.get(job.id, job.attempt_no)
    const now = clock()
    const active = job.status === 'pending' && (job.lease_until ?? 0) > now
    const candidateAvailable =
      remote?.candidate_available === 1 &&
      (remote.candidate_expires_at ?? 0) > now
    if (
      remote?.state === 'staged' &&
      (active || job.checkpoint_json || candidateAvailable)
    )
      return {
        status: 'pending',
        stage: job.checkpoint_json ? 'opening' : 'validating',
      }
    if (remote && ['polling', 'paused'].includes(remote.state)) {
      if (
        active ||
        (remote.state === 'polling' &&
          remote.deadline_at > now &&
          remote.auto_polls < 50)
      )
        return {
          status: 'pending',
          stage: !active
            ? 'recovering'
            : remote.remote_status === 'queued' ||
                remote.remote_status === 'in_progress'
              ? remote.remote_status
              : 'recovering',
        }
      if (remote.recover_until > now && remote.manual_polls < 8)
        return {
          status: 'failed',
          error: { code, retryable: false },
          recovery: 'recover_background',
        }
    }
    if (active)
      return {
        status: 'pending',
        stage: job.checkpoint_json ? 'opening' : 'generating',
      }
    const phase = job.checkpoint_json ? 'opening' : 'generate'
    const sent = db
      .prepare(
        'SELECT 1 FROM usage_records WHERE job_id = ? AND operation = ? AND sent_at IS NOT NULL',
      )
      .get(job.id, phase)
    const billing = creationBillingStatus(job.id)
    const latest = db
      .prepare<
        [string, number],
        { phase: string; step: string; reason: string }
      >(
        `
      SELECT u.operation AS phase, json_extract(a.detail, '$.step') AS step,
        json_extract(a.detail, '$.reason') AS reason
      FROM ai_finance_audit a JOIN usage_records u ON u.operation_id = a.operation_id AND u.campaign_id = a.campaign_id
      WHERE u.job_id = ? AND u.attempt_no = ? AND a.event = 'creation_failure'
      ORDER BY a.id DESC LIMIT 1
      `,
      )
      .get(job.id, job.attempt_no)
    const diagnostic = campaignCreationDiagnosticSchema.safeParse(
      latest ??
        (job.status === 'pending'
          ? { phase, step: 'response', reason: 'lease_lost' }
          : undefined),
    ).data
    const retryable =
      turnFailurePolicy[code].retryable &&
      !sent &&
      !billing.blocking &&
      !billing.accepted
    return {
      status: 'failed',
      error: { code, retryable },
      ...(diagnostic && { diagnostic }),
      recovery: billing.blocking
        ? 'reconcile'
        : remote?.state === 'needs_review' && candidateAvailable
          ? 'candidate_review'
          : billing.accepted
            ? 'edit_reserved'
            : !retryable
              ? 'unavailable'
              : job.checkpoint_json
                ? 'resume_opening'
                : 'resubmit',
    }
  }

  return {
    queueDirector(
      campaignId: string,
      version: number,
      eventSeq: number,
      eventType: string,
    ) {
      const count = db
        .prepare<[string], { total: number }>(
          "SELECT COUNT(*) AS total FROM campaign_jobs WHERE campaign_id = ? AND kind = 'director'",
        )
        .get(campaignId)!.total
      // Initial short-campaign policy. Failed and stale requests still count.
      if (count >= 2) return
      const key = stableId(campaignId, 'director/' + eventType)
      db.prepare(
        `
        INSERT INTO campaign_jobs (id, campaign_id, kind, input_json, request_hash, status, attempt_no,
          world_version, trigger_seq, trigger_key, created_at)
        VALUES (?, ?, 'director', '{}', ?, 'queued', 0, ?, ?, ?, ?)
        ON CONFLICT DO NOTHING
      `,
      ).run(key, campaignId, key, version, eventSeq, eventType, clock())
    },

    startDirector(
      campaignId: string,
      leaseMs: number,
      authorize: (attempt: JobAttempt) => void,
    ) {
      return db
        .transaction(() => {
          const job = db
            .prepare<
              [string],
              { id: string; type: string; world_version: number }
            >(
              `
          SELECT j.id, j.world_version, e.type FROM campaign_jobs j
          JOIN campaigns c ON c.id = j.campaign_id AND c.world_version = j.world_version
          JOIN campaign_definitions d ON d.campaign_id = c.id
          JOIN world_events e ON e.campaign_id = c.id AND e.seq = j.trigger_seq
          WHERE j.campaign_id = ? AND j.kind = 'director' AND j.status = 'queued'
            AND json_extract(d.narrative_json, '$.ending') IS NULL
            AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.campaign_id = c.id AND t.status = 'pending')
          ORDER BY j.trigger_seq LIMIT 1
        `,
            )
            .get(campaignId)
          if (!job) return undefined
          const attempt: JobAttempt = {
            campaignId,
            jobId: job.id,
            attemptNo: 1,
            kind: 'director',
          }
          db.prepare(
            "UPDATE campaign_jobs SET status = 'pending', attempt_no = 1, lease_until = ? WHERE id = ?",
          ).run(clock() + leaseMs, job.id)
          authorize(attempt)
          return { attempt, version: job.world_version, cause: job.type }
        })
        .immediate()
    },

    finishDirector(
      attempt: JobAttempt,
      proposal: FutureEventProposal | string | null,
    ) {
      db.prepare(
        `
        UPDATE campaign_jobs AS j SET status = CASE WHEN ? IS NOT NULL AND EXISTS (
          SELECT 1 FROM campaigns c JOIN campaign_definitions d ON d.campaign_id = c.id
          WHERE c.id = j.campaign_id AND c.world_version = j.world_version
            AND json_extract(d.narrative_json, '$.ending') IS NULL
            AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.campaign_id = c.id AND t.status = 'pending')
        ) THEN 'ready' ELSE 'stale' END,
        checkpoint_json = ?, lease_until = NULL
        WHERE id = ? AND attempt_no = ? AND status = 'pending' AND lease_until > ?
      `,
      ).run(
        proposal === null ? null : 1,
        JSON.stringify(proposal),
        attempt.jobId,
        attempt.attemptNo,
        clock(),
      )
    },

    advice(campaignId: string, version: number): DirectorAdvice | undefined {
      const row = db
        .prepare<
          [string, number],
          { id: string; trigger_seq: number; checkpoint_json: string }
        >(
          `
        SELECT j.id, j.trigger_seq, j.checkpoint_json FROM campaign_jobs j
        JOIN world_events e ON e.campaign_id = j.campaign_id AND e.seq = j.trigger_seq
        WHERE j.campaign_id = ? AND j.world_version = ? AND j.kind = 'director' AND j.status = 'ready'
        ORDER BY j.trigger_seq LIMIT 1
      `,
        )
        .get(campaignId, version)
      if (!row) return undefined
      const value: unknown = JSON.parse(row.checkpoint_json)
      const source = { id: row.id, cause: row.trigger_seq }
      if (typeof value === 'string') return { ...source, opportunity: value }
      const proposal = futureEventProposal.safeParse(value)
      return proposal.success
        ? { ...source, proposal: proposal.data }
        : undefined
    },

    consumeAdvice(campaignId: string, version: number, id: string) {
      const selected = this.advice(campaignId, version)
      if (!selected || selected.id !== id)
        throw new StorageError('invalid_change')
      db.prepare(
        "UPDATE campaign_jobs SET status = 'stale', checkpoint_json = NULL WHERE id = ?",
      ).run(id)
      return selected
    },

    staleDirector(campaignId: string, version: number) {
      db.prepare(
        `
        UPDATE campaign_jobs SET status = 'stale', checkpoint_json = NULL
        WHERE campaign_id = ? AND kind = 'director' AND world_version < ? AND status IN ('queued', 'ready')
      `,
      ).run(campaignId, version)
    },

    creationStatus(id: string) {
      return db.transaction(() => {
        const job = creation.get(id)
        return job && publicStatus(job)
      })()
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

    fail(
      attempt: JobAttempt,
      error: TurnFailureCode,
      diagnostic?: CreationDiagnostic,
    ) {
      db.transaction(() => {
        const now = clock()
        const updated = db
          .prepare(
            `
          UPDATE campaign_jobs SET status = 'failed', error = ?, lease_until = NULL
          WHERE id = ? AND attempt_no = ? AND status = 'pending'
            AND (kind = 'creation' OR lease_until > ?)
          `,
          )
          .run(error, attempt.jobId, attempt.attemptNo, now)
        if (updated.changes && diagnostic && attempt.kind === 'creation')
          db.prepare(
            `
            INSERT INTO ai_finance_audit (campaign_id, operation_id, event, detail, created_at)
            SELECT campaign_id, operation_id, 'creation_failure', ?, ?
            FROM usage_records WHERE job_id = ? AND attempt_no = ? AND operation = ?
            `,
          ).run(
            JSON.stringify(diagnostic),
            now,
            attempt.jobId,
            attempt.attemptNo,
            diagnostic.phase,
          )
      }).immediate()
    },
  }
}
