import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  campaignListSchema,
  campaignViewSchema,
  publicJournalSchema,
  turnStatusSchema,
  type ScenarioKey,
} from '@infinite-worlds/contracts'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.ts'
import { mockNarrative } from '../src/game/narrative.ts'
import { stableId } from '../src/game/model.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import { migrateDatabase } from '../src/storage/database.ts'

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp>

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'infinite-worlds-game-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
  app = buildApp({ LOG_LEVEL: 'silent' }, { databasePath })
})

afterEach(async () => {
  await app.close()
  rmSync(directory, { recursive: true, force: true })
})

async function create(scenarioKey: ScenarioKey = 'southern-range') {
  const response = await app.inject({
    method: 'POST',
    url: '/api/campaigns',
    payload: { scenarioKey },
  })
  expect(response.statusCode).toBe(201)
  return campaignViewSchema.parse(response.json())
}

async function read(id: string) {
  const response = await app.inject({
    method: 'GET',
    url: `/api/campaigns/${id}`,
  })
  expect(response.statusCode).toBe(200)
  return campaignViewSchema.parse(response.json())
}

function command(
  id: string,
  version: number,
  text: string,
  key = randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url: `/api/campaigns/${id}/turns`,
    payload: {
      idempotencyKey: key,
      expectedWorldVersion: version,
      action: { type: 'freeText', text },
    },
  })
}

async function play(id: string, version: number, text: string) {
  const response = await command(id, version, text)
  expect(response.statusCode, response.body).toBe(200)
  const result = turnStatusSchema.parse(response.json())
  if (result.status !== 'committed') throw new Error('Expected confirmed scene')
  expect(result.scene.worldVersion).toBe(version + 1)
  return result.scene
}

it('resolves the southern range through access, dialogue and archive evidence', async () => {
  const opening = await create()
  const scene = await play(
    opening.id,
    0,
    'перейди мостик затем поговори Лада о допуск затем если получилось перейди архив',
  )
  expect(scene.blocks).toContainEqual({ type: 'location', name: 'архив' })
  await play(opening.id, 1, 'осмотри архив')
  const ending = await play(opening.id, 2, 'проверь архивная запись')
  expect(JSON.stringify(ending)).toContain(
    'Главная загадка расследования раскрыта',
  )
  expect(ending.choices).toEqual([])
  expect(JSON.stringify((await read(opening.id)).knowledge)).toContain(
    'Телеметрия перенесена',
  )
})

it('resolves the southern range via parallel work, elapsed time and a second clue', async () => {
  const { id } = await create()
  await play(id, 0, 'перейди лаборатория')
  await play(
    id,
    1,
    'параллельно поручи Сана: проверить буфер и поручи Марк: сверить журнал затем осмотри лаборатория',
  )
  const inProgress = await read(id)
  expect(inProgress.gameTick).toBe(6)
  expect(
    inProgress.assignments.map(({ status, dueTick }) => [status, dueTick]),
  ).toEqual([
    ['completed', 6],
    ['active', 9],
  ])
  await play(id, 2, 'подожди 5')
  expect(
    (await read(id)).assignments.every(({ status }) => status === 'completed'),
  ).toBe(true)
  const ending = await play(id, 3, 'проверь сводка проверок')
  expect(JSON.stringify(ending)).toContain(
    'Главная загадка расследования раскрыта',
  )
})

it('handles partial success, skips a dependent step without advancing time, and isolates campaigns', async () => {
  const { id } = await create()
  const independent = await create()
  await play(id, 0, 'перейди лаборатория')
  await play(id, 1, 'осмотри лаборатория')
  await play(id, 2, 'подожди 4')
  const result = await play(
    id,
    3,
    'параллельно поручи Сана: проверить буфер и поручи Марк: сверить журнал затем если получилось осмотри лаборатория',
  )
  expect(JSON.stringify(result)).toContain('Зависимое действие пропущено')
  const view = await read(id)
  expect(view.gameTick).toBe(10)
  expect(view.assignments.map(({ npcName }) => npcName)).toEqual(['Марк'])
  expect(await read(independent.id)).toEqual(independent)
})

