import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import OpenAI from 'openai'
import { z } from 'zod'
import { type TurnFailureCode } from '@infinite-worlds/contracts'
import { GameError } from '../game/game-error.ts'
import {
  CreationFailure,
  ResponseFailure,
  type ResponseProblem,
  describeCreationProviderFailure,
  providerRequestId,
  providerResponseId,
  type ProviderRestriction,
} from './creation-diagnostics.ts'
import {
  type FundedWork,
  type JobAttempt,
  type FundedTurn,
  type ProviderReport,
  type createFinance,
} from '../storage/finance.ts'
import {
  creationProfiles,
  qualityTiming,
  maximumCandidateBytes,
  pilotCandidateBytes,
  type OperationPhase,
  type ModelProfile,
  type OpenAiConfig,
} from './config.ts'
import {
  campaignDefinitionSchema,
  type CampaignDefinition,
} from '../game/campaign-definition.ts'
import {
  isModel,
  tariffVersion,
  usageSchema,
  usageFundingViolation,
  type FundedLimits,
  type ModelId,
  type TokenUsage,
} from './pricing.ts'
import {
  backgroundRequest,
  intentWire,
  directorWire,
  narrationWire,
  requestDigest,
  responsesRequest,
  responseSchemaKeys,
  tokenCountRequest,
  type InterpretInput,
  type DirectorInput,
  type NarrateInput,
  type AttestedRequest,
} from './wire.ts'

const attestation = z.strictObject({
  source: z.literal('responses.input_tokens'),
  tariff: z.literal(tariffVersion),
  counts: z.record(z.string().regex(/^[0-9a-f]{64}$/u), z.int().positive()),
})
type Fetch = NonNullable<ConstructorParameters<typeof OpenAI>[0]>['fetch']
export type InputVerifier = (
  request: AttestedRequest,
  signal: AbortSignal,
  observe?: (metadata: { httpStatus: number; requestId?: string }) => void,
) => Promise<number | undefined>
export type AiTransportOptions = {
  fetch?: Fetch
  verify?: InputVerifier
  requireKnownCharges?: boolean
  foregroundGeneratorFixture?: boolean
}

export function readVerifiedCounts(path: string | undefined) {
  if (!path) return undefined
  return attestation.parse(JSON.parse(readFileSync(path, 'utf8'))).counts
}

export function createCountVerifier(client: OpenAI): InputVerifier {
  return async (request, signal, observe) => {
    const result = await client.responses.inputTokens
      .count(tokenCountRequest(request), {
        signal,
        maxRetries: 0,
      })
      .withResponse()
    observe?.({
      httpStatus: result.response.status,
      requestId: providerRequestId(result.request_id),
    })
    return result.data.input_tokens
  }
}

function elapsed(start: number) {
  return Math.round(performance.now() - start)
}

function retryTime(value: string | null | undefined) {
  if (!value) return undefined
  const now = Date.now()
  const seconds = Number(value)
  const time = Number.isFinite(seconds)
    ? now + seconds * 1000
    : Date.parse(value)
  return Number.isSafeInteger(time) && time > now ? time : undefined
}

function providerRestriction(error: unknown): ProviderRestriction | undefined {
  if (!(error instanceof OpenAI.APIError)) return
  if (error.status === 401 || error.status === 403)
    return { code: 'provider_auth', block: 'provider_auth' }
  if (error.status !== 429) return
  const retryAfter =
    retryTime(error.headers?.get('retry-after')) ?? Date.now() + 1000
  if (
    error.code === 'insufficient_quota' ||
    error.code === 'billing_hard_limit_reached'
  )
    return { code: 'provider_auth', block: 'provider_auth', retryAfter }
  return { code: 'provider_busy', retryAfter }
}

function backgroundFailure(
  error: unknown,
  signal: AbortSignal,
  responseId?: string,
) {
  const restriction = providerRestriction(error)
  return new CreationFailure(
    restriction?.code ?? 'temporary',
    describeCreationProviderFailure(
      { phase: 'generate', step: 'response', responseId },
      signal,
      error,
    ),
    restriction,
  )
}

