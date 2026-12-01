import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type ActionPlan } from '../src/game/action-plan.ts'
import { southernRange } from '../src/game/fixtures.ts'
import { initialWorld, type GameWorld, stableId } from '../src/game/model.ts'
import { narrationBlocks, narrationInput } from '../src/game/narrative.ts'
import { resolveTurn } from '../src/game/resolve-turn.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import { migrateDatabase } from '../src/storage/database.ts'

const key = (name: string) => stableId('southern-range', name)
const seed = () => ({
  ...structuredClone(southernRange.seed),
  id: randomUUID(),
  scene: { title: 'Начало', blocks: [], choices: [] },
})
const wait = (minutes: number): ActionPlan => ({
  steps: [{ command: { type: 'wait', minutes }, requires: [] }],
})

it('orders simultaneous work by due tick, type priority and stable ID', () => {
  const snapshot = initialWorld(seed())
  snapshot.lastEventSeq = 2
  const sortedIds = [randomUUID(), randomUUID()].sort()
  snapshot.assignments = southernRange.tasks.map((task, index) => ({
    id: sortedIds[1 - index],
    npcId: task.npcId,
    taskKey: task.id,
    dueTick: 5,
    summary: task.label,
    status: 'active',
    originEventSeq: index + 1,
    resolvedEventSeq: null,
  }))
  const scheduleIds = [randomUUID(), randomUUID()].sort()
  snapshot.scheduledEvents = [scheduleIds[1], scheduleIds[0]].map((id) => ({
    id,
    effectKey: 'technician-relocation',
    dueTick: 5,
    originEventSeq: 1,
    resolvedEventSeq: null,
  }))
  const turnId = randomUUID()
  const resolve = () => resolveTurn(snapshot, southernRange, wait(12), turnId)
  const result = resolve()
  expect(resolve()).toEqual(result)
  expect(snapshot.campaign.gameTick).toBe(0)
  expect(
    result.events
      .filter((event) => event.type.startsWith('scheduled.'))
      .map((event) => event.payload),
  ).toMatchObject(scheduleIds.map((scheduledId) => ({ scheduledId })))
  expect(
    result.events
      .filter(
        (event) =>
          event.type === 'assignment.completed' ||
          event.type === 'assignment.failed',
      )
      .map((event) => event.payload),
  ).toEqual(sortedIds.map((assignmentId) => ({ assignmentId })))
  expect(result.events.slice(0, 3).map((event) => event.gameTick)).toEqual([
    5, 5, 5,
  ])
  expect(result.events.at(-1)?.gameTick).toBe(12)
  expect(result.events.slice(0, 2).map((event) => event.type)).toEqual([
    'scheduled.relocate',
    'scheduled.skipped',
  ])
})

it('fails a dead NPC’s assignment immediately, without a second completion or a public death leak', () => {
  const snapshot = initialWorld(seed())
  const task = southernRange.tasks[0]
  snapshot.lastEventSeq = 2
  snapshot.assignments.push({
    id: randomUUID(),
    npcId: task.npcId,
    taskKey: task.id,
    summary: task.label,
    status: 'active',
    dueTick: 10,
    originEventSeq: 1,
    resolvedEventSeq: null,
  })
  snapshot.scheduledEvents.push({
    id: randomUUID(),
    dueTick: 3,
    effectKey: 'fixture-death',
    originEventSeq: 2,
    resolvedEventSeq: null,
  })
  const scenario = {
    ...southernRange,
    effects: [
      ...southernRange.effects,
      {
        key: 'fixture-death',
        type: 'death' as const,
        npcId: task.npcId,
        from: task.origin,
        delay: 3,
      },
    ],
  }
  const result = resolveTurn(snapshot, scenario, wait(15), randomUUID())
  expect(
    result.events.map(({ type, gameTick, causeEventSeq }) => [
      type,
      gameTick,
      causeEventSeq,
    ]),
  ).toEqual([
    ['scheduled.death', 3, 2],
    ['assignment.failed', 3, 3],
    ['player.waited', 15, null],
  ])
  expect(result.world.assignments[0].status).toBe('failed')
  expect(result.world.npcs.find(({ id }) => id === task.npcId)?.status).toBe(
    'dead',
  )
  const narration = narrationInput(result.outcomes)
  expect(JSON.stringify(narration)).not.toContain('гибель')
  expect(JSON.stringify(narrationBlocks(narration, { lines: [] }))).toContain(
    'Поручение не выполнено',
  )
  const denied = resolveTurn(
    result.world,
    scenario,
    {
      steps: [
        {
          command: { type: 'assign', npcId: task.npcId, taskId: task.id },
          requires: [],
        },
      ],
    },
    randomUUID(),
  )
  expect(denied.steps).toEqual(['failure'])
  expect(denied.world.assignments).toHaveLength(1)
})

