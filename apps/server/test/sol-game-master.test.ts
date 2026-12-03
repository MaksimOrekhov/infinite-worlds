import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claimLocalSpending } from '../src/ai/local-spending.ts'
import { tokenCountRequest } from '../src/ai/wire.ts'
import { createGameMaster } from '../src/experiment/game-master.ts'
import {
  lockInherited,
  openMasterLedger,
  readInherited,
} from '../src/experiment/game-master-ledger.ts'
import {
  autoPollMs,
  recoverMs,
  reservationNano,
} from '../src/experiment/game-master-wire.ts'

const brief = 'Камерная история о возвращении домой.'
const bible = 'ПРИВАТНЫЙ КАНОН.'
const storyState = 'ПРИВАТНОЕ СОСТОЯНИЕ.'
const opening = {
  prose: 'Дом казался меньше, чем в детстве.',
  choices: [' Вернуться домой. ', 'Вернуться домой.', ' '],
  complete: false,
  storyState,
}
const usage = {
  input_tokens: 1000,
  output_tokens: 800,
  total_tokens: 1800,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 300 },
}
const id = 'resp_test_master'
const requestId = 'req_offline_master'
const inherited = {
  stamp: 'baseline',
  confirmed: 275_117_600n,
  unknown: 94_617_500n,
  accepted: 1,
  application: 10_369_735_100n,
}
const response = (text: string, fields: Record<string, unknown> = {}) =>
  Response.json(
    {
      id,
      status: 'completed',
      model: 'gpt-6.2-sol',
      service_tier: 'default',
      usage,
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
      ...fields,
    },
    { headers: { 'x-request-id': requestId } },
  )

let directory: string
let now: number
let ledger: ReturnType<typeof openMasterLedger>
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'iw-sol-experiment-'))
  now = 100_000
  ledger = openMasterLedger(join(directory, 'game.sqlite'))
  ledger.init(brief, inherited, 'Офлайн-проверка журнала')
})
afterEach(() => {
  ledger.close()
  rmSync(directory, { recursive: true, force: true })
})

function restart() {
  ledger.close()
  ledger = openMasterLedger(join(directory, 'game.sqlite'))
}

function fixture(
  options: {
    post?: (phase: string, context: unknown) => Response
    get?: () => Response
    count?: number
    snapshot?: () => typeof inherited
  } = {},
) {
  const calls: string[] = []
  const inputs: unknown[] = []
  let lastCountBody: unknown
  const pin = vi.fn()
  const warn = vi.fn()
  const game = createGameMaster({
    ledger,
    apiKey: 'offline-transport-key',
    inherited: options.snapshot ?? (() => inherited),
    pin,
    now: () => now,
    wait: async (ms) => {
      now += ms
    },
    signal: new AbortController().signal,
    warn,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname
      if (init?.method === 'GET') {
        expect(path).toBe('/v1/responses/' + id)
        calls.push('get')
        return options.get?.() ?? response(JSON.stringify({ bible }))
      }
      const body = JSON.parse(String(init?.body))
      if (path === '/v1/responses/input_tokens') {
        lastCountBody = body
        calls.push('count')
        expect(ledger.exposures().held).toBe(reservationNano)
        return Response.json({
          object: 'response.input_tokens',
          input_tokens: options.count ?? 950,
        })
      }
      expect(path).toBe('/v1/responses')
      expect(body).toMatchObject({
        model: 'gpt-6.2-sol',
        reasoning: { effort: 'high' },
        service_tier: 'default',
        max_output_tokens: 32000,
        background: true,
        stream: false,
        store: false,
        truncation: 'disabled',
        prompt_cache_options: { mode: 'explicit', ttl: '30m' },
        tools: [],
      })
      expect(lastCountBody).toEqual(tokenCountRequest(body))
      expect(ledger.latest()?.state).toBe('dispatching')
      expect(ledger.exposures().held).toBe(reservationNano)
      const phase = body.text.format.name
      const context = JSON.parse(body.input[1].content)
      inputs.push(context)
      calls.push(phase)
      return (
        options.post?.(phase, context) ??
        response(JSON.stringify(phase === 'iw_sol_bible' ? { bible } : opening))
      )
    },
  })
  return { game, calls, inputs, pin, warn }
}

