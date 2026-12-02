import { readFileSync } from 'node:fs'
import OpenAI from 'openai'
import { z } from 'zod'
import { GameError } from '../game/game-error.ts'
import {
  type FundedTurn,
  type ProviderReport,
  type createFinance,
} from '../storage/finance.ts'
import { type AiPhase, type OpenAiConfig } from './config.ts'
import { tariffs, tariffVersion, usageSchema } from './pricing.ts'
import {
  intentWire,
  narrationWire,
  requestDigest,
  responsesRequest,
  tokenCountRequest,
  type InterpretInput,
  type NarrateInput,
  type ResponsesRequest,
} from './wire.ts'

const attestation = z.strictObject({
  source: z.literal('responses.input_tokens'),
  tariff: z.literal(tariffVersion),
  counts: z.record(z.string().regex(/^[0-9a-f]{64}$/u), z.int().positive()),
})
type Fetch = NonNullable<ConstructorParameters<typeof OpenAI>[0]>['fetch']
export type InputVerifier = (
  request: ResponsesRequest,
  signal: AbortSignal,
) => Promise<number | undefined>
export type AiTransportOptions = {
  fetch?: Fetch
  verify?: InputVerifier
  requireKnownCharges?: boolean
}

export function readVerifiedCounts(path: string | undefined) {
  if (!path) return undefined
  return attestation.parse(JSON.parse(readFileSync(path, 'utf8'))).counts
}

export function createCountVerifier(client: OpenAI): InputVerifier {
  return async (request, signal) =>
    (
      await client.responses.inputTokens.count(tokenCountRequest(request), {
        signal,
        maxRetries: 0,
      })
    ).input_tokens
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

type ModelOutput = { type: 'text' | 'refusal'; text: string }[]
type CaptureOutput = (output: ModelOutput) => void

function modelContents(response: OpenAI.Responses.Response) {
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

function readFinal(response: OpenAI.Responses.Response, phase: AiPhase) {
  const contents = modelContents(response)
  if (
    contents.some(({ type }) => type === 'refusal') ||
    response.incomplete_details?.reason === 'content_filter'
  )
    throw new GameError('provider_refused')
  if (response.status === 'incomplete')
    throw new GameError('provider_incomplete')
  if (response.status !== 'completed') throw new GameError('temporary')
  const [content] = contents
  if (
    contents.length !== 1 ||
    content.type !== 'output_text' ||
    response.output.some(
      ({ type }) => type !== 'message' && type !== 'reasoning',
    )
  )
    throw new GameError('invalid_provider_response')
  if (content.text.length > 32_000)
    throw new GameError('invalid_provider_response')
  let value: unknown
  try {
    value = JSON.parse(content.text)
  } catch {
    throw new GameError('invalid_provider_response')
  }
  const parsed = (phase === 'interpret' ? intentWire : narrationWire).safeParse(
    value,
  )
  if (!parsed.success) throw new GameError('invalid_provider_response')
  return parsed.data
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
  async function send(
    phase: AiPhase,
    input: InterpretInput | NarrateInput,
    turn: FundedTurn,
    finance: ReturnType<typeof createFinance>,
    signal: AbortSignal,
    capture?: CaptureOutput,
  ): Promise<unknown> {
    const profile = config.profiles[phase]
    const body = responsesRequest(phase, profile, input)
    const digest = requestDigest(body)
    if (Buffer.byteLength(JSON.stringify(body)) > 24_000)
      throw new GameError('input_limit')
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
      try {
        verified = await verify(
          body,
          AbortSignal.any([signal, AbortSignal.timeout(config.connectMs)]),
        )
      } catch {
        throw new GameError('input_unverified')
      } finally {
        finance.endCount(
          turn.attempt.campaignId,
          verificationId,
          verified,
          elapsed(countStarted),
        )
      }
    }
    if (
      verified !== undefined &&
      (!Number.isSafeInteger(verified) || verified < 1)
    )
      throw new GameError('input_unverified')
    const inputUpper = verified ?? tariffs[profile.model].maxInput
    if (inputUpper > profile.input)
      throw new GameError(
        verified === undefined ? 'input_unverified' : 'input_limit',
      )
    if (signal.aborted) throw new GameError('temporary')

    const operationId = finance.dispatch(
      turn,
      phase,
      digest,
      inputUpper,
      config.budget,
      options.requireKnownCharges,
    )
    const call = new AbortController()
    const upstreamSignal = AbortSignal.any([call.signal, signal])
    const started = performance.now()
    const connect = setTimeout(() => call.abort(), config.connectMs)
    const deadline = setTimeout(() => call.abort(), config.callMs)
    let idle: ReturnType<typeof setTimeout> | undefined
    const resetIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(() => call.abort(), config.idleMs)
    }
    const report: ProviderReport = {
      outcome: 'transport',
      terminal: false,
      latencyMs: 0,
    }
    let failure: GameError | undefined
    let answer: unknown
    let response: OpenAI.Responses.Response | undefined
    try {
      const result = await client.responses
        .create(body, {
          signal: upstreamSignal,
          timeout: config.callMs,
          headers: { 'X-Client-Request-Id': operationId },
        })
        .withResponse()
      clearTimeout(connect)
      resetIdle()
      report.requestId = result.request_id ?? undefined
      let buffer = ''
      for await (const event of result.data) {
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
          if (buffer.length > 32_000)
            throw new GameError('invalid_provider_response')
          const field = phase === 'narrate' ? 'text' : '(?:kind|type)'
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
      report.responseId = response.id
      report.model = response.model
      report.tier = response.service_tier
      const usage = usageSchema.safeParse(response.usage)
      if (usage.success) report.usage = usage.data
      if (capture) captureModelOutput(response, capture)
      // Only a published exact model ID and Standard tier are currently accepted.
      if (
        response.model !== profile.model ||
        response.service_tier !== 'default'
      )
        throw new GameError('invalid_provider_response')
      answer = readFinal(response, phase)
      if (
        !usage.success ||
        usage.data.input_tokens > inputUpper ||
        usage.data.output_tokens > profile.output
      )
        throw new GameError('invalid_provider_response')
      report.outcome = 'completed'
    } catch (error) {
      if (error instanceof GameError) failure = error
      else if (error instanceof OpenAI.APIError) {
        report.requestId ??= error.requestID ?? undefined
        if (error.status === 401 || error.status === 403) {
          report.terminal = true
          report.block = 'provider_auth'
          failure = new GameError('provider_auth')
        } else if (error.status === 429) {
          report.terminal = true
          report.retryAfter =
            retryTime(error.headers?.get('retry-after')) ?? Date.now() + 1000
          if (
            error.code === 'insufficient_quota' ||
            error.code === 'billing_hard_limit_reached'
          ) {
            report.block = 'provider_auth'
            failure = new GameError('provider_auth')
          } else failure = new GameError('provider_busy')
        }
      }
      failure ??= new GameError('temporary')
      report.outcome = failure.code
    } finally {
      clearTimeout(connect)
      clearTimeout(deadline)
      clearTimeout(idle)
      report.latencyMs = elapsed(started)
      finance.report(turn.attempt.campaignId, operationId, turn.owner, report)
    }
    if (failure) throw failure
    if (upstreamSignal.aborted) throw new GameError('temporary')
    return answer
  }

  return {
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
    hasVerifiedCounts: Boolean(counts || verify),
  }
}
