import { fork } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import { backupDatabase, migrateDatabase } from '../src/storage/database.ts'
import { runFinanceCli } from '../src/storage/finance-cli.ts'
import { loadAiConfig } from '../src/ai/config.ts'
import { creatorEnvironment } from './creation-transport.ts'
import { campaignFixture } from './campaign-fixture.ts'

const migrations = fileURLToPath(new URL('../drizzle/', import.meta.url))
const migrationCount = readMigrationFiles({
  migrationsFolder: migrations,
}).length
let folder: string
let databasePath: string

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'infinite-worlds-миграции-'))
  databasePath = join(folder, 'world.sqlite')
})
afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function additionalMigration(sql: string) {
  const localMigrations = join(folder, 'migrations')
  cpSync(migrations, localMigrations, { recursive: true })
  const journalPath = join(localMigrations, 'meta', '_journal.json')
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
  const last = journal.entries.at(-1)
  const tag = `${String(last.idx + 1).padStart(4, '0')}_fixture`
  journal.entries.push({
    ...last,
    idx: last.idx + 1,
    when: last.when + 1,
    tag,
  })
  writeFileSync(journalPath, JSON.stringify(journal))
  writeFileSync(join(localMigrations, `${tag}.sql`), sql)
  return localMigrations
}

function legacyMigrationsThrough(count: number) {
  const localMigrations = join(folder, 'legacy')
  cpSync(migrations, localMigrations, { recursive: true })
  const path = join(localMigrations, 'meta', '_journal.json')
  const journal = JSON.parse(readFileSync(path, 'utf8'))
  journal.entries = journal.entries.slice(0, count)
  writeFileSync(path, JSON.stringify(journal))
  return localMigrations
}

it('opens the actual native binding, migrates a file, and reads it after reopening', async () => {
  if (process.env.EXPECTED_NODE_ARCH) {
    expect(process.arch).toBe(process.env.EXPECTED_NODE_ARCH)
    expect(process.platform).toBe(process.env.EXPECTED_NODE_PLATFORM)
  }
  console.info(
    `storage platform: ${process.platform} ${process.arch} Node ${process.version}`,
  )
  await migrateDatabase(databasePath)
  const require = createRequire(import.meta.url)
  expect(Object.keys(require.cache).map((file) => basename(file))).toContain(
    `${process.platform}-${process.arch}.node`,
  )
  const sqlite = new Database(databasePath)
  try {
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal')
    console.info(
      `embedded SQLite: ${sqlite.prepare('SELECT sqlite_version()').pluck().get()}`,
    )
  } finally {
    sqlite.close()
  }
  const seed = campaignFixture()
  const original = openCampaignStorage(databasePath)
  try {
    original.createCampaign(seed)
    await expect(migrateDatabase(databasePath)).rejects.toMatchObject({
      code: 'SQLITE_BUSY',
    })
  } finally {
    original.close()
  }
  await expect(migrateDatabase(databasePath)).resolves.toBeUndefined()
  const reopened = openCampaignStorage(databasePath)
  try {
    expect(reopened.loadPublicCampaign(seed.id)?.scene.title).toBe('Arrival')
  } finally {
    reopened.close()
  }
})

it('backs up a WAL database, and preserves earlier data across an incremental migration', async () => {
  await migrateDatabase(databasePath)
  const storage = openCampaignStorage(databasePath)
  const seed = campaignFixture()
  const copy = join(folder, 'live-backup.sqlite')
  try {
    storage.createCampaign(seed)
    await expect(backupDatabase(databasePath, copy)).resolves.toBe(copy)
  } finally {
    storage.close()
  }

  const upgrade = additionalMigration(
    "ALTER TABLE campaigns ADD COLUMN marker TEXT NOT NULL DEFAULT 'retained';",
  )
  const preMigration = await migrateDatabase(databasePath, upgrade)
  expect(preMigration).toBeDefined()
  await expect(migrateDatabase(databasePath, upgrade)).resolves.toBeUndefined()
  const upgraded = new Database(databasePath)
  try {
    expect(
      upgraded
        .prepare('SELECT marker FROM campaigns WHERE id = ?')
        .pluck()
        .get(seed.id),
    ).toBe('retained')
    expect(
      upgraded
        .prepare('SELECT count(*) FROM __drizzle_migrations')
        .pluck()
        .get(),
    ).toBe(migrationCount + 1)
  } finally {
    upgraded.close()
  }

  for (const backup of [copy, preMigration!]) {
    const restored = openCampaignStorage(backup)
    try {
      expect(restored.loadWorld(seed.id)?.campaign.worldVersion).toBe(0)
    } finally {
      restored.close()
    }
  }
})