it('plays the municipal archive with the same rules', async () => {
  const { id } = await create('municipal-archive')
  await play(id, 0, 'перейди читальный зал')
  await play(id, 1, 'осмотри читальный зал')
  const ending = await play(id, 2, 'проверь копия описи')
  expect(JSON.stringify(ending)).toContain(
    'Главная загадка расследования раскрыта',
  )
  expect(JSON.stringify((await read(id)).knowledge)).toContain(
    'Искомая опись подшита',
  )
})

it('projects only the disclosed archive document and keeps reads free of provider work', async () => {
  await app.close()
  const provider = {
    interpret: vi.fn(mockNarrative.interpret),
    narrate: vi.fn(mockNarrative.narrate),
  }
  app = buildApp({ LOG_LEVEL: 'silent' }, { databasePath, provider })
  const first = await create('municipal-archive')
  const second = await create('municipal-archive')
  expect(first.visualPassport).toMatchObject({
    schemaVersion: 2,
    presetId: 'neutral',
  })
  expect(first.artifacts).toBeUndefined()
  await play(first.id, 0, 'перейди читальный зал')
  expect((await read(first.id)).artifacts).toBeUndefined()
  expect((await play(first.id, 1, 'осмотри читальный зал')).cue).toBeUndefined()
  const view = await read(first.id)
  expect(view.artifacts).toEqual([
    {
      id: 'archive-register',
      kind: 'document',
      title: 'Лист регистрации описи',
      sections: [
        { title: 'Опись', text: 'На столе лежит копия описи.' },
        { title: 'Реквизиты', text: 'Место обнаружения — читальный зал.' },
      ],
    },
  ])
  expect(JSON.stringify(view.artifacts)).not.toContain('Искомая опись подшита')
  expect(await read(second.id)).toEqual(second)
  expect(await read(first.id)).toEqual(view)
  expect(provider.interpret).toHaveBeenCalledTimes(2)
  expect(provider.narrate).toHaveBeenCalledTimes(2)
})

it('persists and replays transmission only for a publicly completed assignment', async () => {
  const { id } = await create()
  expect((await play(id, 0, 'перейди лаборатория')).cue).toBeUndefined()
  expect(
    (await play(id, 1, 'поручи Сана: проверить буфер')).cue,
  ).toBeUndefined()
  const key = randomUUID()
  const completion = await command(id, 2, 'подожди 5', key)
  expect(completion.statusCode).toBe(200)
  expect(completion.json().scene.cue).toEqual({
    schemaVersion: 1,
    effect: 'transmission',
  })
  expect((await command(id, 2, 'подожди 5', key)).json()).toEqual(
    completion.json(),
  )
  expect((await read(id)).scene).toEqual(completion.json().scene)
})

it('rejects a second active order for the same NPC and rolls back a turn that exceeds the time limit', async () => {
  const { id } = await create()
  await play(id, 0, 'перейди лаборатория')
  await play(id, 1, 'поручи Сана: проверить буфер')
  const denied = await play(id, 2, 'поручи Сана: проверить буфер')
  expect(JSON.stringify(denied)).toContain('Действие сейчас недоступно')
  const before = await read(id)
  expect(before.gameTick).toBe(3)
  expect(before.assignments).toHaveLength(1)
  const overflow = await command(
    id,
    3,
    'подожди 60 затем подожди 60 затем подожди 1',
  )
  expect(overflow.statusCode).toBe(422)
  expect(overflow.json()).toEqual({ code: 'turn_limit', retryable: false })
  expect(await read(id)).toEqual(before)
  const journal = await app.inject({
    url: `/api/campaigns/${id}/journal?afterVersion=3`,
  })
  expect(journal.json()).toEqual({ scenes: [], nextAfterVersion: null })
})

