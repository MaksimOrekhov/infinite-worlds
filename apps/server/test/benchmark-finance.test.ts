import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { benchmarkManifest, runBenchmark } from '../src/ai/benchmark.ts'
import { loadAiConfig } from '../src/ai/config.ts'
import { openMigratedDatabase } from '../src/storage/database.ts'

const budget = 460000000n
const usage = {
  input_tokens: 200,
  output_tokens: 60,
  total_tokens: 260,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 40 },
}
let directory: string
let path: string
let attestations: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-benchmark-'))
  path = join(directory, 'benchmark.sqlite')
  attestations = join(directory, 'counts.json')
  const manifest = benchmarkManifest()
  await writeFile(
    attestations,
    JSON.stringify({
      source: 'responses.input_tokens',
      tariff: manifest.tariff,
      counts: Object.fromEntries(
        manifest.cases.map(({ digest }) => [digest, 300]),
      ),
    }),
  )
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function run(fetch: typeof globalThis.fetch, write = vi.fn(), limit = budget) {
  const config = loadAiConfig({
    IW_NARRATIVE_PROVIDER: 'openai',
    OPENAI_API_KEY: 'offline',
    IW_OPENAI_TARIFF: 'openai-standard-2026-12-02',
    IW_OPENAI_REQUEST_NANOUSD: '31000000',
    IW_OPENAI_TURN_NANOUSD: '31000000',
    IW_OPENAI_CAMPAIGN_NANOUSD: budget.toString(),
    IW_OPENAI_APPLICATION_NANOUSD: budget.toString(),
    IW_OPENAI_VERIFIED_COUNTS_FILE: attestations,
  })
  if (config.mode !== 'openai') throw new Error('Expected offline OpenAI mode')
  return runBenchmark(config, limit, { path, transport: { fetch }, write })
}

function completed(
  model: string,
  counters: typeof usage | null = usage,
  text = '{"result":{"kind":"unsupported"}}',
) {
  const response = {
    id: 'resp_offline',
    model,
    service_tier: 'default',
    status: 'completed',
    usage: counters,
    output: [
      {
        type: 'message',
        content: [{ type: 'output_text', text }],
      },
    ],
  }
  return new Response(
    'event: response.completed\ndata: ' +
      JSON.stringify({ type: 'response.completed', response }) +
      '\n\n',
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'x-request-id': 'req_offline',
      },
    },
  )
}

it.each([
  ['missing usage', 'unknown', 'unknown_charge'],
  ['unpriced model', 'unpriced', 'unknown_charge'],
  ['unexpected priced model', 'settled', 'reconciliation'],
  ['conflicting report', 'dispatching', 'concurrency'],
])(
  'halts before the next request after %s',
  async (scenario, state, reason) => {
    let sent = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      expect(String(url)).toBe('https://api.openai.com/v1/responses')
      const body = JSON.parse(String(init?.body))
      if (++sent === 1) return completed(body.model)
      if (scenario === 'missing usage') return completed(body.model, null)
      if (scenario === 'unpriced model') return completed('unpriced-model')
      if (scenario === 'unexpected priced model')
        return completed('gpt-6.2-sol')
      const db = openMigratedDatabase(path)
      try {
        db.prepare(
          "UPDATE usage_records SET provider_request_id = 'req_known' WHERE billing_state = 'dispatching'",
        ).run()
      } finally {
        db.close()
      }
      return completed(body.model)
    })
    const write = vi.fn()
    await expect(run(fetch, write)).rejects.toThrow(reason)
    expect(fetch).toHaveBeenCalledTimes(2)
    const entries = write.mock.calls.map(([entry]) => entry)
    expect(entries.map(({ kind }) => kind)).toEqual([
      'benchmark',
      'sample',
      'sample',
      'aborted',
    ])
    expect(entries[1].metrics).toMatchObject({
      billing_state: 'settled',
      actual_nano: 50000,
    })
    expect(entries[2].metrics.billing_state).toBe(state)
    expect(entries[3].reason).toBe(reason)
    const db = openMigratedDatabase(path)
    try {
      const rows = db
        .prepare(
          'SELECT billing_state, actual_nano, reserved_nano, provider_request_id FROM usage_records ORDER BY rowid',
        )
        .all()
      expect(rows).toHaveLength(2)
      expect(rows[0]).toMatchObject({
        billing_state: 'settled',
        actual_nano: 50000,
      })
      if (state !== 'settled')
        expect(rows[1]).toMatchObject({
          billing_state: state,
          actual_nano: null,
          reserved_nano: 5495000,
        })
      if (scenario === 'conflicting report')
        expect(rows[1]).toMatchObject({ provider_request_id: 'req_known' })
    } finally {
      db.close()
    }
  },
)

it('blocks a new series on unresolved operation count even with zero unknown cost', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    completed('gpt-6-luna', null),
  )
  await expect(run(fetch)).rejects.toThrow('unknown_charge')
  expect(fetch).toHaveBeenCalledOnce()
  const db = openMigratedDatabase(path)
  try {
    db.prepare(
      "UPDATE usage_records SET reserved_nano = 0 WHERE billing_state = 'unknown'",
    ).run()
  } finally {
    db.close()
  }
  const next = vi.fn<typeof globalThis.fetch>()
  const write = vi.fn()
  await expect(run(next, write)).rejects.toThrow('unknown_charge')
  expect(next).not.toHaveBeenCalled()
  expect(write.mock.calls).toEqual([
    [
      expect.objectContaining({
        kind: 'aborted',
        unknownCount: 1,
        unknownNano: '0',
      }),
    ],
  ])
})

it('completes 32 settled samples with an explicit lower cap, including a rejected answer', async () => {
  let sent = 0
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    if (++sent === 1) return completed(body.model, usage, 'Invalid JSON')
    return completed(
      body.model,
      usage,
      body.text.format.name === 'iw_narration_v1' ? '{"lines":[]}' : undefined,
    )
  })
  const write = vi.fn()
  await run(fetch, write, 450000000n)
  expect(fetch).toHaveBeenCalledTimes(32)
  expect(write.mock.calls[1][0]).toMatchObject({
    kind: 'sample',
    evaluation: { valid: false, error: 'invalid_provider_response' },
    metrics: { billing_state: 'settled' },
  })
  expect(write.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: 'totals',
    limitNano: '450000000',
    confirmedNano: '16400000',
    reservedNano: '0',
    unknownCount: 0,
  })
})

it('stops strict benchmark on usage above the attestation, even within the model profile and reserve', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const { model } = JSON.parse(String(init?.body))
    return completed(model, { ...usage, input_tokens: 301, total_tokens: 361 })
  })
  await expect(run(fetch)).rejects.toThrow('reconciliation')
  expect(fetch).toHaveBeenCalledTimes(1)
  const db = openMigratedDatabase(path)
  try {
    expect(
      db
        .prepare(
          'SELECT input_upper, reserved_nano, actual_nano, billing_state FROM usage_records',
        )
        .get(),
    ).toEqual({
      input_upper: 300,
      reserved_nano: 549_500,
      actual_nano: 60_100,
      billing_state: 'settled',
    })
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_finance_audit WHERE event = 'input_count_delta'",
        )
        .get(),
    ).toEqual({ n: 0 })
  } finally {
    db.close()
  }
})
