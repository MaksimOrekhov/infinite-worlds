import { setTimeout as sleep } from 'node:timers/promises'
import OpenAI from 'openai'
import {
  isModel,
  priceUsage,
  usageSchema,
  usageFundingViolation,
} from '../ai/pricing.ts'
import {
  providerRequestId,
  providerResponseId,
} from '../ai/creation-diagnostics.ts'
import { tokenCountRequest } from '../ai/wire.ts'
import {
  digest,
  type Inherited,
  type MasterLedger,
  type Step,
} from './game-master-ledger.ts'
import {
  autoPollMs,
  candidateBytes,
  inputCeiling,
  masterRequest,
  outputCeiling,
  readCandidate,
  recoverMs,
  requestBytes,
  reservationNano,
  sol,
  type Phase,
  type PublicScene,
} from './game-master-wire.ts'

const getTimeoutMs = 15_000
const envelopeBytes = 16 * 1024 * 1024
type Fetch = NonNullable<ConstructorParameters<typeof OpenAI>[0]>['fetch']
type Message = OpenAI.Responses.Response

function limitedBody(response: Response, maxBytes: number) {
  if (!response.body) return response
  let bytes = 0
  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.byteLength
          if (bytes > maxBytes) throw new Error('response_byte_limit')
          controller.enqueue(chunk)
        },
      }),
    ),
    {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    },
  )
}

function providerError(error: unknown) {
  return error instanceof OpenAI.APIError && typeof error.status === 'number'
    ? 'http_' + error.status
    : 'transport'
}

function retryAt(error: unknown, now: number) {
  if (!(error instanceof OpenAI.APIError)) return now
  const value = error.headers?.get('retry-after')
  if (!value) return now
  const seconds = Number(value)
  const time = Number.isFinite(seconds)
    ? now + seconds * 1000
    : Date.parse(value)
  return Number.isSafeInteger(time) ? Math.max(now, time) : now
}

