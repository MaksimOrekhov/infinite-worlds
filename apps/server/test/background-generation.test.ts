import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.ts'
import { campaignProfiles, loadAiConfig } from '../src/ai/config.ts'
import {
  backgroundRequest,
  requestDigest,
  tokenCountRequest,
} from '../src/ai/wire.ts'
import { usageSchema } from '../src/ai/pricing.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import {
  backgroundResponse,
  creatorEnvironment,
  offlineCampaignTransport,
  sampleBrief,
} from './creation-transport.ts'
import { workshop } from './generated-fixture.ts'

const model = campaignProfiles.generate.model
const responseId = 'resp_background_test'
const generate = 'iw_campaign_definition_v1'
const terms = 'Offline billing reconciliation evidence'
const tokenUsage = usageSchema.parse({
  input_tokens: 350,
  output_tokens: 120,
  total_tokens: 470,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 30 },
})
const settings = loadAiConfig(creatorEnvironment)
if (settings.mode !== 'openai')
  throw new Error('Expected offline OpenAI settings')
const { budget } = settings

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp> | undefined
const open = () => openCampaignStorage(databasePath, Date.now, true)
const db = <T>(fn: (value: ReturnType<typeof openMigratedDatabase>) => T) => {
  const connection = openMigratedDatabase(databasePath)
  try {
    return fn(connection)
  } finally {
    connection.close()
  }
}
const query = (sql: string, ...args: string[]) =>
  db((connection) => connection.prepare(sql).get(...args))
const submit = (key: string) =>
  app!.inject({
    method: 'POST',
    url: '/api/campaign-creations',
    payload: { idempotencyKey: key, brief: sampleBrief },
  })
const status = async (key: string) =>
  (await app!.inject('/api/campaign-creations/' + key)).json()
const recover = async (key: string) =>
  (
    await app!.inject({
      method: 'POST',
      url: '/api/campaign-creations/' + key + '/recover',
    })
  ).json()

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'iw-background-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
  vi.useFakeTimers({
    toFake: [
      'Date',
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
    await rm(directory, { force: true, recursive: true })
  }
})

function fixture(
  options: {
    start?: () => Response | Promise<Response>
    retrieve?: (n: number) => Response | Promise<Response>
    opening?: () => Response | Promise<Response>
  } = {},
) {
  const sent: { method: string; url: string; body: unknown }[] = []
  let gets = 0
  const foreground = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (!count && phase === generate)
        return (
          options.start?.() ??
          backgroundResponse(body.model, responseId, undefined, 'queued', null)
        )
      if (!count && phase === 'iw_opening_v1') return options.opening?.()
    },
  })
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const method = init?.method ?? 'GET'
    const route = String(url)
    sent.push({
      method,
      url: route,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    if (method === 'GET') {
      expect(new URL(route).pathname).toBe('/v1/responses/' + responseId)
      return (
        options.retrieve?.(++gets) ??
        backgroundResponse(model, responseId, workshop)
      )
    }
    return foreground.fetch(url, init)
  }
  app = buildApp(creatorEnvironment, { databasePath, aiTransport: { fetch } })
  return {
    sent,
    counts: () =>
      sent.filter(({ url }) => url.endsWith('/input_tokens')).length,
    posts: () =>
      sent.filter(
        ({ method, url }) => method === 'POST' && url.endsWith('/responses'),
      ).length,
    gets: () => gets,
  }
}

function persistDispatch(remember: boolean, cutoff = Date.now() + 420_000) {
  const storage = open()
  try {
    storage.finance.configure(budget)
    const key = randomUUID()
    const request = { idempotencyKey: key, brief: sampleBrief }
    let work!: ReturnType<typeof storage.finance.reserve>
    const started = storage.jobs.startCreation(request, 20_000, (attempt) => {
      work = storage.finance.reserve(
        attempt,
        campaignProfiles,
        ['generate', 'opening'],
        budget,
      )
    })
    if (started.kind !== 'started' || !('jobId' in work.attempt))
      throw new Error('Expected starter reservation')
    const body = backgroundRequest(campaignProfiles.generate, {
      brief: sampleBrief,
      variety: 'offline',
    })
    const token = storage.background.begin(
      { ...work, attempt: work.attempt },
      requestDigest(body),
      350,
      budget,
      cutoff,
    )
    if (remember) storage.background.remember(token, responseId, 'req_original')
    return { key, token, work }
  } finally {
    storage.close()
  }
}

