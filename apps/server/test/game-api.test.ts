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
  expect((await pending).statusCode).toBe(503)
  app = buildApp({ LOG_LEVEL: 'silent' }, { databasePath })
  expect(await read(opening.id)).toEqual(opening)
  expect((await command(opening.id, 0, 'подожди 1', key)).statusCode).toBe(200)
})
