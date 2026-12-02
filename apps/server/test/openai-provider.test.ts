import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.ts'
import { benchmarkManifest } from '../src/ai/benchmark.ts'
import { loadAiConfig } from '../src/ai/config.ts'
import { priceUsage, usageSchema } from '../src/ai/pricing.ts'
import {
  createCountVerifier,
  createOpenAiProvider,
} from '../src/ai/responses.ts'
import { responsesRequest, tokenCountRequest } from '../src/ai/wire.ts'
import OpenAI from 'openai'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import {
  creativeNarrationBlocks,
  narrationInput,
} from '../src/game/narrative.ts'
import { qualityEnvironment } from './creation-transport.ts'

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp> | undefined
const environment = {
  LOG_LEVEL: 'silent',
  IW_NARRATIVE_PROVIDER: 'openai',
  OPENAI_API_KEY: 'test-secret-key',
  IW_OPENAI_TARIFF: 'openai-standard-2026-12-02',
  IW_OPENAI_REQUEST_NANOUSD: '25000000',
  IW_OPENAI_TURN_NANOUSD: '50000000',
  IW_OPENAI_CAMPAIGN_NANOUSD: '200000000',
  IW_OPENAI_APPLICATION_NANOUSD: '200000000',
}
const usage = {
  input_tokens: 200,
  output_tokens: 60,
  total_tokens: 260,
  input_tokens_details: {
    cached_tokens: 25,
    cache_write_tokens: 20,
    cache_write_tokens_details: { ttl_30m_tokens: 20, ttl_12h_tokens: 0 },
  },
  output_tokens_details: { reasoning_tokens: 40 },
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-ai-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
})
afterEach(async () => {
  await app?.close()
  app = undefined
  await rm(directory, { recursive: true, force: true })
})

function response(
  model: string,
  value: unknown,
  status = 'completed',
  actualUsage = usage,
) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  const output =
    value === null
      ? [{ type: 'refusal', refusal: 'Private refusal' }]
      : [{ type: 'output_text', text }]
  const events = [
    { type: 'response.output_item.added' },
    { type: 'response.output_text.delta', delta: text },
    {
      type: 'response.' + status,
      response: {
        id: 'resp_test',
        model,
        service_tier: 'default',
        status,
        usage: actualUsage,
        output: [{ type: 'message', content: output }],
        ...(status === 'incomplete'
          ? { incomplete_details: { reason: 'max_output_tokens' } }
          : {}),
      },
    },
  ]
  return new Response(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(''),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'x-request-id': 'req_test',
      },
    },
  )
}

async function setup(
  fetch?: typeof globalThis.fetch,
  overrides: NodeJS.ProcessEnv = {},
  verify = true,
) {
  app = buildApp(
    { ...environment, ...overrides },
    {
      databasePath,
      aiTransport: { fetch, ...(verify ? { verify: async () => 200 } : {}) },
    },
  )
  const created = await app.inject({
    method: 'POST',
    url: '/api/campaigns',
    payload: { scenarioKey: 'southern-range' },
  })
  expect(created.statusCode).toBe(201)
  const campaign = created.json()
  const key = randomUUID()
  const path = '/api/campaigns/' + campaign.id
  return {
    campaign,
    path,
    key,
    submit: (
      action = { type: 'freeText', text: 'Подожду пять минут' } as Record<
        string,
        string
      >,
    ) =>
      app!.inject({
        method: 'POST',
        url: path + '/turns',
        payload: { idempotencyKey: key, expectedWorldVersion: 0, action },
      }),
    status: () =>
      app!
        .inject({ url: path + '/turns/' + key })
        .then((reply) => reply.json()),
  }
}

function generation(
  body: {
    model: string
    input: { content: string }[]
    text: { format: { name: string } }
  },
  actualUsage = usage,
) {
  if (body.text.format.name === 'iw_intent_v1')
    return response(
      body.model,
      {
        result: {
          kind: 'plan',
          steps: [{ command: { type: 'wait', minutes: 5 }, requires: [] }],
        },
      },
      'completed',
      actualUsage,
    )
  const input = JSON.parse(body.input[1].content)
  return response(
    body.model,
    {
      lines: [
        { outcomeId: input.outcomes[0].id, text: 'В тишине гудит вентиляция.' },
      ],
    },
    'completed',
    actualUsage,
  )
}