it('keeps mandatory narration when the provider omits it and rejects wrong, duplicate or reordered references', () => {
  const lines = Array.from({ length: 16 }, (_, index) => ({
    id: stableId('outcome', index),
    visibility: 'required' as const,
    kind: 'assigned' as const,
    detail: `Mandatory ${index}`,
  }))
  const privateId = randomUUID()
  const input = narrationInput([
    ...lines,
    { id: privateId, visibility: 'private' },
  ])
  expect(input.outcomes).toHaveLength(16)
  const picked = input.outcomes.slice(0, 12).map(({ id, templates }) => ({
    outcomeId: id,
    templateId: templates[0].id,
  }))
  const output = JSON.stringify(narrationBlocks(input, { lines: picked }))
  for (const line of lines) expect(output).toContain(line.detail)
  expect(output).not.toContain(privateId)
  for (const invalid of [
    [{ outcomeId: privateId, templateId: picked[0].templateId }],
    [{ outcomeId: picked[0].outcomeId, templateId: picked[1].templateId }],
    [picked[0], picked[0]],
    [picked[1], picked[0]],
  ])
    expect(() => narrationBlocks(input, { lines: invalid })).toThrow(
      'invalid_provider_response',
    )
})

it('reserves the location block and keeps every required structured clue in order', () => {
  const clues = Array.from({ length: 39 }, (_, index) => ({
    id: stableId('test outcome', index),
    kind: 'clue' as const,
    visibility: 'required' as const,
    detail: `Clue ${index}`,
    factId: stableId('test fact', index),
  }))
  const omitted = {
    id: randomUUID(),
    kind: 'waited' as const,
    visibility: 'optional' as const,
  }
  const plan = narrationInput([omitted, ...clues])
  const first = plan.outcomes[0]
  const selection = {
    lines: [{ outcomeId: first.id, templateId: first.templates[0].id }],
  }
  expect(narrationBlocks(plan, selection, 1)).toEqual(
    clues.map(({ factId }) => ({ type: 'clue', factId })),
  )
  const overflow = narrationInput([
    ...clues,
    { ...clues[0], id: randomUUID(), factId: randomUUID() },
  ])
  expect(() => narrationBlocks(overflow, { lines: [] }, 1)).toThrow(
    'turn_limit',
  )
})

it('rejects event overflow without mutating the input world', () => {
  const snapshot = initialWorld(seed())
  snapshot.lastEventSeq = 1
  snapshot.scheduledEvents = Array.from({ length: 65 }, () => ({
    id: randomUUID(),
    effectKey: 'technician-relocation',
    dueTick: 1,
    originEventSeq: 1,
    resolvedEventSeq: null,
  }))
  const before = structuredClone(snapshot)
  expect(() =>
    resolveTurn(snapshot, southernRange, wait(2), randomUUID()),
  ).toThrow('turn_limit')
  expect(snapshot).toEqual(before)
})

