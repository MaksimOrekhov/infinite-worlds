import { createHash, randomUUID } from 'node:crypto'
import { type Database } from 'better-sqlite3'
import { type NarrativeUsage } from '@infinite-worlds/contracts'
import {
  type OperationPhase,
  type BudgetPolicy,
  type ModelProfile,
} from '../ai/config.ts'
import {
  isModel,
  maximumCost,
  priceUsage,
  tariffVersion,
  usageSchema,
  type TokenUsage,
} from '../ai/pricing.ts'
import { type ResponseProblem } from '../ai/creation-diagnostics.ts'
import { GameError } from '../game/game-error.ts'
import { type TurnAttempt } from './contracts.ts'
import { StorageError } from './errors.ts'

type Reservation = {
  phase: OperationPhase
  profile: ModelProfile
  operationId: string
}
export type JobAttempt = {
  campaignId: string
  jobId: string
  kind: 'creation' | 'director'
  attemptNo: number
}
type WorkAttempt = TurnAttempt | JobAttempt

function isJob(attempt: WorkAttempt): attempt is JobAttempt {
  return 'jobId' in attempt
}

export type FundedWork<T extends WorkAttempt = WorkAttempt> = {
  attempt: T
  owner: string
  reservations: Reservation[]
}
export type FundedTurn = FundedWork<TurnAttempt>
export type ProviderReport = {
  outcome: string
  terminal: boolean
  model?: string | null
  tier?: string | null
  usage?: TokenUsage
  requestId?: string
  responseId?: string
  firstOutputMs?: number
  firstTextMs?: number
  latencyMs: number
  retryAfter?: number
  block?: 'provider_auth' | 'reconciliation'
  diagnostic?: ResponseProblem
}
type Operation = {
  campaign_id: string
  operation_id: string
  owner: string
  billing_state: string
  model: string
  tariff_version: string
  input_upper: bigint
  output_limit: bigint
  reserved_nano: bigint
  request_digest: string | null
  report_digest: string | null
  actual_nano: bigint | null
  actual_model: string | null
  service_tier: string | null
  provider_request_id: string | null
  provider_response_id: string | null
  input_tokens: bigint | null
  cached_input_tokens: bigint | null
  output_tokens: bigint | null
  reasoning_tokens: bigint | null
  cache_write_30m: bigint | null
  cache_write_12h: bigint | null
  first_output_ms: bigint | null
  first_text_ms: bigint | null
  latency_ms: bigint | null
  result: string | null
  slot_held: bigint
}
type Totals = {
  confirmed: bigint
  reserved: bigint
  uncertain: bigint
  unknown_count: bigint
  slots: bigint
}

function addEvidence<T extends string | bigint>(
  known: T | null,
  observed?: T | null,
) {
  if (known !== null && observed != null && known !== observed)
    throw new StorageError('conflict')
  return known ?? observed ?? null
}

function usageEvidence(row: Operation, usage: TokenUsage | undefined) {
  function count(known: bigint | null, incoming?: number) {
    return addEvidence(
      known,
      incoming === undefined ? undefined : BigInt(incoming),
    )
  }
  const writes = usage?.input_tokens_details.cache_write_tokens_details
  const input = count(row.input_tokens, usage?.input_tokens)
  const cached = count(
    row.cached_input_tokens,
    usage?.input_tokens_details.cached_tokens,
  )
  const output = count(row.output_tokens, usage?.output_tokens)
  const reasoning = count(
    row.reasoning_tokens,
    usage?.output_tokens_details.reasoning_tokens,
  )
  // The original journal omitted the breakdown only for zero cache writes.
  const recordedZero = row.input_tokens === null ? null : 0n
  const write30m = count(
    row.cache_write_30m ?? recordedZero,
    usage && (writes?.ttl_30m_tokens ?? 0),
  )
  const write12h = count(
    row.cache_write_12h ?? recordedZero,
    usage && (writes?.ttl_12h_tokens ?? 0),
  )
  if (
    input === null ||
    cached === null ||
    output === null ||
    reasoning === null
  )
    return undefined
  return usageSchema.parse({
    input_tokens: Number(input),
    total_tokens: Number(input + output),
    input_tokens_details: {
      cached_tokens: Number(cached),
      cache_write_tokens: Number((write30m ?? 0n) + (write12h ?? 0n)),
      cache_write_tokens_details: {
        ttl_30m_tokens: Number(write30m ?? 0n),
        ttl_12h_tokens: Number(write12h ?? 0n),
      },
    },
    output_tokens: Number(output),
    output_tokens_details: { reasoning_tokens: Number(reasoning) },
  })
}

function reportFingerprint(report: ProviderReport) {
  const {
    outcome,
    terminal,
    model,
    tier,
    usage,
    requestId,
    responseId,
    firstOutputMs,
    firstTextMs,
    latencyMs,
    retryAfter,
    block,
    diagnostic,
  } = report
  return createHash('sha256')
    .update(
      JSON.stringify({
        outcome,
        terminal,
        model: model ?? undefined,
        tier: tier ?? undefined,
        usage,
        requestId,
        responseId,
        firstOutputMs,
        firstTextMs,
        latencyMs,
        retryAfter,
        block,
        diagnostic,
      }),
    )
    .digest('hex')
}

