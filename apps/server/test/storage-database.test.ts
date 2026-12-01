import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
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
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import { backupDatabase, migrateDatabase } from '../src/storage/database.ts'
import { campaignFixture } from './campaign-fixture.ts'

const migrations = fileURLToPath(new URL('../drizzle/', import.meta.url))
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
  journal.entries.push({
    ...last,
    idx: last.idx + 1,
    when: last.when + 1,
    tag: '0001_fixture',
  })
  writeFileSync(journalPath, JSON.stringify(journal))
  writeFileSync(join(localMigrations, '0001_fixture.sql'), sql)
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
    ).toBe(2)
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
    ).toBe(1)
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