it('retains the input hash preimage and replays the original response after later turns', async () => {
  const { id } = await create()
  const key = randomUUID()
  const first = await command(id, 0, '  подожди 1  ', key)
  expect(first.statusCode).toBe(200)
  await play(id, 1, 'подожди 2')
  const replay = await command(id, 0, 'подожди 1', key)
  expect(replay.statusCode).toBe(200)
  expect(replay.json()).toEqual(first.json())
  expect((await command(id, 0, 'подожди 3', key)).json()).toEqual({
    code: 'key_conflict',
    retryable: false,
  })
  expect((await command(id, 0, 'подожди 3')).json()).toEqual({
    code: 'version_conflict',
    retryable: false,
  })
  const status = await app.inject({ url: `/api/campaigns/${id}/turns/${key}` })
  expect(status.json()).toEqual(first.json())
  const db = new Database(databasePath, { readonly: true })
  try {
    const row = db
      .prepare(
        'select request_json, request_hash from turns where campaign_id = ? and idempotency_key = ?',
      )
      .get(id, key) as { request_json: string; request_hash: string }
    expect(row.request_json).toBe(
      JSON.stringify({
        expectedWorldVersion: 0,
        action: { type: 'freeText', text: 'подожди 1' },
      }),
    )
    expect(row.request_hash).toBe(
      createHash('sha256').update(row.request_json).digest('hex'),
    )
  } finally {
    db.close()
  }
})

it('validates server-bound choices and reads projected pages without invoking a provider', async () => {
  await app.close()
  const interpret = vi.fn(mockNarrative.interpret)
  const narrate = vi.fn(mockNarrative.narrate)
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    { databasePath, provider: { interpret, narrate } },
  )
  const opening = await create()
  const { id } = opening
  const postChoice = (choiceId: string, expectedWorldVersion = 0) =>
    app.inject({
      method: 'POST',
      url: `/api/campaigns/${id}/turns`,
      payload: {
        idempotencyKey: randomUUID(),
        expectedWorldVersion,
        action: { type: 'choose', choiceId },
      },
    })
  expect((await postChoice(randomUUID())).json()).toEqual({
    code: 'action_rejected',
    retryable: false,
  })
  expect((await postChoice(opening.scene.choices[0].id)).statusCode).toBe(200)
  expect((await postChoice(opening.scene.choices[0].id, 1)).statusCode).toBe(
    422,
  )
  expect(interpret).not.toHaveBeenCalled()
  expect(narrate).toHaveBeenCalledTimes(1)
  const before = await read(id)
  const cards = campaignListSchema.parse(
    (await app.inject({ url: '/api/campaigns?limit=1' })).json(),
  )
  expect(cards.campaigns[0]).toMatchObject({
    title: before.title,
    worldVersion: 1,
  })
  const page = async (afterVersion: number) =>
    publicJournalSchema.parse(
      (
        await app.inject({
          url: `/api/campaigns/${id}/journal?limit=1&afterVersion=${afterVersion}`,
        })
      ).json(),
    )
  expect(await page(-1)).toEqual({
    scenes: [opening.scene],
    nextAfterVersion: 0,
  })
  expect(await page(0)).toEqual({
    scenes: [before.scene],
    nextAfterVersion: null,
  })
  expect(
    before.knownNpcs.every(
      (npc) => Object.keys(npc).sort().join(',') === 'id,name',
    ),
  ).toBe(true)
  expect(
    JSON.stringify({ cards, before, journal: await page(-1) }),
  ).not.toMatch(
    /choicePlans|storyBible|npcKnowledge|causeEventSeq|requestJson/u,
  )
  expect(await read(id)).toEqual(before)
  expect(interpret).not.toHaveBeenCalled()
  expect(narrate).toHaveBeenCalledTimes(1)
})

it('rejects hostile Host/Origin and unknown targets with safe public errors', async () => {
  const { id } = await create()
  for (const headers of [
    { host: 'outside.example' },
    { origin: 'https://outside.example' },
  ]) {
    const response = await app.inject({ url: '/api/campaigns', headers })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({
      code: 'forbidden_origin',
      retryable: false,
    })
  }
  expect(
    (
      await app.inject({
        url: '/api/campaigns',
        headers: { origin: 'http://127.0.0.1:5173' },
      })
    ).statusCode,
  ).toBe(200)
  for (const [hidden, invented] of [
    ['проверь архивная запись', 'проверь несуществующая улика'],
    ['перейди закрытый отсек', 'перейди вымышленный отсек'],
    ['поговори Вера о сигнале', 'поговори Незнакомка о сигнале'],
    ['поручи Мирон: прочитать запись', 'поручи Незнакомец: прочитать запись'],
  ]) {
    const denied = await command(id, 0, hidden)
    const fake = await command(id, 0, invented)
    expect(denied.statusCode).toBe(422)
    expect(denied.json()).toEqual(fake.json())
  }
  expect((await read(id)).scene.worldVersion).toBe(0)
})

