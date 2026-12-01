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

export const visualPassportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  presetId: z.enum(['neutral', 'sci-fi', 'psychological-horror']),
})

export const publicSceneSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    worldVersion: version,
    title: label,
    blocks: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('description'), text: description }),
          z.strictObject({
            type: z.literal('dialogue'),
            speaker: label,
            text: description,
          }),
          z.strictObject({ type: z.literal('location'), name: label }),
          z.strictObject({ type: z.literal('clue'), text: description }),
        ]),
      )
      .max(MAX_SCENE_BLOCKS),
    choices: z.array(choice).max(12),
  })
  .refine(
    (scene) =>
      new Set(scene.choices.map(({ id }) => id)).size === scene.choices.length,
    {
      path: ['choices'],
      message: 'Choice IDs must be unique',
    },
  )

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
export const campaignViewSchema = publicCampaignSchema.extend({
  title: label,
  status: campaignStatusSchema,
  gameTick: version,
  location: namedEntity.nullable(),
  knownLocations: z.array(namedEntity),
  knownNpcs: z.array(namedEntity),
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

export const turnStatusSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('committed'), scene: publicSceneSchema }),
  z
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
    }),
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

export type ScenarioKey = z.infer<
  typeof createCampaignRequestSchema
>['scenarioKey']
export type CampaignView = z.infer<typeof campaignViewSchema>
export type CampaignStatus = z.infer<typeof campaignStatusSchema>
export type TurnStatus = z.infer<typeof turnStatusSchema>
export type CampaignError = z.infer<typeof campaignErrorSchema>