type ModelOutput = { type: 'text' | 'refusal'; text: string }[]
type CaptureOutput = (output: ModelOutput) => void

function modelContents(response: OpenAI.Responses.Response) {
  if (
    !Array.isArray(response.output) ||
    response.output.some(
      (item) =>
        !item ||
        typeof item.type !== 'string' ||
        (item.type === 'message' &&
          (!Array.isArray(item.content) ||
            item.content.some(
              (part) => !part || typeof part.type !== 'string',
            ))),
    )
  )
    throw new ResponseFailure({ reason: 'response_shape' })
  return response.output
    .filter((item) => item.type === 'message')
    .flatMap(({ content }) => content)
}

function captureModelOutput(
  response: OpenAI.Responses.Response,
  capture: CaptureOutput,
) {
  capture(
    modelContents(response).flatMap((item): ModelOutput => {
      if (item.type === 'output_text')
        return [{ type: 'text', text: item.text }]
      if (item.type === 'refusal')
        return [{ type: 'refusal', text: item.refusal }]
      return []
    }),
  )
}

const qualityRequestBytes = 98_304
const qualityResponseBytes = 65_536
const qualityGeneratorRequestBytes = 131_072

function exceedsOutputLimit(
  text: string,
  phase: OperationPhase,
  qualityFirst: boolean,
  candidateBytes = pilotCandidateBytes,
) {
  if (phase === 'generate') return Buffer.byteLength(text) > candidateBytes
  return qualityFirst
    ? Buffer.byteLength(text) > qualityResponseBytes
    : text.length > 32_000
}

function readFinalJson(
  response: OpenAI.Responses.Response,
  phase: OperationPhase,
  candidateBytes = pilotCandidateBytes,
  qualityFirst = false,
) {
  const contents = modelContents(response)
  if (
    contents.some(({ type }) => type === 'refusal') ||
    response.incomplete_details?.reason === 'content_filter'
  )
    throw new ResponseFailure(
      { reason: 'response_refused' },
      'provider_refused',
    )
  if (response.status === 'incomplete')
    throw new ResponseFailure(
      { reason: 'response_incomplete' },
      'provider_incomplete',
    )
  if (response.status !== 'completed')
    throw new ResponseFailure({ reason: 'provider_terminal' }, 'temporary')
  const [content] = contents
  if (
    contents.length !== 1 ||
    content.type !== 'output_text' ||
    typeof content.text !== 'string' ||
    response.output.some(
      ({ type }) => type !== 'message' && type !== 'reasoning',
    )
  )
    throw new ResponseFailure({ reason: 'response_shape' })
  if (exceedsOutputLimit(content.text, phase, qualityFirst, candidateBytes))
    throw new ResponseFailure({ reason: 'response_shape' })
  let value: unknown
  try {
    value = JSON.parse(content.text)
  } catch {
    throw new ResponseFailure({ reason: 'response_json' })
  }
  return { json: content.text, value }
}

function parseResponseValue(value: unknown, phase: OperationPhase) {
  const parsed = {
    interpret: intentWire,
    narrate: narrationWire,
    opening: narrationWire,
    generate: campaignDefinitionSchema,
    direct: directorWire,
  }[phase].safeParse(value)
  if (!parsed.success) {
    const keys = responseSchemaKeys(phase)
    const issues = parsed.error.issues.slice(0, 6).map(({ path, code }) => ({
      code,
      path: path
        .slice(0, 10)
        .map((part) =>
          typeof part === 'number' && Number.isSafeInteger(part) && part >= 0
            ? part
            : typeof part === 'string' && keys.has(part)
              ? part
              : '*',
        ),
    }))
    throw new ResponseFailure({ reason: 'response_schema', issues })
  }
  return parsed.data
}