it('rejects injected plan references and invalid narration without publishing world changes', async () => {
  await app.close()
  const provider = {
    interpret: vi.fn(mockNarrative.interpret),
    narrate: vi.fn(mockNarrative.narrate),
  }
  app = buildApp({ LOG_LEVEL: 'silent' }, { databasePath, provider })
  const opening = await create()
  provider.interpret.mockResolvedValueOnce({
    kind: 'plan',
    plan: {
      steps: [
        {
          command: {
            type: 'discoverClue',
            leadId: stableId('southern-range', 'secret'),
          },
          requires: [],
        },
      ],
    },
  })
  const forged = await command(opening.id, 0, 'подожди 1')
  expect(forged.statusCode).toBe(502)
  expect(forged.json()).toEqual({
    code: 'invalid_provider_response',
    retryable: true,
  })
  expect(provider.narrate).not.toHaveBeenCalled()
  provider.narrate.mockResolvedValueOnce({
    lines: [{ outcomeId: randomUUID(), templateId: randomUUID() }],
  })
  const invalidNarration = await command(opening.id, 0, 'перейди лаборатория')
  expect(invalidNarration.statusCode).toBe(502)
  expect(invalidNarration.json()).toEqual({
    code: 'invalid_provider_response',
    retryable: true,
  })
  expect(await read(opening.id)).toEqual(opening)
})

it('keeps the original failed turn after repeated provider errors and accepts a different action', async () => {
  await app.close()
  const invalidNarration = {
    lines: [{ outcomeId: randomUUID(), templateId: randomUUID() }],
  }
  const narrate = vi
    .fn(mockNarrative.narrate)
    .mockResolvedValueOnce(invalidNarration)
    .mockResolvedValueOnce(invalidNarration)
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    { databasePath, provider: { ...mockNarrative, narrate } },
  )
  const opening = await create()
  const originalKey = randomUUID()
  const statusUrl = `/api/campaigns/${opening.id}/turns/${originalKey}`
  const problem = { code: 'invalid_provider_response', retryable: true }
  const failed = { status: 'failed', reason: 'temporary', error: problem }
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await command(opening.id, 0, 'подожди 5', originalKey)
    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual(problem)
    expect((await app.inject({ url: statusUrl })).json()).toEqual(failed)
    expect(await read(opening.id)).toEqual(opening)
  }
  expect(narrate).toHaveBeenCalledTimes(2)
  const different = await command(opening.id, 0, 'подожди 2')
  expect(different.statusCode, different.body).toBe(200)
  expect((await read(opening.id)).gameTick).toBe(2)
  expect((await app.inject({ url: statusUrl })).json()).toEqual(failed)
  expect(
    (await command(opening.id, 0, 'подожди 5', originalKey)).json(),
  ).toEqual({
    code: 'version_conflict',
    retryable: false,
  })
})

it('times out a provider that ignores abort, retries the same key, and discards the original late result', async () => {
  await app.close()
  const late = Promise.withResolvers<unknown>()
  const receivedSignal = Promise.withResolvers<AbortSignal>()
  const interpret = vi
    .fn(mockNarrative.interpret)
    .mockImplementationOnce((_input, signal) => {
      receivedSignal.resolve(signal)
      return late.promise
    })
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    {
      databasePath,
      deadlineMs: 200,
      leaseMs: 2_000,
      provider: { interpret, narrate: mockNarrative.narrate },
    },
  )
  const { id } = await create()
  const key = randomUUID()
  const pending = command(id, 0, 'подожди 1', key)
  const signal = await receivedSignal.promise
  const status = await app.inject({ url: `/api/campaigns/${id}/turns/${key}` })
  expect(status.json()).toEqual({ status: 'pending' })
  const response = await pending
  expect(response.statusCode).toBe(503)
  expect(signal.aborted).toBe(true)
  expect((await read(id)).gameTick).toBe(0)
  const retry = await command(id, 0, 'подожди 1', key)
  expect(retry.statusCode, retry.body).toBe(200)
  late.resolve({
    kind: 'plan',
    plan: { steps: [{ command: { type: 'wait', minutes: 50 }, requires: [] }] },
  })
  expect((await read(id)).gameTick).toBe(1)
  expect((await read(id)).scene.worldVersion).toBe(1)
})

