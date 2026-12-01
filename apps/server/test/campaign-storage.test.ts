import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type TurnRequest,
  publicCampaignSchema,
} from '@infinite-worlds/contracts'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import {
  type CampaignSeed,
  type SceneDraft,
  type WorldChange,
} from '../src/storage/contracts.ts'
import { migrateDatabase } from '../src/storage/database.ts'
import { StorageError } from '../src/storage/errors.ts'
import { campaignFixture, commitFixture, secret } from './campaign-fixture.ts'

type Store = ReturnType<typeof openCampaignStorage>
let folder: string
let databasePath: string
let now: number
let storage: Store
let peer: Store

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'infinite-worlds-ход-'))
  databasePath = join(folder, 'world.sqlite')
  now = 1000
  await migrateDatabase(databasePath)
  storage = openCampaignStorage(databasePath, () => now)
  peer = openCampaignStorage(databasePath, () => now)
})

afterEach(() => {
  peer?.close()
  storage?.close()
  rmSync(folder, { recursive: true, force: true })
})

function request(version = 0, text = 'Inspect the archive'): TurnRequest {
  return {
    idempotencyKey: randomUUID(),
    expectedWorldVersion: version,
    action: { type: 'freeText', text },
  }
}

function reserve(campaignId: string, action: TurnRequest, store = storage) {
  const result = store.reserveTurn(campaignId, action, 100)
  if (result.status !== 'reserved') {
    throw new Error('Expected reservation')
  }
  return result.attempt
}

function raw<T>(use: (db: Database.Database) => T) {
  const db = new Database(databasePath)
  db.pragma('foreign_keys = ON')
  try {
    return use(db)
  } finally {
    db.close()
  }
}

