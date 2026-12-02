import { z } from 'zod'

const id = z.uuid().transform((id) => id.toLowerCase())
const version = z.int().nonnegative()
const label = z.string().trim().min(1).max(200)
export const MAX_SCENE_BLOCKS = 40
export const MAX_SCENE_TEXT_LENGTH = 8000
const description = z.string().min(1).max(MAX_SCENE_TEXT_LENGTH)
const choice = z.strictObject({ id, label })

export const playerActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('choose'), choiceId: id }),
  z.strictObject({
    type: z.literal('freeText'),
    text: z.string().trim().min(1).max(4000),
  }),
])

export const turnRequestSchema = z.strictObject({
  idempotencyKey: id,
  expectedWorldVersion: version,
  action: playerActionSchema,
})

export const visualPresetSchema = z.enum([
  'neutral',
  'sci-fi',
  'psychological-horror',
])
export const visualVariants = {
  neutral: ['folio', 'index'],
  'sci-fi': ['survey', 'relay'],
  'psychological-horror': ['threshold', 'echo'],
} as const
const visualPassportV1 = z.strictObject({
  schemaVersion: z.literal(1),
  presetId: visualPresetSchema,
})
const visualPassportV2 = z
  .strictObject({
    schemaVersion: z.literal(2),
    presetId: visualPresetSchema,
    variantId: z.enum([
      'folio',
      'index',
      'survey',
      'relay',
      'threshold',
      'echo',
    ]),
  })
  .refine(({ presetId, variantId }) =>
    visualVariants[presetId].some((variant) => variant === variantId),
  )
export const visualPassportSchema = z.discriminatedUnion('schemaVersion', [
  visualPassportV1,
  visualPassportV2,
])

export const sceneCueSchema = z.strictObject({
  schemaVersion: z.literal(1),
  effect: z.literal('transmission'),
})
export const sceneBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('description'), text: description }),
  z.strictObject({
    type: z.literal('dialogue'),
    speaker: label,
    text: description,
  }),
  z.strictObject({ type: z.literal('location'), name: label }),
  z.strictObject({ type: z.literal('clue'), text: description }),
])
const sceneEnvelope = z
  .strictObject({
    schemaVersion: z.literal(1),
    worldVersion: version,
    title: label,
    choices: z.array(choice).max(12),
    cue: sceneCueSchema.optional(),
  })
  .refine(
    (scene) =>
      new Set(scene.choices.map(({ id }) => id)).size === scene.choices.length,
    {
      path: ['choices'],
      message: 'Choice IDs must be unique',
    },
  )
export const publicSceneSchema = sceneEnvelope.safeExtend({
  blocks: z.array(sceneBlockSchema).max(MAX_SCENE_BLOCKS),
})

const knownBlockTypes = new Set<string>([
  'description',
  'dialogue',
  'location',
  'clue',
])
const unknownBlock = z
  .object({
    type: label.refine((type) => !knownBlockTypes.has(type)),
  })
  .transform(() => ({ type: 'unknown' as const }))
const clientSceneSchema = sceneEnvelope.safeExtend({
  blocks: z
    .array(z.union([sceneBlockSchema, unknownBlock]))
    .max(MAX_SCENE_BLOCKS),
  cue: sceneCueSchema.optional().catch(undefined),
})
const clientPassportSchema = visualPassportSchema.catch({
  schemaVersion: 1,
  presetId: 'neutral',
})

export const publicCampaignSchema = z.strictObject({
  id,
  visualPassport: visualPassportSchema,
  scene: publicSceneSchema,
  knowledge: z.array(z.strictObject({ text: description })),
})

export type TurnRequest = z.infer<typeof turnRequestSchema>
export type VisualPassport = z.infer<typeof visualPassportSchema>
export type PublicScene = z.infer<typeof publicSceneSchema>
export type PublicCampaign = z.infer<typeof publicCampaignSchema>

export const campaignIdParamsSchema = z.strictObject({ campaignId: id })
export const turnStatusParamsSchema = campaignIdParamsSchema.extend({
  idempotencyKey: id,
})

export const createCampaignRequestSchema = z.strictObject({
  scenarioKey: z.enum(['southern-range', 'municipal-archive']),
})

export const campaignBriefSchema = z.strictObject({
  setting: label,
  genre: label,
  theme: label,
  atmosphere: label,
  role: label,
  difficulty: z.enum(['gentle', 'standard', 'demanding']),
  duration: z.literal('short'),
  language: z.enum(['ru', 'en']),
  wishes: z.string().trim().max(1200),
})
export type CampaignBrief = z.infer<typeof campaignBriefSchema>
export const campaignCreationRequestSchema = z.strictObject({
  idempotencyKey: id,
  brief: campaignBriefSchema,
})
export type CampaignCreationRequest = z.infer<
  typeof campaignCreationRequestSchema