it('keeps mock as the default even when an API key exists', async () => {
  app = buildApp(
    { OPENAI_API_KEY: 'test-secret-key', LOG_LEVEL: 'silent' },
    { databasePath },
  )
  expect((await app.inject('/api/narrative/settings')).json()).toEqual({
    mode: 'mock',
  })
})

it('validates SDK wire schemas, submits asynchronously, and reconnects without a new generation', async () => {
  let resume = () => {}
  const held = new Promise<void>((resolve) => {
    resume = resolve
  })
  const sent: { body: unknown; operation: string | null }[] = []
  const fixture = await setup(async (url, init) => {
    expect(String(url)).toBe('https://api.openai.com/v1/responses')
    const body = JSON.parse(String(init?.body))
    expect(body.text.format.schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
    })
    expect(body.service_tier).toBe('default')
    expect(body.store).toBe(false)
    expect(body.tools).toEqual([])
    expect(body.stream).toBe(true)
    expect(body.text.format.schema.properties.result?.anyOf?.length ?? 2).toBe(
      2,
    )
    sent.push({
      body,
      operation: new Headers(init?.headers).get('X-Client-Request-Id'),
    })
    if (sent.length === 1) await held
    return generation(body)
  })
  try {
    expect((await fixture.submit()).statusCode).toBe(202)
    expect((await fixture.submit()).statusCode).toBe(202)
    const sse = app!
      .inject({ url: fixture.path + '/turns/' + fixture.key + '/events' })
      .then((value) => value)
    await expect.poll(() => sent.length).toBe(1)
    expect(await fixture.status()).toEqual({ status: 'pending' })
    resume()
    await expect
      .poll(fixture.status)
      .toMatchObject({ status: 'committed', scene: { worldVersion: 1 } })
    const finished = await sse
    expect(finished.headers['content-type']).toMatch(/text\/event-stream/u)
    expect(finished.body).toContain('"stage":"finished"')
    const reconnect = await app!.inject({
      url: fixture.path + '/turns/' + fixture.key + '/events',
    })
    expect(reconnect.body).toContain('"stage":"finished"')
    expect((await fixture.submit()).statusCode).toBe(200)
  } finally {
    resume()
  }
  expect(sent).toHaveLength(2)
  expect(new Set(sent.map(({ operation }) => operation)).size).toBe(2)
  expect(JSON.stringify(sent)).not.toMatch(
    /Внутренний маркер закрытого отсека|test-secret-key|Story Bible/u,
  )
  const state = await fixture.status()
  expect(state.scene.blocks).toContainEqual({
    type: 'description',
    text: 'В тишине гудит вентиляция.',
  })
  const diagnostics = await app!.inject(fixture.path + '/usage')
  expect(diagnostics.json()).toMatchObject({
    confirmedNano: '529500',
    reservedNano: '0',
    unknownNano: '0',
  })
  for (const url of ['/api/usage', '/api/narrative/settings', fixture.path])
    expect((await app!.inject(url)).body).not.toContain('test-secret-key')
  expect(sent).toHaveLength(2)
})

it('uses one generation for a stored choice and retains the charge when the scene transaction rolls back', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) =>
    generation(JSON.parse(String(init?.body))),
  )
  const { campaign, submit, status, path } = await setup(fetch)
  const db = openMigratedDatabase(databasePath)
  try {
    db.exec(`CREATE TRIGGER test_rollback BEFORE INSERT ON scenes WHEN NEW.world_version > 0
      BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`)
    const selected = campaign.scene.choices.find(
      ({ label }: { label: string }) => label === 'Подождать 5 минут',
    )
    expect(
      (await submit({ type: 'choose', choiceId: selected.id })).statusCode,
    ).toBe(202)
    await expect.poll(status).toMatchObject({ status: 'failed' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect((await app!.inject(path)).json().scene.worldVersion).toBe(0)
    expect((await app!.inject(path + '/usage')).json().confirmedNano).not.toBe(
      '0',
    )
  } finally {
    db.close()
  }
})

