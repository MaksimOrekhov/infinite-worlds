import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import {
  creatorEnvironment,
  offlineCampaignTransport,
  sampleBrief,
  ResponseSse,
} from './creation-transport.ts'
import { workshop } from './generated-fixture.ts'

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp>
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-creation-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
})
afterEach(async () => {
  await app?.close()
  await rm(directory, { recursive: true, force: true })
})

const start = (key: string) =>
  app.inject({
    method: 'POST',
    url: '/api/campaign-creations',
    payload: { idempotencyKey: key, brief: sampleBrief },
  })
const status = (key: string) =>
  app
    .inject({ url: '/api/campaign-creations/' + key })
    .then((replay) => replay.json())

it('publishes different worlds for the same brief and recovers the first result idempotently', async () => {
  const { fetch, calls } = offlineCampaignTransport()
  app = buildApp(creatorEnvironment, { databasePath, aiTransport: { fetch } })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await expect.poll(() => status(key)).toMatchObject({ status: 'ready' })
  const first = await status(key)
  expect((await start(key)).json()).toEqual(first)
  const next = randomUUID()
  expect((await start(next)).statusCode).toBe(202)
  await expect.poll(() => status(next)).toMatchObject({ status: 'ready' })
  const second = await status(next)
  expect(second.campaignId).not.toBe(first.campaignId)
  const worlds = (await app.inject('/api/campaigns')).json().campaigns
  expect(worlds.map(({ title }: { title: string }) => title).sort()).toEqual(
    ['Вторая смена', 'Первый свет над долиной'].sort(),
  )
  expect(JSON.stringify(worlds)).not.toMatch(
    /witnesses|rules|воздушный слой|соседнего помещения/u,
  )
  expect(calls.map(({ phase, count }) => [phase, count])).toEqual([
    ['iw_campaign_definition_v1', true],
    ['iw_campaign_definition_v1', false],
    ['iw_opening_v1', true],
    ['iw_opening_v1', false],
    ['iw_campaign_definition_v1', true],
    ['iw_campaign_definition_v1', false],
    ['iw_opening_v1', true],
    ['iw_opening_v1', false],
  ])
  expect(
    calls
      .filter(({ phase }) => phase === 'iw_campaign_definition_v1')
      .every(({ bytes }) => bytes < 65_536),
  ).toBe(true)
})

it('preserves charged generation before publication, then resumes only the unsent opening after restart', async () => {
  const first = offlineCampaignTransport({
    async intercept(phase, count) {
      if (count && phase === 'iw_opening_v1')
        return new Response('', { status: 503 })
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: first.fetch },
  })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await expect
    .poll(() => status(key))
    .toMatchObject({ status: 'failed', error: { retryable: true } })
  expect((await app.inject('/api/campaigns')).json().campaigns).toEqual([])
  expect((await app.inject('/api/usage')).json()).toMatchObject({
    confirmedNano: '1900000',
    reservedNano: '0',
  })
  await app.close()
  const resumed = offlineCampaignTransport()
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: resumed.fetch },
  })
  expect((await start(key)).json()).toEqual({
    status: 'pending',
    stage: 'opening',
  })
  await expect.poll(() => status(key)).toMatchObject({ status: 'ready' })
  expect(resumed.calls.map(({ phase }) => phase)).toEqual([
    'iw_opening_v1',
    'iw_opening_v1',
  ])
  expect((await app.inject('/api/usage')).json()).toMatchObject({
    confirmedNano: '3800000',
    unknownCount: 0,
  })
})

it('stops creation and the next admission after a terminal generator response with unknown usage', async () => {
  const { fetch, calls } = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (!count && phase === 'iw_campaign_definition_v1')
        return ResponseSse(body.model, workshop, null)
    },
  })
  app = buildApp(creatorEnvironment, { databasePath, aiTransport: { fetch } })
  const key = randomUUID()
  expect((await start(key)).statusCode).toBe(202)
  await expect
    .poll(() => status(key))
    .toMatchObject({ status: 'failed', error: { retryable: false } })
  const db = openMigratedDatabase(databasePath)
  try {
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM usage_records WHERE billing_state = 'unknown'",
        )
        .get(),
    ).toEqual({ n: 1 })
    db.prepare(
      "UPDATE usage_records SET reserved_nano=0 WHERE billing_state='unknown'",
    ).run()
  } finally {
    db.close()
  }
  expect((await start(randomUUID())).json()).toMatchObject({
    code: 'budget_exceeded',
  })
  expect(calls).toHaveLength(2)
  expect((await app.inject('/api/campaigns')).json().campaigns).toEqual([])
})