>

const queryInteger = z.union([
  z.int(),
  z
    .string()
    .regex(/^-?\d{1,15}$/)
    .transform(Number),
])
const pageLimit = queryInteger.pipe(z.int().min(1).max(50)).default(20)
export const campaignListQuerySchema = z.strictObject({
  offset: queryInteger.pipe(version).default(0),
  limit: pageLimit,
})
export const journalQuerySchema = z.strictObject({
  afterVersion: queryInteger.pipe(z.int().min(-1)).default(-1),
  limit: pageLimit,
})

const namedEntity = z.strictObject({ id, name: label })
export const campaignStatusSchema = z.enum([
  'active',
  'completed',
  'unsupported',
])
const campaignCard = z.strictObject({
  id,
  title: label,
  worldVersion: version,
  updatedAt: version,
  visualPassport: visualPassportSchema,
  status: campaignStatusSchema,
})

export const campaignListSchema = z.strictObject({
  campaigns: z.array(campaignCard),
  nextOffset: version.nullable(),
})
export const publicArtifactSchema = z.strictObject({
  id: z.literal('archive-register'),
  kind: z.literal('document'),
  title: label,
  sections: z
    .array(z.strictObject({ title: label, text: description }))
    .min(1)
    .max(3),
})
export const campaignViewSchema = publicCampaignSchema.extend({
  title: label,
  status: campaignStatusSchema,
  gameTick: version,
  location: namedEntity.nullable(),
  knownLocations: z.array(namedEntity),
  knownNpcs: z.array(namedEntity),
  artifacts: z.array(publicArtifactSchema).max(1).optional(),
  assignments: z.array(
    z.strictObject({
      id,
      npcName: label,
      summary: description,
      dueTick: version,
      status: z.enum(['active', 'completed', 'failed']),
    }),
  ),
})
export const publicJournalSchema = z.strictObject({
  scenes: z.array(publicSceneSchema),
  nextAfterVersion: version.nullable(),
})
export const clientCampaignListSchema = campaignListSchema.extend({
  campaigns: z.array(
    campaignCard.extend({ visualPassport: clientPassportSchema }),
  ),
})
export const clientCampaignViewSchema = campaignViewSchema.extend({
  visualPassport: clientPassportSchema,
  scene: clientSceneSchema,
})
export const clientJournalSchema = publicJournalSchema.extend({
  scenes: z.array(clientSceneSchema),
})

export const turnFailurePolicy = {
  action_rejected: { reason: 'rejected', retryable: false, httpStatus: 422 },
  unsupported_campaign: {
    reason: 'rejected',
    retryable: false,
    httpStatus: 422,
  },
  turn_limit: { reason: 'rejected', retryable: false, httpStatus: 422 },
  invalid_provider_response: {
    reason: 'temporary',
    retryable: true,
    httpStatus: 502,
  },
  temporary: { reason: 'temporary', retryable: true, httpStatus: 503 },
  storage_unavailable: {
    reason: 'temporary',
    retryable: true,
    httpStatus: 503,
  },
  budget_exceeded: { reason: 'temporary', retryable: true, httpStatus: 409 },
  provider_busy: { reason: 'temporary', retryable: true, httpStatus: 429 },
  provider_auth: { reason: 'rejected', retryable: false, httpStatus: 503 },
  provider_refused: { reason: 'rejected', retryable: false, httpStatus: 422 },
  provider_incomplete: {
    reason: 'temporary',
    retryable: true,
    httpStatus: 502,
  },
  attempt_limit: { reason: 'rejected', retryable: false, httpStatus: 409 },
  input_limit: { reason: 'rejected', retryable: false, httpStatus: 422 },
  input_unverified: { reason: 'rejected', retryable: false, httpStatus: 503 },
  interrupted: { reason: 'interrupted', retryable: true, httpStatus: 503 },
} as const

export type TurnFailureCode = keyof typeof turnFailurePolicy
export const turnFailureCodeSchema = z.enum(
  Object.keys(turnFailurePolicy) as TurnFailureCode[],
)

export function failedTurn(code: TurnFailureCode) {
  const { reason, retryable } = turnFailurePolicy[code]
  return { status: 'failed' as const, reason, error: { code, retryable } }
}

const pendingTurnSchema = z.strictObject({ status: z.literal('pending') })
const failedTurnSchema = z
  .strictObject({
    status: z.literal('failed'),
    reason: z.enum(['rejected', 'temporary', 'interrupted']),
    error: z.strictObject({
      code: turnFailureCodeSchema,
      retryable: z.boolean(),
    }),
  })
  .refine(({ reason, error }) => {
    const policy = turnFailurePolicy[error.code]
    return reason === policy.reason && error.retryable === policy.retryable
  })