it('attests the exact non-streaming request and handles a generation beyond the previous phase deadline', async () => {
  const begun = Date.now()
  const transport = fixture({
    retrieve: () =>
      Date.now() - begun <= 315_000
        ? backgroundResponse(model, responseId, undefined, 'in_progress', null)
        : backgroundResponse(model, responseId, workshop),
  })
  const key = randomUUID()
  expect((await submit(key)).statusCode).toBe(202)
  await vi.advanceTimersByTimeAsync(1)
  expect(await status(key)).toEqual({ status: 'pending', stage: 'queued' })
  const [count, post] = transport.sent
  expect(post.body).toMatchObject({
    model,
    reasoning: { effort: 'medium' },
    background: true,
    stream: false,
    store: false,
    service_tier: 'default',
    background_options: { completion_window: 'soonest' },
  })
  expect(count.body).toEqual(
    tokenCountRequest(post.body as ReturnType<typeof backgroundRequest>),
  )
  expect(count.body).not.toHaveProperty('background_options')
  expect(
    query(
      "SELECT request_digest FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({
    request_digest: requestDigest(
      post.body as ReturnType<typeof backgroundRequest>,
    ),
  })
  expect((await submit(key)).statusCode).toBe(202)
  await vi.advanceTimersByTimeAsync(305_000)
  expect(await status(key)).toEqual({ status: 'pending', stage: 'in_progress' })
  await vi.advanceTimersByTimeAsync(36_000)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(transport.posts()).toBe(2)
  expect(transport.counts()).toBe(2)
  expect(transport.gets()).toBeLessThan(50)
  expect(
    query(
      "SELECT billing_state, actual_nano, slot_held, provider_response_id FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({
    billing_state: 'settled',
    actual_nano: 1_900_000,
    slot_held: 0,
    provider_response_id: responseId,
  })
})

