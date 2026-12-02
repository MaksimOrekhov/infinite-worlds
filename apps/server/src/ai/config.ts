import { z } from 'zod'
import { isModel, tariffs, tariffVersion, type ModelId } from './pricing.ts'

export type AiPhase = 'interpret' | 'narrate'
export type CampaignPhase = 'generate' | 'opening' | 'direct'
export type OperationPhase = AiPhase | CampaignPhase
export type ModelProfile = {
  model: ModelId
  effort: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  input: number
  output: number
}
export type BudgetPolicy = {
  request: bigint
  turn: bigint
  campaign: bigint
  application: bigint
  maxAttempts: number
  concurrency: number
  work?: Record<CampaignPhase | 'creation' | 'director', bigint>
}
export type OpenAiConfig = {
  mode: 'openai'
  key: string
  profiles: Record<AiPhase, ModelProfile>
  qualityFirst: boolean
  budget: BudgetPolicy
  deadlineMs: number
  callMs: number
  connectMs: number
  idleMs: number
  leaseMs: number
  renewMs: number
  verifiedCountsFile?: string
  countTerms?: string
}
export type AiConfig = { mode: 'mock' } | OpenAiConfig

const bounded = (fallback: number, maximum: number) =>
  z.coerce.number().int().positive().max(maximum).default(fallback)
const money = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/u)
  .transform(BigInt)