it('keeps the complete history and private canon on restart, without leaking either private field to the player', async () => {
  const a = fixture()
  await a.game.play('bible')
  expect(a.game.publicHistory()).toEqual([])
  await a.game.play('opening')
  await expect(a.game.play('turn', 'Не отправлять до оценки')).rejects.toThrow(
    'граница',
  )
  expect(a.calls).toEqual(['count', 'iw_sol_bible', 'count', 'iw_sol_scene'])
  expect(a.game.publicHistory()[0].scene.choices).toEqual(['Вернуться домой.'])
  expect(JSON.stringify(a.game.publicHistory())).not.toContain('ПРИВАТН')
  a.game.approveOpening()
  await a.game.play('turn', 'Вернуться домой.')
  restart()
  const b = fixture({
    post: () =>
      response(
        '```json\n' +
          JSON.stringify({
            ...opening,
            prose: 'За окнами уже погасли фонари.',
            complete: true,
          }) +
          '\n```',
      ),
  })
  await b.game.resume()
  expect(b.calls).toEqual([])
  await b.game.play('turn', 'Решение свободным текстом')
  expect(b.inputs[0]).toMatchObject({
    brief,
    bible,
    storyState,
    action: 'Решение свободным текстом',
    history: [
      { n: 2, action: null, scene: { prose: opening.prose } },
      { n: 3, action: 'Вернуться домой.', scene: { prose: opening.prose } },
    ],
  })
  expect(b.game.publicHistory().at(-1)?.scene).toEqual({
    prose: 'За окнами уже погасли фонари.',
    complete: true,
    choices: [],
  })
  expect(ledger.exposures()).toEqual({ confirmed: 40_000_000n, held: 0n })
  await expect(b.game.play('turn', 'Дополнительный ход')).rejects.toThrow(
    'уже завершена',
  )
  expect(b.calls).toEqual(['count', 'iw_sol_scene'])
})

it('reuses the saved Response ID after a dropped GET and validates the paid candidate after a second restart', async () => {
  const first = fixture({
    post: () => response('', { status: 'queued', usage: null, output: [] }),
    get: () => {
      throw new Error('dropped')
    },
  })
  await first.game.play('bible')
  expect(ledger.latest()).toMatchObject({
    state: 'remote',
    response_id: id,
    request_id: requestId,
  })
  expect(first.calls).toEqual(['count', 'iw_sol_bible', 'get'])
  expect(ledger.exposures().held).toBe(reservationNano)
  restart()
  const second = fixture()
  const publish = vi.spyOn(ledger, 'publish').mockImplementationOnce(() => {
    throw new Error('restart after payment')
  })
  await expect(second.game.resume()).rejects.toThrow('restart after payment')
  expect(publish).toHaveBeenCalledOnce()
  expect(ledger.latest()).toMatchObject({
    state: 'paid',
    actual_nano: 10_000_000,
  })
  expect(second.calls).toEqual(['get'])
  restart()
  const third = fixture()
  await third.game.resume()
  expect(third.calls).toEqual([])
  expect(ledger.latest()).toMatchObject({
    state: 'published',
    private_state: bible,
  })
  expect(ledger.exposures()).toEqual({ confirmed: 10_000_000n, held: 0n })
})

it('blocks all new payments on a POST with an unknown outcome and retains the full reserve', async () => {
  const a = fixture({
    post: () => {
      throw new Error('connection lost')
    },
  })
  await a.game.play('bible')
  expect(ledger.latest()).toMatchObject({
    state: 'unknown',
    response_id: null,
    actual_nano: null,
  })
  restart()
  const b = fixture()
  await b.game.resume()
  await expect(b.game.play('bible')).rejects.toThrow('остановлен')
  expect(a.calls).toEqual(['count', 'iw_sol_bible'])
  expect(b.calls).toEqual([])
  expect(ledger.exposures()).toEqual({ confirmed: 0n, held: 640_000_000n })
})