it('recovers an existing response after a transport loss and a restart without another generation or count', async () => {
  const first = fixture({
    retrieve: () => {
      throw new Error('transport dropped')
    },
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(2100)
  expect(first.gets()).toBe(1)
  expect(
    query(
      "SELECT provider_response_id, slot_held FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({
    provider_response_id: responseId,
    slot_held: 1,
  })
  await app!.close()
  const second = fixture({
    retrieve: () => backgroundResponse(model, responseId, workshop),
  })
  await app!.ready()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(first.posts()).toBe(1)
  expect(second.posts()).toBe(1) // Opening only.
  expect(second.counts()).toBe(1)
  expect(second.gets()).toBe(1)
})

it('preserves unknown exposure when the process loses the ID before committing it', async () => {
  const { key } = persistDispatch(false)
  await vi.advanceTimersByTimeAsync(21_000)
  const transport = fixture()
  await app!.ready()
  expect(await status(key)).toMatchObject({
    status: 'failed',
    recovery: 'reconcile',
  })
  expect((await submit(key)).statusCode).toBe(200)
  expect((await submit(randomUUID())).json()).toMatchObject({
    code: 'budget_exceeded',
  })
  expect(transport.sent).toEqual([])
  expect(
    query(
      "SELECT billing_state, actual_nano, slot_held, provider_response_id FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({
    billing_state: 'unknown',
    actual_nano: null,
    slot_held: 1,
    provider_response_id: null,
  })
})

it('refetches a terminal result missing its commit, fences the expired worker and keeps the original reserve', async () => {
  const { key, token } = persistDispatch(true)
  await vi.advanceTimersByTimeAsync(21_000)
  const storage = open()
  try {
    storage.finance.recover()
    expect(storage.finance.usage()).toMatchObject({ unknownCount: 0 })
    const newOwner = storage.background.claim(key, false)!
    expect(newOwner.fence).toBe(token.fence + 1)
    expect(() => storage.background.remember(token, responseId)).toThrow()
    expect(() =>
      storage.background.terminal(token, {
        outcome: 'completed',
        terminal: true,
        latencyMs: 1,
      }),
    ).toThrow()
    storage.background.park(newOwner, false)
  } finally {
    storage.close()
  }
  const transport = fixture({
    retrieve: () => backgroundResponse(model, responseId, workshop),
  })
  await app!.ready()
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(transport.gets()).toBe(1)
  expect((await submit(key)).json()).toMatchObject({ status: 'ready' })
  expect(transport.posts()).toBe(1)
})

it.each([false, true])(
  'validates a settled candidate or checkpoint offline after crash (checkpoint = %s)',
  async (checkpoint) => {
    const { key, token } = persistDispatch(true)
    const storage = open()
    try {
      storage.background.terminal(
        token,
        {
          outcome: 'completed',
          terminal: true,
          latencyMs: 1,
          model,
          tier: 'default',
          usage: tokenUsage,
          responseId,
        },
        undefined,
        workshop,
      )
      if (checkpoint) storage.background.checkpoint(token, workshop)
      expect(storage.finance.usage()).toMatchObject({
        confirmedNano: '1900000',
      })
    } finally {
      storage.close()
    }
    await vi.advanceTimersByTimeAsync(21_000)
    const transport = fixture()
    await app!.ready()
    await vi.advanceTimersByTimeAsync(10)
    expect(await status(key)).toMatchObject({ status: 'ready' })
    expect(transport.gets()).toBe(0)
    expect(transport.posts()).toBe(1)
    expect(
      query(
        "SELECT COUNT(*) AS n FROM ai_finance_audit a JOIN usage_records u USING (campaign_id, operation_id) WHERE u.operation = 'generate' AND a.event = 'settled'",
      ),
    ).toEqual({ n: 1 })
  },
)

it('never sends a second opening when the paid opening is lost before publication', async () => {
  const { key, token } = persistDispatch(true)
  const storage = open()
  try {
    storage.background.terminal(
      token,
      {
        outcome: 'completed',
        terminal: true,
        latencyMs: 1,
        model,
        tier: 'default',
        usage: tokenUsage,
        responseId,
      },
      undefined,
      workshop,
    )
    storage.background.checkpoint(token, workshop)
    const { work } = storage.background.get(token)
    const operationId = storage.finance.dispatch(
      work,
      'opening',
      'opening-digest',
      350,
      budget,
    )
    storage.finance.report(work.attempt.campaignId, operationId, work.owner, {
      outcome: 'completed',
      terminal: true,
      latencyMs: 1,
      model,
      tier: 'default',
      usage: tokenUsage,
    })
  } finally {
    storage.close()
  }
  await vi.advanceTimersByTimeAsync(21_000)
  const transport = fixture()
  await app!.ready()
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({
    status: 'failed',
    recovery: 'unavailable',
  })
  expect((await submit(key)).statusCode).toBe(200)
  expect(transport.sent).toEqual([])
  expect(query('SELECT sum(actual_nano) AS total FROM usage_records')).toEqual({
    total: 3_800_000,
  })
})

it.each([404, 410])(
  'keeps the reserve when retrieve returns %s',
  async (httpStatus) => {
    const transport = fixture({
      retrieve: () =>
        Response.json(
          {
            error: {
              code: 'not_found_error',
              message: 'private upstream detail',
            },
          },
          { status: httpStatus },
        ),
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await status(key)).toMatchObject({
      status: 'failed',
      recovery: 'reconcile',
      diagnostic: { reason: 'http_error' },
    })
    expect(JSON.stringify(await status(key))).not.toMatch(
      /resp_|req_|private upstream/u,
    )
    expect(
      query(
        "SELECT reserved_nano, billing_state, slot_held FROM usage_records WHERE operation='generate'",
      ),
    ).toMatchObject({
      reserved_nano: expect.any(Number),
      billing_state: 'unknown',
      slot_held: 1,
    })
    expect(transport.posts()).toBe(1)
  },
)

it.each(['failed', 'incomplete', 'cancelled'])(
  'settles usage for a terminal %s response without opening',
  async (terminal) => {
    const transport = fixture({
      retrieve: () =>
        backgroundResponse(model, responseId, undefined, terminal),
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await status(key)).toMatchObject({
      status: 'failed',
      recovery: 'unavailable',
    })
    expect(
      query(
        "SELECT actual_nano, billing_state, slot_held FROM usage_records WHERE operation = 'generate'",
      ),
    ).toEqual({
      actual_nano: 1_900_000,
      billing_state: 'settled',
      slot_held: 0,
    })
    expect(transport.posts()).toBe(1)
  },
)

it.each(['response ID', 'model', 'tier'])(
  'stops new dispatches on unexpected %s',
  async (field) => {
    const transport = fixture({
      retrieve: async () => {
        const response = await backgroundResponse(
          model,
          responseId,
          workshop,
        ).json()
        if (field === 'response ID') response.id = 'resp_different'
        if (field === 'model') response.model = 'gpt-6.1-terra'
        if (field === 'tier') response.service_tier = 'flex'
        return Response.json(response)
      },
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await status(key)).toMatchObject({ status: 'failed' })
    expect((await submit(randomUUID())).json()).toMatchObject({
      code: 'budget_exceeded',
    })
    expect(transport.counts()).toBe(1)
    expect(transport.posts()).toBe(1)
    expect(query('SELECT blocked FROM ai_budget')).toEqual({
      blocked: 'reconciliation',
    })
    if (field === 'response ID')
      expect(
        query(
          "SELECT billing_state, provider_response_id, slot_held FROM usage_records WHERE operation = 'generate'",
        ),
      ).toEqual({
        billing_state: 'unknown',
        provider_response_id: responseId,
        slot_held: 1,
      })
  },
)

it('bounds manual GET across clicks using the original cutoff and never resends generation', async () => {
  const { key } = persistDispatch(true, Date.now() + 1000)
  await vi.advanceTimersByTimeAsync(21_000)
  const transport = fixture({
    retrieve: () =>
      backgroundResponse(model, responseId, undefined, 'in_progress', null),
  })
  await app!.ready()
  expect(await status(key)).toMatchObject({ recovery: 'recover_background' })
  for (let i = 0; i < 8; i++) {
    await Promise.all([recover(key), recover(key)])
    await vi.advanceTimersByTimeAsync(16_000)
    expect(transport.gets()).toBe(i + 1)
  }
  await recover(key)
  expect(transport.gets()).toBe(8)
  expect(transport.posts()).toBe(0)
  await vi.advanceTimersByTimeAsync(410_000)
  expect(await status(key)).toMatchObject({ recovery: 'reconcile' })
  expect(
    query(
      "SELECT billing_state, slot_held FROM usage_records WHERE operation='generate'",
    ),
  ).toEqual({
    billing_state: 'unknown',
    slot_held: 1,
  })
})

it('caches a terminal definition after the automatic deadline and resumes from opening on request', async () => {
  const { key } = persistDispatch(true, Date.now() + 1000)
  await vi.advanceTimersByTimeAsync(21_000)
  const transport = fixture({
    retrieve: () => backgroundResponse(model, responseId, workshop),
  })
  await app!.ready()
  await recover(key)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({
    status: 'failed',
    recovery: 'resume_opening',
  })
  expect(transport.posts()).toBe(0)
  expect(transport.counts()).toBe(0)
  expect((await submit(key)).json()).toEqual({
    status: 'pending',
    stage: 'opening',
  })
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(transport.gets()).toBe(1)
  expect(transport.posts()).toBe(1)
})

it('settles invalid campaign JSON with usage and omits the private definition from the response', async () => {
  const transport = fixture({
    start: () =>
      backgroundResponse(model, responseId, 'private invalid definition'),
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({
    status: 'failed',
    recovery: 'unavailable',
  })
  expect(JSON.stringify(await status(key))).not.toContain('private')
  expect(
    query(
      "SELECT actual_nano, billing_state FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({
    actual_nano: 1_900_000,
    billing_state: 'settled',
  })
  expect(transport.posts()).toBe(1)
})

it('admits only a named unknown with explicit risk, preserves its full reserve and blocks on a new zero-reserve unknown', async () => {
  const original = persistDispatch(false)
  await vi.advanceTimersByTimeAsync(21_000)
  const storage = open()
  try {
    storage.finance.recover()
    const part = original.work.reservations.find(
      ({ phase }) => phase === 'generate',
    )!
    const get = () =>
      query(
        'SELECT billing_state, actual_nano, reserved_nano, slot_held FROM usage_records WHERE operation_id = ?',
        part.operationId,
      )
    const before = get() as { reserved_nano: number }
    const reserved = BigInt(before.reserved_nano)
    expect(() =>
      storage.finance.allowUnknown(part.operationId, reserved, terms, false),
    ).toThrow()
    expect(() =>
      storage.finance.allowUnknown(
        part.operationId,
        reserved + 1n,
        terms,
        true,
      ),
    ).toThrow()
    expect(
      storage.finance.allowUnknown(part.operationId, reserved, terms, true),
    ).toBe(true)
    expect(
      storage.finance.allowUnknown(part.operationId, reserved, terms, true),
    ).toBe(false)
    expect(get()).toEqual(before)
    expect(storage.finance.usage(undefined, budget)).toMatchObject({
      unknownCount: 1,
      acceptedUnknownCount: 1,
      unknownNano: reserved.toString(),
      blocked: null,
    })
    const benchmark = openCampaignStorage(databasePath)
    try {
      expect(benchmark.finance.hasBlockingUnknown()).toBe(true)
    } finally {
      benchmark.close()
    }
    const next = persistDispatch(false)
    const second = next.work.reservations.find(
      ({ phase }) => phase === 'generate',
    )!
    await vi.advanceTimersByTimeAsync(21_000)
    storage.finance.recover()
    db((connection) =>
      connection
        .prepare(
          'UPDATE usage_records SET reserved_nano = 0 WHERE operation_id = ?',
        )
        .run(second.operationId),
    )
    expect(storage.finance.hasBlockingUnknown()).toBe(true)
    expect(() => persistDispatch(false)).toThrow('budget_exceeded')
    const observation = {
      outcome: 'completed',
      terminal: true,
      latencyMs: 1,
      model,
      tier: 'default',
      usage: tokenUsage,
    }
    expect(
      storage.finance.report(
        original.work.attempt.campaignId,
        part.operationId,
        original.work.owner,
        observation,
      ),
    ).toBe(true)
    expect(
      storage.finance.report(
        original.work.attempt.campaignId,
        part.operationId,
        original.work.owner,
        observation,
      ),
    ).toBe(false)
    expect(() =>
      storage.finance.report(
        original.work.attempt.campaignId,
        part.operationId,
        original.work.owner,
        {
          ...observation,
          usage: { ...tokenUsage, output_tokens: 121, total_tokens: 471 },
        },
      ),
    ).toThrow()
    expect(get()).toMatchObject({
      billing_state: 'settled',
      actual_nano: 1_900_000,
      slot_held: 0,
    })
    expect(query('SELECT blocked FROM ai_budget')).toEqual({
      blocked: 'reconciliation',
    })
    expect(storage.finance.usage()).toMatchObject({
      confirmedNano: '1900000',
      unknownCount: 1,
    })
    expect(
      query(
        'SELECT COUNT(*) AS n FROM billing_exceptions WHERE resolved_at IS NOT NULL',
      ),
    ).toEqual({ n: 1 })
  } finally {
    storage.close()
  }
})

it('holds the retained reserve against application limits and locks on a verified overrun', async () => {
  const original = persistDispatch(false)
  await vi.advanceTimersByTimeAsync(21_000)
  const storage = open()
  try {
    storage.finance.recover()
    const part = original.work.reservations.find(
      ({ phase }) => phase === 'generate',
    )!
    const reserved = BigInt(storage.finance.usage().unknownNano)
    storage.finance.allowUnknown(part.operationId, reserved, terms, true)
    const limited = { ...budget, application: 150_000_000n }
    storage.finance.configure(limited, 'Offline test for retained budget')
    expect(() =>
      storage.jobs.startCreation(
        { idempotencyKey: randomUUID(), brief: sampleBrief },
        20_000,
        (attempt) =>
          storage.finance.reserve(
            attempt,
            campaignProfiles,
            ['generate', 'opening'],
            limited,
          ),
      ),
    ).toThrow('budget_exceeded')
    storage.finance.reconcile(
      original.work.attempt.campaignId,
      part.operationId,
      reserved + 1n,
      terms,
    )
    expect(storage.finance.usage(undefined, limited)).toMatchObject({
      confirmedNano: (reserved + 1n).toString(),
      unknownNano: '0',
      blocked: 'reconciliation',
    })
    expect(
      query(
        'SELECT COUNT(*) AS n FROM billing_exceptions WHERE resolved_at IS NULL',
      ),
    ).toEqual({ n: 0 })
  } finally {
    storage.close()
  }
})