function policyJson(policy: BudgetPolicy) {
  return JSON.stringify(policy, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  )
}

export function createFinance(
  db: Database,
  clock: () => number,
  gameLedger = false,
) {
  const operation = db
    .prepare<[string, string], Operation>(
      'SELECT * FROM usage_records WHERE campaign_id = ? AND operation_id = ?',
    )
    .safeIntegers()
  const recordPolicy = db.prepare<
    [],
    { policy: string; blocked: string | null; retry_after: number }
  >('SELECT policy, blocked, retry_after FROM ai_budget WHERE id = 1')
  const audit = db.prepare(
    'INSERT INTO ai_finance_audit (campaign_id, operation_id, event, detail, created_at) VALUES (?, ?, ?, ?, ?)',
  )
  const liveDirectorSlots = db
    .prepare<[], { slots: bigint }>(
      "SELECT COALESCE(SUM(slot_held), 0) AS slots FROM usage_records WHERE operation = 'direct' AND billing_state = 'dispatching'",
    )
    .safeIntegers()
  const liveForeground = db.prepare<[number]>(
    "SELECT 1 FROM turns WHERE status = 'pending' AND lease_until > ? LIMIT 1",
  )

  const activeException = db
    .prepare<
      [],
      {
        campaign_id: string
        operation_id: string
        reserved_nano: bigint
        slot_held: bigint
      }
    >(
      `
    SELECT e.campaign_id, e.operation_id, e.reserved_nano, u.slot_held
    FROM billing_exceptions e JOIN usage_records u USING (campaign_id, operation_id)
    WHERE e.resolved_at IS NULL AND u.billing_state = 'unknown'
      AND u.actual_nano IS NULL AND u.reserved_nano = e.reserved_nano
  `,
    )
    .safeIntegers()

  function applicableException() {
    return gameLedger ? activeException.get() : undefined
  }

  function admission(exposure = totals(), exception = applicableException()) {
    return exception
      ? {
          ...exposure,
          unknown_count: exposure.unknown_count - 1n,
          uncertain: exposure.uncertain - exception.reserved_nano,
          slots: exposure.slots - exception.slot_held,
        }
      : exposure
  }

  const creationBilling = db.prepare<
    [string | null, string | null, string],
    { accepted: number; blocking: number }
  >(`
    SELECT
      COALESCE(MAX(k.exempt), 0) AS accepted,
      COALESCE(MAX(NOT k.exempt), 0) AS blocking
    FROM (
      SELECT CASE WHEN campaign_id = ? AND operation_id = ? THEN 1 ELSE 0 END AS exempt
      FROM usage_records
      WHERE job_id = ? AND billing_state IN ('unknown', 'unpriced', 'dispatching')
    ) k
  `)

  function setCooldown(retryAfter: number) {
    db.prepare(
      'UPDATE ai_budget SET retry_after = MAX(retry_after, ?) WHERE id = 1',
    ).run(retryAfter)
  }

  function closeException(
    campaignId: string,
    operationId: string,
    now: number,
  ) {
    const changed = db
      .prepare(
        `
      UPDATE billing_exceptions SET resolved_at = ?
      WHERE campaign_id = ? AND operation_id = ? AND resolved_at IS NULL
    `,
      )
      .run(now, campaignId, operationId)
    if (changed.changes)
      audit.run(campaignId, operationId, 'manual_billing_resolved', null, now)
  }

  function flagManualConflict(
    campaignId: string,
    operationId: string,
    owner?: string,
  ) {
    if (!gameLedger) return
    db.transaction(() => {
      const row = operation.get(campaignId, operationId)
      if (!row || (owner !== undefined && owner !== row.owner)) return
      if (
        !db
          .prepare(
            'SELECT 1 FROM billing_exceptions WHERE campaign_id = ? AND operation_id = ?',
          )
          .get(campaignId, operationId)
      )
        return
      db.prepare(
        "UPDATE ai_budget SET blocked = 'reconciliation' WHERE id = 1",
      ).run()
      audit.run(
        campaignId,
        operationId,
        'blocked',
        'conflicting manual billing evidence',
        clock(),
      )
    }).immediate()
  }

  function waitingForDirector(policy: BudgetPolicy, exposure = admission()) {
    const limit = BigInt(policy.concurrency)
    return (
      exposure.slots >= limit &&
      exposure.slots - liveDirectorSlots.get()!.slots < limit
    )
  }
  function totals(campaign?: string, turn?: string): Totals {
    const where = turn ? ' AND turn_id = ?' : ''
    return db
      .prepare<(string | null)[], Totals>(
        `
      SELECT
        COALESCE(SUM(actual_nano), 0) AS confirmed,
        COALESCE(SUM(CASE WHEN billing_state IN ('reserved', 'dispatching') THEN reserved_nano END), 0) AS reserved,
        COALESCE(SUM(CASE WHEN billing_state IN ('unknown', 'unpriced') THEN reserved_nano END), 0) AS uncertain,
        COALESCE(SUM(billing_state IN ('unknown', 'unpriced')), 0) AS unknown_count,
        COALESCE(SUM(slot_held), 0) AS slots
      FROM usage_records WHERE billing_state IS NOT NULL AND (? IS NULL OR campaign_id = ?)${where}
    `,
      )
      .safeIntegers()
      .get(
        ...(turn
          ? [campaign ?? null, campaign ?? null, turn]
          : [campaign ?? null, campaign ?? null]),
      )!
  }

  function requireLive(attempt: WorkAttempt, now: number) {
    if ('jobId' in attempt) {
      const live = db
        .prepare(
          `
        SELECT 1 FROM campaign_jobs j
        WHERE j.campaign_id = ? AND j.id = ? AND j.attempt_no = ?
          AND j.kind = ? AND j.status = 'pending' AND j.lease_until > ?
          AND (j.kind = 'creation' OR EXISTS (
            SELECT 1 FROM campaigns c JOIN campaign_definitions d ON d.campaign_id = c.id
            JOIN world_events e ON e.campaign_id = c.id AND e.seq = j.trigger_seq
            WHERE c.id = j.campaign_id AND c.world_version = j.world_version
              AND json_extract(d.narrative_json, '$.ending') IS NULL
              AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.campaign_id = c.id AND t.status = 'pending')
          ))
      `,
        )
        .get(
          attempt.campaignId,
          attempt.jobId,
          attempt.attemptNo,
          attempt.kind,
          now,
        )
      if (!live) throw new StorageError('attempt_inactive')
      return
    }
    const live = db
      .prepare(
        `
      SELECT 1 FROM turns t JOIN campaigns c ON c.id = t.campaign_id
      WHERE t.campaign_id = ? AND t.id = ? AND t.attempt_no = ?
        AND t.status = 'pending' AND t.expected_version = ? AND c.world_version = ?
        AND t.lease_until > ?
    `,
      )
      .get(
        attempt.campaignId,
        attempt.turnId,
        attempt.attemptNo,
        attempt.expectedVersion,
        attempt.expectedVersion,
        now,
      )
    if (!live) throw new StorageError('attempt_inactive')
  }

  function reap() {
    const now = clock()
    const rows = db
      .prepare<
        [number, number, number, number],
        { campaign_id: string; operation_id: string; billing_state: string }
      >(
        `
      SELECT u.campaign_id, u.operation_id, u.billing_state FROM usage_records u
      LEFT JOIN turns t ON t.campaign_id = u.campaign_id AND t.id = u.turn_id
      LEFT JOIN campaign_jobs j ON j.campaign_id = u.campaign_id AND j.id = u.job_id
      WHERE u.billing_state IN ('reserved', 'dispatching')
        AND ((u.turn_id IS NOT NULL AND (t.status <> 'pending' OR t.attempt_no <> u.attempt_no OR t.lease_until <= ?))
          OR (u.job_id IS NOT NULL AND (j.status <> 'pending' OR j.attempt_no <> u.attempt_no OR j.lease_until <= ?)))
        AND NOT (u.billing_state = 'dispatching' AND EXISTS (
          SELECT 1 FROM background_generations g WHERE g.campaign_id = u.campaign_id
            AND g.operation_id = u.operation_id AND g.response_id IS NOT NULL
            AND g.state IN ('polling', 'paused') AND g.recover_until > ?
        ))
        AND NOT (u.operation = 'opening' AND u.billing_state = 'reserved' AND EXISTS (
          SELECT 1 FROM background_generations g WHERE g.job_id = u.job_id
            AND g.state IN ('polling', 'staged') AND j.attempt_no = u.attempt_no AND g.deadline_at > ?
        ))
    `,
      )
      .all(now, now, now, now)
    for (const row of rows) {
      const state = row.billing_state === 'reserved' ? 'not_charged' : 'unknown'
      db.prepare(
        'UPDATE usage_records SET billing_state = ?, result = ?, completed_at = ? WHERE campaign_id = ? AND operation_id = ?',
      ).run(state, 'interrupted', now, row.campaign_id, row.operation_id)
      audit.run(row.campaign_id, row.operation_id, state, 'expired turn', now)
    }
  }

  function policyMatches(policy: BudgetPolicy) {
    const current = recordPolicy.get()
    if (current?.policy !== policyJson(policy))
      throw new GameError('budget_exceeded')
    if (current.blocked)
      throw new GameError(
        current.blocked === 'provider_auth'
          ? 'provider_auth'
          : 'budget_exceeded',
      )
    if (current.retry_after > clock()) throw new GameError('provider_busy')
  }

  function budgetExposure(campaign?: string, turn?: string) {
    const value = totals(campaign, turn)
    return value.confirmed + value.reserved + value.uncertain
  }

  function verifyBudget(
    policy: BudgetPolicy,
    attempt: WorkAttempt,
    additional: bigint,
  ) {
    const [scopeExposure, scopeLimit] =
      'jobId' in attempt
        ? [
            db
              .prepare<[string, string, string], { spent: bigint }>(
                `
            SELECT COALESCE(SUM(COALESCE(actual_nano, 0) +
              CASE WHEN billing_state IN ('reserved','dispatching','unknown','unpriced') THEN reserved_nano ELSE 0 END), 0) AS spent
            FROM usage_records WHERE campaign_id = ? AND (job_id = ? OR (? = 'director' AND operation = 'direct'))
          `,
              )
              .safeIntegers()
              .get(attempt.campaignId, attempt.jobId, attempt.kind)!.spent,
            policy.work?.[attempt.kind] ?? 0n,
          ]
        : [budgetExposure(attempt.campaignId, attempt.turnId), policy.turn]
    if (
      budgetExposure() + additional > policy.application ||
      budgetExposure(attempt.campaignId) + additional > policy.campaign ||
      scopeExposure + additional > scopeLimit
    )
      throw new GameError('budget_exceeded')
  }

  function requestLimit(policy: BudgetPolicy, phase: OperationPhase) {
    return phase === 'interpret' || phase === 'narrate'
      ? policy.request
      : (policy.work?.[phase] ?? 0n)
  }

  return {
    hasBlockingUnknown() {
      const state = admission()
      return state.unknown_count > 0n || state.uncertain !== 0n
    },

    creationBillingStatus(jobId: string) {
      const exception = applicableException()
      const local = creationBilling.get(
        exception?.campaign_id ?? null,
        exception?.operation_id ?? null,
        jobId,
      )!
      const global = admission(totals(), exception)
      return {
        accepted: local.accepted === 1,
        blocking:
          local.blocking === 1 ||
          global.unknown_count > 0n ||
          global.uncertain !== 0n,
      }
    },

    retryAfter() {
      return recordPolicy.get()?.retry_after ?? 0
    },

    setCooldown,

    allowUnknown(
      operationId: string,
      expected: bigint,
      evidence: string,
      acceptRemoteRisk: boolean,
    ) {
      if (
        !gameLedger ||
        !acceptRemoteRisk ||
        evidence.trim().length < 8 ||
        evidence.length > 500
      )
        throw new StorageError('conflict')
      return db
        .transaction(() => {
          const now = clock()
          const rows = db
            .prepare<
              [number, number, string],
              Operation & { active: bigint; recoverable: bigint }
            >(
              `
          SELECT u.*, EXISTS (
            SELECT 1 FROM campaign_jobs j WHERE j.id = u.job_id AND j.status = 'pending' AND j.lease_until > ?
          ) AS active, EXISTS (
            SELECT 1 FROM background_generations g WHERE g.job_id = u.job_id AND g.state IN ('polling', 'paused')
            AND g.response_id IS NOT NULL AND g.recover_until > ?
          ) AS recoverable
          FROM usage_records u WHERE u.operation_id = ?
        `,
            )
            .safeIntegers()
            .all(now, now, operationId)
          const row = rows[0]
          const policy = recordPolicy.get()
          if (
            rows.length !== 1 ||
            !row ||
            row.active ||
            row.recoverable ||
            row.billing_state !== 'unknown' ||
            row.actual_nano !== null ||
            row.reserved_nano !== expected ||
            expected <= 0n ||
            row.slot_held !== 1n ||
            !policy ||
            policy.blocked ||
            policy.retry_after > now
          )
            throw new StorageError('conflict')
          const existing = activeException.get()
          if (
            existing?.campaign_id === row.campaign_id &&
            existing.operation_id === operationId
          )
            return false
          if (
            existing ||
            totals().unknown_count !== 1n ||
            !db
              .prepare(
                "SELECT 1 FROM usage_records WHERE campaign_id = ? AND operation_id = ? AND provider = 'openai' AND operation = 'generate' AND job_id IS NOT NULL AND sent_at IS NOT NULL",
              )
              .get(row.campaign_id, operationId)
          )
            throw new StorageError('conflict')
          db.prepare(
            `
          INSERT INTO billing_exceptions (campaign_id, operation_id, reserved_nano, accepted_at)
          VALUES (?, ?, ?, ?)
        `,
          ).run(row.campaign_id, operationId, expected, now)
          audit.run(
            row.campaign_id,
            operationId,
            'manual_billing_allowed',
            JSON.stringify({
              reservedNano: expected.toString(),
              acceptsRemoteInflightRisk: true,
              evidence,
            }),
            now,
          )
          return true
        })
        .immediate()
    },

    recover() {
      db.transaction(reap).immediate()
    },
    configure(policy: BudgetPolicy, evidence?: string) {
      db.transaction(() => {
        const previous = recordPolicy.get()
        const serialized = policyJson(policy)
        if (previous?.policy === serialized) return
        if (previous && !evidence) throw new GameError('budget_exceeded')
        db.prepare(
          `
          INSERT INTO ai_budget (id, policy) VALUES (1, ?)
          ON CONFLICT(id) DO UPDATE SET policy = excluded.policy
        `,
        ).run(serialized)
        audit.run(
          null,
          null,
          'budget_policy',
          JSON.stringify({
            before: previous?.policy,
            after: serialized,
            evidence,
          }),
          clock(),
        )
      }).immediate()
    },

    reserve<T extends WorkAttempt>(
      attempt: T,
      profiles: Partial<Record<OperationPhase, ModelProfile>>,
      phases: readonly OperationPhase[],
      policy: BudgetPolicy,
    ): FundedWork<T> {
      // Called in the same immediate transaction as the work reservation.
      const now = clock()
      requireLive(attempt, now)
      reap()
      policyMatches(policy)
      const job = isJob(attempt) ? attempt : null
      if (!job && attempt.attemptNo > policy.maxAttempts)
        throw new GameError('attempt_limit')
      const exposure = admission()
      if (
        (gameLedger || job || policy.work) &&
        (exposure.unknown_count > 0n || exposure.uncertain !== 0n)
      )
        throw new GameError('budget_exceeded')
      if (
        exposure.slots >= BigInt(policy.concurrency) &&
        (job || !waitingForDirector(policy, exposure))
      )
        throw new GameError('provider_busy')
      const owner = randomUUID()
      const reservations = phases.map((phase) => {
        const profile = profiles[phase]
        if (
          !profile ||
          (job
            ? job.kind === 'director'
              ? phase !== 'direct'
              : !['generate', 'opening'].includes(phase)
            : !['interpret', 'narrate'].includes(phase))
        )
          throw new StorageError('conflict')
        if (
          job &&
          db
            .prepare(
              'SELECT 1 FROM usage_records WHERE job_id = ? AND operation = ? AND sent_at IS NOT NULL',
            )
            .get(job.jobId, phase)
        )
          throw new GameError('attempt_limit')
        const amount = maximumCost(profile.model, profile.input, profile.output)
        if (amount > requestLimit(policy, phase))
          throw new GameError('budget_exceeded')
        return { phase, profile, amount, operationId: randomUUID() }
      })
      verifyBudget(
        policy,
        attempt,
        reservations.reduce((sum, item) => sum + item.amount, 0n),
      )
      for (const { phase, profile, amount, operationId } of reservations) {
        db.prepare(
          `
          INSERT INTO usage_records (
            id, campaign_id, turn_id, job_id, attempt_no, operation_id, provider, model, status,
            created_at, operation, owner, billing_state, tariff_version, reserved_nano, input_upper, output_limit
          ) VALUES (?, ?, ?, ?, ?, ?, 'openai', ?, 'unknown', ?, ?, ?, 'reserved', ?, ?, ?, ?)
        `,
        ).run(
          randomUUID(),
          attempt.campaignId,
          'turnId' in attempt ? attempt.turnId : null,
          job?.jobId ?? null,
          attempt.attemptNo,
          operationId,
          profile.model,
          now,
          phase,
          owner,
          tariffVersion,
          amount,
          profile.input,
          profile.output,
        )
        audit.run(
          attempt.campaignId,
          operationId,
          'reserved',
          amount.toString(),
          now,
        )
      }
      return {
        attempt,
        owner,
        reservations: reservations.map(({ phase, profile, operationId }) => ({
          phase,
          profile,
          operationId,
        })),
      }
    },

    waitingForDirector,

    beginCount(
      turn: FundedWork,
      phase: OperationPhase,
      digest: string,
      policy: BudgetPolicy,
      terms: string,
    ) {
      return db
        .transaction(() => {
          const now = clock()
          requireLive(turn.attempt, now)
          policyMatches(policy)
          if (
            'jobId' in turn.attempt &&
            turn.attempt.kind === 'director' &&
            liveForeground.get(now)
          )
            throw new GameError('provider_busy')
          if ((gameLedger || policy.work) && admission().unknown_count > 0n)
            throw new GameError('budget_exceeded')
          const { campaignId } = turn.attempt
          const part = turn.reservations.find((item) => item.phase === phase)
          if (!part) throw new StorageError('conflict')
          const row = operation.get(campaignId, part.operationId)
          if (
            !row ||
            row.owner !== turn.owner ||
            row.billing_state !== 'reserved' ||
            row.tariff_version !== tariffVersion
          )
            throw new StorageError('conflict')
          if (
            db
              .prepare(
                "SELECT 1 FROM ai_finance_audit WHERE campaign_id = ? AND operation_id = ? AND event = 'count_requested'",
              )
              .get(campaignId, part.operationId)
          )
            throw new StorageError('conflict')
          audit.run(
            campaignId,
            part.operationId,
            'count_requested',
            JSON.stringify({ digest, terms }),
            now,
          )
          return part.operationId
        })
        .immediate()
    },

    endCount(
      campaignId: string,
      operationId: string,
      tokens: number | undefined,
      latencyMs: number,
    ) {
      audit.run(
        campaignId,
        operationId,
        'count_finished',
        JSON.stringify({ tokens, latencyMs }),
        clock(),
      )
    },

    dispatch(
      turn: FundedWork,
      phase: OperationPhase,
      digest: string,
      verifiedInputCount: number,
      policy: BudgetPolicy,
      requireKnownCharges = false,
    ) {
      return db
        .transaction(() => {
          const now = clock()
          requireLive(turn.attempt, now)
          reap()
          policyMatches(policy)
          if (
            'jobId' in turn.attempt &&
            turn.attempt.kind === 'director' &&
            liveForeground.get(now)
          )
            throw new GameError('provider_busy')
          const { campaignId } = turn.attempt
          const part = turn.reservations.find((item) => item.phase === phase)
          if (!part) throw new StorageError('conflict')
          const row = operation.get(campaignId, part.operationId)
          if (
            !row ||
            row.owner !== turn.owner ||
            row.billing_state !== 'reserved' ||
            row.tariff_version !== tariffVersion ||
            row.model !== part.profile.model ||
            Number(row.output_limit) !== part.profile.output
          )
            throw new StorageError('conflict')
          if (
            !Number.isSafeInteger(verifiedInputCount) ||
            verifiedInputCount < 1
          )
            throw new GameError('input_unverified')
          if (BigInt(verifiedInputCount) > row.input_upper)
            throw new GameError('input_limit')
          // The benchmark intentionally funds the attested input as its exact ceiling.
          const inputCeiling = gameLedger
            ? Number(row.input_upper)
            : verifiedInputCount
          const amount = gameLedger
            ? row.reserved_nano
            : maximumCost(part.profile.model, inputCeiling, part.profile.output)
          if (
            amount > row.reserved_nano ||
            amount > requestLimit(policy, phase)
          )
            throw new GameError('budget_exceeded')
          verifyBudget(policy, turn.attempt, amount - row.reserved_nano)
          const exposure = admission()
          if (
            (gameLedger || requireKnownCharges || 'jobId' in turn.attempt) &&
            (exposure.unknown_count > 0n || exposure.uncertain !== 0n)
          )
            throw new GameError('budget_exceeded')
          if (exposure.slots >= BigInt(policy.concurrency))
            throw new GameError('provider_busy')
          db.prepare(
            `
          UPDATE usage_records SET billing_state = 'dispatching', request_digest = ?,
            sent_at = ?, slot_held = 1, input_upper = ?, reserved_nano = ?
          WHERE campaign_id = ? AND operation_id = ?
        `,
          ).run(digest, now, inputCeiling, amount, campaignId, row.operation_id)
          audit.run(
            campaignId,
            row.operation_id,
            'dispatching',
            gameLedger
              ? JSON.stringify({
                  digest,
                  verifiedInputCount,
                  fundedInputCeiling: inputCeiling,
                  reservedNano: amount.toString(),
                })
              : amount.toString(),
            now,
          )
          return {
            operationId: row.operation_id,
            inputCeiling,
            outputCeiling: Number(row.output_limit),
            reservedNano: amount,
          }
        })
        .immediate()
    },

    report(
      campaignId: string,
      operationId: string,
      owner: string,
      observation: ProviderReport,
    ) {
      const finalize = db.transaction(() => {
        const row = operation.get(campaignId, operationId)
        if (!row || row.owner !== owner || row.tariff_version !== tariffVersion)
          throw new StorageError('conflict')
        const report = {
          ...observation,
          usage: observation.usage && usageSchema.parse(observation.usage),
        }
        const reportDigest = reportFingerprint(report)
        if (
          row.report_digest === reportDigest ||
          (row.report_digest &&
            db
              .prepare(
                `
            SELECT 1 FROM ai_finance_audit
            WHERE campaign_id = ? AND operation_id = ?
              AND CASE WHEN json_valid(detail) THEN json_extract(detail, '$.reportDigest') END = ?
          `,
              )
              .get(campaignId, operationId, reportDigest))
        )
          return false
        if (
          !['dispatching', 'unknown', 'unpriced', 'settled'].includes(
            row.billing_state,
          )
        )
          throw new StorageError('conflict')

        const requestId = addEvidence(row.provider_request_id, report.requestId)
        const responseId = addEvidence(
          row.provider_response_id,
          report.responseId,
        )
        const model = addEvidence(row.actual_model, report.model)
        const tier = addEvidence(row.service_tier, report.tier)
        const settled = row.billing_state === 'settled'
        const terminal = row.slot_held === 0n || report.terminal
        if (report.usage && !terminal) throw new StorageError('conflict')
        const usage = usageEvidence(row, report.usage)
        const firstOutputMs =
          row.first_output_ms ?? report.firstOutputMs ?? null
        const firstTextMs = row.first_text_ms ?? report.firstTextMs ?? null
        if (
          settled &&
          (row.result !== report.outcome ||
            (row.latency_ms !== null &&
              row.latency_ms !== BigInt(report.latencyMs)) ||
            (row.first_output_ms !== null &&
              report.firstOutputMs !== undefined &&
              row.first_output_ms !== BigInt(report.firstOutputMs)) ||
            (row.first_text_ms !== null &&
              report.firstTextMs !== undefined &&
              row.first_text_ms !== BigInt(report.firstTextMs)))
        )
          throw new StorageError('conflict')
        const latencyMs =
          row.slot_held === 0n && row.latency_ms !== null
            ? row.latency_ms
            : report.latencyMs
        const actual = settled
          ? row.actual_nano
          : model && isModel(model) && tier === 'default' && usage
            ? priceUsage(model, usage)
            : null
        const state =
          actual !== null ? 'settled' : usage ? 'unpriced' : 'unknown'
        const outcome =
          row.slot_held === 0n && row.result !== null
            ? row.result
            : report.outcome
        const evidenceAdded =
          requestId !== row.provider_request_id ||
          responseId !== row.provider_response_id ||
          model !== row.actual_model ||
          tier !== row.service_tier ||
          (row.input_tokens === null && usage !== undefined) ||
          firstOutputMs !== row.first_output_ms ||
          firstTextMs !== row.first_text_ms
        if (
          row.report_digest &&
          state === row.billing_state &&
          terminal === (row.slot_held === 0n) &&
          !evidenceAdded
        )
          return false
        const now = clock()
        const tokenDetail = usage?.input_tokens_details
        db.prepare(
          `
        UPDATE usage_records SET billing_state = ?, status = ?, result = ?, completed_at = ?,
          slot_held = ?, actual_model = ?, service_tier = ?, actual_nano = ?, report_digest = ?,
          input_tokens = ?, cached_input_tokens = ?, output_tokens = ?, reasoning_tokens = ?,
          cache_write_30m = ?, cache_write_12h = ?, provider_request_id = ?, provider_response_id = ?,
          first_output_ms = ?, first_text_ms = ?, latency_ms = ?
        WHERE campaign_id = ? AND operation_id = ?
      `,
        ).run(
          state,
          usage ? 'recorded' : 'unknown',
          outcome,
          now,
          terminal ? 0 : 1,
          model ?? null,
          tier ?? null,
          actual,
          reportDigest,
          usage?.input_tokens ?? null,
          tokenDetail?.cached_tokens ?? null,
          usage?.output_tokens ?? null,
          usage?.output_tokens_details.reasoning_tokens ?? null,
          tokenDetail?.cache_write_tokens_details?.ttl_30m_tokens ?? null,
          tokenDetail?.cache_write_tokens_details?.ttl_12h_tokens ?? null,
          requestId,
          responseId,
          firstOutputMs,
          firstTextMs,
          latencyMs,
          campaignId,
          operationId,
        )
        audit.run(
          campaignId,
          operationId,
          state,
          JSON.stringify({
            reportDigest,
            actual: actual?.toString(),
            before: row.billing_state,
            outcome,
            requestId,
            responseId,
            model,
            tier,
            usage,
            tariff: row.tariff_version,
          }),
          now,
        )
        if (report.diagnostic)
          audit.run(
            campaignId,
            operationId,
            'response_rejected',
            JSON.stringify(report.diagnostic),
            now,
          )
        if (gameLedger && usage && row.input_tokens === null) {
          const attested = db
            .prepare<[string, string, string | null], { count: number }>(
              `
            SELECT json_extract(detail, '$.verifiedInputCount') AS count
            FROM ai_finance_audit
            WHERE campaign_id = ? AND operation_id = ? AND event = 'dispatching'
              AND CASE WHEN json_valid(detail) THEN json_extract(detail, '$.digest') END = ?
          `,
            )
            .get(campaignId, operationId, row.request_digest)
          if (
            attested &&
            Number.isSafeInteger(attested.count) &&
            usage.input_tokens !== attested.count
          ) {
            audit.run(
              campaignId,
              operationId,
              'input_count_delta',
              JSON.stringify({
                verifiedInputCount: attested.count,
                fundedInputCeiling: Number(row.input_upper),
                actualInputTokens: usage.input_tokens,
                delta: usage.input_tokens - attested.count,
              }),
              now,
            )
          }
        }
        if (state === 'settled') closeException(campaignId, operationId, now)
        const unexpected =
          (terminal && usage && (model !== row.model || tier !== 'default')) ||
          (model && model !== row.model) ||
          (tier && tier !== 'default') ||
          (actual !== null && actual > row.reserved_nano) ||
          (usage &&
            (BigInt(usage.input_tokens) > row.input_upper ||
              BigInt(usage.output_tokens) > row.output_limit))
        if (unexpected || report.block) {
          const reason = unexpected ? 'reconciliation' : report.block
          db.prepare(
            "UPDATE ai_budget SET blocked = ? WHERE id = 1 AND (blocked IS NOT 'reconciliation' OR ? = 'reconciliation')",
          ).run(reason, reason)
          audit.run(campaignId, operationId, 'blocked', reason, now)
        }
        if (report.retryAfter !== undefined) setCooldown(report.retryAfter)
        return true
      }).immediate
      try {
        return finalize()
      } catch (error) {
        if (error instanceof StorageError && error.code === 'conflict')
          flagManualConflict(campaignId, operationId, owner)
        throw error
      }
    },

    blockDispatch(
      campaignId: string,
      operationId: string,
      block: 'reconciliation' | 'provider_auth',
      reason: string,
    ) {
      db.transaction(() => {
        db.prepare(
          "UPDATE ai_budget SET blocked = ? WHERE id = 1 AND (blocked IS NOT 'reconciliation' OR ? = 'reconciliation')",
        ).run(block, block)
        audit.run(campaignId, operationId, 'blocked', reason, clock())
      }).immediate()
    },

    releaseUnused(turn: FundedWork) {
      db.transaction(() => {
        const now = clock()
        for (const { operationId } of turn.reservations) {
          const changed = db
            .prepare(
              `
            UPDATE usage_records SET billing_state = 'not_charged', result = 'not_sent', completed_at = ?
            WHERE campaign_id = ? AND operation_id = ? AND owner = ? AND billing_state = 'reserved'
          `,
            )
            .run(now, turn.attempt.campaignId, operationId, turn.owner)
          if (changed.changes)
            audit.run(
              turn.attempt.campaignId,
              operationId,
              'not_charged',
              'not sent',
              now,
            )
        }
      }).immediate()
    },

    reconcile(
      campaignId: string,
      operationId: string,
      actual: bigint,
      evidence: string,
    ) {
      try {
        db.transaction(() => {
          const now = clock()
          reap()
          const row = operation.get(campaignId, operationId)
          if (
            !row ||
            !['unknown', 'unpriced'].includes(row.billing_state) ||
            actual < 0n
          )
            throw new StorageError('conflict')
          const state = actual === 0n ? 'not_charged' : 'settled'
          db.prepare(
            `
          UPDATE usage_records SET actual_nano = ?, billing_state = ?, slot_held = 0, completed_at = ?
          WHERE campaign_id = ? AND operation_id = ?
        `,
          ).run(actual, state, now, campaignId, operationId)
          audit.run(
            campaignId,
            operationId,
            'reconciled',
            JSON.stringify({
              before: row.billing_state,
              amount: actual.toString(),
              evidence,
            }),
            now,
          )
          closeException(campaignId, operationId, now)
          if (actual > row.reserved_nano)
            db.prepare(
              "UPDATE ai_budget SET blocked = 'reconciliation' WHERE id = 1",
            ).run()
        }).immediate()
      } catch (error) {
        if (error instanceof StorageError && error.code === 'conflict')
          flagManualConflict(campaignId, operationId)
        throw error
      }
    },

    unblock(evidence: string) {
      db.transaction(() => {
        db.prepare('UPDATE ai_budget SET blocked = NULL WHERE id = 1').run()
        audit.run(null, null, 'unblocked', evidence, clock())
      }).immediate()
    },

    usage(campaign?: string, policy?: BudgetPolicy): NarrativeUsage {
      return db.transaction(() => {
        const sum = totals(campaign)
        const global = campaign ? totals() : sum
        const gate = admission(global)
        const exception = gameLedger ? activeException.get() : undefined
        const limit = campaign ? policy?.campaign : policy?.application
        const current = recordPolicy.get()
        let blocked: NarrativeUsage['blocked'] = null
        if (policy) {
          if (current && current.policy !== policyJson(policy))
            blocked = 'policy'
          else if (current?.blocked) blocked = 'reconciliation'
          else if (current && current.retry_after > clock())
            blocked = 'cooldown'
          else if (gate.slots >= BigInt(policy.concurrency))
            blocked = 'concurrency'
          else if (gameLedger && gate.unknown_count > 0n)
            blocked = 'reconciliation'
          else if (
            (limit !== undefined &&
              sum.confirmed + sum.reserved + sum.uncertain >= limit) ||
            global.confirmed + global.reserved + global.uncertain >=
              policy.application
          )
            blocked = 'budget'
        }
        return {
          confirmedNano: sum.confirmed.toString(),
          reservedNano: sum.reserved.toString(),
          unknownNano: sum.uncertain.toString(),
          unknownCount: Number(sum.unknown_count),
          ...(exception &&
            (!campaign || campaign === exception.campaign_id) && {
              acceptedUnknownCount: 1,
            }),
          limitNano: limit?.toString() ?? null,
          blocked,
        }
      })()
    },
  }
}
