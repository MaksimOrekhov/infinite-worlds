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
  ResponseSse,
  sampleBrief,
} from './creation-transport.ts'

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp>
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-director-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
})

it('revalidates and uses a timely suggestion only in the next committed scene', async () => {
  const transport = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (count || phase !== 'iw_director_v1') return
      const input = JSON.parse(body.input[1].content)
      return ResponseSse(
        body.model,
        { opportunity: input.opportunities[0]?.key ?? null },
        {
          input_tokens: 381,
          output_tokens: 120,
          total_tokens: 501,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 30 },
        },
      )
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch },
  })
  const path = await create()
  const first = await choose(path, 'Предложить договорённость · Вечерние смены')
  expect(first.scene.worldVersion).toBe(1)
  await expect.poll(jobState).toEqual(['ready'])
  const still = (await app.inject(path)).json()
  expect(still.scene).toEqual(first.scene)
  const next = await choose(path, 'Принять предложение · Вечерние смены')
  expect(next.scene.choices[0].label).toBe('Отказаться от вечерних смен')
  expect(next.scene.worldVersion).toBe(2)
  const db = openMigratedDatabase(databasePath)
  try {
    const audit = db
      .prepare(
        `
      SELECT origin.type AS cause FROM world_events change
      JOIN world_events origin ON change.campaign_id = origin.campaign_id AND change.cause_event_seq = origin.seq
      WHERE change.type = 'director.highlighted'
    `,
      )
      .get()
    expect(audit).toEqual({ cause: 'conversation.counter' })
    expect(
      db
        .prepare(
          `SELECT u.reserved_nano, u.input_upper, a.detail FROM ai_finance_audit a
      JOIN usage_records u USING (campaign_id, operation_id)
      WHERE a.event = 'input_count_delta' AND u.operation = 'direct'`,
        )
        .get(),
    ).toEqual({
      reserved_nano: 25_600_000,
      input_upper: 4096,
      detail: JSON.stringify({
        verifiedInputCount: 350,
        fundedInputCeiling: 4096,
        actualInputTokens: 381,
        delta: 31,
      }),
    })
  } finally {
    db.close()
  }
  expect(
    transport.calls.filter(
      ({ phase, count }) => phase === 'iw_director_v1' && !count,
    ),
  ).toHaveLength(1)
})

it('commits a canonical ending on a paid but invalid epilogue without a second call', async () => {
  const transport = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (phase === 'iw_narration_v1' && !count)
        return ResponseSse(body.model, { invalid: true })
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch },
  })
  const path = await create()
  const end = await choose(path, 'Отказаться от вечерних смен')
  expect(end.status).toBe('completed')
  expect(JSON.stringify(end.scene.blocks)).toContain('Эпилог. Дневной график')
  expect(
    transport.calls.filter(
      ({ phase, count }) => phase === 'iw_narration_v1' && !count,
    ),
  ).toHaveLength(1)
})
afterEach(async () => {
  await app?.close()
  await rm(directory, { recursive: true, force: true })
})

async function create() {
  const key = randomUUID()
  const pending = await app.inject({
    method: 'POST',
    url: '/api/campaign-creations',
    payload: { idempotencyKey: key, brief: sampleBrief },
  })
  expect(pending.statusCode).toBe(202)
  let campaign = ''
  await expect
    .poll(async () => {
      const result = (await app.inject('/api/campaign-creations/' + key)).json()
      campaign = result.campaignId
      return result.status
    })
    .toBe('ready')
  return '/api/campaigns/' + campaign
}

async function choose(path: string, label: string) {
  const view = (await app.inject(path)).json()
  const choice = view.scene.choices.find(
    (item: { label: string }) => item.label === label,
  )
  expect(choice).toBeDefined()
  const key = randomUUID()
  const response = await app.inject({
    method: 'POST',
    url: path + '/turns',
    payload: {
      idempotencyKey: key,
      expectedWorldVersion: view.scene.worldVersion,
      action: { type: 'choose', choiceId: choice.id },
    },
  })
  expect(response.statusCode).toBe(202)
  await expect
    .poll(async () => (await app.inject(path + '/turns/' + key)).json().status)
    .toBe('committed')
  return (await app.inject(path)).json()
}

function jobState() {
  const db = openMigratedDatabase(databasePath)
  try {
    return db
      .prepare("SELECT status FROM campaign_jobs WHERE kind='director'")
      .pluck()
      .all()
  } finally {
    db.close()
  }
}

it('drops Director work overtaken by a finishing turn before dispatch, and makes no requests after the ending', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = offlineCampaignTransport({
    async intercept(phase, count) {
      if (phase === 'iw_director_v1' && count) await gate
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch },
  })
  try {
    const path = await create()
    await choose(path, 'Предложить договорённость · Вечерние смены')
    await expect
      .poll(
        () =>
          transport.calls.filter(({ phase }) => phase === 'iw_director_v1')
            .length,
      )
      .toBe(1)
    const final = await choose(path, 'Отказаться от вечерних смен')
    expect(final.status).toBe('completed')
    release()
    await expect.poll(jobState).toEqual(['failed'])
    expect(
      transport.calls.filter(
        ({ phase, count }) => phase === 'iw_director_v1' && !count,
      ),
    ).toHaveLength(0)
    const before = transport.calls.length
    expect(
      (
        await app.inject({
          method: 'POST',
          url: path + '/turns',
          payload: {
            idempotencyKey: randomUUID(),
            expectedWorldVersion: final.scene.worldVersion,
            action: { type: 'freeText', text: 'Начну заново' },
          },
        })
      ).json(),
    ).toMatchObject({ code: 'action_rejected' })
    expect(transport.calls).toHaveLength(before)
    const journal = (await app.inject(path + '/journal')).json()
    expect(JSON.stringify(journal)).not.toMatch(
      /triggerSeq|checkpoint|world_version|storyBible|разгадка/u,
    )
  } finally {
    release()
  }
})