it('ends automatic polling on time and keeps the reserve past a lost recovery window', async () => {
  const a = fixture({
    post: () => response('', { status: 'queued', usage: null, output: [] }),
    get: () => response('', { status: 'in_progress', usage: null, output: [] }),
  })
  const begun = now
  await a.game.play('bible')
  expect(now - begun).toBe(autoPollMs)
  expect(ledger.latest()).toMatchObject({
    state: 'remote',
    response_id: id,
    manual_polls: 0,
  })
  restart()
  const b = fixture({
    get: () => response('', { status: 'in_progress', usage: null, output: [] }),
  })
  await b.game.resume()
  expect(b.calls).toEqual(['get'])
  expect(ledger.latest()).toMatchObject({ state: 'remote', manual_polls: 1 })
  now = begun + recoverMs
  await b.game.resume()
  expect(b.calls).toEqual(['get'])
  expect(ledger.latest()).toMatchObject({
    state: 'unknown',
    diagnostic: 'recovery_window_elapsed',
  })
  expect(ledger.exposures().held).toBe(reservationNano)
})

it('preserves a paid invalid candidate privately and stops before the next request', async () => {
  const a = fixture({ post: () => response('INVALID: ' + bible) })
  await a.game.play('bible')
  expect(ledger.latest()).toMatchObject({
    state: 'rejected',
    diagnostic: 'candidate_schema',
    raw: expect.stringContaining(bible),
  })
  expect(a.game.publicHistory()).toEqual([])
  restart()
  const b = fixture()
  await b.game.resume()
  await expect(b.game.play('opening')).rejects.toThrow('остановлен')
  expect(b.calls).toEqual([])
  expect(ledger.exposures()).toEqual({ confirmed: 10_000_000n, held: 0n })
})

it('warns near the token ceiling and forbids a paid request when attestation exceeds it', async () => {
  const a = fixture({ count: 127_000 })
  await a.game.play('bible')
  expect(a.warn).toHaveBeenCalledOnce()
  const b = fixture({ count: 128_001 })
  await b.game.play('opening')
  expect(b.calls).toEqual(['count'])
  expect(ledger.latest()).toMatchObject({
    state: 'unsent',
    diagnostic: 'input_ceiling',
  })
  expect(ledger.exposures().held).toBe(0n)
})

it.each([
  [
    'overfunded',
    { usage: { ...usage, input_tokens: 128_001, total_tokens: 128_801 } },
    'rejected',
    'input_ceiling',
  ],
  ['missing usage', { usage: null }, 'unknown', 'usage_missing_or_invalid'],
  [
    'unexpected tier',
    { service_tier: 'priority' },
    'unknown',
    'unpriced_model_or_tier',
  ],
])(
  'halts at the first financially unsafe response (%s)',
  async (_label, fields, state, diagnostic) => {
    const a = fixture({
      post: () => response(JSON.stringify({ bible }), fields),
    })
    await a.game.play('bible')
    expect(ledger.latest()).toMatchObject({ state, diagnostic })
    expect(ledger.exposures().held).toBe(
      state === 'unknown' ? reservationNano : 0n,
    )
    await expect(a.game.play('opening')).rejects.toThrow('остановлен')
    expect(a.calls).toEqual(['count', 'iw_sol_bible'])
  },
)

