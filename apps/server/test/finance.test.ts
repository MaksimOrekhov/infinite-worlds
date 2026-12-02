import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { type BudgetPolicy, type ModelProfile } from '../src/ai/config.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import { type ProviderReport } from '../src/storage/finance.ts'
import { type TurnRequest } from '@infinite-worlds/contracts'
import { southernRange } from '../src/game/fixtures.ts'

let path: string
let directory: string
let now: number
const profile: ModelProfile = {
  model: 'gpt-6-luna',
  effort: 'low',
  input: 100,
  output: 100,
}
const policy: BudgetPolicy = {
  request: 62500n,
  turn: 62500n,
  campaign: 62500n,
  application: 62500n,
  maxAttempts: 2,
  concurrency: 1,
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-ledger-'))
  path = join(directory, 'world.sqlite')
  now = 1000
  await migrateDatabase(path)
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function seed() {
  const storage = openCampaignStorage(path, () => now)
  try {
    storage.finance.configure(policy)
    return storage.createCampaign({
      ...structuredClone(southernRange.seed),
      id: randomUUID(),
      scene: { title: 'Ledger test', blocks: [], choices: [] },
    }).id
  } finally {
    storage.close()
  }
}

function request(): TurnRequest {
  return {
    idempotencyKey: randomUUID(),
    expectedWorldVersion: 0,
    action: { type: 'freeText', text: 'подожди 1' },
  }
}

function child(campaignId: string, dispatch: boolean) {
  // Exit directly after committing the reserve or dispatch transaction.
  const source = `
    import { openCampaignStorage } from ${JSON.stringify(new URL('../src/storage/campaign-storage.ts', import.meta.url).href)}
    const storage = openCampaignStorage(${JSON.stringify(path)}, () => ${now})
    const profile = { model: 'gpt-6-luna', effort: 'low', input: 100, output: 100 }
    const policy = { request: 62500n, turn: 62500n, campaign: 62500n, application: 62500n, maxAttempts: 2, concurrency: 1 }
    try {
      let funded
      storage.reserveTurn(${JSON.stringify(campaignId)}, ${JSON.stringify(request())}, 20,
        (attempt) => { funded = storage.finance.reserve(attempt, { interpret: profile, narrate: profile }, ['interpret'], policy) })
      if (${dispatch}) storage.finance.dispatch(funded, 'interpret', 'digest', 100, policy)
      process.stdout.write(JSON.stringify({ funded }), () => process.exit(0))
    } catch (error) {
      process.stdout.write(JSON.stringify({ code: error.code }), () => process.exit(0))
    }
  `
  return promisify(execFile)(process.execPath, [
    '--input-type=module',
    '-e',
    source,
  ]).then(({ stdout }) => JSON.parse(stdout))
}

it('serializes competing budget reservations from different processes', async () => {
  const campaigns = [seed(), seed()]
  const results = await Promise.all(
    campaigns.map((campaign) => child(campaign, false)),
  )
  expect(results.filter((one) => one.funded)).toHaveLength(1)
  expect(results.find((one) => one.code)).toEqual({ code: 'budget_exceeded' })
  const storage = openCampaignStorage(path, () => now)
  try {
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      reservedNano: '62500',
      confirmedNano: '0',
    })
  } finally {
    storage.close()
  }
})

it('reclaims only unsent reservations after crashes and records an idempotent late usage report', async () => {
  const campaign = seed()
  expect((await child(campaign, false)).funded).toBeDefined()
  now = 1030
  let storage = openCampaignStorage(path, () => now)
  storage.finance.recover()
  expect(storage.finance.usage(undefined, policy)).toMatchObject({
    reservedNano: '0',
    unknownNano: '0',
  })
  storage.close()

  const { funded } = await child(campaign, true)
  expect(funded).toBeDefined()
  now += 30
  storage = openCampaignStorage(path, () => now)
  try {
    storage.finance.recover()
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      reservedNano: '0',
      unknownNano: '62500',
      blocked: 'concurrency',
    })
    const operationId = funded.reservations[0].operationId
    const report: ProviderReport = {
      outcome: 'completed',
      terminal: true,
      model: profile.model,
      tier: 'default',
      latencyMs: 42,
      usage: {
        input_tokens: 300,
        output_tokens: 100,
        total_tokens: 400,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 60 },
      },
    }
    expect(
      storage.finance.report(campaign, operationId, funded.owner, report),
    ).toBe(true)
    expect(
      storage.finance.report(campaign, operationId, funded.owner, report),
    ).toBe(false)
    expect(() =>
      storage.finance.report(campaign, operationId, funded.owner, {
        ...report,
        latencyMs: 43,
      }),
    ).toThrow('conflict')
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '80000',
      unknownNano: '0',
      blocked: 'reconciliation',
    })
    expect(storage.loadCampaignView(campaign)?.scene.worldVersion).toBe(0)
    const audit = openMigratedDatabase(path)
    try {
      expect(
        audit
          .prepare(
            'SELECT event FROM ai_finance_audit WHERE operation_id = ? ORDER BY id',
          )
          .pluck()
          .all(operationId),
      ).toEqual(['reserved', 'dispatching', 'unknown', 'settled', 'blocked'])
    } finally {
      audit.close()
    }
  } finally {
    storage.close()
  }
})