it('rejects unpaid work before transport for an incomplete budget or absent count evidence', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const first = await setup(fetch, { IW_OPENAI_TURN_NANOUSD: '1000000' })
  expect((await first.submit()).json()).toEqual({
    code: 'budget_exceeded',
    retryable: true,
  })
  expect(fetch).not.toHaveBeenCalled()
  await app!.close()
  const db = openMigratedDatabase(databasePath)
  db.exec('DELETE FROM ai_budget')
  db.close()
  const second = await setup(fetch, {}, false)
  expect((await second.submit()).json()).toEqual({
    code: 'input_unverified',
    retryable: false,
  })
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  { code: 'provider_refused', value: null, status: 'completed' },
  { code: 'provider_incomplete', value: '{}', status: 'incomplete' },
  { code: 'invalid_provider_response', value: '{', status: 'completed' },
])(
  'records known usage and preserves the scene on $code',
  async ({ code, value, status }) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      response('gpt-6-luna', value, status),
    )
    const fixture = await setup(fetch)
    expect((await fixture.submit()).statusCode).toBe(202)
    await expect
      .poll(fixture.status)
      .toMatchObject({ status: 'failed', error: { code } })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect((await app!.inject(fixture.path)).json().scene.worldVersion).toBe(0)
    expect(
      (await app!.inject(fixture.path + '/usage')).json().confirmedNano,
    ).not.toBe('0')
  },
)

it.each(['timeout', 'stream_disconnect', '429'])(
  'holds uncertain costs after %s without an automatic retry',
  async (kind) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      if (kind === '429')
        return Response.json(
          { error: { code: 'rate_limit_exceeded' } },
          { status: 429, headers: { 'Retry-After': '60' } },
        )
      if (kind === 'stream_disconnect')
        return new Response(
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"{"}\n\n',
          {
            headers: { 'Content-Type': 'text/event-stream' },
          },
        )
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
    })
    const fixture = await setup(fetch, { IW_OPENAI_CONNECT_MS: '50' })
    expect((await fixture.submit()).statusCode).toBe(202)
    await expect.poll(fixture.status).toMatchObject({
      status: 'failed',
      error: { code: kind === '429' ? 'provider_busy' : 'temporary' },
    })
    const budget = (await app!.inject('/api/usage')).json()
    expect(budget.unknownCount).toBe(1)
    expect(budget.confirmedNano).toBe('0')
    expect(budget.blocked).toBe(kind === '429' ? 'cooldown' : 'concurrency')
    if (kind === '429') {
      await app!.close()
      app = buildApp(environment, {
        databasePath,
        aiTransport: { fetch, verify: async () => 200 },
      })
      expect((await fixture.submit()).json()).toEqual({
        code: 'provider_busy',
        retryable: true,
      })
      expect(fetch).toHaveBeenCalledTimes(1)
    }
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)

it('binds a separately authorized count to the identical generation input and audits it separately', async () => {
  const countBodies: unknown[] = []
  const generationBodies: Parameters<typeof tokenCountRequest>[0][] = []
  const fixture = await setup(
    async (url, init) => {
      const body = JSON.parse(String(init?.body))
      if (String(url).endsWith('/input_tokens')) {
        countBodies.push(body)
        return Response.json({
          object: 'response.input_tokens',
          input_tokens: 200,
        })
      }
      generationBodies.push(body)
      return generation(body)
    },
    {
      IW_OPENAI_TOKEN_COUNT_POLICY: 'verified-free',
      IW_OPENAI_TOKEN_COUNT_TERMS:
        'Offline fixture authorization for the counter',
    },
    false,
  )
  const choice = fixture.campaign.scene.choices.find(
    ({ label }: { label: string }) => label === 'Подождать 5 минут',
  )
  expect(
    (await fixture.submit({ type: 'choose', choiceId: choice.id })).statusCode,
  ).toBe(202)
  await expect.poll(fixture.status).toMatchObject({ status: 'committed' })
  expect(generationBodies).toHaveLength(1)
  expect(countBodies).toEqual([tokenCountRequest(generationBodies[0])])
  const database = openMigratedDatabase(databasePath)
  try {
    expect(
      database
        .prepare(
          'SELECT event FROM ai_finance_audit WHERE operation_id IS NOT NULL ORDER BY id',
        )
        .pluck()
        .all(),
    ).toEqual([
      'reserved',
      'count_requested',
      'count_finished',
      'dispatching',
      'settled',
    ])
  } finally {
    database.close()
  }
})

