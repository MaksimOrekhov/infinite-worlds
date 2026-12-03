import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import {
  candidateBytes,
  maximumTurns,
  pilotNano,
  reservationNano,
  type Phase,
  type PublicScene,
} from './game-master-wire.ts'

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function snapshot(sources: readonly Database.Database[], now: number) {
  const hashes: string[] = []
  let confirmed = 0n
  let unknown = 0n
  let accepted = 0
  for (const [index, db] of sources.entries()) {
    db.transaction(() => {
      const policy = db
        .prepare<[], { blocked: string | null; retry_after: number }>(
          'SELECT blocked, retry_after FROM ai_budget WHERE id=1',
        )
        .get()
      if (!policy || policy.blocked !== null || policy.retry_after > now)
        throw new Error('В исходном журнале действует блокировка или пауза.')
      const operations = db
        .prepare<
          [],
          {
            actual_nano: bigint | null
            reserved_nano: bigint
            billing_state: string
            operation_id: string
            campaign_id: string
            slot_held: bigint
          }
        >('SELECT * FROM usage_records ORDER BY campaign_id, operation_id')
        .safeIntegers()
        .all()
      // Only a valid, named exception in the game ledger may carry an unknown amount.
      const exceptions =
        index === 0
          ? db
              .prepare<
                [],
                {
                  operation_id: string
                  campaign_id: string
                  reserved_nano: bigint
                }
              >('SELECT * FROM billing_exceptions WHERE resolved_at IS NULL')
              .safeIntegers()
              .all()
          : []
      if (exceptions.length > 1)
        throw new Error('В исходном журнале несколько активных исключений.')
      let acceptedHere = 0
      for (const row of operations) {
        confirmed += row.actual_nano ?? 0n
        if (['dispatching', 'reserved'].includes(row.billing_state))
          throw new Error(
            'В исходном журнале есть активная финансовая операция.',
          )
        if (['unknown', 'unpriced'].includes(row.billing_state)) {
          if (
            row.billing_state !== 'unknown' ||
            row.actual_nano !== null ||
            !exceptions.some(
              (e) =>
                e.operation_id === row.operation_id &&
                e.campaign_id === row.campaign_id &&
                e.reserved_nano === row.reserved_nano,
            )
          )
            throw new Error(
              'В исходном журнале есть неизвестное начисление без действующего исключения.',
            )
          unknown += row.reserved_nano
          acceptedHere++
        }
      }
      if (acceptedHere !== exceptions.length)
        throw new Error(
          'Действующее исключение не соответствует исходной операции.',
        )
      accepted += acceptedHere
      const audit = db
        .prepare('SELECT * FROM ai_finance_audit ORDER BY id')
        .safeIntegers()
        .all()
      hashes.push(
        createHash('sha256')
          .update(
            JSON.stringify(
              { operations, exceptions, policy, audit },
              (_key, value: unknown) =>
                typeof value === 'bigint' ? value.toString() : value,
            ),
          )
          .digest('hex'),
      )
    })()
  }
  return {
    stamp: digest(hashes),
    confirmed,
    unknown,
    accepted,
    application: confirmed + unknown + pilotNano,
  }
}

function openInherited(paths: readonly string[], exclusive: boolean) {
  const sources: Database.Database[] = []
  const close = () => sources.splice(0).forEach((db) => db.close())
  try {
    for (const path of paths) {
      const db = new Database(path, {
        readonly: !exclusive,
        fileMustExist: true,
        timeout: 0,
      })
      sources.push(db)
      if (exclusive) {
        // Retain the SQLite file lock even against older launchers. The empty
        // transaction changes no records and ends before any network request.
        db.pragma('locking_mode = EXCLUSIVE')
        db.exec('BEGIN EXCLUSIVE; COMMIT')
      }
      db.pragma('query_only = ON')
    }
    return { read: (now = Date.now()) => snapshot(sources, now), close }
  } catch (error) {
    close()
    if (
      exclusive &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'SQLITE_BUSY'
    )
      throw new Error(
        'Остановите другие процессы, использующие исходные журналы.',
      )
    throw error
  }
}

export function readInherited(paths: readonly string[], now = Date.now()) {
  const sources = openInherited(paths, false)
  try {
    return sources.read(now)
  } finally {
    sources.close()
  }
}