function readFinal(
  response: OpenAI.Responses.Response,
  phase: OperationPhase,
  qualityFirst: boolean,
) {
  return parseResponseValue(
    readFinalJson(
      response,
      phase,
      qualityFirst ? maximumCandidateBytes : pilotCandidateBytes,
      qualityFirst,
    ).value,
    phase,
  )
}

export function parseCampaignCandidate(value: unknown) {
  return parseResponseValue(value, 'generate') as CampaignDefinition
}

export function financialResponseProblem(
  response: OpenAI.Responses.Response,
  model: ModelId,
  limits: FundedLimits,
  usage: TokenUsage | undefined,
): ResponseProblem | undefined {
  if (response.model !== model) return { reason: 'model_mismatch' }
  if (response.service_tier !== 'default') return { reason: 'tier_mismatch' }
  if (!usage)
    return {
      reason: response.usage == null ? 'usage_missing' : 'usage_invalid',
    }
  const reason = usageFundingViolation(model, usage, limits)
  return reason ? { reason } : undefined
}

export function createOpenAiProvider(
  config: OpenAiConfig,
  options: AiTransportOptions = {},
) {
  const counts = readVerifiedCounts(config.verifiedCountsFile)
  const transport = options.fetch ?? globalThis.fetch
  const client = new OpenAI({
    apiKey: config.key,
    baseURL: 'https://api.openai.com/v1',
    maxRetries: 0,
    logLevel: 'off',
    fetch: (url, init) => {
      if (
        !options.fetch &&
        (process.env.CI || process.env.INFINITE_WORLDS_BROWSER_TEST)
      )
        throw new Error('External OpenAI transport is disabled during testing')
      return transport(url, { ...init, redirect: 'error' })
    },
  })

  const verify =
    options.verify ??
    (config.countTerms ? createCountVerifier(client) : undefined)
  async function verifyInput(
    body: AttestedRequest,
    digest: string,
    phase: OperationPhase,
    profile: ModelProfile,
    turn: FundedWork,
    finance: ReturnType<typeof createFinance>,
    signal: AbortSignal,
    creationPhase?: 'generate' | 'opening',
    connectMs = config.connectMs,
  ) {
    let verified = counts?.[digest]
    if (verified === undefined && verify) {
      if (signal.aborted) throw new GameError('temporary')
      const countStarted = performance.now()
      const verificationId = finance.beginCount(
        turn,
        phase,
        digest,
        config.budget,
        config.countTerms ?? 'Injected offline token verifier',
      )
      const countTimeout = new AbortController()
      const timer = setTimeout(
        () => countTimeout.abort('connect_timeout'),
        connectMs,
      )
      const countSignal = AbortSignal.any([signal, countTimeout.signal])
      let metadata: { httpStatus: number; requestId?: string } | undefined
      try {
        const counted = await verify(body, countSignal, (observed) => {
          metadata = observed
        })
        if (
          typeof counted !== 'number' ||
          !Number.isSafeInteger(counted) ||
          counted < 1
        )
          throw new GameError('invalid_provider_response')
        verified = counted
      } catch (error) {
        if (creationPhase)
          throw new CreationFailure(
            'input_unverified',
            describeCreationProviderFailure(
              {
                phase: creationPhase,
                step: 'count',
                latencyMs: elapsed(countStarted),
                ...metadata,
              },
              countSignal,
              error,
            ),
          )
        throw new GameError('input_unverified')
      } finally {
        clearTimeout(timer)
        finance.endCount(
          turn.attempt.campaignId,
          verificationId,
          verified,
          elapsed(countStarted),
        )
      }
    }
    if (
      verified === undefined ||
      !Number.isSafeInteger(verified) ||
      verified < 1
    )
      throw new GameError('input_unverified')
    if (verified > profile.input) {
      if (creationPhase)
        throw new CreationFailure('input_limit', {
          phase: creationPhase,
          step: 'count',
          reason: 'input_ceiling',
        })
      throw new GameError('input_limit')
    }
    if (signal.aborted) throw new GameError('temporary')
    return verified
  }

  async function send(
    phase: OperationPhase,
    input: Parameters<typeof responsesRequest>[2],
    turn: FundedWork,
    finance: ReturnType<typeof createFinance>,
    signal: AbortSignal,
    capture?: CaptureOutput,
    qualityFirst = config.qualityFirst,
  ): Promise<unknown> {
    const creationPhase =
      'jobId' in turn.attempt &&
      turn.attempt.kind === 'creation' &&
      (phase === 'generate' || phase === 'opening')
        ? phase
        : undefined
    const profile = turn.reservations.find(
      (part) => part.phase === phase,
    )?.profile
    if (!profile) throw new GameError('storage_unavailable')
    const timing =
      qualityFirst && phase !== 'generate'
        ? qualityTiming.streaming[phase]
        : undefined
    const callMs =
      timing?.callMs ??
      (phase === 'generate'
        ? 300_000
        : phase === 'opening'
          ? 35_000
          : config.callMs)
    const idleMs =
      timing?.idleMs ??
      (phase === 'generate'
        ? 90_000
        : phase === 'opening'
          ? 20_000
          : config.idleMs)
    const connectMs = qualityFirst ? qualityTiming.connectMs : config.connectMs
    const body = responsesRequest(phase, profile, input)
    const digest = requestDigest(body)
    if (
      Buffer.byteLength(JSON.stringify(body)) >
      (qualityFirst
        ? phase === 'generate'
          ? qualityGeneratorRequestBytes
          : qualityRequestBytes
        : phase === 'generate'
          ? 65_536
          : 24_000)
    )
      throw new GameError('input_limit')
    if ('turnId' in turn.attempt && config.budget.work) {
      while (finance.waitingForDirector(config.budget))
        await pause(25, undefined, { signal })
    }
    const verifiedInputCount = await verifyInput(
      body,
      digest,
      phase,
      profile,
      turn,
      finance,
      signal,
      creationPhase,
      connectMs,
    )
    const funded = finance.dispatch(
      turn,
      phase,
      digest,
      verifiedInputCount,
      config.budget,
      options.requireKnownCharges,
    )
    const { operationId } = funded
    const call = new AbortController()
    const upstreamSignal = AbortSignal.any([call.signal, signal])
    const started = performance.now()
    const connect = setTimeout(() => call.abort('connect_timeout'), connectMs)
    const deadline = setTimeout(() => call.abort('phase_deadline'), callMs)
    let idle: ReturnType<typeof setTimeout> | undefined
    const resetIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(() => call.abort('idle_timeout'), idleMs)
    }
    const report: ProviderReport = {
      outcome: 'transport',
      terminal: false,
      latencyMs: 0,
    }
    let failure: GameError | undefined
    let answer: unknown
    let response: OpenAI.Responses.Response | undefined
    let httpStatus: number | undefined
    let earlyResponseId: string | undefined
    let streamError: { code?: string | null; type?: string | null } | undefined
    const creationFailure = (code: TurnFailureCode, error: unknown) =>
      new CreationFailure(
        code,
        describeCreationProviderFailure(
          {
            phase: creationPhase!,
            step: 'response',
            httpStatus,
            requestId: report.requestId,
            responseId: report.responseId ?? earlyResponseId,
            latencyMs: elapsed(started),
            terminal: response !== undefined,
            usageReceived: report.usage !== undefined,
          },
          upstreamSignal,
          error,
          streamError,
        ),
      )
    try {
      const result = await client.responses
        .create(body, {
          signal: upstreamSignal,
          timeout: callMs,
          headers: { 'X-Client-Request-Id': operationId },
        })
        .withResponse()
      clearTimeout(connect)
      resetIdle()
      httpStatus = result.response.status
      report.requestId = creationPhase
        ? providerRequestId(result.request_id)
        : (result.request_id ?? undefined)
      let buffer = ''
      for await (const event of result.data) {
        if (
          creationPhase &&
          (event.type === 'response.created' ||
            event.type === 'response.in_progress')
        )
          earlyResponseId ??= providerResponseId(event.response?.id)
        if (creationPhase && event.type === 'error') {
          streamError = { code: event.code }
          throw new GameError('temporary')
        }
        if (
          event.type === 'response.output_item.added' ||
          event.type === 'response.output_text.delta' ||
          event.type === 'response.refusal.delta' ||
          event.type === 'response.reasoning_text.delta'
        ) {
          report.firstOutputMs ??= elapsed(started)
          resetIdle()
        }
        if (
          event.type === 'response.output_text.delta' &&
          report.firstTextMs === undefined
        ) {
          buffer += event.delta
          if (
            exceedsOutputLimit(
              buffer,
              phase,
              qualityFirst,
              qualityFirst ? maximumCandidateBytes : pilotCandidateBytes,
            )
          )
            throw new ResponseFailure({ reason: 'response_shape' })
          const field =
            phase === 'generate'
              ? 'title'
              : phase === 'direct'
                ? 'opportunity'
                : phase === 'interpret'
                  ? '(?:kind|type)'
                  : 'text'
          if (new RegExp(`"${field}"\\s*:\\s*"[^"\\s]`, 'u').test(buffer))
            report.firstTextMs = elapsed(started)
        }
        if (
          event.type === 'response.completed' ||
          event.type === 'response.incomplete' ||
          event.type === 'response.failed'
        ) {
          response = event.response
          break
        }
      }
      if (!response) throw new GameError('temporary')
      report.terminal = true
      report.responseId = creationPhase
        ? providerResponseId(response.id)
        : response.id
      report.model =
        options.requireKnownCharges ||
        (typeof response.model === 'string' && isModel(response.model))
          ? response.model
          : undefined
      report.tier =
        options.requireKnownCharges ||
        ['default', 'flex', 'priority', 'auto', 'scale'].includes(
          response.service_tier ?? '',
        )
          ? response.service_tier
          : undefined
      report.usage = usageSchema.safeParse(response.usage).data
      const problem = financialResponseProblem(
        response,
        profile.model,
        funded,
        report.usage,
      )
      if (capture) captureModelOutput(response, capture)
      if (
        problem?.reason === 'model_mismatch' ||
        problem?.reason === 'tier_mismatch'
      ) {
        report.block = 'reconciliation'
        throw new ResponseFailure(problem)
      }
      if (creationPhase && (response.status !== 'completed' || response.error))
        streamError = {
          code: response.error?.code ?? response.incomplete_details?.reason,
        }
      // Preserve the terminal response diagnosis when usage is also absent.
      if (
        !problem ||
        options.requireKnownCharges ||
        (response.status !== 'completed' && !report.usage)
      )
        answer = readFinal(response, phase, qualityFirst)
      if (
        problem &&
        !(options.requireKnownCharges && problem.reason === 'reserve_exceeded')
      )
        throw new ResponseFailure(problem)
      report.outcome = 'completed'
    } catch (error) {
      if (error instanceof ResponseFailure && !options.requireKnownCharges)
        report.diagnostic = error.problem
      if (error instanceof GameError) failure = error
      else if (error instanceof OpenAI.APIError) {
        report.requestId ??= creationPhase
          ? providerRequestId(error.requestID)
          : (error.requestID ?? undefined)
        const restriction = providerRestriction(error)
        if (restriction) {
          report.terminal = true
          report.block = restriction.block
          report.retryAfter = restriction.retryAfter
          failure = new GameError(restriction.code)
        }
      }
      failure ??= new GameError('temporary')
      report.outcome = failure.code
      if (creationPhase) failure = creationFailure(failure.code, error)
    } finally {
      clearTimeout(connect)
      clearTimeout(deadline)
      clearTimeout(idle)
      report.latencyMs = elapsed(started)
      finance.report(turn.attempt.campaignId, operationId, turn.owner, report)
    }
    if (failure) throw failure
    if (upstreamSignal.aborted)
      throw creationPhase
        ? creationFailure('temporary', undefined)
        : new GameError('temporary')
    return answer
  }

  return {
    async prepareBackground(
      input: Parameters<typeof backgroundRequest>[1],
      work: FundedWork<JobAttempt>,
      finance: ReturnType<typeof createFinance>,
      signal: AbortSignal,
      qualityFirst = config.qualityFirst,
    ) {
      const profile = creationProfiles(qualityFirst).generate
      const body = backgroundRequest(profile, input)
      if (
        Buffer.byteLength(JSON.stringify(body)) >
        (qualityFirst ? qualityGeneratorRequestBytes : 65_536)
      )
        throw new GameError('input_limit')
      const digest = requestDigest(body)
      const verifiedInputCount = await verifyInput(
        body,
        digest,
        'generate',
        profile,
        work,
        finance,
        signal,
        'generate',
        qualityFirst ? qualityTiming.connectMs : config.connectMs,
      )
      return { body, digest, verifiedInputCount }
    },
    async backgroundPost(
      body: ReturnType<typeof backgroundRequest>,
      id: string,
      signal: AbortSignal,
      qualityFirst = config.qualityFirst,
    ) {
      const connectMs = qualityFirst
        ? qualityTiming.connectMs
        : config.connectMs
      const timeout = new AbortController()
      const timer = setTimeout(
        () => timeout.abort('connect_timeout'),
        connectMs,
      )
      const upstream = AbortSignal.any([signal, timeout.signal])
      try {
        return await client.responses
          .create(body, {
            signal: upstream,
            timeout: connectMs,
            maxRetries: 0,
            headers: { 'X-Client-Request-Id': id },
          })
          .withResponse()
      } catch (error) {
        throw backgroundFailure(error, upstream)
      } finally {
        clearTimeout(timer)
      }
    },
    async backgroundGet(id: string, signal: AbortSignal, timeout: number) {
      try {
        return await client.responses
          .retrieve(id, { stream: false }, { signal, timeout, maxRetries: 0 })
          .withResponse()
      } catch (error) {
        throw backgroundFailure(error, signal, id)
      }
    },
    backgroundCandidate(
      response: OpenAI.Responses.Response,
      candidateBytes: number,
    ) {
      return readFinalJson(response, 'generate', candidateBytes).json
    },
    async interpret(
      input: InterpretInput,
      turn: FundedTurn,
      ledger: ReturnType<typeof createFinance>,
      signal: AbortSignal,
    ) {
      const result = intentWire.parse(
        await send('interpret', input, turn, ledger, signal),
      ).result
      return result.kind === 'unsupported'
        ? { kind: 'unsupported' }
        : { kind: 'plan', plan: { steps: result.steps } }
    },
    async narrate(
      input: NarrateInput,
      turn: FundedTurn,
      ledger: ReturnType<typeof createFinance>,
      signal: AbortSignal,
      capture?: CaptureOutput,
    ) {
      return narrationWire.parse(
        await send('narrate', input, turn, ledger, signal, capture),
      )
    },
    async generate(
      input: Extract<
        Parameters<typeof responsesRequest>[2],
        { variety: string }
      >,
      work: FundedWork<JobAttempt>,
      ledger: ReturnType<typeof createFinance>,
      signal: AbortSignal,
    ) {
      return campaignDefinitionSchema.parse(
        await send('generate', input, work, ledger, signal),
      )
    },
    async opening(
      input: NarrateInput,
      work: FundedWork<JobAttempt>,
      ledger: ReturnType<typeof createFinance>,
      signal: AbortSignal,
      qualityFirst = config.qualityFirst,
    ) {
      return narrationWire.parse(
        await send(
          'opening',
          input,
          work,
          ledger,
          signal,
          undefined,
          qualityFirst,
        ),
      )
    },
    async direct(
      input: DirectorInput,
      work: FundedWork<JobAttempt>,
      ledger: ReturnType<typeof createFinance>,
      signal: AbortSignal,
    ) {
      return directorWire.parse(
        await send('direct', input, work, ledger, signal),
      )
    },
    hasVerifiedCounts: Boolean(counts || verify),
  }
}