it('adds both source ledgers and refuses stale exposure or a new unknown without modifying either journal', async () => {
  const paths = ['production', 'benchmark'].map((name) =>
    join(directory, name + '.sqlite'),
  )
  const games = paths.map((path) => {
    const db = new Database(path)
    db.exec(`
      CREATE TABLE ai_budget (id INT, blocked TEXT, retry_after INT);
      INSERT INTO ai_budget VALUES (1,NULL,0);
      CREATE TABLE ai_finance_audit (id INT);
      CREATE TABLE billing_exceptions (operation_id TEXT,campaign_id TEXT,reserved_nano INT,resolved_at INT);
      CREATE TABLE usage_records (operation_id TEXT,campaign_id TEXT,billing_state TEXT,reserved_nano INT,actual_nano INT,slot_held INT);
    `)
    return db
  })
  try {
    const [production, benchmark] = games
    production.exec(`
      INSERT INTO billing_exceptions VALUES ('old','world',94617500,NULL);
      INSERT INTO usage_records VALUES ('old','world','unknown',94617500,NULL,1),('new','world','settled',0,237295500,0);
    `)
    benchmark.exec(
      "INSERT INTO usage_records VALUES ('bench','tests','settled',0,37822100,0)",
    )
    const base = readInherited(paths)
    expect(base).toEqual({ ...inherited, stamp: expect.any(String) })
    const a = fixture({ snapshot: () => base })
    await expect(a.game.play('bible')).rejects.toThrow('журналы изменились')
    expect(a.calls).toEqual([])
    benchmark.exec(
      "INSERT INTO usage_records VALUES ('unknown','tests','unknown',0,NULL,1)",
    )
    expect(() => readInherited(paths)).toThrow('неизвестное начисление')
    expect(
      production.prepare('SELECT * FROM billing_exceptions').all(),
    ).toHaveLength(1)
  } finally {
    games.forEach((db) => db.close())
  }
})

it('excludes other paid processes and leaves a durable pin after the experiment releases its OS lock', () => {
  const lock = join(directory, 'pay.sqlite')
  const production = claimLocalSpending('production', lock)
  try {
    expect(() => claimLocalSpending('experiment', lock)).toThrow('занял')
    expect(() => claimLocalSpending('benchmark', lock)).toThrow('занял')
  } finally {
    production.close()
  }
  const experiment = claimLocalSpending('experiment', lock)
  try {
    expect(() => claimLocalSpending('production', lock)).toThrow('занял')
    experiment.pin('one')
  } finally {
    experiment.close()
  }
  expect(() => claimLocalSpending('production', lock)).toThrow('до сверки')
  expect(() => claimLocalSpending('benchmark', lock)).toThrow('до сверки')
  const restarted = claimLocalSpending('experiment', lock)
  try {
    expect(restarted.pinned).toBe('one')
    expect(() => restarted.pin('two')).toThrow('не совпадает')
  } finally {
    restarted.close()
  }
})

it('guards the original SQLite files against a legacy writer without changing their data', () => {
  const path = join(directory, 'legacy.sqlite')
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec('CREATE TABLE sample (n INTEGER); INSERT INTO sample VALUES (1)')
  db.close()
  const before = readFileSync(path)
  const original = lockInherited([path])
  const legacy = new Database(path, { fileMustExist: true, timeout: 0 })
  try {
    expect(() => legacy.exec('INSERT INTO sample VALUES (2)')).toThrow('locked')
  } finally {
    legacy.close()
    original.close()
  }
  expect(readFileSync(path)).toEqual(before)
})

it('refuses a reservation that would exceed the full combined limit', () => {
  const isolated = openMasterLedger(join(directory, 'too-small.sqlite'))
  try {
    const application =
      inherited.confirmed + inherited.unknown + reservationNano - 1n
    isolated.init(
      brief,
      { ...inherited, application },
      'Офлайн-проверка общего лимита',
    )
    expect(() => isolated.begin('bible', null, 'digest')).toThrow(
      'полного резерва',
    )
    expect(isolated.exposures()).toEqual({ confirmed: 0n, held: 0n })
    expect(isolated.latest()).toBeUndefined()
  } finally {
    isolated.close()
  }
})
