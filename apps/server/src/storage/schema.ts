import { sql } from 'drizzle-orm'
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

const entityId = () => text('id').notNull()
const campaignId = () =>
  text('campaign_id')
    .notNull()
    .references((): AnySQLiteColumn => campaigns.id)
const json = (name: string) => text(name, { mode: 'json' }).notNull()
const knownToPlayer = () =>
  integer('known_to_player', { mode: 'boolean' }).notNull().default(false)

export const campaigns = sqliteTable(
  'campaigns',
  {
    id: entityId().primaryKey(),
    settings: json('settings_json'),
    visualPassport: json('visual_passport_json'),
    worldVersion: integer('world_version').notNull().default(0),
    gameTick: integer('game_tick').notNull().default(0),
    playerLocationId: text('player_location_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.id, t.playerLocationId],
      foreignColumns: [locations.campaignId, locations.id],
    }),
    check(
      'campaign_nonnegative',
      sql`${t.worldVersion} >= 0 AND ${t.gameTick} >= 0`,
    ),
  ],
)

export const locations = sqliteTable(
  'locations',
  {
    campaignId: campaignId(),
    id: entityId(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    knownToPlayer: knownToPlayer(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    check('location_visibility', sql`${t.knownToPlayer} IN (0, 1)`),
  ],
)

export const campaignDefinitions = sqliteTable('campaign_definitions', {
  campaignId: campaignId().primaryKey(),
  definition: json('definition_json'),
  narrative: json('narrative_json'),
})

export const npcs = sqliteTable(
  'npcs',
  {
    campaignId: campaignId(),
    id: entityId(),
    name: text('name').notNull(),
    locationId: text('location_id').notNull(),
    status: text('status', { enum: ['active', 'dead'] }).notNull(),
    profile: json('profile_json'),
    knownToPlayer: knownToPlayer(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    foreignKey({
      columns: [t.campaignId, t.locationId],
      foreignColumns: [locations.campaignId, locations.id],
    }),
    check('npc_status', sql`${t.status} IN ('active', 'dead')`),
    check('npc_visibility', sql`${t.knownToPlayer} IN (0, 1)`),
  ],
)

export const turns = sqliteTable(
  'turns',
  {
    campaignId: campaignId(),
    id: entityId(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    request: text('request_json'),
    expectedVersion: integer('expected_version').notNull(),
    resultVersion: integer('result_version'),
    status: text('status', {
      enum: ['pending', 'committed', 'failed'],
    }).notNull(),
    attemptNo: integer('attempt_no').notNull(),
    leaseUntil: integer('lease_until'),
    failureCode: text('failure_code', {
      enum: ['interrupted', 'temporary', 'rejected'],
    }),
    failureDetail: text('failure_detail'),
    aiFailureDetail: text('ai_failure_detail'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    unique().on(t.campaignId, t.idempotencyKey),
    unique().on(t.campaignId, t.resultVersion),
    unique().on(t.campaignId, t.id, t.resultVersion),
    uniqueIndex('turns_one_pending')
      .on(t.campaignId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'turn_version_and_attempt',
      sql`${t.expectedVersion} >= 0 AND ${t.attemptNo} >= 1`,
    ),
    check(
      'turn_status_fields',
      sql`
    (${t.status} = 'pending' AND ${t.leaseUntil} IS NOT NULL AND ${t.leaseUntil} > ${t.updatedAt}
      AND ${t.resultVersion} IS NULL AND ${t.failureCode} IS NULL)
    OR (${t.status} = 'committed' AND ${t.leaseUntil} IS NULL AND ${t.failureCode} IS NULL
      AND ${t.resultVersion} IS NOT NULL AND ${t.resultVersion} = ${t.expectedVersion} + 1)
    OR (${t.status} = 'failed' AND ${t.leaseUntil} IS NULL AND ${t.resultVersion} IS NULL
      AND ${t.failureCode} IS NOT NULL AND ${t.failureCode} IN ('interrupted', 'temporary', 'rejected'))
  `,
    ),
  ],
)

export const worldEvents = sqliteTable(
  'world_events',
  {
    campaignId: campaignId(),
    seq: integer('seq').notNull(),
    turnId: text('turn_id').notNull(),
    gameTick: integer('game_tick').notNull(),
    type: text('type').notNull(),
    payload: json('payload_json'),
    causeEventSeq: integer('cause_event_seq'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.seq] }),
    foreignKey({
      columns: [t.campaignId, t.turnId],
      foreignColumns: [turns.campaignId, turns.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.causeEventSeq],
      foreignColumns: [t.campaignId, t.seq],
    }),
    check(
      'event_order',
      sql`${t.seq} > 0 AND ${t.gameTick} >= 0
    AND (${t.causeEventSeq} IS NULL OR ${t.causeEventSeq} < ${t.seq})`,
    ),
  ],
)

export const facts = sqliteTable(
  'facts',
  {
    campaignId: campaignId(),
    id: entityId(),
    statement: text('statement').notNull(),
    establishedEventSeq: integer('established_event_seq'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    foreignKey({
      columns: [t.campaignId, t.establishedEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
  ],
)

export const storyBibles = sqliteTable(
  'story_bibles',
  {
    campaignId: campaignId().primaryKey(),
    schemaVersion: integer('schema_version').notNull(),
    mysteryFactId: text('mystery_fact_id').notNull(),
    outline: json('outline_json'),
  },
  (t) => [
    foreignKey({
      columns: [t.campaignId, t.mysteryFactId],
      foreignColumns: [facts.campaignId, facts.id],
    }),
    check('story_bible_version', sql`${t.schemaVersion} = 1`),
  ],
)

export const npcKnowledge = sqliteTable(
  'npc_knowledge',
  {
    campaignId: campaignId(),
    npcId: text('npc_id').notNull(),
    factId: text('fact_id').notNull(),
    learnedEventSeq: integer('learned_event_seq'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.npcId, t.factId] }),
    foreignKey({
      columns: [t.campaignId, t.npcId],
      foreignColumns: [npcs.campaignId, npcs.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.factId],
      foreignColumns: [facts.campaignId, facts.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.learnedEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
  ],
)

export const playerKnowledge = sqliteTable(
  'player_knowledge',
  {
    campaignId: campaignId(),
    factId: text('fact_id').notNull(),
    disclosedText: text('disclosed_text').notNull(),
    learnedEventSeq: integer('learned_event_seq'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.factId] }),
    foreignKey({
      columns: [t.campaignId, t.factId],
      foreignColumns: [facts.campaignId, facts.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.learnedEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
  ],
)

export const relationships = sqliteTable(
  'relationships',
  {
    campaignId: campaignId(),
    sourceNpcId: text('source_npc_id').notNull(),
    targetNpcId: text('target_npc_id'),
    trust: integer('trust').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.campaignId, t.sourceNpcId],
      foreignColumns: [npcs.campaignId, npcs.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.targetNpcId],
      foreignColumns: [npcs.campaignId, npcs.id],
    }),
    uniqueIndex('relationships_npc')
      .on(t.campaignId, t.sourceNpcId, t.targetNpcId)
      .where(sql`${t.targetNpcId} IS NOT NULL`),
    uniqueIndex('relationships_player')
      .on(t.campaignId, t.sourceNpcId)
      .where(sql`${t.targetNpcId} IS NULL`),
    check(
      'relationship_trust',
      sql`${t.trust} BETWEEN -100 AND 100 AND ${t.sourceNpcId} IS NOT ${t.targetNpcId}`,
    ),
  ],
)

export const assignments = sqliteTable(
  'assignments',
  {
    campaignId: campaignId(),
    id: entityId(),
    npcId: text('npc_id').notNull(),
    summary: text('summary').notNull(),
    taskKey: text('task_key'),
    status: text('status', { enum: ['active', 'completed', 'failed'] })
      .notNull()
      .default('active'),
    dueTick: integer('due_tick').notNull(),
    originEventSeq: integer('origin_event_seq').notNull(),
    resolvedEventSeq: integer('resolved_event_seq'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    foreignKey({
      columns: [t.campaignId, t.npcId],
      foreignColumns: [npcs.campaignId, npcs.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.originEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
    foreignKey({
      columns: [t.campaignId, t.resolvedEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
    index('assignments_due').on(t.campaignId, t.status, t.dueTick),
    check(
      'assignment_status_fields',
      sql`${t.dueTick} >= 0 AND (
    (${t.status} = 'active' AND ${t.resolvedEventSeq} IS NULL)
    OR (${t.status} IN ('completed', 'failed') AND ${t.resolvedEventSeq} IS NOT NULL
      AND ${t.resolvedEventSeq} >= ${t.originEventSeq})
  )`,
    ),
  ],
)

export const scenes = sqliteTable(
  'scenes',
  {
    campaignId: campaignId(),
    worldVersion: integer('world_version').notNull(),
    turnId: text('turn_id'),
    publicScene: json('public_scene_json'),
    choicePlans: text('choice_plans_json', { mode: 'json' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.worldVersion] }),
    unique().on(t.campaignId, t.turnId),
    foreignKey({
      columns: [t.campaignId, t.turnId, t.worldVersion],
      foreignColumns: [turns.campaignId, turns.id, turns.resultVersion],
    }),
    check(
      'scene_turn',
      sql`(${t.worldVersion} = 0 AND ${t.turnId} IS NULL)
    OR (${t.worldVersion} > 0 AND ${t.turnId} IS NOT NULL)`,
    ),
  ],
)

export const scheduledEvents = sqliteTable(
  'scheduled_events',
  {
    campaignId: campaignId(),
    id: entityId(),
    effectKey: text('effect_key').notNull(),
    dueTick: integer('due_tick').notNull(),
    originEventSeq: integer('origin_event_seq').notNull(),
    resolvedEventSeq: integer('resolved_event_seq'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    foreignKey({
      columns: [t.campaignId, t.originEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
    foreignKey({
      columns: [t.campaignId, t.resolvedEventSeq],
      foreignColumns: [worldEvents.campaignId, worldEvents.seq],
    }),
    index('scheduled_due')
      .on(t.campaignId, t.dueTick)
      .where(sql`${t.resolvedEventSeq} IS NULL`),
    check(
      'scheduled_event_order',
      sql`${t.dueTick} >= 0 AND
      (${t.resolvedEventSeq} IS NULL OR ${t.resolvedEventSeq} >= ${t.originEventSeq})`,
    ),
  ],
)

// A creation holds a stable ledger scope before a public campaign exists.
export const campaignJobs = sqliteTable(
  'campaign_jobs',
  {
    id: entityId().primaryKey(),
    campaignId: text('campaign_id').notNull(),
    kind: text('kind', { enum: ['creation', 'director'] }).notNull(),
    input: json('input_json'),
    requestHash: text('request_hash').notNull(),
    checkpoint: text('checkpoint_json', { mode: 'json' }),
    status: text('status', {
      enum: ['queued', 'pending', 'ready', 'failed', 'stale'],
    }).notNull(),
    attemptNo: integer('attempt_no').notNull(),
    leaseUntil: integer('lease_until'),
    worldVersion: integer('world_version'),
    triggerSeq: integer('trigger_seq'),
    triggerKey: text('trigger_key'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    unique().on(t.campaignId, t.id),
    uniqueIndex('campaign_jobs_trigger').on(t.campaignId, t.triggerKey),
    check(
      'campaign_job_kind',
      sql`(${t.kind} = 'creation' AND ${t.worldVersion} IS NULL AND ${t.triggerSeq} IS NULL) OR
  (${t.kind} = 'director' AND ${t.worldVersion} >= 0 AND ${t.triggerSeq} > 0 AND ${t.triggerKey} IS NOT NULL)`,
    ),
  ],
)

export const usageRecords = sqliteTable(
  'usage_records',
  {
    campaignId: text('campaign_id').notNull(),
    id: entityId(),
    turnId: text('turn_id'),
    jobId: text('job_id'),
    attemptNo: integer('attempt_no').notNull(),
    operationId: text('operation_id').notNull(),
    provider: text('provider').notNull(),
    model: text('model'),
    status: text('status', { enum: ['recorded', 'unknown'] }).notNull(),
    operation: text('operation', {
      enum: ['interpret', 'narrate', 'generate', 'opening', 'direct'],
    }),
    billingState: text('billing_state', {
      enum: [
        'reserved',
        'dispatching',
        'unknown',
        'unpriced',
        'settled',
        'not_charged',
      ],
    }),
    owner: text('owner'),
    requestDigest: text('request_digest'),
    actualModel: text('actual_model'),
    serviceTier: text('service_tier'),
    tariffVersion: text('tariff_version'),
    reservedNano: integer('reserved_nano'),
    actualNano: integer('actual_nano'),
    inputUpper: integer('input_upper'),
    outputLimit: integer('output_limit'),
    cacheWrite30m: integer('cache_write_30m'),
    cacheWrite12h: integer('cache_write_12h'),
    firstOutputMs: integer('first_output_ms'),
    firstTextMs: integer('first_text_ms'),
    latencyMs: integer('latency_ms'),
    result: text('result'),
    providerRequestId: text('provider_request_id'),
    providerResponseId: text('provider_response_id'),
    reportDigest: text('report_digest'),
    sentAt: integer('sent_at'),
    completedAt: integer('completed_at'),
    slotHeld: integer('slot_held').notNull().default(0),
    inputTokens: integer('input_tokens'),
    cachedInputTokens: integer('cached_input_tokens'),
    outputTokens: integer('output_tokens'),
    reasoningTokens: integer('reasoning_tokens'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.id] }),
    uniqueIndex('usage_attempt_operation')
      .on(t.campaignId, t.turnId, t.attemptNo, t.operation)
      .where(sql`${t.operation} IS NOT NULL`),
    uniqueIndex('usage_job_attempt_operation')
      .on(t.campaignId, t.jobId, t.attemptNo, t.operation)
      .where(sql`${t.jobId} IS NOT NULL`),
    index('usage_billing_state').on(t.billingState, t.slotHeld),
    index('usage_campaign_turn').on(t.campaignId, t.turnId),
    unique().on(t.campaignId, t.operationId),
    foreignKey({
      columns: [t.campaignId, t.turnId],
      foreignColumns: [turns.campaignId, turns.id],
    }),
    foreignKey({
      columns: [t.campaignId, t.jobId],
      foreignColumns: [campaignJobs.campaignId, campaignJobs.id],
    }),
    check('usage_parent', sql`(${t.turnId} IS NULL) <> (${t.jobId} IS NULL)`),
    check(
      'usage_counts',
      sql`${t.attemptNo} > 0 AND (
    (${t.status} = 'unknown' AND ${t.inputTokens} IS NULL AND ${t.cachedInputTokens} IS NULL
      AND ${t.outputTokens} IS NULL AND ${t.reasoningTokens} IS NULL)
    OR (${t.status} = 'recorded' AND ${t.inputTokens} IS NOT NULL AND ${t.inputTokens} >= 0
      AND ${t.outputTokens} IS NOT NULL AND ${t.outputTokens} >= 0
      AND (${t.cachedInputTokens} IS NULL OR ${t.cachedInputTokens} BETWEEN 0 AND ${t.inputTokens})
      AND (${t.reasoningTokens} IS NULL OR ${t.reasoningTokens} BETWEEN 0 AND ${t.outputTokens}))
  )`,
    ),
  ],
)

export const aiBudget = sqliteTable('ai_budget', {
  id: integer('id').primaryKey(),
  policy: text('policy').notNull(),
  blocked: text('blocked'),
  retryAfter: integer('retry_after').notNull().default(0),
})

export const aiFinanceAudit = sqliteTable('ai_finance_audit', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: text('campaign_id'),
  operationId: text('operation_id'),
  event: text('event').notNull(),
  detail: text('detail'),
  createdAt: integer('created_at').notNull(),
})

export const backgroundGenerations = sqliteTable(
  'background_generations',
  {
    jobId: text('job_id')
      .primaryKey()
      .references(() => campaignJobs.id),
    campaignId: text('campaign_id').notNull(),
    operationId: text('operation_id').notNull(),
    fence: integer('fence').notNull().default(1),
    state: text('state', {
      enum: [
        'sending',
        'polling',
        'paused',
        'staged',
        'needs_review',
        'done',
        'failed',
      ],
    }).notNull(),
    responseId: text('response_id').unique(),
    requestId: text('request_id'),
    remoteStatus: text('remote_status'),
    deadlineAt: integer('deadline_at').notNull(),
    recoverUntil: integer('recover_until').notNull(),
    nextPollAt: integer('next_poll_at').notNull(),
    autoPolls: integer('auto_polls').notNull().default(0),
    manualPolls: integer('manual_polls').notNull().default(0),
    candidate: text('candidate_json', { mode: 'json' }),
    candidateExpiresAt: integer('candidate_expires_at'),
    candidateLimitBytes: integer('candidate_limit_bytes')
      .notNull()
      .default(65_536),
    qualityFirst: integer('quality_first', { mode: 'boolean' })
      .notNull()
      .default(false),
    autoDeadlineAt: integer('auto_deadline_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.campaignId, t.operationId],
      foreignColumns: [usageRecords.campaignId, usageRecords.operationId],
    }),
    check(
      'background_generation_limits',
      sql`${t.fence} > 0 AND ${t.autoPolls} BETWEEN 0 AND 50 AND ${t.manualPolls} BETWEEN 0 AND 8`,
    ),
  ],
)

export const billingExceptions = sqliteTable(
  'billing_exceptions',
  {
    campaignId: text('campaign_id').notNull(),
    operationId: text('operation_id').notNull(),
    reservedNano: integer('reserved_nano').notNull(),
    acceptedAt: integer('accepted_at').notNull(),
    resolvedAt: integer('resolved_at'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.operationId] }),
    foreignKey({
      columns: [t.campaignId, t.operationId],
      foreignColumns: [usageRecords.campaignId, usageRecords.operationId],
    }),
    uniqueIndex('billing_one_active_exception')
      .on(sql`(1)`)
      .where(sql`${t.resolvedAt} IS NULL`),
  ],
)