function expectInvalidScene(action: () => unknown, referenceId: string) {
  let caught: unknown
  try {
    action()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(StorageError)
  expect(caught).toMatchObject({
    code: 'invalid_input',
    message: 'invalid_input',
  })
  expect(caught).not.toHaveProperty('cause')
  expect(JSON.stringify(caught)).not.toContain(referenceId)
  expect(JSON.stringify(caught)).not.toContain(secret)
}

describe('campaign persistence', () => {
  it('creates version zero, canon, knowledge and entities together, and rolls back an invalid scene', () => {
    const seed = campaignFixture()
    const invalid = campaignFixture()
    invalid.scene.choices.push(invalid.scene.choices[0])
    expect(() => storage.createCampaign(invalid)).toThrow('invalid_input')
    expect(storage.loadWorld(invalid.id)).toBeNull()
    raw((db) => {
      for (const table of [
        'story_bibles',
        'facts',
        'locations',
        'npcs',
        'scenes',
      ]) {
        expect(
          db.prepare(`SELECT count(*) AS count FROM ${table}`).pluck().get(),
        ).toBe(0)
      }
    })

    expect(storage.createCampaign(seed).scene.worldVersion).toBe(0)
    expect(peer.loadWorld(seed.id)).toMatchObject({
      campaign: {
        worldVersion: 0,
        gameTick: 0,
        playerLocationId: seed.playerLocationId,
      },
      storyBible: { mysteryFactId: seed.storyBible.mysteryFactId },
      npcs: expect.arrayContaining([
        expect.objectContaining({ id: seed.npcs[0].id }),
      ]),
    })
  })

  it('rolls back after a partial turn write and forbids decreasing game time', () => {
    const seed = campaignFixture()
    seed.startingGameTick = 10
    storage.createCampaign(seed)
    const attempt = reserve(seed.id, request())
    const commit = commitFixture('Must roll back', 11)
    commit.changes.push(
      { type: 'npc.setStatus', npcId: seed.npcs[0].id, status: 'dead' },
      { type: 'npc.move', npcId: seed.npcs[0].id, locationId: randomUUID() },
    )
    expect(() => storage.commitTurn(attempt, commit)).toThrow('conflict')
    expect(() =>
      storage.commitTurn(attempt, commitFixture('Time reversal', 9)),
    ).toThrow('invalid_change')
    expect(peer.loadPublicCampaign(seed.id)?.scene.title).toBe('Arrival')
    expect(peer.loadWorld(seed.id)).toMatchObject({
      campaign: { worldVersion: 0, gameTick: 10 },
      npcs: expect.arrayContaining([
        expect.objectContaining({ id: seed.npcs[0].id, status: 'active' }),
      ]),
    })
    expect(peer.readJournal(seed.id)).toEqual([])
    expect(
      storage.commitTurn(attempt, commitFixture('Valid', 11)).worldVersion,
    ).toBe(1)
  })

  it('rejects cross-campaign entities and turns, and requires a prior cause', () => {
    const first = campaignFixture()
    const second = campaignFixture()
    storage.createCampaign(first)
    storage.createCampaign(second)
    const attempt = reserve(first.id, request())
    const badLocation = commitFixture('Cross-campaign move')
    badLocation.changes.push({
      type: 'npc.move',
      npcId: first.npcs[0].id,
      locationId: second.locations[0].id,
    })
    expect(() => storage.commitTurn(attempt, badLocation)).toThrow('conflict')
    const badCause = commitFixture('Self-cause')
    badCause.events[0].causeEventSeq = 1
    expect(() => storage.commitTurn(attempt, badCause)).toThrow('conflict')

    raw((db) => {
      const insert = db.prepare(`INSERT INTO world_events
        (campaign_id, seq, turn_id, game_tick, type, payload_json, cause_event_seq)
        VALUES (?, 2, ?, 0, 'test', '{}', ?)`)
      expect(() => insert.run(second.id, attempt.turnId, null)).toThrow(
        'FOREIGN KEY',
      )
      expect(() => insert.run(first.id, attempt.turnId, 1)).toThrow(
        'FOREIGN KEY',
      )
    })
    expect(
      storage.commitTurn(attempt, commitFixture('First')).worldVersion,
    ).toBe(1)
    const next = reserve(first.id, request(1))
    const continuation = commitFixture('Second')
    continuation.events[0].causeEventSeq = 1
    storage.commitTurn(next, continuation)
    expect(
      storage
        .readJournal(first.id)
        .map(({ seq, causeEventSeq }) => [seq, causeEventSeq]),
    ).toEqual([
      [1, null],
      [2, 1],
    ])
    expect(storage.readJournal(second.id)).toEqual([])
  })

  it.each([
    'fact.establish',
    'npc.learnFact',
    'player.learnFact',
    'assignment.create',
    'assignment.resolve',
  ] as const)(
    'registers %s only against an event written by its own turn',
    (type) => {
      const seed = campaignFixture()
      storage.createCampaign(seed)
      const guide = seed.npcs[0].id
      const assignmentId = randomUUID()
      const newAssignmentId = randomUUID()
      const newFactId = randomUUID()
      const first = commitFixture('Previous turn', 1)
      first.changes.push({
        type: 'assignment.create',
        id: assignmentId,
        npcId: guide,
        summary: 'Collect a document',
        dueTick: 2,
        originEventSeq: 1,
      })
      storage.commitTurn(reserve(seed.id, request()), first)

      const action = request(1)
      const attempt = reserve(seed.id, action)
      const worldBefore = peer.loadWorld(seed.id)
      const publicBefore = peer.loadPublicCampaign(seed.id)
      const journalBefore = peer.readJournal(seed.id)
      const second = commitFixture('Current turn', 2)
      second.events[0].causeEventSeq = 1
      second.events.push({
        type: 'action.followed',
        payload: {},
        causeEventSeq: 2,
      })
      const changeAt = (eventSeq: number): WorldChange =>
        (
          ({
            'fact.establish': {
              type: 'fact.establish',
              fact: { id: newFactId, statement: 'A new fact' },
              eventSeq,
            },
            'npc.learnFact': {
              type: 'npc.learnFact',
              npcId: guide,
              factId: seed.facts[0].id,
              eventSeq,
            },
            'player.learnFact': {
              type: 'player.learnFact',
              factId: seed.facts[1].id,
              disclosedText: 'A verified clue',
              eventSeq,
            },
            'assignment.create': {
              type: 'assignment.create',
              id: newAssignmentId,
              npcId: guide,
              summary: 'Return the document',
              dueTick: 3,
              originEventSeq: eventSeq,
            },
            'assignment.resolve': {
              type: 'assignment.resolve',
              id: assignmentId,
              status: 'completed',
              resolvedEventSeq: eventSeq,
            },
          }) satisfies Record<typeof type, WorldChange>
        )[type]

      // Sequence 1 exists in the previous turn. Sequence 4 does not exist.
      for (const invalidSeq of [1, 4]) {
        expect(() =>
          storage.commitTurn(attempt, {
            ...second,
            changes: [
              { type: 'npc.setStatus', npcId: guide, status: 'dead' },
              changeAt(invalidSeq),
            ],
          }),
        ).toThrow(/^invalid_change$/)
        expect(peer.loadWorld(seed.id)).toEqual(worldBefore)
        expect(peer.loadPublicCampaign(seed.id)).toEqual(publicBefore)
        expect(peer.readJournal(seed.id)).toEqual(journalBefore)
        expect(peer.reserveTurn(seed.id, action, 100)).toEqual({
          status: 'pending',
        })
      }

      const eventSeq = type === 'fact.establish' ? 2 : 3
      expect(
        storage.commitTurn(attempt, {
          ...second,
          changes: [changeAt(eventSeq)],
        }).worldVersion,
      ).toBe(2)
      expect(
        peer
          .readJournal(seed.id)
          .map(({ seq, causeEventSeq }) => [seq, causeEventSeq]),
      ).toEqual([
        [1, null],
        [2, 1],
        [3, 2],
      ])
      const world = peer.loadWorld(seed.id)
      const applied = {
        'fact.establish': world?.facts.some(
          (row) => row.id === newFactId && row.establishedEventSeq === eventSeq,
        ),
        'npc.learnFact': world?.npcKnowledge.some(
          (row) =>
            row.npcId === guide &&
            row.factId === seed.facts[0].id &&
            row.learnedEventSeq === eventSeq,
        ),
        'player.learnFact': world?.playerKnowledge.some(
          (row) =>
            row.factId === seed.facts[1].id && row.learnedEventSeq === eventSeq,
        ),
        'assignment.create': world?.assignments.some(
          (row) =>
            row.id === newAssignmentId && row.originEventSeq === eventSeq,
        ),
        'assignment.resolve': world?.assignments.some(
          (row) => row.id === assignmentId && row.resolvedEventSeq === eventSeq,
        ),
      }
      expect(applied[type]).toBe(true)
    },
  )

  it('enforces immutable canon, scenes, journal and consistent turn and scene fields in SQL', () => {
    const seed = campaignFixture()
    storage.createCampaign(seed)
    const attempt = reserve(seed.id, request())
    storage.commitTurn(attempt, commitFixture('First', 2))
    raw((db) => {
      expect(() =>
        db
          .prepare(
            "UPDATE facts SET statement = 'rewrite' WHERE campaign_id = ?",
          )
          .run(seed.id),
      ).toThrow('immutable')
      expect(() =>
        db
          .prepare('DELETE FROM story_bibles WHERE campaign_id = ?')
          .run(seed.id),
      ).toThrow('immutable')
      expect(() =>
        db
          .prepare('DELETE FROM world_events WHERE campaign_id = ?')
          .run(seed.id),
      ).toThrow('append-only')
      expect(() =>
        db
          .prepare(
            'UPDATE scenes SET world_version = 3 WHERE campaign_id = ? AND world_version = 1',
          )
          .run(seed.id),
      ).toThrow('immutable')
      expect(() =>
        db
          .prepare('UPDATE campaigns SET game_tick = 1 WHERE id = ?')
          .run(seed.id),
      ).toThrow('Invalid campaign progress')
      expect(() =>
        db
          .prepare('UPDATE campaigns SET world_version = 3 WHERE id = ?')
          .run(seed.id),
      ).toThrow('Invalid campaign progress')
      expect(() =>
        db
          .prepare(
            "UPDATE turns SET status = 'pending', lease_until = 9000 WHERE campaign_id = ?",
          )
          .run(seed.id),
      ).toThrow('turn_status_fields')
      expect(() =>
        db
          .prepare('UPDATE turns SET result_version = 2 WHERE campaign_id = ?')
          .run(seed.id),
      ).toThrow('turn_status_fields')
      expect(() =>
        db
          .prepare(
            "INSERT INTO scenes (campaign_id, world_version, turn_id, public_scene_json, created_at) VALUES (?, 2, ?, '{}', 1000)",
          )
          .run(seed.id, randomUUID()),
      ).toThrow('FOREIGN KEY')
    })

    const rewrite = commitFixture('Rewrite', 2)
    rewrite.changes.push({
      type: 'fact.establish',
      fact: { id: seed.facts[0].id, statement: 'overwrite' },
      eventSeq: 2,
    })
    expect(() =>
      storage.commitTurn(reserve(seed.id, request(1)), rewrite),
    ).toThrow('conflict')
    expect(storage.loadWorld(seed.id)?.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: seed.facts[0].id,
          statement: seed.facts[0].statement,
        }),
      ]),
    )
  })

  it('projects only visible entities and disclosed knowledge, including replay and errors', () => {
    const seed = campaignFixture()
    const opening = storage.createCampaign(seed)
    expect(JSON.stringify(opening)).not.toContain(secret)
    expect(opening.scene.blocks.map(({ type }) => type)).toEqual([
      'location',
      'dialogue',
      'clue',
    ])
    expect(opening.knowledge).toEqual([
      { text: 'The archive is open at night' },
    ])
    expect(JSON.stringify(storage.loadWorld(seed.id))).toContain(secret)

    const action = request()
    const attempt = reserve(seed.id, action)
    const disclosure = commitFixture('Discovery')
    disclosure.changes.push({
      type: 'player.learnFact',
      factId: seed.storyBible.mysteryFactId,
      disclosedText: 'A new clue',
      eventSeq: 1,
    })
    disclosure.scene.blocks.push({
      type: 'clue',
      factId: seed.storyBible.mysteryFactId,
    })
    const scene = storage.commitTurn(attempt, disclosure)
    const current = peer.loadPublicCampaign(seed.id)
    expect(publicCampaignSchema.parse(current).knowledge).toEqual([
      { text: 'The archive is open at night' },
      { text: 'A new clue' },
    ])
    const replay = peer.reserveTurn(seed.id, action, 100)
    expect(replay).toEqual({ status: 'committed', scene })
    expect(JSON.stringify([current, replay])).not.toContain(secret)
    expect(JSON.stringify([current, replay])).not.toContain(
      seed.storyBible.mysteryFactId,
    )
    expect(JSON.stringify([current, replay])).not.toContain(seed.npcs[1].id)
    const badRequest = { ...action, leaked: secret }
    expect(() => peer.reserveTurn(seed.id, badRequest, 100)).toThrow(
      /^invalid_input$/,
    )
  })

  it.each(['dialogue', 'location', 'clue'] as const)(
    'hides private %s references and rolls back broken references',
    (type) => {
      const owner = campaignFixture()
      const other = campaignFixture()
      const hiddenId = (seed: CampaignSeed) =>
        ({
          dialogue: seed.npcs[1].id,
          location: seed.locations[1].id,
          clue: seed.facts[1].id,
        })[type]
      const block = (id: string): SceneDraft['blocks'][number] =>
        (
          ({
            dialogue: { type: 'dialogue', npcId: id, text: secret },
            location: { type: 'location', locationId: id },
            clue: { type: 'clue', factId: id },
          }) satisfies Record<typeof type, SceneDraft['blocks'][number]>
        )[type]

      storage.createCampaign(other)
      owner.scene.blocks = [block(hiddenId(owner))]
      const opening = storage.createCampaign(owner)
      expect(opening.scene.blocks).toEqual([])
      expect(JSON.stringify(opening)).not.toContain(secret)
      const action = request()
      const attempt = reserve(owner.id, action)
      const worldBefore = peer.loadWorld(owner.id)

      for (const invalidId of [randomUUID(), hiddenId(other)]) {
        const invalidSeed = campaignFixture()
        invalidSeed.scene.blocks.push(block(invalidId))
        expectInvalidScene(() => storage.createCampaign(invalidSeed), invalidId)
        expect(peer.loadWorld(invalidSeed.id)).toBeNull()
        expect(peer.loadPublicCampaign(invalidSeed.id)).toBeNull()

        const commit = commitFixture('Rejected scene', 1)
        commit.changes.push({
          type: 'npc.setStatus',
          npcId: owner.npcs[0].id,
          status: 'dead',
        })
        commit.scene.blocks.push(block(invalidId))
        expectInvalidScene(() => storage.commitTurn(attempt, commit), invalidId)
        expect(peer.loadWorld(owner.id)).toEqual(worldBefore)
        expect(peer.loadPublicCampaign(owner.id)).toEqual(opening)
        expect(peer.readJournal(owner.id)).toEqual([])
        expect(peer.reserveTurn(owner.id, action, 100)).toEqual({
          status: 'pending',
        })
      }

      const valid = commitFixture('Accepted scene', 1)
      valid.scene.blocks = [block(hiddenId(owner))]
      expect(storage.commitTurn(attempt, valid)).toMatchObject({
        worldVersion: 1,
        blocks: [],
      })
    },
  )

  it('returns the original result after the world advances and normalizes request keys and text', () => {
    const seed = campaignFixture()
    storage.createCampaign(seed)
    const action = request()
    const first = reserve(seed.id, action)
    expect(peer.reserveTurn(seed.id, action, 100)).toEqual({
      status: 'pending',
    })
    expect(() => peer.reserveTurn(seed.id, request(), 100)).toThrow(
      'campaign_busy',
    )
    const original = storage.commitTurn(first, commitFixture('Original', 1))
    peer.commitTurn(
      reserve(seed.id, request(1), peer),
      commitFixture('Later scene', 2),
    )
    expect(
      storage.reserveTurn(
        seed.id,
        {
          ...action,
          idempotencyKey: action.idempotencyKey.toUpperCase(),
          action: { type: 'freeText', text: '  Inspect the archive  ' },
        },
        100,
      ),
    ).toEqual({ status: 'committed', scene: original })
    expect(() =>
      storage.reserveTurn(
        seed.id,
        {
          ...action,
          action: { type: 'freeText', text: 'Different payload' },
        },
        100,
      ),
    ).toThrow('key_conflict')
    expect(() => storage.reserveTurn(seed.id, request(0), 100)).toThrow(
      'version_conflict',
    )
    expect(peer.loadPublicCampaign(seed.id)?.scene.title).toBe('Later scene')
    expect(peer.readJournal(seed.id)).toHaveLength(2)
  })

  it('reclaims expired leases during normal operation and fences both completion paths', () => {
    const seed = campaignFixture()
    storage.createCampaign(seed)
    const action = request()
    const expired = reserve(seed.id, action)
    now = 1100
    const replacement = reserve(seed.id, action, peer)
    expect(replacement).toMatchObject({ turnId: expired.turnId, attemptNo: 2 })
    expect(() => storage.commitTurn(expired, commitFixture('Stale'))).toThrow(
      'attempt_inactive',
    )
    expect(() => storage.failTurn(expired, 'temporary')).toThrow(
      'attempt_inactive',
    )
    expect(() =>
      peer.failTurn({ ...replacement, expectedVersion: 1 }, 'temporary'),
    ).toThrow('version_conflict')
    now = 1200
    expect(() =>
      storage.commitTurn(replacement, commitFixture('Expired')),
    ).toThrow('attempt_inactive')
    expect(() => storage.failTurn(replacement, 'rejected')).toThrow(
      'attempt_inactive',
    )
    const otherAction = reserve(seed.id, request(), peer)
    expect(otherAction.turnId).not.toBe(replacement.turnId)
    expect(
      peer.commitTurn(otherAction, commitFixture('Fresh')).worldVersion,
    ).toBe(1)
  })

  it('keeps usage on a failed turn and records each operation once', () => {
    const seed = campaignFixture()
    storage.createCampaign(seed)
    const action = request()
    const attempt = reserve(seed.id, action)
    storage.failTurn(attempt, 'temporary')
    const operationId = randomUUID()
    const report = {
      ...attempt,
      operationId,
      provider: 'fixture',
      model: null,
      status: 'unknown' as const,
    }
    // Usage records refer to attempts, without exposing request or world internals.
    const { campaignId, turnId, attemptNo, provider, model, status } = report
    const persistedReport = {
      campaignId,
      turnId,
      attemptNo,
      operationId,
      provider,
      model,
      status,
    }
    expect(peer.recordUsage(persistedReport)).toBe(true)
    expect(peer.recordUsage(persistedReport)).toBe(false)
    expect(() =>
      peer.recordUsage({
        ...persistedReport,
        operationId: randomUUID(),
        status: 'recorded',
        inputTokens: 10,
        cachedInputTokens: 11,
        outputTokens: 5,
        reasoningTokens: 1,
      }),
    ).toThrow('conflict')
    expect(peer.loadWorld(seed.id)?.campaign.worldVersion).toBe(0)
    storage.failTurn(reserve(seed.id, action), 'rejected')
    expect(peer.reserveTurn(seed.id, action, 100)).toEqual({
      status: 'failed',
      reason: 'rejected',
    })
    expect(
      raw((db) =>
        db.prepare('SELECT count(*) FROM usage_records').pluck().get(),
      ),
    ).toBe(1)
  })

  it('updates current entities, trust and assignments while appending a new fact', () => {
    const seed = campaignFixture()
    storage.createCampaign(seed)
    const [guide, visitor] = seed.npcs
    const depot = seed.locations[1].id
    const assignmentId = randomUUID()
    const factId = randomUUID()
    const first = commitFixture('Collect a document', 1)
    first.changes.push(
      { type: 'location.reveal', locationId: depot },
      { type: 'npc.reveal', npcId: visitor.id },
      { type: 'player.move', locationId: depot },
      { type: 'npc.move', npcId: guide.id, locationId: depot },
      {
        type: 'relationship.setTrust',
        sourceNpcId: guide.id,
        targetNpcId: null,
        trust: 5,
      },
      {
        type: 'relationship.setTrust',
        sourceNpcId: guide.id,
        targetNpcId: visitor.id,
        trust: 2,
      },
      {
        type: 'fact.establish',
        fact: { id: factId, statement: 'The label was moved' },
        eventSeq: 1,
      },
      { type: 'npc.learnFact', npcId: guide.id, factId, eventSeq: 1 },
      {
        type: 'assignment.create',
        id: assignmentId,
        npcId: guide.id,
        summary: 'Collect the document',
        dueTick: 2,
        originEventSeq: 1,
      },
    )
    storage.commitTurn(reserve(seed.id, request()), first)

    const second = commitFixture('Document returned', 2)
    second.events[0].causeEventSeq = 1
    second.changes.push(
      {
        type: 'relationship.setTrust',
        sourceNpcId: guide.id,
        targetNpcId: visitor.id,
        trust: 3,
      },
      {
        type: 'assignment.resolve',
        id: assignmentId,
        status: 'completed',
        resolvedEventSeq: 2,
      },
    )
    peer.commitTurn(reserve(seed.id, request(1), peer), second)

    expect(storage.loadWorld(seed.id)).toMatchObject({
      campaign: { playerLocationId: depot, worldVersion: 2, gameTick: 2 },
      npcs: expect.arrayContaining([
        expect.objectContaining({ id: guide.id, locationId: depot }),
      ]),
      facts: expect.arrayContaining([
        expect.objectContaining({ id: factId, establishedEventSeq: 1 }),
      ]),
      npcKnowledge: expect.arrayContaining([
        expect.objectContaining({ npcId: guide.id, factId }),
      ]),
      relationships: expect.arrayContaining([
        expect.objectContaining({ targetNpcId: null, trust: 5 }),
        expect.objectContaining({ targetNpcId: visitor.id, trust: 3 }),
      ]),
      assignments: [
        {
          id: assignmentId,
          status: 'completed',
          originEventSeq: 1,
          resolvedEventSeq: 2,
        },
      ],
    })
  })

  it('rolls back when a lease expires before the final commit step', () => {
    const seed = campaignFixture()
    storage.createCampaign(seed)
    const action = request()
    const attempt = reserve(seed.id, action)
    const samples = [1099, 1100]
    const finishingStorage = openCampaignStorage(
      databasePath,
      () => samples.shift() ?? 1100,
    )
    try {
      expect(() =>
        finishingStorage.commitTurn(attempt, commitFixture('Too late', 1)),
      ).toThrow('attempt_inactive')
    } finally {
      finishingStorage.close()
    }
    expect(peer.loadWorld(seed.id)?.campaign).toMatchObject({
      worldVersion: 0,
      gameTick: 0,
    })
    expect(peer.readJournal(seed.id)).toEqual([])
    now = 1100
    expect(reserve(seed.id, action, peer).attemptNo).toBe(2)
  })
})
