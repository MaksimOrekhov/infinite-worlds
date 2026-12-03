import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { resolveDatabasePath } from '../storage/database.ts'

// Keep the OS file lock for the paid process, without an open transaction.
// The pinned reservation survives a process exit until separately reconciled.
export function claimLocalSpending(
  mode: 'production' | 'benchmark' | 'experiment',
  path = resolveDatabasePath('.local/data/local-spending.sqlite'),
) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new Database(path, { timeout: 0 })
  try {
    db.pragma('locking_mode = EXCLUSIVE')
    db.exec(`
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS experiment_pin (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        session_id TEXT NOT NULL
      );
      COMMIT;
    `)
    const pinned = db
      .prepare<[], { session_id: string }>(
        'SELECT session_id FROM experiment_pin WHERE id = 1',
      )
      .get()?.session_id
    if (pinned && mode !== 'experiment')
      throw new Error('Платный запуск приостановлен до сверки эксперимента.')
    return {
      pinned,
      pin(sessionId: string) {
        if (mode !== 'experiment' || (pinned && pinned !== sessionId))
          throw new Error(
            'Финансовый журнал эксперимента не совпадает с закреплённым.',
          )
        db.prepare('INSERT OR IGNORE INTO experiment_pin VALUES (1, ?)').run(
          sessionId,
        )
        const row = db
          .prepare<[], { session_id: string }>(
            'SELECT session_id FROM experiment_pin WHERE id = 1',
          )
          .get()
        if (row?.session_id !== sessionId)
          throw new Error(
            'Финансовый журнал эксперимента не совпадает с закреплённым.',
          )
      },
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'SQLITE_BUSY'
    )
      throw new Error('Другой локальный процесс уже занял платный контур.')
    throw error
  }
}