it('preserves actual and unresolved entries, audit, and policy when upgrading the pre-creation ledger', async () => {
  await migrateDatabase(databasePath, legacyMigrationsThrough(4))
  const campaign = randomUUID()
  const turn = randomUUID()
  const settled = randomUUID()
  const unknown = randomUUID()
  const policy =
    '{"request":"31000000","turn":"41000000","campaign":"440000000","application":"440000000","maxAttempts":1,"concurrency":1}'
  const before = new Database(databasePath)
  let sourceRows: unknown
  let sourceAudit: unknown
  try {
    before.pragma('foreign_keys = ON')
    before
      .prepare(
        "INSERT INTO campaigns (id,settings_json,visual_passport_json,created_at,updated_at) VALUES (?, '{}', '{}', 100, 100)",
      )
      .run(campaign)
    before
      .prepare(
        `INSERT INTO turns (campaign_id,id,idempotency_key,request_hash,expected_version,result_version,status,attempt_no,created_at,updated_at)
      VALUES (?, ?, ?, 'digest',0,1,'committed',1,100,200)`,
      )
      .run(campaign, turn, randomUUID())
    const insert =
      before.prepare(`INSERT INTO usage_records (campaign_id,id,turn_id,attempt_no,operation_id,provider,model,status,operation,billing_state,tariff_version,
      reserved_nano,actual_nano,slot_held,input_tokens,output_tokens,provider_request_id,created_at)
      VALUES (?, ?, ?, 1, ?, 'openai','gpt-6.1-terra', ?, ?, ?, 'openai-standard-2026-12-02', ?, ?, 0, ?, ?, ?, 100)`)
    insert.run(
      campaign,
      randomUUID(),
      turn,
      settled,
      'recorded',
      'interpret',
      'settled',
      5000,
      1000,
      10,
      4,
      'request-settled',
    )
    insert.run(
      campaign,
      randomUUID(),
      turn,
      unknown,
      'unknown',
      'narrate',
      'unknown',
      22000,
      null,
      null,
      null,
      'request-unknown',
    )
    before
      .prepare(
        "INSERT INTO ai_finance_audit (campaign_id,operation_id,event,detail,created_at) VALUES (?,?,'unknown','interrupted',100)",
      )
      .run(campaign, unknown)
    before.prepare('INSERT INTO ai_budget (id,policy) VALUES (1,?)').run(policy)
    sourceRows = before
      .prepare('SELECT * FROM usage_records ORDER BY operation_id')
      .all()
    sourceAudit = before.prepare('SELECT * FROM ai_finance_audit').all()
  } finally {
    before.close()
  }
  await migrateDatabase(databasePath)
  const after = new Database(databasePath)
  try {
    const rows = after
      .prepare('SELECT * FROM usage_records ORDER BY operation_id')
      .all() as Record<string, unknown>[]
    expect(rows.every(({ job_id }) => job_id === null)).toBe(true)
    expect(
      rows.map((row) => {
        const historical = { ...row }
        delete historical.job_id
        return historical
      }),
    ).toEqual(sourceRows)
    expect(after.prepare('SELECT * FROM ai_finance_audit').all()).toEqual(
      sourceAudit,
    )
    expect(after.prepare('SELECT policy FROM ai_budget').pluck().get()).toBe(
      policy,
    )
    expect(after.pragma('foreign_key_check')).toEqual([])
  } finally {
    after.close()
  }
})

