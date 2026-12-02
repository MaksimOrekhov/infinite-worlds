import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import {
  creatorEnvironment,
  offlineCampaignTransport,
  ResponseSse,
  sampleBrief,
} from './creation-transport.ts'
import { workshop } from './generated-fixture.ts'

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp> | undefined
const secret = 'fixture-private-payload-sk-example'
const generation = 'iw_campaign_definition_v1'
const opening = 'iw_opening_v1'

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-timeouts-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
  vi.useFakeTimers({
    toFake: [
      'Date',
      'performance',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
    ],
  })
})
afterEach(async () => {
  try {
    await app?.close()
  } finally {
    app = undefined
    vi.useRealTimers()
    await rm(directory, { recursive: true, force: true })
  }
})

const start = (key: string) =>
  app!.inject({
    method: 'POST',
    url: '/api/campaign-creations',
    payload: { idempotencyKey: key, brief: sampleBrief },
  })
const status = (key: string) =>
  app!
    .inject('/api/campaign-creations/' + key)
    .then((response) => response.json())
const usage = () =>
  app!.inject('/api/usage').then((response) => response.json())

function withDatabase<T>(
  read: (db: ReturnType<typeof openMigratedDatabase>) => T,
) {
  const db = openMigratedDatabase(databasePath)
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function event(type: string, value: Record<string, unknown> = {}) {
  return (
    'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...value }) + '\n\n'
  )
}

function stream(
  signal: AbortSignal | undefined,
  options: {
    progress?: number[]
    end?: { after: number; body: string }
    breakAt?: number
  } = {},
) {
  const timers: ReturnType<typeof setTimeout>[] = []
  const cancel = () => {
    for (const timer of timers) clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
  let abort: () => void
  const bytes = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (body: string) => controller.enqueue(bytes.encode(body))
        abort = () => {
          cancel()
          controller.error(new DOMException('Aborted', 'AbortError'))
        }
        signal?.addEventListener('abort', abort, { once: true })
        send(event('response.created', { response: { id: 'resp_controlled' } }))
        for (const time of options.progress ?? [])
          timers.push(
            setTimeout(
              () => send(event('response.output_text.delta', { delta: ' ' })),
              time,
            ),
          )
        if (options.end) {
          const end = options.end
          timers.push(
            setTimeout(() => {
              send(end.body)
              cancel()
              controller.close()
            }, end.after),
          )
        }
        if (options.breakAt !== undefined)
          timers.push(
            setTimeout(() => {
              cancel()
              controller.error(new Error(secret))
            }, options.breakAt),
          )
      },
      cancel,
    }),
    {
      headers: {
        'content-type': 'text/event-stream',
        'x-request-id': 'req_controlled',
      },
    },
  )
}

