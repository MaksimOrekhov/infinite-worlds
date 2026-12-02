import { type Database } from 'better-sqlite3'
import {
  campaignBriefSchema,
  type TurnFailureCode,
} from '@infinite-worlds/contracts'
import { type BudgetPolicy, campaignProfiles } from '../ai/config.ts'
import {
  type CreationDiagnostic,
  type ProviderRestriction,
} from '../ai/creation-diagnostics.ts'
import {
  campaignDefinitionSchema,
  type CampaignDefinition,
} from '../game/campaign-definition.ts'
import { type createCampaignJobs } from './campaign-jobs.ts'
import {
  type ProviderReport,
  type FundedWork,
  type JobAttempt,
  type createFinance,
} from './finance.ts'
import { StorageError } from './errors.ts'

export const backgroundLimits = {
  lease: 20_000,
  automatic: 50,
  manual: 8,
  recover: 540_000,
  request: 10_000,
}

type Row = {
  job_id: string
  campaign_id: string
  operation_id: string
  fence: number
  state: 'sending' | 'polling' | 'paused' | 'staged' | 'done' | 'failed'
  response_id: string | null
  request_id: string | null
  remote_status: string | null
  deadline_at: number
  recover_until: number
  next_poll_at: number
  auto_polls: number
  manual_polls: number
  candidate_json: string | null
  attempt_no: number
  input_json: string
  checkpoint_json: string | null
  lease_until: number | null
  job_status: string
  owner: string
  opening_id: string | null
  sent_at: number
  input_upper: number
  output_limit: number
  funded_reserve: string
  funded_model: string
}
export type BackgroundOwner = { id: string; fence: number }