it('upgrades a version-0000 save with a committed action and never invents historical input', async () => {
  await migrateDatabase(databasePath, legacyMigrationsThrough(1))

  const seed = campaignFixture()
  const turn = randomUUID()
  const request = {
    idempotencyKey: randomUUID(),
    expectedWorldVersion: 0,
    action: { type: 'freeText' as const, text: 'Read an old ledger' },
  }
  const { idempotencyKey, ...preimage } = request
  const hash = createHash('sha256')
    .update(JSON.stringify(preimage))
    .digest('hex')
  const scene0 = {
    schemaVersion: 1,
    worldVersion: 0,
    title: 'Arrival',
    blocks: [],
    choices: [],
  }
  const scene1 = { ...scene0, worldVersion: 1, title: 'Old ledger' }
  const old = new Database(databasePath)
  let constraintsBefore: unknown
  try {
    old.pragma('foreign_keys = ON')
    old.transaction(() => {
      old
        .prepare(
          'INSERT INTO campaigns (id, settings_json, visual_passport_json, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
        )
        .run(
          seed.id,
          JSON.stringify(seed.settings),
          JSON.stringify(seed.visualPassport),
        )
      const { mysteryFactId, schemaVersion, ...outline } = seed.storyBible
      const insertFact = old.prepare('INSERT INTO facts VALUES (?, ?, ?, NULL)')
      for (const { id, statement } of seed.facts)
        insertFact.run(seed.id, id, statement)
      old
        .prepare('INSERT INTO story_bibles VALUES (?, ?, ?, ?)')
        .run(seed.id, schemaVersion, mysteryFactId, JSON.stringify(outline))
      old
        .prepare(
          `INSERT INTO turns
        (campaign_id, id, idempotency_key, request_hash, expected_version, result_version, status, attempt_no, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 1, 'committed', 1, 1, 2)`,
        )
        .run(seed.id, turn, idempotencyKey, hash)
      old
        .prepare(
          "INSERT INTO world_events VALUES (?, 1, ?, 3, 'action.resolved', '{}', NULL)",
        )
        .run(seed.id, turn)
      const addScene = old.prepare('INSERT INTO scenes VALUES (?, ?, ?, ?, ?)')
      addScene.run(seed.id, 0, null, JSON.stringify(scene0), 1)
      addScene.run(seed.id, 1, turn, JSON.stringify(scene1), 2)
      old
        .prepare(
          'UPDATE campaigns SET world_version = 1, game_tick = 3, updated_at = 2 WHERE id = ?',
        )
        .run(seed.id)
    })()
    constraintsBefore = old
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type IN ('trigger', 'index') AND sql IS NOT NULL ORDER BY name",
      )
      .all()
  } finally {
    old.close()
  }

  const backupPath = await migrateDatabase(databasePath)
  expect(backupPath).toBeDefined()
  const previous = new Database(backupPath!, { readonly: true })
  const upgraded = new Database(databasePath, { readonly: true })
  try {
    expect(
      previous
        .prepare('SELECT count(*) FROM __drizzle_migrations')
        .pluck()
        .get(),
    ).toBe(1)
    expect(
      previous.prepare('PRAGMA table_info(turns)').all(),
    ).not.toContainEqual(expect.objectContaining({ name: 'request_json' }))
    expect(
      upgraded.prepare('SELECT request_hash, request_json FROM turns').get(),
    ).toEqual({ request_hash: hash, request_json: null })
    expect(
      upgraded
        .prepare('SELECT choice_plans_json FROM scenes ORDER BY world_version')
        .pluck()
        .all(),
    ).toEqual([null, null])
    expect(upgraded.pragma('foreign_key_check')).toEqual([])
    const newConstraintNames = [
      'ai_finance_audit_no_delete',
      'ai_finance_audit_no_update',
      'background_generations_response_id_unique',
      'billing_one_active_exception',
      'campaign_jobs_campaign_id_id_unique',
      'campaign_jobs_trigger',
      'usage_attempt_operation',
      'usage_billing_state',
      'usage_campaign_turn',
      'usage_job_attempt_operation',
    ]
    const upgradedConstraints = upgraded
      .prepare<[], { name: string; sql: string }>(
        "SELECT name, sql FROM sqlite_schema WHERE type IN ('trigger', 'index') AND sql IS NOT NULL AND tbl_name <> 'scheduled_events' ORDER BY name",
      )
      .all()
    expect(
      upgradedConstraints
        .filter(({ name }) => newConstraintNames.includes(name))
        .map(({ name }) => name),
    ).toEqual(newConstraintNames)
    expect(
      upgradedConstraints.filter(
        ({ name }) => !newConstraintNames.includes(name),
      ),
    ).toEqual(constraintsBefore)
  } finally {
    previous.close()
    upgraded.close()
  }

  const app = buildApp({ LOG_LEVEL: 'silent' }, { databasePath })
  try {
    const url = `/api/campaigns/${seed.id}`
    expect((await app.inject({ url })).json()).toMatchObject({
      scene: scene1,
      gameTick: 3,
      status: 'unsupported',
    })
    expect(
      (await app.inject({ url: '/api/campaigns' })).json().campaigns,
    ).toEqual([expect.objectContaining({ id: seed.id, status: 'unsupported' })])
    expect((await app.inject({ url: `${url}/journal` })).json().scenes).toEqual(
      [scene0, scene1],
    )
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${url}/turns`,
          payload: request,
        })
      ).json(),
    ).toEqual({ status: 'committed', scene: scene1 })
    const next = await app.inject({
      method: 'POST',
      url: `${url}/turns`,
      payload: {
        ...request,
        expectedWorldVersion: 1,
        idempotencyKey: randomUUID(),
      },
    })
    expect(next.statusCode).toBe(422)
    expect(next.json()).toEqual({
      code: 'unsupported_campaign',
      retryable: false,
    })
    expect((await app.inject({ url })).json()).toMatchObject({
      scene: scene1,
      gameTick: 3,
    })
  } finally {
    await app.close()
  }
})

it('preserves legacy failure buckets on upgrade and rejects inconsistent new failure details', async () => {
  await migrateDatabase(databasePath, legacyMigrationsThrough(2))
  const seed = campaignFixture()
  const attempts = [
    {
      reason: 'rejected',
      code: 'action_rejected',
      retryable: false,
      key: randomUUID(),
    },
    {
      reason: 'temporary',
      code: 'temporary',
      retryable: true,
      key: randomUUID(),
    },
    {
      reason: 'interrupted',
      code: 'interrupted',
      retryable: true,
      key: randomUUID(),
    },
  ]
  const byKey = {
    expectedWorldVersion: 0,
    action: { type: 'freeText' as const, text: 'Old request' },
  }
  const hash = createHash('sha256').update(JSON.stringify(byKey)).digest('hex')
  const old = new Database(databasePath)
  try {
    old.pragma('foreign_keys = ON')
    old
      .prepare(
        'INSERT INTO campaigns (id, settings_json, visual_passport_json, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
      )
      .run(
        seed.id,
        JSON.stringify(seed.settings),
        JSON.stringify(seed.visualPassport),
      )
    const insert = old.prepare(`INSERT INTO turns
      (campaign_id, id, idempotency_key, request_hash, expected_version, status, attempt_no, failure_code, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, 'failed', 1, ?, 1, 2)`)
    for (const { key, reason } of attempts)
      insert.run(seed.id, randomUUID(), key, hash, reason)
  } finally {
    old.close()
  }
  expect(await migrateDatabase(databasePath)).toBeDefined()
  const upgraded = new Database(databasePath)
  try {
    expect(
      upgraded.prepare('SELECT failure_detail FROM turns').pluck().all(),
    ).toEqual([null, null, null])
    expect(() =>
      upgraded
        .prepare(
          "UPDATE turns SET failure_detail = 'turn_limit' WHERE failure_code = 'temporary'",
        )
        .run(),
    ).toThrow('CHECK constraint failed')
    expect(upgraded.pragma('foreign_key_check')).toEqual([])
  } finally {
    upgraded.close()
  }
  const storage = openCampaignStorage(databasePath)
  try {
    for (const { key, reason, code, retryable } of attempts) {
      expect(storage.loadTurnStatus(seed.id, key)).toEqual({
        status: 'failed',
        reason,
        error: { code, retryable },
      })
    }
    expect(
      storage.reserveTurn(
        seed.id,
        { ...byKey, idempotencyKey: attempts[0].key },
        1000,
      ),
    ).toEqual({ status: 'failed', reason: 'rejected' })
    expect(
      storage.reserveTurn(
        seed.id,
        { ...byKey, idempotencyKey: attempts[1].key },
        1000,
      ),
    ).toMatchObject({ status: 'reserved', attempt: { attemptNo: 2 } })
  } finally {
    storage.close()
  }
})

it('rolls back a broken migration and rejects edited or unknown applied hashes', async () => {
  await migrateDatabase(databasePath)
  const storage = openCampaignStorage(databasePath)
  const seed = campaignFixture()
  try {
    storage.createCampaign(seed)
  } finally {
    storage.close()
  }
  const brokenMigration = additionalMigration(
    'CREATE TABLE rolled_back (id INTEGER PRIMARY KEY);\n--> statement-breakpoint\nCREATE INDEX invalid ON missing (id);',
  )
  await expect(migrateDatabase(databasePath, brokenMigration)).rejects.toThrow()
  const sqlite = new Database(databasePath)
  try {
    expect(
      sqlite
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'rolled_back'")
        .get(),
    ).toBeUndefined()
    expect(sqlite.prepare('SELECT id FROM campaigns').pluck().get()).toBe(
      seed.id,
    )
    expect(
      sqlite.prepare('SELECT count(*) FROM __drizzle_migrations').pluck().get(),
    ).toBe(migrationCount)
    sqlite
      .prepare(
        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('unknown', 9999999999999)",
      )
      .run()
  } finally {
    sqlite.close()
  }
  await expect(migrateDatabase(databasePath)).rejects.toThrow(
    'unknown or modified',
  )
  const modified = new Database(databasePath)
  try {
    modified
      .prepare("DELETE FROM __drizzle_migrations WHERE hash = 'unknown'")
      .run()
    modified.prepare("UPDATE __drizzle_migrations SET hash = 'changed'").run()
  } finally {
    modified.close()
  }
  await expect(migrateDatabase(databasePath)).rejects.toThrow(
    'unknown or modified',
  )
  expect(() => openCampaignStorage(databasePath)).toThrow('unavailable')
})

it('recovers committed data and expires a reservation after a writer process is killed', async () => {
  await migrateDatabase(databasePath)
  const seed = campaignFixture()
  const initial = openCampaignStorage(databasePath)
  try {
    initial.createCampaign(seed)
  } finally {
    initial.close()
  }

  const idempotencyKey = randomUUID()
  const child = fork(
    fileURLToPath(new URL('./storage-crash-child.ts', import.meta.url)),
    [databasePath, seed.id, idempotencyKey],
    { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  )
  const exited = once(child, 'exit')
  try {
    const [message] = await Promise.race([
      once(child, 'message'),
      exited.then(() => {
        throw new Error('Child exited before writing')
      }),
    ])
    expect(message).toBe('uncommitted write ready')
  } finally {
    child.kill()
    await exited
  }

  const recovered = openCampaignStorage(databasePath, () => 1100)
  try {
    expect(recovered.loadWorld(seed.id)?.campaign).toMatchObject({
      worldVersion: 0,
      gameTick: 0,
    })
    expect(recovered.recoverExpiredTurns()).toBe(1)
    expect(recovered.recoverExpiredTurns()).toBe(0)
    expect(
      recovered.reserveTurn(
        seed.id,
        {
          idempotencyKey,
          expectedWorldVersion: 0,
          action: { type: 'freeText', text: 'Inspect' },
        },
        100,
      ),
    ).toMatchObject({ status: 'reserved', attempt: { attemptNo: 2 } })
  } finally {
    recovered.close()
  }
})

it('preserves a version-0005 unknown generator charge and its slot during migration', async () => {
  await migrateDatabase(databasePath, legacyMigrationsThrough(6))
  const job = randomUUID()
  const campaign = randomUUID()
  const operation = randomUUID()
  const usage = new Database(databasePath)
  try {
    usage
      .prepare(
        `INSERT INTO campaign_jobs (id, campaign_id, kind, input_json, request_hash, status, attempt_no, created_at)
      VALUES (?, ?, 'creation', '{}', 'digest', 'failed', 1, 1000)`,
      )
      .run(job, campaign)
    usage
      .prepare(
        `INSERT INTO usage_records (id, campaign_id, job_id, attempt_no, operation_id, provider, model,
      status, created_at, operation, owner, billing_state, tariff_version, reserved_nano, input_upper,
      output_limit, sent_at, slot_held, provider_request_id)
      VALUES (?, ?, ?, 1, ?, 'openai', 'gpt-6.2-sol', 'unknown', 1000, 'generate', ?, 'unknown',
      'openai-standard-2026-12-02', 94617500, 5079, 8192, 1001, 1, 'req_legacy')`,
      )
      .run(randomUUID(), campaign, job, operation, randomUUID())
  } finally {
    usage.close()
  }
  const backup = await migrateDatabase(databasePath)
  const previous = new Database(backup!, { readonly: true })
  const migrated = new Database(databasePath, { readonly: true })
  try {
    expect(migrated.prepare('SELECT * FROM usage_records').all()).toEqual(
      previous.prepare('SELECT * FROM usage_records').all(),
    )
    expect(migrated.prepare('SELECT * FROM billing_exceptions').all()).toEqual(
      [],
    )
    expect(
      migrated.prepare('SELECT * FROM background_generations').all(),
    ).toEqual([])
    expect(migrated.pragma('foreign_key_check')).toEqual([])
  } finally {
    previous.close()
    migrated.close()
  }
  const copy = join(folder, 'recovery-copy.sqlite')
  await backupDatabase(databasePath, copy)
  const storage = openCampaignStorage(copy)
  try {
    const config = loadAiConfig(creatorEnvironment)
    if (config.mode !== 'openai') throw new Error('Expected offline settings')
    storage.finance.configure(config.budget)
  } finally {
    storage.close()
  }
  const lines: string[] = []
  const print = (line: string) => lines.push(line)
  const args = [
    'allow-unknown',
    operation,
    '--expect-reserve-nanousd',
    '94617500',
    '--evidence',
    'Offline migration verification',
  ]
  expect(() => runFinanceCli(args, print, copy)).toThrow('explicit acceptance')
  runFinanceCli([...args, '--accept-remote-inflight-risk'], print, copy)
  runFinanceCli([...args, '--accept-remote-inflight-risk'], print, copy)
  expect(lines.map((line) => JSON.parse(line).accepted)).toEqual([true, false])
  const reopened = new Database(copy, { readonly: true })
  try {
    expect(
      reopened
        .prepare(
          'SELECT billing_state, actual_nano, reserved_nano, slot_held FROM usage_records',
        )
        .get(),
    ).toEqual({
      billing_state: 'unknown',
      actual_nano: null,
      reserved_nano: 94617500,
      slot_held: 1,
    })
    expect(
      reopened
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_finance_audit WHERE event = 'manual_billing_allowed'",
        )
        .get(),
    ).toEqual({ n: 1 })
  } finally {
    reopened.close()
  }
})