const effort = z
  .enum(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  .default('low')
const model = z.string().refine(isModel)
export const pilotCandidateBytes = 65_536
export const maximumCandidateBytes = 196_608

export const campaignProfiles = {
  generate: {
    model: 'gpt-6.2-sol',
    effort: 'medium',
    input: 8192,
    output: 8192,
  },
  opening: { model: 'gpt-6.2-sol', effort: 'low', input: 4096, output: 2048 },
  direct: { model: 'gpt-6.2-sol', effort: 'low', input: 4096, output: 1536 },
} as const satisfies Record<CampaignPhase, ModelProfile>
export const qualityProfiles = {
  generate: { ...campaignProfiles.generate, input: 16384, output: 24576 },
  opening: { ...campaignProfiles.opening, input: 8192, output: 4096 },
  interpret: {
    model: 'gpt-6.1-terra',
    effort: 'low',
    input: 12288,
    output: 3072,
  },
  narrate: { model: 'gpt-6.2-sol', effort: 'low', input: 12288, output: 6144 },
  direct: { ...campaignProfiles.direct, input: 12288, output: 4096 },
} as const satisfies Record<OperationPhase, ModelProfile>

export const qualityTiming = {
  connectMs: 8_000,
  creationMs: 690_000,
  autoPollMs: 540_000,
  recoverMs: 570_000,
  turnMs: 130_000,
  directorMs: 80_000,
  streaming: {
    opening: { callMs: 75_000, idleMs: 30_000 },
    interpret: { callMs: 40_000, idleMs: 25_000 },
    narrate: { callMs: 65_000, idleMs: 30_000 },
    direct: { callMs: 60_000, idleMs: 25_000 },
  },
} as const

export function creationProfiles(qualityFirst: boolean) {
  return qualityFirst ? qualityProfiles : campaignProfiles
}

const openAi = z.object({
  OPENAI_API_KEY: z.string().trim().min(1),
  IW_OPENAI_PROFILE: z.enum(['pilot', 'quality-first']).default('pilot'),
  IW_OPENAI_TARIFF: z.literal(tariffVersion),
  IW_OPENAI_INTERPRET_MODEL: model.default('gpt-6-luna'),
  IW_OPENAI_NARRATE_MODEL: model.default('gpt-6.1-terra'),
  IW_OPENAI_INTERPRET_EFFORT: effort,
  IW_OPENAI_NARRATE_EFFORT: effort,
  IW_OPENAI_INPUT_TOKENS: bounded(4096, 4096),
  IW_OPENAI_INTERPRET_OUTPUT: bounded(1024, 1024),
  IW_OPENAI_NARRATE_OUTPUT: bounded(2048, 2048),
  IW_OPENAI_CALL_MS: bounded(25_000, 25_000),
  IW_OPENAI_CONNECT_MS: bounded(5_000, 5_000),
  IW_OPENAI_IDLE_MS: bounded(15_000, 15_000),
  IW_OPENAI_DEADLINE_MS: bounded(60_000, 60_000),
  IW_OPENAI_LEASE_MS: bounded(20_000, 20_000),
  IW_OPENAI_RENEW_MS: bounded(5_000, 5_000),
  IW_OPENAI_MAX_ATTEMPTS: bounded(2, 2),
  IW_OPENAI_CONCURRENCY: bounded(1, 1),
  IW_OPENAI_REQUEST_NANOUSD: money,
  IW_OPENAI_TURN_NANOUSD: money,
  IW_OPENAI_CAMPAIGN_NANOUSD: money,
  IW_OPENAI_APPLICATION_NANOUSD: money,
  IW_OPENAI_GENERATOR_REQUEST_NANOUSD: money.optional(),
  IW_OPENAI_OPENING_REQUEST_NANOUSD: money.optional(),
  IW_OPENAI_DIRECTOR_REQUEST_NANOUSD: money.optional(),
  IW_OPENAI_CREATION_NANOUSD: money.optional(),
  IW_OPENAI_DIRECTOR_NANOUSD: money.optional(),
  IW_OPENAI_TOKEN_COUNT_TERMS: z.string().trim().min(8).max(500).optional(),
  IW_OPENAI_TOKEN_COUNT_POLICY: z.literal('verified-free').optional(),
  IW_OPENAI_VERIFIED_COUNTS_FILE: z.string().min(1).optional(),
})

export function loadAiConfig(env: NodeJS.ProcessEnv): AiConfig {
  if (
    env.IW_NARRATIVE_PROVIDER === undefined ||
    env.IW_NARRATIVE_PROVIDER === 'mock'
  ) {
    return { mode: 'mock' }
  }
  if (
    env.IW_NARRATIVE_PROVIDER !== 'openai' ||
    (env.IW_OPENAI_TIER !== undefined && env.IW_OPENAI_TIER !== 'default')
  )
    throw new Error('Unsupported narrative provider or service tier')
  const parsed = openAi.safeParse(env)
  if (!parsed.success) {
    throw new Error(
      'Invalid OpenAI settings: ' +
        parsed.error.issues.map(({ path }) => path.join('.')).join(', '),
    )
  }
  const options = parsed.data
  if (
    Boolean(options.IW_OPENAI_TOKEN_COUNT_POLICY) !==
    Boolean(options.IW_OPENAI_TOKEN_COUNT_TERMS)
  )
    throw new Error(
      'OpenAI token count requires explicit verified pricing terms',
    )
  const qualityFirst = options.IW_OPENAI_PROFILE === 'quality-first'
  const profiles: OpenAiConfig['profiles'] = qualityFirst
    ? { interpret: qualityProfiles.interpret, narrate: qualityProfiles.narrate }
    : {
        interpret: {
          model:
            options.IW_OPENAI_CREATION_NANOUSD &&
            env.IW_OPENAI_INTERPRET_MODEL === undefined
              ? 'gpt-6.1-terra'
              : options.IW_OPENAI_INTERPRET_MODEL,
          effort: options.IW_OPENAI_INTERPRET_EFFORT,
          input: options.IW_OPENAI_INPUT_TOKENS,
          output: options.IW_OPENAI_INTERPRET_OUTPUT,
        },
        narrate: {
          model:
            options.IW_OPENAI_CREATION_NANOUSD &&
            env.IW_OPENAI_NARRATE_MODEL === undefined
              ? 'gpt-6.2-sol'
              : options.IW_OPENAI_NARRATE_MODEL,
          effort: options.IW_OPENAI_NARRATE_EFFORT,
          input: options.IW_OPENAI_INPUT_TOKENS,
          output: options.IW_OPENAI_NARRATE_OUTPUT,
        },
      }
  for (const profile of Object.values(profiles)) {
    const allowed: readonly string[] = tariffs[profile.model].efforts
    if (!allowed.includes(profile.effort))
      throw new Error('Unsupported OpenAI reasoning effort')
  }
  if (options.IW_OPENAI_RENEW_MS >= options.IW_OPENAI_LEASE_MS) {
    throw new Error('OpenAI lease heartbeat must be shorter than its lease')
  }
  const [generate, opening, direct, creation, director] = [
    options.IW_OPENAI_GENERATOR_REQUEST_NANOUSD,
    options.IW_OPENAI_OPENING_REQUEST_NANOUSD,
    options.IW_OPENAI_DIRECTOR_REQUEST_NANOUSD,
    options.IW_OPENAI_CREATION_NANOUSD,
    options.IW_OPENAI_DIRECTOR_NANOUSD,
  ]
  const work =
    generate && opening && direct && creation && director
      ? { generate, opening, direct, creation, director }
      : undefined
  if ([generate, opening, direct, creation, director].some(Boolean) && !work)
    throw new Error('All campaign work budgets must be explicit')
  if (qualityFirst && (!work || !options.IW_OPENAI_TOKEN_COUNT_POLICY))
    throw new Error(
      'Quality First requires campaign work budgets and verified-free input counting',
    )
  return {
    mode: 'openai',
    key: options.OPENAI_API_KEY,
    profiles,
    qualityFirst,
    budget: {
      request: options.IW_OPENAI_REQUEST_NANOUSD,
      turn: options.IW_OPENAI_TURN_NANOUSD,
      campaign: options.IW_OPENAI_CAMPAIGN_NANOUSD,
      application: options.IW_OPENAI_APPLICATION_NANOUSD,
      maxAttempts: qualityFirst ? 1 : options.IW_OPENAI_MAX_ATTEMPTS,
      concurrency: options.IW_OPENAI_CONCURRENCY,
      ...(work && { work }),
    },
    deadlineMs: options.IW_OPENAI_DEADLINE_MS,
    callMs: options.IW_OPENAI_CALL_MS,
    connectMs: options.IW_OPENAI_CONNECT_MS,
    idleMs: options.IW_OPENAI_IDLE_MS,
    leaseMs: options.IW_OPENAI_LEASE_MS,
    renewMs: options.IW_OPENAI_RENEW_MS,
    verifiedCountsFile: options.IW_OPENAI_VERIFIED_COUNTS_FILE,
    countTerms: options.IW_OPENAI_TOKEN_COUNT_TERMS,
  }
}