it('shares the deadline between interpretation and narration', async () => {
  await app.close()
  let now = 1_000
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    {
      databasePath,
      clock: () => now,
      provider: {
        interpret(input, signal) {
          now += 7_000
          return mockNarrative.interpret(input, signal)
        },
        narrate(input, signal) {
          now += 4_000
          return mockNarrative.narrate(input, signal)
        },
      },
    },
  )
  const opening = await create()
  expect((await command(opening.id, 0, 'подожди 1')).statusCode).toBe(503)
  expect(await read(opening.id)).toEqual(opening)
})

it('shuts down cleanly with an outstanding provider call and resumes the turn after restart', async () => {
  await app.close()
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<unknown>()
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    {
      databasePath,
      provider: {
        ...mockNarrative,
        interpret: () => {
          started.resolve()
          return late.promise
        },
      },
    },
  )
  const opening = await create()
  const key = randomUUID()
  const pending = command(opening.id, 0, 'подожди 1', key)
  await started.promise
  await app.close()
  const interrupted = await pending
  expect(interrupted.statusCode).toBe(503)
  expect(interrupted.json()).toEqual({ code: 'interrupted', retryable: true })
  app = buildApp({ LOG_LEVEL: 'silent' }, { databasePath })
  expect(await read(opening.id)).toEqual(opening)
  expect(await statusOf(opening.id, key)).toEqual({
    status: 'failed',
    reason: 'interrupted',
    error: { code: 'interrupted', retryable: true },
  })
  expect((await command(opening.id, 0, 'подожди 1', key)).statusCode).toBe(200)
})

async function statusOf(id: string, key: string) {
  const response = await app.inject({
    url: `/api/campaigns/${id}/turns/${key}`,
  })
  expect(response.statusCode).toBe(200)
  return turnStatusSchema.parse(response.json())
}

function storedAttempt(id: string, key: string) {
  const db = new Database(databasePath, { readonly: true })
  try {
    return db
      .prepare(
        'select status, attempt_no, failure_code, failure_detail from turns where campaign_id = ? and idempotency_key = ?',
      )
      .get(id, key)
  } finally {
    db.close()
  }
}

it.each([
  {
    code: 'turn_limit',
    text: 'подожди 60 затем подожди 60 затем подожди 1',
    calls: 1,
  },
  { code: 'unsupported_campaign', text: 'подожди 1', calls: 0 },
  { code: 'action_rejected', text: 'несуществующая команда', calls: 1 },
])(
  'persists and replays $code across restart without starting another attempt',
  async ({ code, text, calls }) => {
    await app.close()
    const provider = {
      interpret: vi.fn(mockNarrative.interpret),
      narrate: vi.fn(mockNarrative.narrate),
    }
    const restart = () =>
      buildApp({ LOG_LEVEL: 'silent' }, { databasePath, provider })
    app = restart()
    const { id } = await create()
    if (code === 'unsupported_campaign') {
      const db = new Database(databasePath)
      try {
        db.prepare(
          "UPDATE campaigns SET settings_json = json_set(settings_json, '$.scenario.version', 42) WHERE id = ?",
        ).run(id)
      } finally {
        db.close()
      }
      expect((await read(id)).status).toBe('unsupported')
    }
    const key = randomUUID()
    const error = { code, retryable: false }
    const failed = { status: 'failed', reason: 'rejected', error }
    const first = await command(id, 0, text, key)
    expect(first.statusCode).toBe(422)
    expect(first.json()).toEqual(error)
    expect(await statusOf(id, key)).toEqual(failed)
    expect(storedAttempt(id, key)).toEqual({
      status: 'failed',
      attempt_no: 1,
      failure_code: 'rejected',
      failure_detail: code,
    })
    await app.close()
    app = restart()
    expect(await statusOf(id, key)).toEqual(failed)
    const replay = await command(id, 0, text, key)
    expect(replay.statusCode).toBe(422)
    expect(replay.json()).toEqual(error)
    expect((await command(id, 0, text + '!', key)).statusCode).toBe(409)
    expect(provider.interpret).toHaveBeenCalledTimes(calls)
    expect(provider.narrate).not.toHaveBeenCalled()
    expect(storedAttempt(id, key)).toEqual({
      status: 'failed',
      attempt_no: 1,
      failure_code: 'rejected',
      failure_detail: code,
    })
    expect((await read(id)).scene.worldVersion).toBe(0)
  },
)