export function createBackgroundGenerations(
  db: Database,
  clock: () => number,
  finance: ReturnType<typeof createFinance>,
  jobs: ReturnType<typeof createCampaignJobs>,
) {
  const select = db.prepare<[string], Row>(`
    SELECT g.*, j.input_json, j.checkpoint_json, j.lease_until, j.status AS job_status,
      u.attempt_no, u.owner, u.sent_at, u.input_upper, u.output_limit, u.model AS funded_model, CAST(u.reserved_nano AS TEXT) AS funded_reserve,
      (SELECT o.operation_id FROM usage_records o WHERE o.job_id = g.job_id
        AND o.attempt_no = u.attempt_no AND o.operation = 'opening'
        AND o.billing_state = 'reserved') AS opening_id
    FROM background_generations g JOIN campaign_jobs j ON j.id = g.job_id
    JOIN usage_records u ON u.campaign_id = g.campaign_id AND u.operation_id = g.operation_id
    WHERE g.job_id = ? AND j.attempt_no = u.attempt_no
  `)
  function owned(token: BackgroundOwner) {
    const row = select.get(token.id)
    if (
      !row ||
      row.fence !== token.fence ||
      row.job_status !== 'pending' ||
      (row.lease_until ?? 0) <= clock()
    )
      throw new StorageError('attempt_inactive')
    return row
  }
  function attempt(row: Row): JobAttempt {
    return {
      jobId: row.job_id,
      campaignId: row.campaign_id,
      attemptNo: row.attempt_no,
      kind: 'creation',
    }
  }
  function opening(row: Row): FundedWork<JobAttempt> {
    return {
      attempt: attempt(row),
      owner: row.owner,
      reservations: row.opening_id
        ? [
            {
              phase: 'opening',
              operationId: row.opening_id,
              profile: campaignProfiles.opening,
            },
          ]
        : [],
    }
  }

  return {
    begin(
      work: FundedWork<JobAttempt>,
      digest: string,
      verifiedInputCount: number,
      policy: BudgetPolicy,
      deadline: number,
    ) {
      return db
        .transaction(() => {
          const { jobId, campaignId } = work.attempt
          const now = clock()
          if (deadline <= now) throw new StorageError('attempt_inactive')
          const { operationId } = finance.dispatch(
            work,
            'generate',
            digest,
            verifiedInputCount,
            policy,
            true,
          )
          db.prepare(
            `
          INSERT INTO background_generations
          (job_id, campaign_id, operation_id, state, deadline_at, recover_until, next_poll_at)
          VALUES (?, ?, ?, 'sending', ?, ?, ?)
        `,
          ).run(
            jobId,
            campaignId,
            operationId,
            deadline,
            now + backgroundLimits.recover,
            now + 2000,
          )
          return { id: jobId, fence: 1 }
        })
        .immediate()
    },

    claim(id: string, manual: boolean) {
      return db
        .transaction(() => {
          const row = select.get(id)
          const now = clock()
          if (
            !row ||
            row.job_status === 'ready' ||
            (row.lease_until ?? 0) > now
          )
            return
          if (
            row.state !== 'staged' &&
            (!row.response_id ||
              !['polling', 'paused'].includes(row.state) ||
              row.recover_until <= now ||
              (manual
                ? row.manual_polls >= backgroundLimits.manual ||
                  Math.max(row.next_poll_at, finance.retryAfter()) > now
                : row.state !== 'polling' ||
                  row.deadline_at <= now ||
                  row.auto_polls >= backgroundLimits.automatic))
          )
            return
          db.prepare(
            "UPDATE campaign_jobs SET lease_until = ?, status = 'pending', error = NULL WHERE id = ?",
          ).run(now + backgroundLimits.lease, id)
          db.prepare(
            "UPDATE background_generations SET fence = fence + 1, state = CASE WHEN state = 'staged' THEN state ELSE 'polling' END WHERE job_id = ?",
          ).run(id)
          return { id, fence: row.fence + 1 }
        })
        .immediate()
    },

    recoverable() {
      const now = clock()
      return db
        .prepare<[number, number, number], { job_id: string }>(
          `
        SELECT g.job_id FROM background_generations g JOIN campaign_jobs j ON j.id = g.job_id
        JOIN usage_records u ON u.campaign_id = g.campaign_id AND u.operation_id = g.operation_id
        WHERE COALESCE(j.lease_until, 0) <= ? AND j.status <> 'ready' AND j.attempt_no = u.attempt_no
          AND (g.state = 'staged' OR (g.state = 'polling' AND g.response_id IS NOT NULL
            AND g.deadline_at > ? AND g.recover_until > ? AND g.auto_polls < 50))
      `,
        )
        .all(now, now, now)
    },

    get(token: BackgroundOwner) {
      const row = owned(token)
      return {
        row,
        work: opening(row),
        brief: campaignBriefSchema.parse(JSON.parse(row.input_json)),
        candidate: row.candidate_json
          ? campaignDefinitionSchema.parse(JSON.parse(row.candidate_json))
          : undefined,
        checkpoint: row.checkpoint_json
          ? campaignDefinitionSchema.parse(JSON.parse(row.checkpoint_json))
          : undefined,
      }
    },

    renew(token: BackgroundOwner) {
      db.transaction(() =>
        jobs.renew(attempt(owned(token)), clock() + backgroundLimits.lease),
      ).immediate()
    },

    remember(token: BackgroundOwner, responseId: string, requestId?: string) {
      db.transaction(() => {
        const row = owned(token)
        if (row.state !== 'sending') throw new StorageError('conflict')
        db.prepare(
          `UPDATE background_generations SET state = 'polling', response_id = ?, request_id = ?
          WHERE job_id = ?`,
        ).run(responseId, requestId ?? null, token.id)
        db.prepare(
          `UPDATE usage_records SET provider_response_id = ?, provider_request_id = ?
          WHERE campaign_id = ? AND operation_id = ?`,
        ).run(responseId, requestId ?? null, row.campaign_id, row.operation_id)
        db.prepare(
          `INSERT INTO ai_finance_audit (campaign_id, operation_id, event, detail, created_at)
          VALUES (?, ?, 'background_accepted', ?, ?)`,
        ).run(
          row.campaign_id,
          row.operation_id,
          JSON.stringify({ responseId, requestId }),
          clock(),
        )
      }).immediate()
    },

    needsExpiry() {
      const now = clock()
      return db
        .prepare(
          `
        SELECT 1 FROM background_generations g JOIN campaign_jobs j ON j.id = g.job_id
        JOIN usage_records u ON u.campaign_id = g.campaign_id AND u.operation_id = g.operation_id
        WHERE COALESCE(j.lease_until, 0) <= ? AND u.billing_state = 'dispatching'
          AND (g.state = 'sending' OR (g.state IN ('polling', 'paused') AND g.recover_until <= ?))
        LIMIT 1
      `,
        )
        .get(now, now)
    },

    observe(token: BackgroundOwner, status: 'queued' | 'in_progress') {
      db.transaction(() => {
        owned(token)
        db.prepare(
          'UPDATE background_generations SET remote_status = ? WHERE job_id = ?',
        ).run(status, token.id)
      }).immediate()
    },

    reserveGet(token: BackgroundOwner, manual: boolean) {
      return db
        .transaction(() => {
          const row = owned(token)
          const cutoff = manual ? row.recover_until : row.deadline_at
          const now = clock()
          const used = manual ? row.manual_polls : row.auto_polls
          if (
            row.state !== 'polling' ||
            !row.response_id ||
            cutoff <= now ||
            Math.max(row.next_poll_at, finance.retryAfter()) > now ||
            used >=
              (manual ? backgroundLimits.manual : backgroundLimits.automatic)
          )
            return
          const interval = Math.min(15_000, 2000 * 2 ** (used + 1))
          db.prepare(
            `UPDATE background_generations SET auto_polls = auto_polls + ?,
          manual_polls = manual_polls + ?, next_poll_at = ? WHERE job_id = ?`,
          ).run(manual ? 0 : 1, manual ? 1 : 0, now + interval, token.id)
          return {
            id: row.response_id,
            timeout: Math.min(backgroundLimits.request, cutoff - now),
          }
        })
        .immediate()
    },

    terminal(
      token: BackgroundOwner,
      report: ProviderReport,
      diagnostic?: CreationDiagnostic,
      candidate?: CampaignDefinition,
      conflict = false,
    ) {
      db.transaction(() => {
        const row = owned(token)
        if (!['sending', 'polling'].includes(row.state))
          throw new StorageError('conflict')
        if (conflict)
          finance.blockDispatch(
            row.campaign_id,
            row.operation_id,
            'reconciliation',
            'background response identity',
          )
        finance.report(row.campaign_id, row.operation_id, row.owner, report)
        db.prepare(
          'UPDATE background_generations SET state = ?, candidate_json = ?, remote_status = ? WHERE job_id = ?',
        ).run(
          candidate ? 'staged' : 'failed',
          candidate ? JSON.stringify(candidate) : null,
          report.outcome,
          token.id,
        )
        if (!candidate) {
          const code =
            report.outcome === 'provider_busy'
              ? 'provider_busy'
              : report.block === 'provider_auth'
                ? 'provider_auth'
                : 'temporary'
          jobs.fail(attempt(row), code, diagnostic)
          finance.releaseUnused(opening(row))
        }
      }).immediate()
    },

    park(
      token: BackgroundOwner,
      paused: boolean,
      diagnostic?: CreationDiagnostic,
      restriction?: ProviderRestriction,
    ) {
      db.transaction(() => {
        const row = owned(token)
        if (paused) {
          if (restriction?.retryAfter !== undefined)
            finance.setCooldown(restriction.retryAfter)
          if (restriction?.block)
            finance.blockDispatch(
              row.campaign_id,
              row.operation_id,
              restriction.block,
              'background retrieve authorization or quota',
            )
          db.prepare(
            "UPDATE background_generations SET state = 'paused' WHERE job_id = ? AND state = 'polling'",
          ).run(token.id)
          jobs.fail(
            attempt(row),
            restriction?.code ?? 'interrupted',
            diagnostic,
          )
          if (row.state !== 'staged') finance.releaseUnused(opening(row))
        } else {
          db.prepare(
            'UPDATE campaign_jobs SET lease_until = ? WHERE id = ?',
          ).run(clock(), token.id)
        }
      }).immediate()
    },

    checkpoint(token: BackgroundOwner, definition: CampaignDefinition) {
      db.transaction(() => {
        const row = owned(token)
        if (!row.checkpoint_json) jobs.saveDefinition(attempt(row), definition)
        db.prepare(
          'UPDATE background_generations SET candidate_json = NULL WHERE job_id = ?',
        ).run(token.id)
      }).immediate()
    },

    close(
      token: BackgroundOwner,
      error?: TurnFailureCode,
      diagnostic?: CreationDiagnostic,
    ) {
      db.transaction(() => {
        const row = owned(token)
        db.prepare(
          "UPDATE background_generations SET state = 'done', candidate_json = NULL WHERE job_id = ?",
        ).run(token.id)
        if (error) {
          jobs.fail(attempt(row), error, diagnostic)
          finance.releaseUnused(opening(row))
        } else jobs.completeCreation(attempt(row))
      }).immediate()
    },
  }
}
