import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.ts'
import {
  visualPassportSchema,
  visualVariants,
} from '@infinite-worlds/contracts'
import {
  campaignProfiles,
  loadAiConfig,
  qualityProfiles,
} from '../src/ai/config.ts'
import {
  backgroundRequest,
  requestDigest,
  tokenCountRequest,
} from '../src/ai/wire.ts'
import { maximumCost, usageSchema } from '../src/ai/pricing.ts'
import { normalizeCampaignCandidate } from '../src/game/campaign-definition.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import {
  backupDatabase,
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import {
  backgroundResponse,
  creatorEnvironment,
  offlineCampaignTransport,
  type OfflineBody,
  qualityEnvironment,
  ResponseSse,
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
    environment?: NodeJS.ProcessEnv
    count?: (phase: string) => Response | undefined
    start?: () => Response | Promise<Response>
    retrieve?: (n: number) => Response | Promise<Response>
    opening?: (body: OfflineBody) => Response | Promise<Response>
  } = {},
) {
  const sent: { method: string; url: string; body: unknown }[] = []
  let gets = 0
  const foreground = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (count) return options.count?.(phase)
      if (phase === generate)
        return (
          options.start?.() ??
          backgroundResponse(body.model, responseId, undefined, 'queued', null)
        )
      if (phase === 'iw_opening_v1') return options.opening?.(body)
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
  app = buildApp(
    { ...creatorEnvironment, ...options.environment },
    {
      databasePath,
      aiTransport: { fetch },
    },
  )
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
    retrieve: () =>
      backgroundResponse(model, responseId, workshop, 'completed', {
        ...tokenUsage,
        input_tokens: 361,
        total_tokens: 481,
      }),
  })
  await app!.ready()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(first.posts()).toBe(1)
  expect(second.posts()).toBe(1) // Opening only.
  expect(second.counts()).toBe(1)
  expect(second.gets()).toBe(1)
  expect(
    query(
      "SELECT detail FROM ai_finance_audit WHERE event = 'input_count_delta'",
    ),
  ).toEqual({
    detail: JSON.stringify({
      verifiedInputCount: 350,
      fundedInputCeiling: 8192,
      actualInputTokens: 361,
      delta: 11,
    }),
  })
})

it('fully funds all five phases of the fixed Quality First profile', () => {
  const config = loadAiConfig(qualityEnvironment)
  expect(config).toMatchObject({
    mode: 'openai',
    qualityFirst: true,
    budget: {
      request: 92160000n,
      turn: 122880000n,
      work: {
        generate: 286720000n,
        opening: 61440000n,
        creation: 348160000n,
        direct: 71680000n,
        director: 143360000n,
      },
      concurrency: 1,
      maxAttempts: 1,
    },
  })
  expect(qualityProfiles).toEqual({
    generate: { model, effort: 'medium', input: 16384, output: 24576 },
    opening: { model, effort: 'low', input: 8192, output: 4096 },
    interpret: {
      model: 'gpt-6.1-terra',
      effort: 'low',
      input: 12288,
      output: 3072,
    },
    narrate: { model, effort: 'low', input: 12288, output: 6144 },
    direct: { model, effort: 'low', input: 12288, output: 4096 },
  })
  expect(
    Object.values(qualityProfiles).map(({ model, input, output }) =>
      maximumCost(model, input, output),
    ),
  ).toEqual([286720000n, 61440000n, 30720000n, 92160000n, 71680000n])
})

