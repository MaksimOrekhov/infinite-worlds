import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { readMigrationFiles } from 'drizzle-orm/migrator'

const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const migrationsFolder = fileURLToPath(
  new URL('../../drizzle/', import.meta.url),
)

export function resolveDatabasePath(
  path = '.local/data/infinite-worlds.sqlite',
) {
  return resolve(repositoryRoot, path)
}

function connect(path: string, create = false, exclusive = false) {
  const sqlite = new Database(path, { fileMustExist: !create, timeout: 1000 })
  try {
    sqlite.pragma('foreign_keys = ON')
    if (exclusive) {
      sqlite.pragma('locking_mode = EXCLUSIVE')
    }
    if (sqlite.pragma('journal_mode = WAL', { simple: true }) !== 'wal') {
      throw new Error('Could not enable WAL')
    }
    sqlite.pragma('synchronous = FULL')
    if (exclusive) {
      // Hold the exclusive file lock for the connection's lifetime. The migrator
      // starts its own transaction, so release the transaction while retaining the lock.
      sqlite.exec('BEGIN EXCLUSIVE; COMMIT')
    }
    return sqlite
  } catch (error) {
    sqlite.close()
    throw error
  }
}

function checkHistory(
  sqlite: Database.Database,
  folder: string,
  allowPending: boolean,
) {
  const expected = readMigrationFiles({ migrationsFolder: folder })
  if (
    expected.length === 0 ||
    expected.some(
      (entry, index) =>
        index > 0 && entry.folderMillis <= expected[index - 1].folderMillis,
    )
  ) {
    throw new Error('Invalid migration journal')
  }
  const hasLedger = sqlite
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = '__drizzle_migrations'",
    )
    .get()
  if (!hasLedger) {
    if (
      sqlite
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1",
        )
        .get()
    ) {
      throw new Error('Database has no recognized migration history')
    }
    if (!allowPending) {
      throw new Error('Database requires migration')
    }
    return 0
  }

  const applied = sqlite
    .prepare<[], { hash: string; created_at: number }>(
      'SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at',
    )
    .all()
  if (
    applied.some(
      (entry, index) =>
        entry.created_at !== expected[index]?.folderMillis ||
        entry.hash !== expected[index].hash,
    )
  ) {
    throw new Error(
      'Migration history contains an unknown or modified migration',
    )
  }
  if (!allowPending && applied.length !== expected.length) {
    throw new Error('Database requires migration')
  }
  return applied.length
}

function checkIntegrity(sqlite: Database.Database) {
  if (
    sqlite.pragma('integrity_check', { simple: true }) !== 'ok' ||
    (sqlite.pragma('foreign_key_check') as unknown[]).length > 0
  ) {
    throw new Error('Database integrity check failed')
  }
}

async function backupConnection(
  sqlite: Database.Database,
  destination: string,
) {
  mkdirSync(dirname(destination), { recursive: true })
  closeSync(openSync(destination, 'wx'))
  try {
    await sqlite.backup(destination)
    const backup = new Database(destination, {
      readonly: true,
      fileMustExist: true,
    })
    try {
      checkIntegrity(backup)
    } finally {
      backup.close()
    }
    return destination
  } catch (error) {
    rmSync(destination, { force: true })
    throw error
  }
}

function backupPath(path: string) {
  return join(dirname(path), 'backups', `${Date.now()}-${randomUUID()}.sqlite`)
}

export async function migrateDatabase(path: string, folder = migrationsFolder) {
  const existed = existsSync(path)
  mkdirSync(dirname(path), { recursive: true })
  const sqlite = connect(path, true, true)
  try {
    const appliedCount = checkHistory(sqlite, folder, true)
    const expectedCount = readMigrationFiles({
      migrationsFolder: folder,
    }).length
    if (appliedCount === expectedCount) {
      checkIntegrity(sqlite)
      return undefined
    }
    const backup =
      existed && appliedCount > 0
        ? await backupConnection(sqlite, backupPath(path))
        : undefined
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    checkHistory(sqlite, folder, false)
    checkIntegrity(sqlite)
    return backup
  } finally {
    sqlite.close()
  }
}

export function openMigratedDatabase(path: string) {
  const sqlite = connect(path)
  try {
    checkHistory(sqlite, migrationsFolder, false)
    return sqlite
  } catch (error) {
    sqlite.close()
    throw error
  }
}

export async function backupDatabase(
  path: string,
  destination = backupPath(path),
) {
  const sqlite = openMigratedDatabase(path)
  try {
    return await backupConnection(sqlite, destination)
  } finally {
    sqlite.close()
  }
}