it.each([
  { code: 'invalid_provider_response', httpStatus: 502 },
  { code: 'temporary', httpStatus: 503 },
])(
  'preserves $code and allows a new attempt after restart',
  async ({ code, httpStatus }) => {
    await app.close()
    const provider = {
      interpret: vi.fn(mockNarrative.interpret),
      narrate: vi.fn(mockNarrative.narrate),
    }
    if (code === 'invalid_provider_response')
      provider.narrate.mockResolvedValueOnce({ secret: 'private draft' })
    else
      provider.interpret.mockRejectedValueOnce(
        new Error('private technical details'),
      )
    const restart = () =>
      buildApp({ LOG_LEVEL: 'silent' }, { databasePath, provider })
    app = restart()
    const { id } = await create()
    const key = randomUUID()
    const first = await command(id, 0, 'подожди 1', key)
    const error = { code, retryable: true }
    const failed = { status: 'failed', reason: 'temporary', error }
    expect(first.statusCode).toBe(httpStatus)
    expect(first.json()).toEqual(error)
    expect(await statusOf(id, key)).toEqual(failed)
    await app.close()
    app = restart()
    expect(await statusOf(id, key)).toEqual(failed)
    expect((await read(id)).gameTick).toBe(0)
    expect(storedAttempt(id, key)).toMatchObject({
      attempt_no: 1,
      failure_detail: code,
    })
    const retry = await command(id, 0, 'подожди 1', key)
    expect(retry.statusCode, retry.body).toBe(200)
    expect(await statusOf(id, key)).toEqual(retry.json())
    expect(storedAttempt(id, key)).toMatchObject({
      attempt_no: 2,
      failure_code: null,
      failure_detail: null,
    })
    expect((await read(id)).gameTick).toBe(1)
    expect(provider.interpret).toHaveBeenCalledTimes(2)
  },
)

it('projects an expired lease as interrupted on GET and only recovers it when reserving', async () => {
  const { id } = await create()
  await app.close()
  const key = randomUUID()
  const storage = openCampaignStorage(databasePath, () => 1_000)
  try {
    expect(
      storage.reserveTurn(
        id,
        {
          idempotencyKey: key,
          expectedWorldVersion: 0,
          action: { type: 'freeText', text: 'подожди 1' },
        },
        100,
      ),
    ).toMatchObject({ status: 'reserved' })
  } finally {
    storage.close()
  }
  const interpret = vi.fn(mockNarrative.interpret)
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    {
      databasePath,
      clock: () => 1_100,
      provider: { ...mockNarrative, interpret },
    },
  )
  expect(await statusOf(id, key)).toEqual({
    status: 'failed',
    reason: 'interrupted',
    error: { code: 'interrupted', retryable: true },
  })
  expect(storedAttempt(id, key)).toEqual({
    status: 'pending',
    attempt_no: 1,
    failure_code: null,
    failure_detail: null,
  })
  expect(interpret).not.toHaveBeenCalled()
  expect((await command(id, 0, 'подожди 1', key)).statusCode).toBe(200)
  expect(storedAttempt(id, key)).toMatchObject({
    status: 'committed',
    attempt_no: 2,
  })
})