it('records a failed input verification separately and never sends generation', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
    expect(String(url)).toBe('https://api.openai.com/v1/responses/input_tokens')
    return Response.json(
      { error: { code: 'endpoint_unavailable' } },
      { status: 503 },
    )
  })
  const fixture = await setup(
    fetch,
    {
      IW_OPENAI_TOKEN_COUNT_POLICY: 'verified-free',
      IW_OPENAI_TOKEN_COUNT_TERMS:
        'Offline authorization for the verifier fixture',
    },
    false,
  )
  expect((await fixture.submit()).statusCode).toBe(202)
  await expect
    .poll(fixture.status)
    .toMatchObject({ status: 'failed', error: { code: 'input_unverified' } })
  expect(fetch).toHaveBeenCalledTimes(1)
  const totals = (await app!.inject('/api/usage')).json()
  expect(totals).toMatchObject({
    confirmedNano: '0',
    reservedNano: '0',
    unknownNano: '0',
  })
  const database = openMigratedDatabase(databasePath)
  try {
    expect(
      database
        .prepare('SELECT count(*) FROM usage_records WHERE sent_at IS NOT NULL')
        .pluck()
        .get(),
    ).toBe(0)
    expect(
      database
        .prepare(
          "SELECT count(*) FROM ai_finance_audit WHERE event = 'count_requested'",
        )
        .pluck()
        .get(),
    ).toBe(1)
  } finally {
    database.close()
  }
})

it('keeps exhausted attempts across a restart', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    response('gpt-6-luna', '{'),
  )
  const fixture = await setup(fetch)
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await fixture.submit()).statusCode).toBe(202)
    await expect.poll(fixture.status).toMatchObject({ status: 'failed' })
    await app!.close()
    app = buildApp(environment, {
      databasePath,
      aiTransport: { fetch, verify: async () => 200 },
    })
  }
  const rejected = await fixture.submit()
  expect(rejected.json()).toEqual({ code: 'attempt_limit', retryable: false })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('keeps mechanically decisive details and filters contradictory prose and spoilers', () => {
  const [blockedId, secretId, descriptionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ]
  const plan = narrationInput([
    { id: blockedId, visibility: 'required', kind: 'blocked' },
    { id: secretId, visibility: 'private' },
    { id: descriptionId, visibility: 'required', kind: 'inspected' },
  ])
  expect(
    creativeNarrationBlocks(
      plan,
      {
        lines: [
          {
            outcomeId: blockedId,
            text: 'Вам удалось открыть дверь и получить новый предмет.',
          },
          {
            outcomeId: descriptionId,
            text: 'Тайная разгадка раскрыта. https://example.invalid',
          },
        ],
      },
      1,
    ),
  ).toEqual([
    {
      type: 'description',
      text: 'Действие сейчас недоступно.\nВы осмотрели место.',
    },
  ])
  expect(() =>
    creativeNarrationBlocks(
      plan,
      { lines: [{ outcomeId: secretId, text: 'Тайна.' }] },
      1,
    ),
  ).toThrow('invalid_provider_response')
})

