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