it('continues to a valid epilogue after the optional Director counter fails', async () => {
  const transport = offlineCampaignTransport({
    async intercept(phase, count) {
      if (phase === 'iw_director_v1' && count)
        return new Response('', { status: 503 })
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch },
  })
  const path = await create()
  await choose(path, 'Предложить договорённость · Вечерние смены')
  await expect.poll(jobState).toEqual(['failed'])
  const ordered = await choose(path, 'Принять предложение · Вечерние смены')
  expect(ordered.status).toBe('active')
  await choose(path, 'Перейти: мастерская')
  const final = await choose(path, 'Опубликовать график')
  expect(final.status).toBe('completed')
  expect(
    final.scene.blocks.some(({ text }: { text?: string }) =>
      text?.includes('Эпилог. Мастерская открыта.'),
    ),
  ).toBe(true)
  expect(
    transport.calls.filter(
      ({ phase, count }) => phase === 'iw_director_v1' && !count,
    ),
  ).toHaveLength(0)
})

it('keeps the original player submission pending while a sent Director request holds the sole slot', async () => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (phase === 'iw_director_v1' && !count) {
        await blocked
        return ResponseSse(body.model, { opportunity: 'withdraw' })
      }
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch },
  })
  try {
    const path = await create()
    await choose(path, 'Предложить договорённость · Вечерние смены')
    await expect
      .poll(() =>
        transport.calls.some(
          ({ phase, count }) => phase === 'iw_director_v1' && !count,
        ),
      )
      .toBe(true)
    const key = randomUUID()
    const url = path + '/turns/' + key
    const before = transport.calls.length
    const submitted = await app.inject({
      method: 'POST',
      url: path + '/turns',
      payload: {
        idempotencyKey: key,
        expectedWorldVersion: 1,
        action: {
          type: 'freeText',
          text: 'Объясню Вере, что жильцы уже записались на смены по графику.',
        },
      },
    })
    expect(submitted.statusCode).toBe(202)
    expect((await app.inject(url)).json().status).toBe('pending')
    expect(transport.calls).toHaveLength(before)
    release()
    await expect
      .poll(async () => (await app.inject(url)).json().status)
      .toBe('committed')
    expect((await app.inject(path)).json().scene.worldVersion).toBe(2)
    expect(
      transport.calls
        .slice(before)
        .filter(({ phase, count }) => phase === 'iw_intent_v1' && !count),
    ).toHaveLength(1)
    expect(
      transport.calls
        .slice(before)
        .filter(({ phase, count }) => phase === 'iw_narration_v1' && !count),
    ).toHaveLength(1)
    await expect.poll(jobState).toEqual(['stale'])
  } finally {
    release()
  }
})

it('sends nothing for a queued foreground turn if the Director charge becomes unknown', async () => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = offlineCampaignTransport({
    async intercept(phase, count, body) {
      if (phase === 'iw_director_v1' && !count) {
        await blocked
        return ResponseSse(body.model, { opportunity: 'withdraw' }, null)
      }
    },
  })
  app = buildApp(creatorEnvironment, {
    databasePath,
    aiTransport: { fetch: transport.fetch },
  })
  try {
    const path = await create()
    await choose(path, 'Предложить договорённость · Вечерние смены')
    await expect
      .poll(() =>
        transport.calls.some(
          ({ phase, count }) => phase === 'iw_director_v1' && !count,
        ),
      )
      .toBe(true)
    const key = randomUUID()
    const url = path + '/turns/' + key
    const before = transport.calls.length
    const posted = await app.inject({
      method: 'POST',
      url: path + '/turns',
      payload: {
        idempotencyKey: key,
        expectedWorldVersion: 1,
        action: {
          type: 'freeText',
          text: 'Предложу вести график силами жильцов.',
        },
      },
    })
    expect(posted.statusCode).toBe(202)
    expect((await app.inject(url)).json().status).toBe('pending')
    release()
    await expect
      .poll(async () => (await app.inject(url)).json())
      .toMatchObject({ status: 'failed', error: { code: 'budget_exceeded' } })
    expect(transport.calls).toHaveLength(before)
    expect((await app.inject(path)).json().scene.worldVersion).toBe(1)
    const db = openMigratedDatabase(databasePath)
    try {
      expect(
        db
          .prepare(
            "SELECT billing_state FROM usage_records WHERE operation = 'direct'",
          )
          .pluck()
          .all(),
      ).toEqual(['unknown'])
    } finally {
      db.close()
    }
  } finally {
    release()
  }
})