export const turnStatusSchema = z.discriminatedUnion('status', [
  pendingTurnSchema,
  z.strictObject({ status: z.literal('committed'), scene: publicSceneSchema }),
  failedTurnSchema,
])
export const clientTurnStatusSchema = z.discriminatedUnion('status', [
  pendingTurnSchema,
  z.strictObject({ status: z.literal('committed'), scene: clientSceneSchema }),
  failedTurnSchema,
])
export const campaignErrorSchema = z.strictObject({
  code: z.enum([
    'invalid_input',
    'forbidden_origin',
    'campaign_missing',
    'turn_missing',
    'campaign_busy',
    'version_conflict',
    'key_conflict',
    'attempt_inactive',
    ...turnFailureCodeSchema.options,
  ]),
  retryable: z.boolean(),
})

export const campaignCreationFailureReasonSchema = z.enum([
  'connect_timeout',
  'idle_timeout',
  'phase_deadline',
  'job_deadline',
  'server_shutdown',
  'lease_lost',
  'transport',
  'http_error',
  'provider_terminal',
  'invalid_response',
  'response_identity',
  'model_mismatch',
  'tier_mismatch',
  'usage_missing',
  'usage_invalid',
  'input_ceiling',
  'output_ceiling',
  'reserve_exceeded',
  'response_incomplete',
  'response_refused',
  'response_shape',
  'response_json',
  'response_schema',
  'invalid_definition',
])
export type CampaignCreationFailureReason = z.infer<
  typeof campaignCreationFailureReasonSchema
>
export const campaignCreationDiagnosticSchema = z.strictObject({
  phase: z.enum(['generate', 'opening']),
  step: z.enum(['count', 'response', 'validation']),
  reason: campaignCreationFailureReasonSchema,
})

export const campaignCreationStatusSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('pending'),
    stage: z.enum([
      'generating',
      'queued',
      'in_progress',
      'recovering',
      'validating',
      'opening',
    ]),
  }),
  z.strictObject({ status: z.literal('ready'), campaignId: id }),
  z.strictObject({
    status: z.literal('failed'),
    error: campaignErrorSchema,
    diagnostic: campaignCreationDiagnosticSchema.optional(),
    recovery: z
      .enum([
        'resume_opening',
        'resubmit',
        'recover_background',
        'reconcile',
        'edit_reserved',
        'unavailable',
      ])
      .optional(),
  }),
])
export type CampaignCreationStatus = z.infer<
  typeof campaignCreationStatusSchema
>

export type ScenarioKey = z.infer<
  typeof createCampaignRequestSchema
>['scenarioKey']
export type CampaignView = z.infer<typeof campaignViewSchema>
export type CampaignStatus = z.infer<typeof campaignStatusSchema>
export type TurnStatus = z.infer<typeof turnStatusSchema>
export type CampaignError = z.infer<typeof campaignErrorSchema>
export type ClientCampaignView = z.infer<typeof clientCampaignViewSchema>
export type ClientScene = z.infer<typeof clientSceneSchema>
export type ClientTurnStatus = z.infer<typeof clientTurnStatusSchema>
export type PublicArtifact = z.infer<typeof publicArtifactSchema>
export type CampaignCard = z.infer<typeof campaignCard>

export const turnProgressSchema = z.strictObject({
  attempt: z.int().positive(),
  sequence: z.int().nonnegative(),
  stage: z.enum([
    'processing',
    'interpreting',
    'checking',
    'simulating',
    'narrating',
    'validating',
    'saving',
    'finished',
  ]),
})
export type TurnProgress = z.infer<typeof turnProgressSchema>

const aiProfile = z.strictObject({ model: z.string(), effort: z.string() })
export const narrativeSettingsSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('mock') }),
  z.strictObject({
    mode: z.literal('openai'),
    interpret: aiProfile,
    narrate: aiProfile,
  }),
])
export type NarrativeSettings = z.infer<typeof narrativeSettingsSchema>
export const narrativeUsageSchema = z.strictObject({
  confirmedNano: z.string().regex(/^[0-9]+$/u),
  reservedNano: z.string().regex(/^[0-9]+$/u),
  unknownNano: z.string().regex(/^[0-9]+$/u),
  unknownCount: z.int().nonnegative(),
  acceptedUnknownCount: z.int().min(0).max(1).optional(),
  limitNano: z
    .string()
    .regex(/^[0-9]+$/u)
    .nullable(),
  blocked: z
    .enum([
      'budget',
      'concurrency',
      'cooldown',
      'reconciliation',
      'policy',
      'input_unverified',
    ])
    .nullable(),
})
export type NarrativeUsage = z.infer<typeof narrativeUsageSchema>