it('prices cache and reasoning once and uses the exact count envelope with an offline SDK transport', async () => {
  expect(priceUsage('gpt-6.1-terra', usageSchema.parse(usage))).toBe(481250n)
  const body = responsesRequest(
    'interpret',
    { model: 'gpt-6-luna', effort: 'low', input: 4096, output: 1024 },
    {
      text: 'Подожду',
      targets: { locations: [], npcs: [], topics: [], tasks: [], leads: [] },
      context: { language: 'ru', location: null, recent: [] },
    },
  )
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    expect(String(url)).toBe('https://api.openai.com/v1/responses/input_tokens')
    expect(JSON.parse(String(init?.body))).toEqual(tokenCountRequest(body))
    return Response.json({ object: 'response.input_tokens', input_tokens: 200 })
  })
  expect(
    await createCountVerifier(
      new OpenAI({ apiKey: 'offline', maxRetries: 0, fetch }),
    )(body, new AbortController().signal),
  ).toBe(200)
  expect(fetch).toHaveBeenCalledTimes(1)
  const manifest = benchmarkManifest()
  expect(manifest.generations).toBe(32)
  expect(manifest.conditionalNanoUsd).toBe('458752000')
  expect(manifest.auxiliaryHttpCalls).toBe(0)
})

it('funds the full free turn and accepts attestation drift for both interpreter and narrator', async () => {
  const phaseReserves: number[] = []
  const fixture = await setup(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    const db = openMigratedDatabase(databasePath)
    try {
      const row = db
        .prepare<[], { input_upper: number; reserved_nano: number }>(
          "SELECT input_upper, reserved_nano FROM usage_records WHERE billing_state = 'dispatching'",
        )
        .get()!
      expect(row.input_upper).toBe(4096)
      phaseReserves.push(row.reserved_nano)
    } finally {
      db.close()
    }
    return generation(body, { ...usage, input_tokens: 215, total_tokens: 275 })
  })
  expect((await fixture.submit()).statusCode).toBe(202)
  await expect
    .poll(fixture.status)
    .toMatchObject({ status: 'committed', scene: { worldVersion: 1 } })
  expect(phaseReserves).toEqual([1_024_000, 15_360_000])
  const db = openMigratedDatabase(databasePath)
  try {
    expect(
      db
        .prepare(
          `SELECT u.operation, a.detail FROM ai_finance_audit a JOIN usage_records u USING (campaign_id, operation_id)
      WHERE a.event = 'input_count_delta' ORDER BY a.id`,
        )
        .all(),
    ).toEqual(
      ['interpret', 'narrate'].map((operation) => ({
        operation,
        detail: JSON.stringify({
          verifiedInputCount: 200,
          fundedInputCeiling: 4096,
          actualInputTokens: 215,
          delta: 15,
        }),
      })),
    )
  } finally {
    db.close()
  }
  expect((await app!.inject('/api/usage')).json()).toMatchObject({
    blocked: null,
    reservedNano: '0',
  })
})

it('preserves longer Quality First narration in the public scene and funds both phases', async () => {
  const prose = 'В тишине гудит вентиляция. '.repeat(45).trim()
  const calls: unknown[] = []
  const fixture = await setup(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    calls.push({
      model: body.model,
      output: body.max_output_tokens,
      phase: body.text.format.name,
    })
    if (body.text.format.name === 'iw_intent_v1') return generation(body)
    const input = JSON.parse(body.input[1].content)
    const value = JSON.stringify({
      lines: [{ outcomeId: input.outcomes[0].id, text: prose }],
    })
    return response(body.model, value.padEnd(35_000))
  }, qualityEnvironment)
  expect((await fixture.submit()).statusCode).toBe(202)
  await expect.poll(fixture.status).not.toMatchObject({ status: 'pending' })
  expect(await fixture.status()).toMatchObject({
    status: 'committed',
    scene: {
      blocks: expect.arrayContaining([
        expect.objectContaining({ text: prose }),
      ]),
    },
  })
  expect(calls).toEqual([
    { model: 'gpt-6.1-terra', output: 3072, phase: 'iw_intent_v1' },
    { model: 'gpt-6.2-sol', output: 6144, phase: 'iw_narration_v1' },
  ])
  const db = openMigratedDatabase(databasePath)
  try {
    expect(
      db
        .prepare(
          'SELECT input_upper, reserved_nano, billing_state FROM usage_records ORDER BY rowid',
        )
        .all(),
    ).toEqual([
      { input_upper: 12288, reserved_nano: 30720000, billing_state: 'settled' },
      { input_upper: 12288, reserved_nano: 92160000, billing_state: 'settled' },
    ])
  } finally {
    db.close()
  }
})