it('records manual evidence when restoring an uncertain concurrency slot', async () => {
  const campaign = seed()
  const { funded } = await child(campaign, true)
  now = 1040
  const storage = openCampaignStorage(path, () => now)
  try {
    const operation = funded.reservations[0].operationId
    expect(() =>
      storage.finance.dispatch(funded, 'interpret', 'other', 100, policy),
    ).toThrow('attempt_inactive')
    storage.finance.reconcile(
      campaign,
      operation,
      12500n,
      'Reviewed isolated project line #42',
    )
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '12500',
      unknownNano: '0',
      blocked: null,
    })
  } finally {
    storage.close()
  }
})

const normalUsage: NonNullable<ProviderReport['usage']> = {
  input_tokens: 100,
  output_tokens: 20,
  total_tokens: 120,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 5 },
}
const unknownReport: ProviderReport = {
  outcome: 'temporary',
  terminal: false,
  requestId: 'req-original',
  responseId: 'resp-original',
  model: profile.model,
  tier: 'default',
  latencyMs: 15,
}

it('keeps known request identity when late usage arrives after the lease and ignores identical replays', async () => {
  const campaign = seed()
  const { funded } = await child(campaign, true)
  const { operationId } = funded.reservations[0]
  const storage = openCampaignStorage(path, () => now)
  try {
    expect(
      storage.finance.report(
        campaign,
        operationId,
        funded.owner,
        unknownReport,
      ),
    ).toBe(true)
    now = 1050
    storage.finance.recover()
    const completion: ProviderReport = {
      outcome: 'completed',
      terminal: true,
      latencyMs: 43,
      usage: normalUsage,
    }
    expect(
      storage.finance.report(campaign, operationId, funded.owner, completion),
    ).toBe(true)
    expect(
      storage.finance.report(campaign, operationId, funded.owner, completion),
    ).toBe(false)
    expect(
      storage.finance.report(
        campaign,
        operationId,
        funded.owner,
        unknownReport,
      ),
    ).toBe(false)
    const connection = openMigratedDatabase(path)
    try {
      expect(
        connection
          .prepare(
            `
        SELECT provider_request_id, provider_response_id, actual_model, service_tier, billing_state, actual_nano
        FROM usage_records WHERE operation_id = ?
      `,
          )
          .get(operationId),
      ).toEqual({
        provider_request_id: 'req-original',
        provider_response_id: 'resp-original',
        actual_model: profile.model,
        service_tier: 'default',
        billing_state: 'settled',
        actual_nano: 20_000,
      })
      expect(
        connection
          .prepare(
            'SELECT event FROM ai_finance_audit WHERE operation_id = ? ORDER BY id',
          )
          .pluck()
          .all(operationId),
      ).toEqual(['reserved', 'dispatching', 'unknown', 'settled'])
    } finally {
      connection.close()
    }
  } finally {
    storage.close()
  }
})