export function lockInherited(paths: readonly string[]) {
  return openInherited(paths, true)
}

export type Inherited = ReturnType<typeof readInherited>
type StepState =
  | 'reserved'
  | 'dispatching'
  | 'remote'
  | 'paid'
  | 'published'
  | 'rejected'
  | 'unknown'
  | 'unsent'
export type Step = {
  n: number
  phase: Phase
  action: string | null
  state: StepState
  digest: string
  operation_id: string
  verified_count: number | null
  sent_at: number | null
  response_id: string | null
  request_id: string | null
  auto_polls: number
  manual_polls: number
  next_poll_at: number
  actual_nano: number | null
  raw: string | null
  terminal: string | null
  usage: string | null
  diagnostic: string | null
  public_scene: string | null
  private_state: string | null
}

type Session = {
  id: string
  brief: string
  opening_approved: number
  stamp: string
  application_nano: number
  inherited_confirmed: number
  inherited_unknown: number
}

export function openMasterLedger(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
  const db = new Database(path)
  db.pragma('synchronous = FULL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS session (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      id TEXT NOT NULL, brief TEXT NOT NULL, opening_approved INTEGER NOT NULL DEFAULT 0,
      stamp TEXT NOT NULL, application_nano INTEGER NOT NULL,
      inherited_confirmed INTEGER NOT NULL, inherited_unknown INTEGER NOT NULL,
      evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS steps (
      n INTEGER PRIMARY KEY, phase TEXT NOT NULL, action TEXT, state TEXT NOT NULL,
      digest TEXT NOT NULL, operation_id TEXT UNIQUE NOT NULL, verified_count INTEGER,
      sent_at INTEGER, response_id TEXT, request_id TEXT,
      auto_polls INTEGER NOT NULL DEFAULT 0, manual_polls INTEGER NOT NULL DEFAULT 0,
      next_poll_at INTEGER NOT NULL DEFAULT 0,
      actual_nano INTEGER, raw TEXT CHECK(raw IS NULL OR length(CAST(raw AS BLOB)) <= ${candidateBytes}),
      terminal TEXT, usage TEXT, diagnostic TEXT, public_scene TEXT, private_state TEXT
    );
  `)
  const sessionRow = db.prepare<[], Session>('SELECT * FROM session')
  const session = () => sessionRow.get()
  const get = db.prepare<[number], Step>('SELECT * FROM steps WHERE n = ?')
  const latest = db.prepare<[], Step>(
    'SELECT * FROM steps ORDER BY n DESC LIMIT 1',
  )
  const exposures = db
    .prepare<[], { confirmed: bigint; held: bigint }>(
      `
    SELECT COALESCE(SUM(actual_nano),0) AS confirmed,
      COALESCE(SUM(CASE WHEN state IN ('reserved','dispatching','remote','unknown') THEN ${reservationNano} ELSE 0 END),0) AS held
    FROM steps
  `,
    )
    .safeIntegers()

  function change(sql: string, ...args: unknown[]) {
    if (db.prepare(sql).run(...args).changes !== 1)
      throw new Error('Состояние локальной попытки изменилось.')
  }
  function canSend() {
    if (
      db
        .prepare(
          "SELECT 1 FROM steps WHERE state IN ('unknown','rejected') LIMIT 1",
        )
        .get()
    )
      throw new Error('Эксперимент остановлен до проверки последней операции.')
  }

  return {
    session,
    close: () => db.close(),
    latest: () => latest.get(),
    steps: () => db.prepare<[], Step>('SELECT * FROM steps ORDER BY n').all(),
    exposures: () => exposures.get()!,
    init(brief: string, inherited: Inherited, evidence: string) {
      change(
        'INSERT INTO session VALUES (1, ?, ?, 0, ?, ?, ?, ?, ?)',
        randomUUID(),
        brief,
        inherited.stamp,
        inherited.application,
        inherited.confirmed,
        inherited.unknown,
        evidence,
      )
      return session()!
    },
    assertInherited(inherited: Inherited) {
      const current = session()
      if (
        !current ||
        current.stamp !== inherited.stamp ||
        BigInt(current.application_nano) !== inherited.application
      )
        throw new Error(
          'Исходные финансовые журналы изменились. Требуется отдельная сверка.',
        )
    },
    begin(phase: Phase, action: string | null, requestDigest: string) {
      return db
        .transaction(() => {
          canSend()
          const previous = latest.get()
          const n = (previous?.n ?? 0) + 1
          const current = session()!
          if (previous && previous.state !== 'published')
            throw new Error('Сначала завершите сохранённую попытку.')
          if (
            n > 2 + maximumTurns ||
            (n === 1
              ? phase !== 'bible'
              : n === 2
                ? phase !== 'opening'
                : phase !== 'turn' || !current.opening_approved)
          )
            throw new Error('Достигнута граница утверждённого эксперимента.')
          const { confirmed, held } = exposures.get()!
          const proposed = confirmed + held + reservationNano
          if (
            proposed > pilotNano ||
            BigInt(current.inherited_confirmed) +
              BigInt(current.inherited_unknown) +
              proposed >
              BigInt(current.application_nano)
          )
            throw new Error(
              'Бюджет: недостаточно средств для полного резерва запроса.',
            )
          change(
            "INSERT INTO steps (n,phase,action,state,digest,operation_id) VALUES (?,?,?,'reserved',?,?)",
            n,
            phase,
            action,
            requestDigest,
            randomUUID(),
          )
          return get.get(n)!
        })
        .immediate()
    },
    cancelPreflight(n: number, diagnostic: string) {
      change(
        "UPDATE steps SET state='unsent', diagnostic=? WHERE n=? AND state='reserved'",
        diagnostic,
        n,
      )
    },
    dispatch(n: number, count: number, now: number) {
      canSend()
      change(
        "UPDATE steps SET state='dispatching', verified_count=?, sent_at=? WHERE n=? AND state='reserved'",
        count,
        now,
        n,
      )
    },
    remember(n: number, id: string, requestId: string | null) {
      change(
        "UPDATE steps SET state='remote', response_id=?, request_id=?, next_poll_at=sent_at+2000 WHERE n=? AND state='dispatching'",
        id,
        requestId,
        n,
      )
    },
    waiting(n: number, status: string) {
      change(
        "UPDATE steps SET terminal=?, diagnostic=NULL WHERE n=? AND state='remote'",
        status,
        n,
      )
    },
    poll(n: number, manual: boolean, nextAt: number) {
      const counter = manual ? 'manual_polls' : 'auto_polls'
      change(
        `UPDATE steps SET ${counter}=${counter}+1, next_poll_at=? WHERE n=? AND state='remote'`,
        nextAt,
        n,
      )
    },
    pause(n: number, diagnostic: string, retryAt: number) {
      change(
        "UPDATE steps SET diagnostic=?, next_poll_at=MAX(next_poll_at, ?) WHERE n=? AND state='remote'",
        diagnostic,
        retryAt,
        n,
      )
    },
    finish(
      n: number,
      result: {
        state: 'paid' | 'rejected' | 'unknown'
        actual?: bigint
        raw?: string
        terminal?: string
        usage?: string
        diagnostic?: string
      },
    ) {
      change(
        `UPDATE steps SET state=?,actual_nano=?,raw=?,terminal=?,usage=?,diagnostic=?
        WHERE n=? AND state IN ('dispatching','remote')`,
        result.state,
        result.actual ?? null,
        result.raw ?? null,
        result.terminal ?? null,
        result.usage ?? null,
        result.diagnostic ?? null,
        n,
      )
    },
    publish(n: number, scene: PublicScene | null, privateState: string) {
      change(
        "UPDATE steps SET state='published', public_scene=?, private_state=? WHERE n=? AND state='paid'",
        scene ? JSON.stringify(scene) : null,
        privateState,
        n,
      )
    },
    reject(n: number, diagnostic: string) {
      change(
        "UPDATE steps SET state='rejected', diagnostic=? WHERE n=? AND state='paid'",
        diagnostic,
        n,
      )
    },
    approveOpening() {
      change(
        "UPDATE session SET opening_approved=1 WHERE opening_approved=0 AND EXISTS (SELECT 1 FROM steps WHERE n=2 AND state='published')",
      )
    },
  }
}

export type MasterLedger = ReturnType<typeof openMasterLedger>