it('attests the identical serialized narration above the Pilot transport ceiling', async () => {
  const { campaign } = await setup(undefined, qualityEnvironment)
  const config = loadAiConfig(qualityEnvironment)
  if (config.mode !== 'openai') throw new Error('Expected offline settings')
  const storage = openCampaignStorage(databasePath, Date.now, true)
  try {
    const key = randomUUID()
    const choiceId = campaign.scene.choices[0].id
    const request = {
      idempotencyKey: key,
      expectedWorldVersion: 0,
      action: { type: 'choose' as const, choiceId },
    }
    let work:
      | Parameters<ReturnType<typeof createOpenAiProvider>['narrate']>[1]
      | undefined
    storage.reserveTurn(campaign.id, request, config.leaseMs, (attempt) => {
      storage.finance.configure(config.budget)
      work = storage.finance.reserve(
        attempt,
        config.profiles,
        ['narrate'],
        config.budget,
      )
    })
    if (!work) throw new Error('Expected offline turn reserve')
    const bodies: ReturnType<typeof responsesRequest>[] = []
    const provider = createOpenAiProvider(config, {
      fetch: async (url, init) => {
        const raw = String(init?.body)
        const body = JSON.parse(raw)
        bodies.push(body)
        expect(Buffer.byteLength(raw)).toBeGreaterThan(24_000)
        if (String(url).endsWith('/input_tokens'))
          return Response.json({
            object: 'response.input_tokens',
            input_tokens: 11000,
          })
        return response(body.model, { lines: [] })
      },
    })
    await expect(
      provider.narrate(
        {
          context: {
            language: 'ru',
            location: null,
            recent: ['слово '.repeat(2500)],
          },
          outcomes: [],
        },
        work,
        storage.finance,
        new AbortController().signal,
      ),
    ).resolves.toEqual({ lines: [] })
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toEqual(tokenCountRequest(bodies[1]))
  } finally {
    storage.close()
  }
})

it('settles an over-reserve streamed interpretation and stops before narration', async () => {
  const reported = {
    ...usage,
    input_tokens: 4096,
    output_tokens: 1024,
    total_tokens: 5120,
    input_tokens_details: {
      cached_tokens: 0,
      cache_write_tokens: 4096,
      cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 4096 },
    },
  }
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) =>
    generation(JSON.parse(String(init?.body)), reported),
  )
  const fixture = await setup(fetch, {
    IW_OPENAI_INTERPRET_MODEL: 'gpt-6.1-terra',
  })
  expect((await fixture.submit()).statusCode).toBe(202)
  await expect.poll(fixture.status).toMatchObject({
    status: 'failed',
    error: { code: 'invalid_provider_response' },
  })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect((await app!.inject(fixture.path)).json().scene.worldVersion).toBe(0)
  expect((await app!.inject('/api/usage')).json()).toMatchObject({
    confirmedNano: '15360000',
    reservedNano: '0',
    blocked: 'reconciliation',
  })
  const db = openMigratedDatabase(databasePath)
  try {
    expect(
      db
        .prepare(
          "SELECT detail FROM ai_finance_audit WHERE event = 'response_rejected'",
        )
        .get(),
    ).toEqual({ detail: JSON.stringify({ reason: 'reserve_exceeded' }) })
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM usage_records WHERE operation = 'narrate' AND sent_at IS NOT NULL",
        )
        .get(),
    ).toEqual({ n: 0 })
  } finally {
    db.close()
  }
})