function pendingHeaders(signal?: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

function diagnosticRows() {
  return withDatabase((db) =>
    db
      .prepare(
        "SELECT detail FROM ai_finance_audit WHERE event = 'creation_failure' ORDER BY id",
      )
      .pluck()
      .all()
      .map((row) => JSON.parse(String(row))),
  )
}

it('keeps a lease and one provider call across a healthy 200-second stream, duplicate POST and status recovery', async () => {
  const transport = offlineCampaignTransport({
    async intercept(phase, count, body, signal) {
      if (phase === generation && !count)
        return stream(signal, {
          progress: [40_000, 95_000, 150_000],
          end: {
            after: 200_000,
            body: await ResponseSse(body.model, workshop).text(),
          },
        })
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch, foregroundGeneratorFixture: true },
  })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await vi.waitFor(() => expect(transport.calls).toHaveLength(2))
  await vi.advanceTimersByTimeAsync(125_000)
  expect(await status(key)).toEqual({ status: 'pending', stage: 'generating' })
  expect((await start(key)).json()).toEqual({
    status: 'pending',
    stage: 'generating',
  })
  const lease = withDatabase((db) =>
    db
      .prepare('SELECT lease_until FROM campaign_jobs WHERE id = ?')
      .pluck()
      .get(key),
  )
  expect(Number(lease)).toBeGreaterThan(Date.now())
  expect(transport.calls).toHaveLength(2)
  expect(await usage()).toMatchObject({
    reservedNano: '133120000',
    unknownCount: 0,
  })
  await vi.advanceTimersByTimeAsync(80_000)
  await vi.waitFor(async () =>
    expect(await status(key)).toMatchObject({ status: 'ready' }),
  )
  expect(transport.calls.map(({ phase, count }) => [phase, count])).toEqual([
    [generation, true],
    [generation, false],
    [opening, true],
    [opening, false],
  ])
  expect(await usage()).toMatchObject({
    confirmedNano: '3800000',
    reservedNano: '0',
    unknownCount: 0,
  })
  expect(diagnosticRows()).toEqual([])
})

it.each([
  { reason: 'connect_timeout', elapsed: 5_000 },
  { reason: 'idle_timeout', elapsed: 90_000 },
  { reason: 'phase_deadline', elapsed: 300_000 },
  { reason: 'job_deadline', elapsed: 5_000 },
  { reason: 'transport', elapsed: 1_000 },
] as const)(
  'records $reason without charging another operation or exposing stream contents',
  async ({ reason, elapsed }) => {
    let jump = 0
    const transport = offlineCampaignTransport({
      async intercept(phase, count, _body, signal) {
        if (phase !== generation || count) return
        if (reason === 'connect_timeout') return pendingHeaders(signal)
        if (reason === 'phase_deadline')
          return stream(signal, {
            progress: [60_000, 120_000, 180_000, 240_000, 299_000],
          })
        return stream(signal, {
          breakAt: reason === 'transport' ? elapsed : undefined,
        })
      },
    })
    app = buildApp(creatorEnvironment, {
      databasePath,
      clock: () => Date.now() + jump,
      aiTransport: { fetch: transport.fetch, foregroundGeneratorFixture: true },
    })
    const key = randomUUID()
    expect((await start(key)).statusCode).toBe(202)
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2))
    if (reason === 'job_deadline') jump = 420_000
    if (reason !== 'job_deadline') {
      await vi.advanceTimersByTimeAsync(elapsed - 1_000)
      expect(await status(key)).toMatchObject({ status: 'pending' })
      await vi.advanceTimersByTimeAsync(1_100)
    } else await vi.advanceTimersByTimeAsync(elapsed + 100)
    const failed = await status(key)
    expect(failed).toMatchObject({
      status: 'failed',
      error: { retryable: false },
      diagnostic: { phase: 'generate', step: 'response', reason },
      recovery: 'reconcile',
    })
    const details = diagnosticRows()
    expect(details).toEqual([
      expect.objectContaining({
        reason,
        terminal: false,
        usageReceived: false,
      }),
    ])
    if (reason !== 'connect_timeout')
      expect(details[0]).toMatchObject({
        httpStatus: 200,
        requestId: 'req_controlled',
        responseId: 'resp_controlled',
      })
    expect(JSON.stringify(failed)).not.toContain('resp_controlled')
    expect(JSON.stringify(details)).not.toContain(secret)
    const generator = withDatabase((db) =>
      db
        .prepare(
          "SELECT billing_state, provider_response_id, slot_held FROM usage_records WHERE operation='generate'",
        )
        .get(),
    )
    expect(generator).toEqual({
      billing_state: 'unknown',
      provider_response_id: null,
      slot_held: 1,
    })
    expect(await usage()).toMatchObject({
      confirmedNano: '0',
      reservedNano: '0',
      unknownCount: 1,
      unknownNano: '102400000',
    })
    expect((await start(key)).json()).toEqual(failed)
    expect((await start(randomUUID())).json()).toMatchObject({
      code: 'budget_exceeded',
    })
    expect(transport.calls).toHaveLength(2)
  },
)

it.each(['http_error', 'provider_terminal'] as const)(
  'distinguishes %s and stores only allowlisted provider fields',
  async (reason) => {
    const transport = offlineCampaignTransport({
      async intercept(phase, count, body, signal) {
        if (phase !== generation || count) return
        if (reason === 'http_error')
          return Response.json(
            { error: { code: 'server_error', type: secret, message: secret } },
            { status: 503, headers: { 'x-request-id': 'req_controlled' } },
          )
        return stream(signal, {
          end: {
            after: 100,
            body: event('response.failed', {
              response: {
                id: 'resp_controlled',
                status: 'failed',
                model: body.model,
                service_tier: 'default',
                usage: null,
                output: [],
                error: { code: 'server_error', message: secret },
              },
            }),
          },
        })
      },
    })
    app = buildApp(creatorEnvironment, {
      databasePath,
      aiTransport: { fetch: transport.fetch, foregroundGeneratorFixture: true },
    })
    const key = randomUUID()
    expect((await start(key)).statusCode).toBe(202)
    await vi.advanceTimersByTimeAsync(200)
    await vi.waitFor(async () =>
      expect(await status(key)).toMatchObject({
        status: 'failed',
        diagnostic: { reason },
        recovery: 'reconcile',
      }),
    )
    const details = diagnosticRows()
    expect(details).toHaveLength(1)
    expect(details[0]).toMatchObject({
      requestId: 'req_controlled',
      errorCode: 'server_error',
      httpStatus: reason === 'http_error' ? 503 : 200,
      reason,
      terminal: reason === 'provider_terminal',
      usageReceived: false,
    })
    expect(details[0].errorType).toBeUndefined()
    expect(JSON.stringify(details)).not.toContain(secret)
    expect(transport.calls).toHaveLength(2)
  },
)