it('recovers a long Quality First generation and a 192 KiB candidate with Pilot selected at restart', async () => {
  const first = fixture({
    environment: qualityEnvironment,
    retrieve: () =>
      backgroundResponse(model, responseId, undefined, 'in_progress', null),
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(1)
  expect(first.sent[1].body).toMatchObject({ max_output_tokens: 24576 })
  expect(
    query(`
      SELECT g.quality_first, g.candidate_limit_bytes,
        g.deadline_at - j.created_at AS creation_ms,
        g.auto_deadline_at - u.sent_at AS polling_ms,
        g.recover_until - u.sent_at AS recovery_ms,
        u.input_upper, u.reserved_nano
      FROM background_generations g JOIN campaign_jobs j ON j.id = g.job_id
      JOIN usage_records u ON u.operation_id = g.operation_id
    `),
  ).toEqual({
    quality_first: 1,
    candidate_limit_bytes: 196608,
    creation_ms: 690000,
    polling_ms: 540000,
    recovery_ms: 570000,
    input_upper: 16384,
    reserved_nano: 286720000,
  })
  await vi.advanceTimersByTimeAsync(450_000)
  expect(await status(key)).toEqual({ status: 'pending', stage: 'in_progress' })
  await app!.close()
  const second = fixture({
    environment: { ...qualityEnvironment, IW_OPENAI_PROFILE: 'pilot' },
    retrieve: async () => {
      const upstream = await backgroundResponse(
        model,
        responseId,
        workshop,
      ).json()
      const content = upstream.output[0].content[0]
      content.text += ' '.repeat(196608 - Buffer.byteLength(content.text))
      return Response.json(upstream)
    },
    opening: (body) => {
      expect(body).toMatchObject({ model, max_output_tokens: 4096 })
      expect(
        query(
          "SELECT input_upper, reserved_nano FROM usage_records WHERE operation = 'opening'",
        ),
      ).toEqual({ input_upper: 8192, reserved_nano: 61440000 })
      const input = JSON.parse(body.input[1].content)
      expect(input.context).toMatchObject({
        publicKnowledge: [workshop.facts[0].disclosure],
        publicLocationDescription: workshop.locations[0].publicDescription,
      })
      expect(body.input[1].content).not.toContain(workshop.facts[1].disclosure)
      expect(body.input[1].content).not.toContain(workshop.facts[1].statement)
      return ResponseSse(model, { lines: [] })
    },
  })
  await app!.ready()
  await vi.advanceTimersByTimeAsync(16_000)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(first.posts()).toBe(1)
  expect(second.posts()).toBe(1)
  expect(second.counts()).toBe(1)
  expect(second.gets()).toBe(1)
  expect(
    query(
      "SELECT count(*) AS n FROM usage_records WHERE operation = 'generate' AND billing_state = 'settled'",
    ),
  ).toEqual({ n: 1 })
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
        JSON.stringify(workshop),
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
      JSON.stringify(workshop),
    )
    storage.background.checkpoint(token, workshop)
    const { work } = storage.background.get(token)
    const { operationId } = storage.finance.dispatch(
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
      diagnostic: {
        reason:
          terminal === 'incomplete'
            ? 'response_incomplete'
            : 'provider_terminal',
      },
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
    const reason =
      field === 'response ID'
        ? 'response_identity'
        : field === 'model'
          ? 'model_mismatch'
          : 'tier_mismatch'
    expect(await status(key)).toMatchObject({
      status: 'failed',
      diagnostic: { reason },
    })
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
    recovery: 'candidate_review',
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

it('releases the saved attempt only for its approved unknown and never replays its generator', async () => {
  let generations = 0
  const transport = fixture({
    start() {
      if (++generations === 2)
        return backgroundResponse(model, responseId, workshop)
      throw new Error('Offline connection closed before Response ID')
    },
  })
  const key = randomUUID()
  const operation = () =>
    query(
      "SELECT operation_id, billing_state, actual_nano, reserved_nano, slot_held, provider_response_id FROM usage_records WHERE job_id = ? AND operation = 'generate'",
      key,
    ) as { operation_id: string; reserved_nano: number }
  const audit = (id: string) =>
    db((connection) =>
      connection
        .prepare(
          'SELECT * FROM ai_finance_audit WHERE operation_id = ? ORDER BY id',
        )
        .all(id),
    )
  await submit(key)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({
    recovery: 'reconcile',
    error: { retryable: false },
  })
  expect((await submit(randomUUID())).json()).toMatchObject({
    code: 'budget_exceeded',
  })
  expect(transport.posts()).toBe(1)
  expect(transport.counts()).toBe(1)
  const before = operation()
  expect(before).toMatchObject({
    billing_state: 'unknown',
    actual_nano: null,
    slot_held: 1,
    provider_response_id: null,
  })
  expect(before.reserved_nano).toBeGreaterThan(0)
  const oldAudit = audit(before.operation_id)
  const storage = open()
  try {
    expect(
      storage.finance.allowUnknown(
        before.operation_id,
        BigInt(before.reserved_nano),
        terms,
        true,
      ),
    ).toBe(true)
  } finally {
    storage.close()
  }
  expect(await status(key)).toMatchObject({
    recovery: 'edit_reserved',
    error: { retryable: false },
  })
  expect((await submit(key)).json()).toEqual(await status(key))
  expect(transport.posts()).toBe(1)
  expect(transport.counts()).toBe(1)
  expect(operation()).toEqual(before)
  expect(audit(before.operation_id)).toEqual([
    ...oldAudit,
    expect.objectContaining({ event: 'manual_billing_allowed' }),
  ])

  const next = randomUUID()
  await submit(next)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(next)).toMatchObject({ status: 'ready' })
  expect(generations).toBe(2)
  expect(operation()).toEqual(before)

  const interrupted = randomUUID()
  await submit(interrupted)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(interrupted)).toMatchObject({ recovery: 'reconcile' })
  expect(await status(key)).toMatchObject({ recovery: 'reconcile' })
  expect((await submit(randomUUID())).json()).toMatchObject({
    code: 'budget_exceeded',
  })
  expect((await submit(key)).json()).toMatchObject({
    recovery: 'reconcile',
    error: { retryable: false },
  })
  expect(generations).toBe(3)
  expect(transport.counts()).toBe(4)
  expect(operation()).toEqual(before)
})

function rateLimited(code: string, retryAfter?: string) {
  return Response.json(
    { error: { code, message: 'Offline rate limit' } },
    {
      status: 429,
      headers: {
        'x-request-id': 'req_rate_limit',
        ...(retryAfter && { 'retry-after': retryAfter }),
      },
    },
  )
}

it('persists Retry-After from a generator POST and refuses allowance until the cooldown expires', async () => {
  const started = Date.now()
  const transport = fixture({
    start: () => rateLimited('rate_limit_exceeded', '20'),
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({
    error: { code: 'provider_busy', retryable: false },
    recovery: 'reconcile',
    diagnostic: { reason: 'http_error' },
  })
  expect(query('SELECT blocked, retry_after FROM ai_budget')).toEqual({
    blocked: null,
    retry_after: started + 20_000,
  })
  const reserve = query(
    "SELECT operation_id, reserved_nano, billing_state, actual_nano, slot_held, provider_request_id FROM usage_records WHERE operation = 'generate'",
  ) as { operation_id: string; reserved_nano: number }
  expect(reserve).toMatchObject({
    billing_state: 'unknown',
    actual_nano: null,
    slot_held: 1,
    provider_request_id: 'req_rate_limit',
  })
  const storage = open()
  const accept = () =>
    storage.finance.allowUnknown(
      reserve.operation_id,
      BigInt(reserve.reserved_nano),
      terms,
      true,
    )
  try {
    expect(() => accept()).toThrow()
    expect((await submit(randomUUID())).statusCode).toBe(429)
    expect(transport.counts()).toBe(1)
    expect(transport.posts()).toBe(1)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(accept()).toBe(true)
    expect(await status(key)).toMatchObject({
      recovery: 'edit_reserved',
      error: { retryable: false },
    })
  } finally {
    storage.close()
  }
})

it('persists a retrieve 429 HTTP-date through restart and holds GET and paid work until it expires', async () => {
  const started = Date.now()
  const retryUntil = Math.ceil(started / 1000) * 1000 + 26_000
  const first = fixture({
    retrieve: () =>
      rateLimited('rate_limit_exceeded', new Date(retryUntil).toUTCString()),
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await status(key)).toMatchObject({
    error: { code: 'provider_busy', retryable: false },
    recovery: 'recover_background',
  })
  expect(first.gets()).toBe(1)
  expect(first.posts()).toBe(1)
  expect(query('SELECT retry_after FROM ai_budget')).toEqual({
    retry_after: retryUntil,
  })
  expect(
    query(
      "SELECT billing_state, actual_nano, slot_held, provider_response_id, provider_request_id FROM usage_records WHERE operation = 'generate'",
    ),
  ).toMatchObject({
    billing_state: 'dispatching',
    actual_nano: null,
    slot_held: 1,
    provider_response_id: responseId,
    provider_request_id: 'req_offline',
  })
  await app!.close()
  const second = fixture({
    retrieve: () => backgroundResponse(model, responseId, workshop),
  })
  await app!.ready()
  await vi.advanceTimersByTimeAsync(9000)
  expect(await recover(key)).toMatchObject({
    recovery: 'recover_background',
    error: { code: 'provider_busy' },
  })
  expect((await submit(randomUUID())).statusCode).toBe(429)
  expect(second.sent).toEqual([])
  await vi.advanceTimersByTimeAsync(retryUntil - Date.now())
  await recover(key)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({ recovery: 'resume_opening' })
  expect(second.gets()).toBe(1)
  expect(second.posts()).toBe(0)
  expect(second.counts()).toBe(0)
  expect(
    query(
      "SELECT billing_state, actual_nano FROM usage_records WHERE operation = 'generate'",
    ),
  ).toMatchObject({ billing_state: 'settled', actual_nano: 1_900_000 })
})

it.each([
  ['POST', 'insufficient_quota'],
  ['POST', 'billing_hard_limit_reached'],
  ['GET', 'insufficient_quota'],
  ['GET', 'billing_hard_limit_reached'],
])(
  'retains the financial exposure when %s returns %s',
  async (method, code) => {
    const atPost = method === 'POST'
    let observedAt = 0
    const reject = () => {
      observedAt = Date.now()
      return rateLimited(code)
    }
    const transport = fixture(atPost ? { start: reject } : { retrieve: reject })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(atPost ? 10 : 2200)
    expect(await status(key)).toMatchObject({
      error: { code: 'provider_auth', retryable: false },
      recovery: atPost ? 'reconcile' : 'recover_background',
    })
    expect(query('SELECT blocked, retry_after FROM ai_budget')).toMatchObject({
      blocked: 'provider_auth',
      retry_after: observedAt + 1000,
    })
    const charge = query(
      "SELECT operation_id, reserved_nano, billing_state, actual_nano, slot_held FROM usage_records WHERE operation = 'generate'",
    ) as {
      operation_id: string
      reserved_nano: number
    }
    expect(charge).toMatchObject({
      billing_state: atPost ? 'unknown' : 'dispatching',
      actual_nano: null,
      slot_held: 1,
    })
    expect(charge.reserved_nano).toBeGreaterThan(0)
    expect(transport.posts()).toBe(1)
    expect(transport.gets()).toBe(atPost ? 0 : 1)
    await vi.advanceTimersByTimeAsync(2000)
    const storage = open()
    try {
      expect(() =>
        storage.finance.allowUnknown(
          charge.operation_id,
          BigInt(charge.reserved_nano),
          terms,
          true,
        ),
      ).toThrow()
    } finally {
      storage.close()
    }
    expect((await submit(randomUUID())).json()).toMatchObject({
      code: 'provider_auth',
    })
    expect(transport.counts()).toBe(1)
    expect(transport.posts()).toBe(1)
  },
)

it('settles the real 5082 → 5153 background usage at 57030000 and opens the validated world', async () => {
  const reported = usageSchema.parse({
    input_tokens: 5153,
    output_tokens: 4427,
    total_tokens: 9580,
    input_tokens_details: {
      cached_tokens: 0,
      cache_write_tokens: 4908,
      cache_write_tokens_details: { ttl_30m_tokens: 4908, ttl_12h_tokens: 0 },
    },
    output_tokens_details: { reasoning_tokens: 663 },
  })
  const transport = fixture({
    count: (phase) =>
      Response.json({ input_tokens: phase === generate ? 5082 : 350 }),
    retrieve: () =>
      backgroundResponse(model, responseId, workshop, 'completed', reported),
    opening: () => {
      expect(
        query(
          "SELECT actual_nano, billing_state, slot_held FROM usage_records WHERE operation = 'generate'",
        ),
      ).toEqual({
        actual_nano: 57_030_000,
        billing_state: 'settled',
        slot_held: 0,
      })
      expect(
        query(
          'SELECT checkpoint_json IS NOT NULL AS has_checkpoint FROM campaign_jobs',
        ),
      ).toEqual({ has_checkpoint: 1 })
      expect(
        query(
          "SELECT input_upper, reserved_nano FROM usage_records WHERE operation = 'opening'",
        ),
      ).toEqual({ input_upper: 4096, reserved_nano: 30_720_000 })
      return ResponseSse(
        model,
        { lines: [] },
        { ...tokenUsage, input_tokens: 371, total_tokens: 491 },
      )
    },
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(1)
  expect(
    query(
      "SELECT input_upper, reserved_nano, billing_state FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({
    input_upper: 8192,
    reserved_nano: 102_400_000,
    billing_state: 'dispatching',
  })
  expect((await app!.inject('/api/usage')).json()).toMatchObject({
    reservedNano: '133120000',
  })
  await vi.advanceTimersByTimeAsync(3000)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(transport.posts()).toBe(2)
  expect(transport.gets()).toBe(1)
  expect(
    db((connection) =>
      connection
        .prepare<[], { operation: string; detail: string }>(
          `
      SELECT u.operation, a.detail FROM ai_finance_audit a JOIN usage_records u USING (campaign_id, operation_id)
      WHERE a.event = 'input_count_delta' ORDER BY a.id
    `,
        )
        .all()
        .map(({ operation, detail }: { operation: string; detail: string }) => [
          operation,
          JSON.parse(detail),
        ]),
    ),
  ).toEqual([
    [
      'generate',
      {
        verifiedInputCount: 5082,
        fundedInputCeiling: 8192,
        actualInputTokens: 5153,
        delta: 71,
      },
    ],
    [
      'opening',
      {
        verifiedInputCount: 350,
        fundedInputCeiling: 4096,
        actualInputTokens: 371,
        delta: 21,
      },
    ],
  ])
  expect((await app!.inject('/api/usage')).json()).toMatchObject({
    blocked: null,
    reservedNano: '0',
  })
})

it.each([8193, null, 0, 'not-a-token-count'])(
  'refuses to dispatch the generator for a verified count of %s',
  async (count) => {
    const transport = fixture({
      count: () => Response.json({ input_tokens: count }),
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(10)
    expect(await status(key)).toMatchObject({ status: 'failed' })
    expect(transport.posts()).toBe(0)
    expect(transport.counts()).toBe(1)
    expect(
      query(
        "SELECT sent_at, billing_state FROM usage_records WHERE operation = 'generate'",
      ),
    ).toEqual({ sent_at: null, billing_state: 'not_charged' })
  },
)

it.each([
  { reason: 'input_ceiling', input: 8193, output: 120, writes: 0 },
  { reason: 'output_ceiling', input: 350, output: 8193, writes: 0 },
  { reason: 'reserve_exceeded', input: 8192, output: 8192, writes: 8192 },
])(
  'settles valid usage, stops before opening and blocks dispatch for $reason',
  async ({ reason, input, output, writes }) => {
    const reported = usageSchema.parse({
      input_tokens: input,
      output_tokens: output,
      total_tokens: input + output,
      input_tokens_details: {
        cached_tokens: 0,
        cache_write_tokens: writes,
        cache_write_tokens_details: {
          ttl_30m_tokens: 0,
          ttl_12h_tokens: writes,
        },
      },
      output_tokens_details: { reasoning_tokens: 30 },
    })
    const transport = fixture({
      start: () =>
        backgroundResponse(model, responseId, workshop, 'completed', reported),
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(10)
    expect(await status(key)).toMatchObject({
      status: 'failed',
      diagnostic: { reason },
    })
    expect(
      query(
        "SELECT billing_state, actual_nano, reserved_nano FROM usage_records WHERE operation = 'generate'",
      ),
    ).toEqual({
      billing_state: 'settled',
      actual_nano: (input - writes) * 2000 + writes * 5000 + output * 10000,
      reserved_nano: 102_400_000,
    })
    expect(query('SELECT blocked FROM ai_budget')).toEqual({
      blocked: 'reconciliation',
    })
    expect((await submit(randomUUID())).json()).toMatchObject({
      code: 'budget_exceeded',
    })
    expect(transport.posts()).toBe(1)
    expect(transport.counts()).toBe(1)
  },
)

it.each([
  [
    'usage_missing',
    (response: Record<string, unknown>) => {
      response.usage = null
    },
  ],
  [
    'response_shape',
    (response: Record<string, unknown>) => {
      response.output = [{ type: 'reasoning' }]
    },
  ],
  [
    'response_json',
    (response: Record<string, unknown>) => {
      response.output = [
        { type: 'message', content: [{ type: 'output_text', text: '{' }] },
      ]
    },
  ],
  [
    'response_schema',
    (response: Record<string, unknown>) => {
      response.output = [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                ...workshop,
                title: 17,
                privateFixtureKey: 'privateFixtureValue',
              }),
            },
          ],
        },
      ]
    },
  ],
  [
    'response_refused',
    (response: Record<string, unknown>) => {
      response.output = [
        {
          type: 'message',
          content: [{ type: 'refusal', refusal: 'privateFixtureValue' }],
        },
      ]
    },
  ],
] as const)(
  'reports a distinct safe diagnostic for %s',
  async (reason, modify) => {
    const transport = fixture({
      start: async () => {
        const response = await backgroundResponse(
          model,
          responseId,
          workshop,
        ).json()
        modify(response)
        return Response.json(response)
      },
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(10)
    expect(await status(key)).toMatchObject({
      status: 'failed',
      diagnostic: { reason },
    })
    expect(transport.posts()).toBe(1)
    expect(
      query(
        "SELECT billing_state FROM usage_records WHERE operation = 'generate'",
      ),
    ).toEqual({
      billing_state: reason === 'usage_missing' ? 'unknown' : 'settled',
    })
    const failure = query(
      "SELECT detail FROM ai_finance_audit WHERE event = 'creation_failure'",
    ) as { detail: string }
    expect(failure.detail).not.toMatch(/privateFixtureKey|privateFixtureValue/u)
    if (reason === 'response_schema') {
      expect(JSON.parse(failure.detail).issues).toContainEqual({
        path: ['title'],
        code: 'invalid_type',
      })
      expect(await status(key)).not.toHaveProperty('diagnostic.issues')
    }
  },
)

it('diagnoses a schema-valid world with an unreachable witness as a local world validation failure', async () => {
  const world = structuredClone(workshop)
  world.witnesses[0].steps.splice(0, 1)
  const transport = fixture({
    start: () => backgroundResponse(model, responseId, world),
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({
    status: 'failed',
    diagnostic: { step: 'validation', reason: 'invalid_definition' },
  })
  expect(
    query(
      "SELECT billing_state, actual_nano FROM usage_records WHERE operation = 'generate'",
    ),
  ).toEqual({ billing_state: 'settled', actual_nano: 1_900_000 })
  expect(transport.posts()).toBe(1)
})

it('opens a copy with a historical settled overrun and active exception without revising evidence or unlocking', async () => {
  const old = persistDispatch(false)
  const id = old.work.reservations.find(
    ({ phase }) => phase === 'generate',
  )!.operationId
  await vi.advanceTimersByTimeAsync(21_000)
  const storage = open()
  try {
    db((connection) =>
      connection
        .prepare(
          `UPDATE usage_records SET input_upper=5079, reserved_nano=94617500
      WHERE operation_id = ?`,
        )
        .run(id),
    )
    storage.finance.recover()
    storage.finance.allowUnknown(id, 94_617_500n, terms, true)
    const historical = persistDispatch(true)
    const part = historical.work.reservations.find(
      ({ phase }) => phase === 'generate',
    )!
    // Legacy dispatch rows stored the attested count as both bound and reserve.
    db((connection) =>
      connection
        .prepare(
          `UPDATE usage_records SET input_upper=5082, reserved_nano=94625000
      WHERE operation_id = ?`,
        )
        .run(part.operationId),
    )
    storage.background.terminal(historical.token, {
      outcome: 'completed',
      terminal: true,
      model,
      tier: 'default',
      latencyMs: 179575,
      usage: {
        ...tokenUsage,
        input_tokens: 5153,
        output_tokens: 4427,
        total_tokens: 9580,
        input_tokens_details: {
          cached_tokens: 0,
          cache_write_tokens: 4908,
          cache_write_tokens_details: {
            ttl_30m_tokens: 4908,
            ttl_12h_tokens: 0,
          },
        },
        output_tokens_details: { reasoning_tokens: 663 },
      },
    })
  } finally {
    storage.close()
  }
  const copy = join(directory, 'historical-copy.sqlite')
  await backupDatabase(databasePath, copy)
  expect(await migrateDatabase(copy)).toBeUndefined()
  const original = openMigratedDatabase(databasePath)
  const migrated = openMigratedDatabase(copy)
  try {
    for (const table of [
      'usage_records',
      'ai_budget',
      'ai_finance_audit',
      'billing_exceptions',
    ]) {
      expect(
        migrated.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
      ).toEqual(original.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    }
    expect(migrated.prepare('SELECT blocked FROM ai_budget').get()).toEqual({
      blocked: 'reconciliation',
    })
    expect(
      migrated
        .prepare(
          'SELECT COUNT(*) AS n FROM billing_exceptions WHERE resolved_at IS NULL',
        )
        .get(),
    ).toEqual({ n: 1 })
    expect(
      migrated
        .prepare(
          "SELECT actual_nano, reserved_nano, input_upper FROM usage_records WHERE operation = 'generate' AND billing_state = 'settled'",
        )
        .get(),
    ).toEqual({
      actual_nano: 57_030_000,
      reserved_nano: 94_625_000,
      input_upper: 5082,
    })
  } finally {
    migrated.close()
    original.close()
  }
})

it('accepts precisely the same 18 version-2 combinations in the emitted schema and local Zod', () => {
  const request = backgroundRequest(campaignProfiles.generate, {
    brief: sampleBrief,
    variety: 'passport-contract',
  })
  const schema = JSON.parse(JSON.stringify(request.text.format.schema))
  expect(request.text.format.strict).toBe(true)
  const branches = schema.properties.visualPassport.anyOf as Array<{
    properties: Record<string, { const?: unknown; enum?: unknown[] }>
    required: string[]
    additionalProperties: boolean
  }>
  const allows = (passport: Record<string, unknown>) =>
    branches.some(
      ({ properties, required, additionalProperties }) =>
        required.every((key) => key in passport) &&
        Object.entries(passport).every(([key, value]) => {
          const rule = properties[key]
          return rule
            ? 'const' in rule
              ? rule.const === value
              : rule.enum?.includes(value)
            : additionalProperties
        }),
    )
  const variants = Object.values(visualVariants).flat()
  let verified = 0
  for (const [presetId, allowed] of Object.entries(visualVariants)) {
    const v1 = { schemaVersion: 1, presetId }
    expect(allows(v1)).toBe(true)
    expect(visualPassportSchema.safeParse(v1).success).toBe(true)
    for (const variantId of variants) {
      const expected = [...allowed].includes(variantId as never)
      const passport = { schemaVersion: 2, presetId, variantId }
      expect(allows(passport)).toBe(expected)
      expect(visualPassportSchema.safeParse(passport).success).toBe(expected)
      if (expected) verified++
    }
  }
  expect(variants).toHaveLength(6)
  expect(branches).toHaveLength(4)
  expect(verified).toBe(6)
})

it.each([
  [undefined, { schemaVersion: 1, presetId: 'neutral' }],
  [
    { schemaVersion: 2, presetId: 'unsupported', variantId: 'folio' },
    { schemaVersion: 1, presetId: 'neutral' },
  ],
  [
    { schemaVersion: 2, presetId: 'sci-fi' },
    { schemaVersion: 1, presetId: 'sci-fi' },
  ],
  [
    { schemaVersion: 2, presetId: 'sci-fi', variantId: 'echo' },
    { schemaVersion: 1, presetId: 'sci-fi' },
  ],
  [
    { schemaVersion: 2, presetId: 'sci-fi', variantId: 'relay' },
    { schemaVersion: 2, presetId: 'sci-fi', variantId: 'relay' },
  ],
  [
    { schemaVersion: 1, presetId: 'sci-fi' },
    { schemaVersion: 1, presetId: 'sci-fi' },
  ],
])('normalizes only the cosmetic passport %j', (visualPassport, expected) => {
  const candidate = { ...workshop, visualPassport }
  const normalized = normalizeCampaignCandidate(candidate)
  expect(normalized).toEqual({ ...workshop, visualPassport: expected })
  expect(normalizeCampaignCandidate(normalized)).toBe(normalized)
  if (visualPassportSchema.safeParse(visualPassport).success)
    expect(normalized).toBe(candidate)
})

it('publishes the funded third-generation fixture with a cosmetic mismatch and no repeated generation', async () => {
  const draft = {
    ...workshop,
    visualPassport: { schemaVersion: 2, presetId: 'sci-fi', variantId: 'echo' },
  }
  const usage = usageSchema.parse({
    input_tokens: 5151,
    output_tokens: 5572,
    total_tokens: 10723,
    input_tokens_details: {
      cached_tokens: 0,
      cache_write_tokens: 4908,
      cache_write_tokens_details: { ttl_30m_tokens: 4908, ttl_12h_tokens: 0 },
    },
    output_tokens_details: { reasoning_tokens: 719 },
  })
  const transport = fixture({
    count: (phase) =>
      Response.json({ input_tokens: phase === generate ? 5080 : 350 }),
    retrieve: () =>
      backgroundResponse(model, responseId, draft, 'completed', usage),
    opening: () => {
      expect(
        query(
          "SELECT actual_nano, billing_state FROM usage_records WHERE operation = 'generate'",
        ),
      ).toEqual({ actual_nano: 68_476_000, billing_state: 'settled' })
      expect(
        query(
          "SELECT checkpoint_json IS NOT NULL AS ready, json_extract(checkpoint_json, '$.visualPassport.schemaVersion') AS version FROM campaign_jobs",
        ),
      ).toEqual({ ready: 1, version: 1 })
      expect(
        query(
          'SELECT candidate_json, candidate_expires_at FROM background_generations',
        ),
      ).toEqual({ candidate_json: null, candidate_expires_at: null })
      return ResponseSse(model, { lines: [] }, tokenUsage)
    },
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(3000)
  const result = await status(key)
  expect(result).toMatchObject({ status: 'ready' })
  expect(
    (await app!.inject('/api/campaigns/' + result.campaignId)).json()
      .visualPassport,
  ).toEqual({ schemaVersion: 1, presetId: 'sci-fi' })
  expect((await submit(key)).json()).toEqual(result)
  expect(transport.posts()).toBe(2)
  expect(transport.gets()).toBe(1)
  expect(
    query(
      "SELECT detail FROM ai_finance_audit WHERE event = 'candidate_normalized'",
    ),
  ).toEqual({ detail: JSON.stringify({ path: ['visualPassport'] }) })
})

it('retains the original candidate with settlement and normalizes it offline after restart', async () => {
  const { key, token } = persistDispatch(true)
  const draft = {
    ...workshop,
    visualPassport: {
      schemaVersion: 2,
      presetId: 'neutral',
      variantId: 'relay',
    },
  }
  const storage = open()
  try {
    storage.background.terminal(
      token,
      {
        outcome: 'completed',
        terminal: true,
        model,
        tier: 'default',
        latencyMs: 1,
        usage: tokenUsage,
        responseId,
      },
      undefined,
      JSON.stringify(draft),
    )
    expect(storage.background.readCandidate(token)).toEqual(draft)
    expect(storage.finance.usage()).toMatchObject({ confirmedNano: '1900000' })
    expect(
      query('SELECT candidate_expires_at FROM background_generations'),
    ).toEqual({ candidate_expires_at: Date.now() + 86_400_000 })
  } finally {
    storage.close()
  }
  await vi.advanceTimersByTimeAsync(21_000)
  const transport = fixture()
  await app!.ready()
  await vi.advanceTimersByTimeAsync(10)
  const result = await status(key)
  expect(result).toMatchObject({ status: 'ready' })
  expect(
    (await app!.inject('/api/campaigns/' + result.campaignId)).json()
      .visualPassport,
  ).toEqual({ schemaVersion: 1, presetId: 'neutral' })
  expect(transport.gets()).toBe(0)
  expect(transport.posts()).toBe(1)
  expect(
    query(
      "SELECT COUNT(*) AS n FROM ai_finance_audit a JOIN usage_records u USING (campaign_id, operation_id) WHERE u.operation='generate' AND a.event='settled'",
    ),
  ).toEqual({ n: 1 })
})

it('preserves a rejected candidate privately, never revalidates it in a loop and cleans it after TTL', async () => {
  const marker = 'private-test-field-value'
  const first = fixture({
    start: () =>
      backgroundResponse(model, responseId, {
        ...workshop,
        title: null,
        field: marker,
      }),
  })
  const key = randomUUID()
  await submit(key)
  await vi.advanceTimersByTimeAsync(10)
  const failure = await status(key)
  expect(failure).toMatchObject({
    status: 'failed',
    error: { retryable: false },
    recovery: 'candidate_review',
  })
  expect(JSON.stringify(failure)).not.toContain(marker)
  expect((await app!.inject('/api/campaigns')).body).not.toContain(marker)
  expect(
    query(
      'SELECT state, candidate_json LIKE ? AS contains_private FROM background_generations',
      '%' + marker + '%',
    ),
  ).toEqual({ state: 'needs_review', contains_private: 1 })
  expect(
    query(
      'SELECT COUNT(*) AS n FROM ai_finance_audit WHERE detail LIKE ?',
      '%' + marker + '%',
    ),
  ).toEqual({ n: 0 })
  expect(first.posts()).toBe(1)
  await app!.close()
  const restarted = fixture()
  await app!.ready()
  await vi.advanceTimersByTimeAsync(8000)
  expect((await submit(key)).json()).toEqual(failure)
  expect(await recover(key)).toEqual(failure)
  expect(restarted.sent).toEqual([])
  expect(
    query(
      "SELECT COUNT(*) AS n FROM ai_finance_audit WHERE event = 'creation_failure'",
    ),
  ).toEqual({ n: 1 })
  vi.setSystemTime(Date.now() + 86_400_000)
  await vi.advanceTimersByTimeAsync(2500)
  expect((await status(key)).recovery).toBe('unavailable')
  expect(
    query(
      'SELECT state, candidate_json, candidate_expires_at FROM background_generations',
    ),
  ).toEqual({
    state: 'failed',
    candidate_json: null,
    candidate_expires_at: null,
  })
  expect(
    query(
      "SELECT COUNT(*) AS n FROM ai_finance_audit WHERE event IN ('candidate_expired', 'creation_failure', 'settled')",
    ),
  ).toEqual({ n: 3 })
  expect(restarted.sent).toEqual([])
})

it('does not expire a candidate while its owner is still processing it', async () => {
  const { token } = persistDispatch(true)
  const storage = open()
  try {
    storage.background.terminal(
      token,
      {
        outcome: 'completed',
        terminal: true,
        model,
        tier: 'default',
        latencyMs: 1,
        usage: tokenUsage,
        responseId,
      },
      undefined,
      JSON.stringify(workshop),
    )
    db((connection) =>
      connection
        .prepare('UPDATE background_generations SET candidate_expires_at = ?')
        .run(Date.now() + 1),
    )
    await vi.advanceTimersByTimeAsync(10)
    storage.background.cleanupExpiredCandidates()
    expect(storage.background.readCandidate(token)).toEqual(workshop)
    storage.background.checkpoint(token, workshop)
    expect(
      query('SELECT checkpoint_json IS NOT NULL AS present FROM campaign_jobs'),
    ).toEqual({ present: 1 })
    expect(
      query(
        "SELECT COUNT(*) AS n FROM ai_finance_audit WHERE event = 'candidate_expired'",
      ),
    ).toEqual({ n: 0 })
  } finally {
    storage.close()
  }
})

it('refuses another generation before count or payment with eight retained candidates', async () => {
  let n = 0
  const transport = fixture({
    start: () =>
      backgroundResponse(model, 'resp_capacity_' + ++n, { invalid: true }),
  })
  for (let i = 0; i < 8; i++) {
    const key = randomUUID()
    expect((await submit(key)).statusCode).toBe(202)
    await vi.advanceTimersByTimeAsync(10)
    expect(await status(key)).toMatchObject({ recovery: 'candidate_review' })
  }
  expect((await submit(randomUUID())).json()).toMatchObject({
    code: 'provider_busy',
  })
  expect(transport.posts()).toBe(8)
  expect(transport.counts()).toBe(8)
  expect(
    query(
      'SELECT COUNT(*) AS n FROM background_generations WHERE candidate_json IS NOT NULL',
    ),
  ).toEqual({ n: 8 })
})

it.each([65536, 65537])(
  'checks the exact UTF-8 candidate byte boundary (%d) and settles usage',
  async (size) => {
    const transport = fixture({
      start: async () => {
        const upstream = await backgroundResponse(
          model,
          responseId,
          workshop,
        ).json()
        const content = upstream.output[0].content[0]
        content.text += ' '.repeat(size - Buffer.byteLength(content.text))
        return Response.json(upstream)
      },
    })
    const key = randomUUID()
    await submit(key)
    await vi.advanceTimersByTimeAsync(10)
    if (size === 65536) {
      expect(await status(key)).toMatchObject({ status: 'ready' })
      expect(transport.posts()).toBe(2)
    } else {
      expect(await status(key)).toMatchObject({
        status: 'failed',
        diagnostic: { reason: 'response_shape' },
      })
      expect(transport.posts()).toBe(1)
    }
    expect(
      query(
        "SELECT actual_nano, billing_state FROM usage_records WHERE operation='generate'",
      ),
    ).toEqual({ actual_nano: 1_900_000, billing_state: 'settled' })
  },
)

it('resumes a staged legacy candidate after migration without changing its usage or charging generation again', async () => {
  const { key, token } = persistDispatch(true)
  const storage = open()
  try {
    storage.background.terminal(
      token,
      {
        outcome: 'completed',
        terminal: true,
        model,
        tier: 'default',
        latencyMs: 1,
        usage: tokenUsage,
        responseId,
      },
      undefined,
      JSON.stringify(workshop),
    )
  } finally {
    storage.close()
  }
  const legacy = join(directory, 'legacy-candidate.sqlite')
  await backupDatabase(databasePath, legacy)
  const dbBefore = openMigratedDatabase(legacy)
  const audit = dbBefore
    .prepare('SELECT * FROM ai_finance_audit ORDER BY id')
    .all()
  const records = dbBefore
    .prepare('SELECT * FROM usage_records ORDER BY rowid')
    .all()
  try {
    dbBefore.exec(`
      ALTER TABLE background_generations DROP COLUMN quality_first;
      ALTER TABLE background_generations DROP COLUMN auto_deadline_at;
      ALTER TABLE background_generations DROP COLUMN candidate_expires_at;
      ALTER TABLE background_generations DROP COLUMN candidate_limit_bytes;
      DELETE FROM __drizzle_migrations WHERE created_at IN
        (SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 2);
    `)
  } finally {
    dbBefore.close()
  }
  expect(await migrateDatabase(legacy)).toBeTypeOf('string')
  const upgraded = openMigratedDatabase(legacy)
  try {
    expect(
      upgraded.prepare('SELECT * FROM ai_finance_audit ORDER BY id').all(),
    ).toEqual(audit)
    expect(
      upgraded.prepare('SELECT * FROM usage_records ORDER BY rowid').all(),
    ).toEqual(records)
    expect(
      upgraded
        .prepare(
          'SELECT candidate_json, candidate_expires_at, candidate_limit_bytes FROM background_generations',
        )
        .get(),
    ).toEqual({
      candidate_json: JSON.stringify(workshop),
      candidate_expires_at: null,
      candidate_limit_bytes: 65536,
    })
    expect(upgraded.pragma('foreign_key_check')).toEqual([])
  } finally {
    upgraded.close()
  }
  databasePath = legacy
  await vi.advanceTimersByTimeAsync(21_000)
  const transport = fixture()
  await app!.ready()
  await vi.advanceTimersByTimeAsync(10)
  expect(await status(key)).toMatchObject({ status: 'ready' })
  expect(transport.gets()).toBe(0)
  expect(transport.posts()).toBe(1)
})