it('uses typed location, dialogue and clue blocks when the narrator omits every public outcome', async () => {
  await app.close()
  const narrate = vi.fn(mockNarrative.narrate).mockResolvedValue({ lines: [] })
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    { databasePath, provider: { ...mockNarrative, narrate } },
  )
  const { id } = await create()
  const scene = await play(
    id,
    0,
    'перейди мостик затем поговори Лада о допуск затем если получилось перейди архив',
  )
  expect(scene.blocks).toEqual([
    { type: 'location', name: 'архив' },
    { type: 'description', text: 'Вы прибыли в локацию «мостик».' },
    {
      type: 'dialogue',
      speaker: 'Лада',
      text: 'Я разрешаю осмотреть архив. Начните с отмеченной записи.',
    },
    { type: 'clue', text: 'Лада разрешила войти в архив.' },
    { type: 'description', text: 'Вы прибыли в локацию «архив».' },
  ])
  expect((await read(id)).knowledge).toEqual([
    { text: 'Лада разрешила войти в архив.' },
  ])
  expect(JSON.stringify(narrate.mock.calls[0][0])).not.toMatch(
    /npcId|factId|телеметрия перенесена|Внутренний маркер/iu,
  )
  const journal = await app.inject({
    url: `/api/campaigns/${id}/journal?afterVersion=0`,
  })
  expect(publicJournalSchema.parse(journal.json()).scenes).toEqual([scene])
})

it.each([
  {
    scenarioKey: 'southern-range' as const,
    role: 'дежурный следователь',
    situation: 'пропала телеметрия',
    goal: 'нужно выяснить',
  },
  {
    scenarioKey: 'municipal-archive' as const,
    role: 'сотрудник муниципального архива',
    situation: 'в каталоге её нет',
    goal: 'Найдите опись',
  },
])(
  'introduces the role, problem and goal in $scenarioKey without giving away the solution',
  async ({ scenarioKey, role, situation, goal }) => {
    const opening = await create(scenarioKey)
    expect(opening).toMatchObject({
      status: 'active',
      gameTick: 0,
      knowledge: [],
      scene: { worldVersion: 0 },
    })
    const [place, explanation] = opening.scene.blocks
    expect(place.type).toBe('location')
    expect(explanation.type).toBe('description')
    const intro = JSON.stringify(explanation)
    for (const detail of [role, situation, goal])
      expect(intro).toContain(detail)
    expect(intro).not.toMatch(/Искомая опись подшита|Телеметрия перенесена/u)
  },
)

it('marks a campaign complete at the end of a compound turn and keeps its confirmed replay', async () => {
  await app.close()
  const interpret = vi.fn(mockNarrative.interpret)
  app = buildApp(
    { LOG_LEVEL: 'silent' },
    { databasePath, provider: { ...mockNarrative, interpret } },
  )
  const { id } = await create('municipal-archive')
  await play(id, 0, 'перейди читальный зал')
  await play(id, 1, 'осмотри читальный зал')
  const before = await read(id)
  expect(before.status).toBe('active')
  const key = randomUUID()
  const text = 'проверь копия описи затем если получилось подожди 2'
  const confirmed = await command(id, 2, text, key)
  expect(confirmed.statusCode, confirmed.body).toBe(200)
  const complete = await read(id)
  expect(complete).toMatchObject({
    status: 'completed',
    gameTick: before.gameTick + 3,
    scene: { worldVersion: 3 },
  })
  const list = campaignListSchema.parse(
    (await app.inject({ url: '/api/campaigns' })).json(),
  )
  expect(list.campaigns).toEqual([
    expect.objectContaining({ id, status: 'completed', worldVersion: 3 }),
  ])
  expect((await command(id, 2, text, key)).json()).toEqual(confirmed.json())
  const next = await command(id, 3, 'подожди 1')
  expect(next.statusCode).toBe(422)
  expect(next.json()).toEqual({ code: 'action_rejected', retryable: false })
  expect(interpret).toHaveBeenCalledTimes(3)
  expect(await read(id)).toEqual(complete)
})