function relevant(world: GameWorld) {
  return {
    campaign: {
      id: world.campaign.id,
      gameTick: world.campaign.gameTick,
      worldVersion: world.campaign.worldVersion,
      playerLocationId: world.campaign.playerLocationId,
    },
    locations: world.locations
      .map(({ id, knownToPlayer }) => ({ id, knownToPlayer }))
      .sort(byId),
    npcs: world.npcs
      .map(({ id, locationId, status, knownToPlayer }) => ({
        id,
        locationId,
        status,
        knownToPlayer,
      }))
      .sort(byId),
    assignments: world.assignments
      .map(
        ({
          id,
          npcId,
          taskKey,
          summary,
          status,
          dueTick,
          originEventSeq,
          resolvedEventSeq,
        }) => ({
          id,
          npcId,
          taskKey,
          summary,
          status,
          dueTick,
          originEventSeq,
          resolvedEventSeq,
        }),
      )
      .sort(byId),
    scheduled: world.scheduledEvents
      .map(({ id, effectKey, dueTick, originEventSeq, resolvedEventSeq }) => ({
        id,
        effectKey,
        dueTick,
        originEventSeq,
        resolvedEventSeq,
      }))
      .sort(byId),
    knowledge: world.playerKnowledge
      .map(({ factId, disclosedText, learnedEventSeq }) => ({
        factId,
        disclosedText,
        learnedEventSeq,
      }))
      .sort((a, b) => byId({ id: a.factId }, { id: b.factId })),
    npcKnowledge: world.npcKnowledge
      .map(({ npcId, factId, learnedEventSeq }) =>
        JSON.stringify([npcId, factId, learnedEventSeq]),
      )
      .sort(),
    seq: world.lastEventSeq,
  }
}

function byId(a: { id: string }, b: { id: string }) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

it('persists the same world computed by the engine across moves, concurrent orders, clues and delayed events', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'infinite-worlds-simulation-'))
  const path = join(folder, 'world.sqlite')
  await migrateDatabase(path)
  const storage = openCampaignStorage(path)
  try {
    const original = seed()
    storage.createCampaign(original)
    const plans: ActionPlan[] = [
      {
        steps: [
          {
            command: { type: 'move', destinationId: key('lab') },
            requires: [],
          },
        ],
      },
      {
        steps: [
          {
            command: {
              type: 'parallelAssign',
              orders: southernRange.tasks.map(({ id, npcId }) => ({
                type: 'assign',
                taskId: id,
                npcId,
              })),
            },
            requires: [],
          },
          {
            command: { type: 'inspect', locationId: key('lab') },
            requires: [0],
          },
        ],
      },
      wait(9),
    ]
    for (const plan of plans) {
      const expectedVersion = storage.loadWorld(original.id)!.campaign
        .worldVersion
      const request = {
        idempotencyKey: randomUUID(),
        expectedWorldVersion: expectedVersion,
        action: { type: 'freeText' as const, text: 'test plan' },
      }
      const reservation = storage.reserveTurn(original.id, request, 15_000)
      if (reservation.status !== 'reserved')
        throw new Error('Expected reservation')
      const snapshot = storage.loadWorld(original.id, reservation.attempt)!
      const result = resolveTurn(
        snapshot,
        southernRange,
        plan,
        reservation.attempt.turnId,
      )
      storage.commitTurn(reservation.attempt, {
        changes: result.changes,
        events: result.events,
        gameTick: result.world.campaign.gameTick,
        scene: original.scene,
      })
      expect(relevant(storage.loadWorld(original.id)!)).toEqual(
        relevant(result.world),
      )
      expect(
        storage
          .readJournal(original.id, snapshot.lastEventSeq)
          .map(({ gameTick }) => gameTick),
      ).toEqual(result.events.map(({ gameTick }) => gameTick))
    }

    const current = storage.loadWorld(original.id)!
    const reservation = storage.reserveTurn(
      original.id,
      {
        idempotencyKey: randomUUID(),
        expectedWorldVersion: current.campaign.worldVersion,
        action: { type: 'freeText', text: 'invalid event ticks' },
      },
      15_000,
    )
    if (reservation.status !== 'reserved')
      throw new Error('Expected reservation')
    const tick = current.campaign.gameTick
    for (const gameTicks of [[tick + 2, tick + 1], [tick - 1], [tick + 3]]) {
      expect(() =>
        storage.commitTurn(reservation.attempt, {
          gameTick: tick + 2,
          changes: [],
          scene: original.scene,
          events: gameTicks.map((gameTick) => ({
            type: 'test',
            payload: {},
            gameTick,
            causeEventSeq: null,
          })),
        }),
      ).toThrow('invalid_change')
      expect(relevant(storage.loadWorld(original.id)!)).toEqual(
        relevant(current),
      )
    }
  } finally {
    storage.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