it('keeps the validated checkpoint and resumes only an unsent scene after a count timeout and restart', async () => {
  const first = offlineCampaignTransport({
    async intercept(phase, count, _body, signal) {
      if (phase === opening && count) return pendingHeaders(signal)
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: first.fetch, foregroundGeneratorFixture: true },
  })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await vi.waitFor(() => expect(first.calls).toHaveLength(3))
  await vi.advanceTimersByTimeAsync(5_100)
  expect(await status(key)).toMatchObject({
    status: 'failed',
    error: { retryable: true },
    diagnostic: { phase: 'opening', step: 'count', reason: 'connect_timeout' },
    recovery: 'resume_opening',
  })
  expect(
    withDatabase((db) =>
      db
        .prepare(
          'SELECT checkpoint_json IS NOT NULL FROM campaign_jobs WHERE id = ?',
        )
        .pluck()
        .get(key),
    ),
  ).toBe(1)
  expect(await usage()).toMatchObject({
    confirmedNano: '1900000',
    reservedNano: '0',
    unknownCount: 0,
  })
  await app.close()
  const next = offlineCampaignTransport()
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: next.fetch, foregroundGeneratorFixture: true },
  })
  expect(await status(key)).toMatchObject({ recovery: 'resume_opening' })
  expect(next.calls).toEqual([])
  expect((await start(key)).json()).toEqual({
    status: 'pending',
    stage: 'opening',
  })
  await vi.waitFor(async () =>
    expect(await status(key)).toMatchObject({ status: 'ready' }),
  )
  expect(next.calls.map(({ phase, count }) => [phase, count])).toEqual([
    [opening, true],
    [opening, false],
  ])
})

it('records shutdown and suppresses duplicate paid work after restart', async () => {
  const first = offlineCampaignTransport({
    async intercept(phase, count, _body, signal) {
      if (phase === generation && !count) return stream(signal)
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: first.fetch, foregroundGeneratorFixture: true },
  })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await vi.waitFor(() => expect(first.calls).toHaveLength(2))
  await app.close()
  const next = offlineCampaignTransport()
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: next.fetch, foregroundGeneratorFixture: true },
  })
  const failed = await status(key)
  expect(failed).toMatchObject({
    status: 'failed',
    error: { code: 'interrupted', retryable: false },
    diagnostic: { phase: 'generate', reason: 'server_shutdown' },
    recovery: 'reconcile',
  })
  expect((await start(key)).json()).toEqual(failed)
  expect((await start(randomUUID())).json()).toMatchObject({
    code: 'budget_exceeded',
  })
  expect(next.calls).toEqual([])
  expect(await usage()).toMatchObject({ unknownCount: 1, reservedNano: '0' })
})

it('drops malformed count data from the audit and offers safe resubmission before dispatch', async () => {
  const transport = offlineCampaignTransport({
    async intercept(phase, count) {
      if (phase === generation && count)
        return Response.json(
          {
            object: 'response.input_tokens',
            input_tokens: { private: secret },
          },
          { headers: { 'x-request-id': 'req_count' } },
        )
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch, foregroundGeneratorFixture: true },
  })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await vi.waitFor(async () =>
    expect(await status(key)).toMatchObject({
      status: 'failed',
      error: { retryable: true },
      diagnostic: {
        phase: 'generate',
        step: 'count',
        reason: 'invalid_response',
      },
      recovery: 'resubmit',
    }),
  )
  const details = withDatabase((db) =>
    db.prepare('SELECT detail FROM ai_finance_audit').pluck().all(),
  )
  expect(JSON.stringify(details)).not.toContain(secret)
  expect(diagnosticRows()).toEqual([
    expect.objectContaining({ httpStatus: 200, requestId: 'req_count' }),
  ])
  expect(await usage()).toMatchObject({
    confirmedNano: '0',
    reservedNano: '0',
    unknownCount: 0,
  })
  expect(transport.calls).toHaveLength(1)
  expect(transport.calls[0].count).toBe(true)
})