export function createGameMaster(options: {
  ledger: MasterLedger
  apiKey: string
  inherited: () => Inherited
  pin: (sessionId: string) => void
  signal: AbortSignal
  fetch?: Fetch
  now?: () => number
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  warn?: (notice: string) => void
}) {
  const { ledger, signal } = options
  const now = options.now ?? Date.now
  const wait =
    options.wait ?? ((ms, signal) => sleep(ms, undefined, { signal }))
  const fetch = options.fetch ?? globalThis.fetch
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: 'https://api.openai.com/v1',
    organization: null,
    project: null,
    maxRetries: 0,
    logLevel: 'off',
    fetch: async (url, init) => {
      if (!options.fetch && (process.env.CI || process.env.VITEST))
        throw new Error('live_disabled_in_tests')
      const response = await fetch(url, { ...init, redirect: 'error' })
      return limitedBody(
        response,
        String(url).endsWith('/input_tokens') ? 65_536 : envelopeBytes,
      )
    },
  })

  const latest = () => ledger.latest()
  function publicHistory() {
    return ledger
      .steps()
      .flatMap(({ n, public_scene, action, state }) =>
        state === 'published' && public_scene
          ? [{ n, action, scene: JSON.parse(public_scene) as PublicScene }]
          : [],
      )
  }
  function request(phase: Phase, action: string | null) {
    const { brief } = ledger.session()!
    if (phase === 'bible') return masterRequest(phase, { brief })
    const steps = ledger.steps().filter(({ state }) => state === 'published')
    return masterRequest(phase, {
      brief,
      bible: steps[0]?.private_state,
      history: publicHistory(),
      storyState: steps.length > 1 ? steps.at(-1)?.private_state : undefined,
      action,
    })
  }
  function observe(step: Step, message: Message) {
    if (message.id !== step.response_id) {
      ledger.finish(step.n, {
        state: 'unknown',
        diagnostic: 'response_id_mismatch',
      })
      return
    }
    const { model, service_tier: tier, status } = message
    if (status === 'queued' || status === 'in_progress') {
      if (model !== sol || (tier != null && tier !== 'default'))
        ledger.finish(step.n, {
          state: 'unknown',
          diagnostic: 'remote_model_or_tier',
        })
      else ledger.waiting(step.n, status)
      return
    }
    if (
      !status ||
      !['completed', 'failed', 'cancelled', 'incomplete'].includes(status)
    ) {
      ledger.finish(step.n, {
        state: 'unknown',
        diagnostic: 'unexpected_status',
      })
      return
    }
    // Keep the entire bounded model output, even on financial or schema rejection.
    const raw = JSON.stringify(message.output ?? null)
    const output = Buffer.byteLength(raw) <= candidateBytes ? raw : undefined
    const usage = usageSchema.safeParse(message.usage).data
    const terminal = {
      raw: output,
      terminal: status,
      usage: usage && JSON.stringify(usage),
    }
    if (
      !usage ||
      tier !== 'default' ||
      typeof model !== 'string' ||
      !isModel(model)
    ) {
      ledger.finish(step.n, {
        ...terminal,
        state: 'unknown',
        diagnostic: !usage
          ? 'usage_missing_or_invalid'
          : 'unpriced_model_or_tier',
      })
      return
    }
    const actual = priceUsage(model, usage)
    const calculation = usageFundingViolation(model, usage, {
      inputCeiling,
      outputCeiling,
      reservedNano: reservationNano,
    })
    const diagnostic =
      (model !== sol ? 'model_mismatch' : calculation) ??
      (usage.input_tokens_details.cache_write_tokens_details?.ttl_12h_tokens
        ? 'cache_policy'
        : undefined) ??
      (status !== 'completed'
        ? status
        : output === undefined
          ? 'result_byte_limit'
          : message.error
            ? 'provider_error'
            : undefined)
    ledger.finish(step.n, {
      ...terminal,
      actual,
      diagnostic,
      state: diagnostic ? 'rejected' : 'paid',
    })
  }

  async function send(step: Step) {
    const body = request(step.phase, step.action)
    if (digest(body) !== step.digest) {
      ledger.cancelPreflight(step.n, 'request_digest_mismatch')
      return
    }
    if (Buffer.byteLength(JSON.stringify(body)) > requestBytes) {
      ledger.cancelPreflight(step.n, 'request_byte_limit')
      return
    }
    let count: number
    try {
      const result = await client.responses.inputTokens.count(
        tokenCountRequest(body),
        {
          signal,
          timeout: getTimeoutMs,
          maxRetries: 0,
        },
      )
      count = result.input_tokens
    } catch (error) {
      ledger.cancelPreflight(step.n, 'count_' + providerError(error))
      return
    }
    if (!Number.isSafeInteger(count) || count <= 0 || count > inputCeiling) {
      ledger.cancelPreflight(
        step.n,
        count > inputCeiling ? 'input_ceiling' : 'count_invalid',
      )
      return
    }
    if (count >= inputCeiling * 0.9)
      options.warn?.(
        `Контекст занял ${count} из ${inputCeiling} токенов. История сохранена целиком.`,
      )
    signal.throwIfAborted()
    ledger.assertInherited(options.inherited())
    options.pin(ledger.session()!.id)
    ledger.dispatch(step.n, count, now())
    let result: { data: Message; request_id?: string | null }
    try {
      result = await client.responses
        .create(body, {
          signal,
          timeout: getTimeoutMs,
          maxRetries: 0,
          headers: { 'X-Client-Request-Id': step.operation_id },
        })
        .withResponse()
    } catch (error) {
      ledger.finish(step.n, {
        state: 'unknown',
        diagnostic: providerError(error),
      })
      return
    }
    const id = providerResponseId(result.data.id)
    if (!id) {
      ledger.finish(step.n, {
        state: 'unknown',
        diagnostic: 'response_id_missing',
      })
      return
    }
    ledger.remember(step.n, id, providerRequestId(result.request_id) ?? null)
    observe(latest()!, result.data)
  }

  async function poll(allowManual: boolean) {
    const current = latest()!
    const sentAt = current.sent_at!
    const manual = allowManual && now() >= sentAt + autoPollMs
    const cutoff = sentAt + (manual ? recoverMs : autoPollMs)
    while (!signal.aborted) {
      const step = latest()!
      if (step.state !== 'remote') return
      if (now() >= sentAt + recoverMs) {
        ledger.finish(step.n, {
          state: 'unknown',
          diagnostic: 'recovery_window_elapsed',
        })
        return
      }
      if (now() >= cutoff || (manual && step.manual_polls >= 4)) return
      if (step.next_poll_at > now()) {
        await wait(Math.min(step.next_poll_at, cutoff) - now(), signal)
        continue
      }
      ledger.assertInherited(options.inherited())
      ledger.poll(
        step.n,
        manual,
        now() + Math.min(15_000, 2_000 * 2 ** (step.auto_polls + 1)),
      )
      let result: Message
      try {
        const timeout = Math.min(getTimeoutMs, cutoff - now())
        result = await client.responses.retrieve(
          step.response_id!,
          { stream: false },
          {
            signal: AbortSignal.any([
              signal,
              AbortSignal.timeout(Math.max(1, timeout)),
            ]),
            timeout: Math.max(1, timeout),
            maxRetries: 0,
          },
        )
      } catch (error) {
        if (
          error instanceof OpenAI.APIError &&
          (error.status === 404 || error.status === 410)
        )
          ledger.finish(step.n, {
            state: 'unknown',
            diagnostic: 'response_unavailable',
          })
        else ledger.pause(step.n, providerError(error), retryAt(error, now()))
        return
      }
      observe(step, result)
      if (manual) return
    }
  }

  async function drive(allowManual: boolean) {
    const step = latest()
    if (!step) return
    if (step.state === 'dispatching') {
      ledger.finish(step.n, {
        state: 'unknown',
        diagnostic: 'post_interrupted_without_response_id',
      })
      return
    }
    if (step.state === 'reserved') await send(step)
    if (latest()?.state === 'remote') await poll(allowManual)
    const paid = latest()
    if (paid?.state === 'paid') {
      let candidate: ReturnType<typeof readCandidate>
      try {
        if (!paid.raw || Buffer.byteLength(paid.raw) > candidateBytes)
          throw new Error('stored_candidate_missing')
        candidate = readCandidate(paid.phase, paid.raw)
      } catch {
        ledger.reject(paid.n, 'candidate_schema')
        return
      }
      if ('bible' in candidate) ledger.publish(paid.n, null, candidate.bible)
      else ledger.publish(paid.n, candidate.scene, candidate.storyState)
    }
  }

  return {
    publicHistory,
    approveOpening: () => ledger.approveOpening(),
    async resume() {
      ledger.assertInherited(options.inherited())
      await drive(true)
    },
    async play(phase: Phase, action: string | null = null) {
      if (publicHistory().at(-1)?.scene.complete)
        throw new Error('История уже завершена.')
      ledger.assertInherited(options.inherited())
      ledger.begin(phase, action, digest(request(phase, action)))
      await drive(false)
    },
  }
}