it.each([
  { requestId: 'req-conflict' },
  { responseId: 'resp-conflict' },
  { model: 'gpt-6.1-terra' },
  { tier: 'priority' },
])(
  'holds the original reserve and identity after a conflicting refinement %j',
  async (replacement) => {
    const campaign = seed()
    const { funded } = await child(campaign, true)
    const { operationId } = funded.reservations[0]
    const storage = openCampaignStorage(path, () => now)
    try {
      storage.finance.report(campaign, operationId, funded.owner, unknownReport)
      expect(() =>
        storage.finance.report(campaign, operationId, funded.owner, {
          ...unknownReport,
          terminal: true,
          usage: normalUsage,
          ...replacement,
        }),
      ).toThrow('conflict')
      expect(storage.finance.usage(undefined, policy)).toMatchObject({
        confirmedNano: '0',
        unknownNano: '62500',
        blocked: 'concurrency',
      })
      expect(
        storage.finance.report(
          campaign,
          operationId,
          funded.owner,
          unknownReport,
        ),
      ).toBe(false)
    } finally {
      storage.close()
    }
  },
)

it('prices known usage when the missing Standard tier is verified against the original tariff', async () => {
  const campaign = seed()
  const { funded } = await child(campaign, true)
  const { operationId } = funded.reservations[0]
  const storage = openCampaignStorage(path, () => now)
  try {
    const report: ProviderReport = {
      ...unknownReport,
      outcome: 'completed',
      terminal: true,
      tier: undefined,
      usage: normalUsage,
    }
    expect(
      storage.finance.report(campaign, operationId, funded.owner, report),
    ).toBe(true)
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '0',
      unknownNano: '62500',
    })
    expect(() =>
      storage.finance.report(campaign, operationId, funded.owner, {
        ...report,
        tier: 'default',
        usage: { ...normalUsage, output_tokens: 21, total_tokens: 121 },
      }),
    ).toThrow('conflict')
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '0',
      unknownNano: '62500',
    })

    const verified: ProviderReport = {
      outcome: 'completed',
      terminal: true,
      latencyMs: 15,
      tier: 'default',
    }
    expect(
      storage.finance.report(campaign, operationId, funded.owner, verified),
    ).toBe(true)
    expect(
      storage.finance.report(campaign, operationId, funded.owner, verified),
    ).toBe(false)
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '20000',
      unknownNano: '0',
    })
    expect(() =>
      storage.finance.report(campaign, operationId, funded.owner, {
        ...verified,
        usage: { ...normalUsage, output_tokens: 21, total_tokens: 121 },
      }),
    ).toThrow('conflict')
  } finally {
    storage.close()
  }
})

it('does not reprice a historical operation against a different tariff version', async () => {
  const campaign = seed()
  const { funded } = await child(campaign, true)
  const { operationId } = funded.reservations[0]
  const storage = openCampaignStorage(path, () => now)
  const db = openMigratedDatabase(path)
  try {
    storage.finance.report(campaign, operationId, funded.owner, {
      ...unknownReport,
      terminal: true,
      tier: undefined,
      usage: normalUsage,
    })
    db.prepare(
      "UPDATE usage_records SET tariff_version = 'historical' WHERE operation_id = ?",
    ).run(operationId)
    expect(() =>
      storage.finance.report(campaign, operationId, funded.owner, {
        ...unknownReport,
        terminal: true,
        usage: normalUsage,
      }),
    ).toThrow('conflict')
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '0',
      unknownNano: '62500',
    })
  } finally {
    db.close()
    storage.close()
  }
})

it('treats omitted cache write breakdowns in existing usage as known zero', async () => {
  const campaign = seed()
  const { funded } = await child(campaign, true)
  const { operationId } = funded.reservations[0]
  const storage = openCampaignStorage(path, () => now)
  const db = openMigratedDatabase(path)
  try {
    storage.finance.report(campaign, operationId, funded.owner, {
      ...unknownReport,
      terminal: true,
      tier: undefined,
      usage: normalUsage,
    })
    db.prepare(
      `UPDATE usage_records SET cache_write_30m = NULL, cache_write_12h = NULL WHERE operation_id = ?`,
    ).run(operationId)
    expect(() =>
      storage.finance.report(campaign, operationId, funded.owner, {
        ...unknownReport,
        terminal: true,
        usage: {
          ...normalUsage,
          input_tokens_details: {
            cached_tokens: 0,
            cache_write_tokens: 5,
            cache_write_tokens_details: {
              ttl_30m_tokens: 5,
              ttl_12h_tokens: 0,
            },
          },
        },
      }),
    ).toThrow('conflict')
    expect(storage.finance.usage(undefined, policy)).toMatchObject({
      confirmedNano: '0',
      unknownNano: '62500',
    })
  } finally {
    db.close()
    storage.close()
  }
})
