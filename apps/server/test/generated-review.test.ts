import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { type ActionPlan, type Command } from '../src/game/action-plan.ts'
import {
  checkDefinitionReferences,
  type CampaignDefinition,
} from '../src/game/campaign-definition.ts'
import {
  campaignEntity,
  compileCampaign,
} from '../src/game/compiled-campaign.ts'
import { initialWorld, type GameWorld } from '../src/game/model.ts'
import { creativeNarration, narrationInput } from '../src/game/narrative.ts'
import { resolveTurn } from '../src/game/resolve-turn.ts'
import { workshop } from './generated-fixture.ts'
import { clockAt, knows, marked, sluice } from './sluice-fixture.ts'

function game(definition: CampaignDefinition) {
  const id = randomUUID()
  const scenario = compileCampaign(id, definition, 'ru')
  const world = initialWorld({
    ...scenario.seed,
    id,
    scene: { title: definition.title, blocks: [], choices: [] },
  })
  return {
    scenario,
    world,
    entity: (kind: Parameters<typeof campaignEntity>[1], key: string) =>
      campaignEntity(id, kind, key),
    fit(state: GameWorld, plan: ActionPlan) {
      return resolveTurn(state, scenario, plan, randomUUID())
    },
    play(state: GameWorld, command: Command) {
      return resolveTurn(
        state,
        scenario,
        { steps: [{ command, requires: [] }] },
        randomUUID(),
      )
    },
  }
}

it.each([1, 2])(
  'ends at tick %i without completing a move or the rest of a compound action',
  (tick) => {
    const definition = structuredClone(workshop)
    definition.endings[0].conditions = [clockAt(tick)]
    definition.endings[1].conditions = [clockAt(tick)]
    const { world, entity, fit } = game(definition)
    const applied = fit(world, {
      steps: [
        {
          command: { type: 'move', destinationId: entity('location', 'shop') },
          requires: [],
        },
        { command: { type: 'wait', minutes: 1 }, requires: [] },
      ],
    })
    expect(applied.world.campaign.gameTick).toBe(tick)
    expect(applied.world.campaign.playerLocationId).toBe(
      entity('location', 'yard'),
    )
    expect(applied.world.narrative?.ending).toBe('share')
    expect(applied.steps).toEqual(['skipped'])
    expect(applied.events.map(({ type }) => type)).not.toContain(
      'player.waited',
    )
    expect(applied.changes).toEqual([])
  },
)

it('resolves simultaneous scheduled work and promise expiry before the tick-gated ending', () => {
  const definition = structuredClone(sluice)
  definition.endings[0].conditions = [clockAt(5), knows('nuts')]
  definition.endings[1].conditions = [clockAt(5)]
  const { world, entity, play } = game(definition)
  world.lastEventSeq = 3
  world.narrative = {
    markers: {},
    offers: {},
    ending: null,
    promises: { brigade: { dueTick: 5, eventSeq: 3 } },
  }
  world.scheduledEvents.push({
    id: randomUUID(),
    effectKey: 'mira-moves',
    dueTick: 5,
    originEventSeq: 1,
    resolvedEventSeq: null,
  })
  world.assignments.push({
    id: randomUUID(),
    npcId: entity('npc', 'dima'),
    taskKey: entity('task', 'bolts'),
    summary: 'Проверить крепёж',
    status: 'active',
    dueTick: 5,
    originEventSeq: 2,
    resolvedEventSeq: null,
  })
  const result = play(world, { type: 'wait', minutes: 11 })
  expect(result.world.campaign.gameTick).toBe(5)
  expect(result.world.narrative?.ending).toBe('diverted')
  expect(result.events.map(({ type }) => type)).toEqual([
    'scheduled.relocate',
    'assignment.completed',
    'fact.disclosed',
    'promise.broken',
    'relationship.changed',
    'thread.closed',
    'thread.closed',
    'epilogue.image',
    'campaign.ended',
  ])
  expect(result.events.every(({ gameTick }) => gameTick === 5)).toBe(true)
})

it('distinguishes grounded interests and evidence without granting repeated persuasion credit', () => {
  const { world, entity, play } = game(sluice)
  world.campaign.playerLocationId = entity('location', 'square')
  const evidence = entity('fact', 'volunteers')
  const known = play(world, {
    type: 'inspect',
    locationId: entity('location', 'square'),
  }).world
  const common = {
    type: 'persuade' as const,
    npcId: entity('npc', 'nika'),
    topicId: entity('conversation', 'brigade'),
  }
  const supported = {
    ...common,
    argument: 'sharedInterest' as const,
    evidenceId: null,
    basisId: entity('argument', 'shared-roster'),
  }
  const unsupported = play(known, {
    ...supported,
    basisId: entity('argument', 'dry-homes'),
  })
  expect(unsupported.steps).toEqual(['failure'])
  expect(
    unsupported.world.relationships?.find(({ targetNpcId }) => !targetNpcId)
      ?.trust,
  ).toBe(13)
  expect(unsupported.world.narrative?.markers).not.toHaveProperty('crew')
  const accepted = play(unsupported.world, supported)
  expect(accepted.steps).toEqual(['success'])
  expect(accepted.world.narrative?.markers).toHaveProperty('crew')
  expect(
    accepted.world.relationships?.find(({ targetNpcId }) => !targetNpcId)
      ?.trust,
  ).toBe(20)
  expect(play(accepted.world, supported).changes).toEqual([])
  const factArgument = {
    ...common,
    argument: 'evidence' as const,
    evidenceId: evidence,
    basisId: entity('argument', 'roster-proof'),
  }
  expect(play(known, factArgument).steps).toEqual(['success'])
  expect(
    play(known, { ...factArgument, evidenceId: entity('fact', 'rain') }).steps,
  ).toEqual(['failure'])
  const counter = play(known, {
    ...common,
    type: 'offer',
    argument: 'request',
    evidenceId: null,
  })
  expect(counter.steps).toEqual(['partial'])
  expect(counter.world.narrative?.markers).not.toHaveProperty('crew')
  const agreed = play(counter.world, {
    type: 'accept',
    npcId: common.npcId,
    topicId: common.topicId,
  })
  expect(agreed.world.narrative?.commitments?.brigade.status).toBe('agreed')
  expect(agreed.events[0].causeEventSeq).toBe(counter.world.lastEventSeq)
})

it('refuses a promise without a reachable fulfillment before its deadline', () => {
  const draft = structuredClone(workshop)
  draft.conversations[0].promiseMinutes = 2
  const { world, entity, play } = game(draft)
  const topic = {
    npcId: entity('npc', 'vera'),
    topicId: entity('conversation', 'hours'),
  }
  const impossible = play(world, {
    type: 'offer',
    ...topic,
    argument: 'assurance',
    evidenceId: null,
  })
  expect(impossible.steps).toEqual(['failure'])
  const counter = play(world, {
    type: 'offer',
    ...topic,
    argument: 'request',
    evidenceId: null,
  })
  const refusal = play(counter.world, { type: 'accept', ...topic })
  expect(refusal.steps).toEqual(['failure'])
  expect(refusal.world.narrative?.promises).toEqual({})
  expect(refusal.world.narrative?.markers).not.toHaveProperty('accord')
  expect(refusal.events[0].causeEventSeq).toBe(counter.world.lastEventSeq)
})

it('does not imply a promise was accepted or change a prior breach when markers are reused', () => {
  const draft = structuredClone(workshop)
  draft.endings[2].conditions = [clockAt(240), marked('broken')]
  draft.opportunities.push({
    ...draft.opportunities[0],
    key: 'duplicate',
    label: 'Другое решение с тем же результатом',
  })
  const { world, entity, play } = game(draft)
  const topic = {
    npcId: entity('npc', 'vera'),
    topicId: entity('conversation', 'hours'),
  }
  const publish = {
    type: 'decide' as const,
    opportunityId: entity('opportunity', 'publish'),
  }
  const move = {
    type: 'move' as const,
    destinationId: entity('location', 'shop'),
  }
  const persuaded = play(world, {
    type: 'persuade',
    ...topic,
    argument: 'evidence',
    evidenceId: entity('fact', 'schedule'),
  })
  const withoutPromise = play(play(persuaded.world, move).world, publish)
  const firstEpilogue = withoutPromise.outcomes.at(-1)
  expect(firstEpilogue).toMatchObject({
    kind: 'epilogue',
    detail: expect.stringContaining('договорённость принята'),
  })
  expect(JSON.stringify(firstEpilogue)).not.toMatch(
    /обещание выполнено|Другое решение/u,
  )
  const counter = play(world, {
    type: 'offer',
    ...topic,
    argument: 'request',
    evidenceId: null,
  })
  const accepted = play(counter.world, { type: 'accept', ...topic })
  const broken = play(accepted.world, { type: 'wait', minutes: 13 })
  const late = play(play(broken.world, move).world, publish)
  expect(late.world.narrative?.commitments?.hours).toEqual(
    broken.world.narrative?.commitments?.hours,
  )
  expect(late.outcomes.at(-1)).toMatchObject({
    kind: 'epilogue',
    detail: expect.stringContaining('обещание нарушено'),
  })
  const other = play(accepted.world, {
    type: 'decide',
    opportunityId: entity('opportunity', 'withdraw'),
  })
  expect(other.world.narrative?.commitments?.hours.status).toBe('closed')
  expect(other.outcomes.at(-1)).toMatchObject({
    kind: 'epilogue',
    detail: expect.stringContaining(
      'К финалу осталось открытым: График мастерской.',
    ),
  })
})

it('keeps canonical consequences and rejects a conflicting creative closing line', () => {
  const { world, entity, play } = game(workshop)
  const result = play(world, {
    type: 'decide',
    opportunityId: entity('opportunity', 'withdraw'),
  })
  const plan = narrationInput(result.outcomes)
  const image = plan.outcomes.find(({ kind }) => kind === 'closingImage')!
  const canonical = plan.outcomes.find(({ kind }) => kind === 'epilogue')!
  const text = JSON.stringify(
    creativeNarration(
      plan,
      {
        lines: [
          { outcomeId: image.id, text: 'Шумел дождь. Мастерская сгорела.' },
          { outcomeId: canonical.id, text: 'Мастерская сгорела.' },
        ],
      },
      0,
    ).blocks,
  )
  expect(text).toContain('Эпилог. Дневной график')
  expect(text).not.toContain('сгорела')
})

it.each<[string, (draft: CampaignDefinition, secret: string) => void]>([
  [
    'initial player knowledge',
    (draft, secret) => {
      draft.facts.find(({ initiallyKnown }) => initiallyKnown)!.disclosure =
        secret
    },
  ],
  [
    'disclosure of another fact',
    (draft, secret) => {
      draft.facts[0].disclosure = secret
    },
  ],
  [
    'public setting',
    (draft, secret) => {
      draft.setting = secret
    },
  ],
  [
    'description on visiting a concealed place',
    (draft, secret) => {
      draft.locations[1].visible = false
      draft.locations[1].publicDescription = secret
    },
  ],
  [
    'NPC voice after discovery',
    (draft, secret) => {
      draft.npcs[1].visible = false
      draft.npcs[1].voice = secret
    },
  ],
  [
    'topic reply',
    (draft, secret) => {
      draft.mechanics!.topics[0].reply = secret
    },
  ],
  [
    'epilogue thread',
    (draft, secret) => {
      draft.threads[0].title = secret
    },
  ],
  [
    'ending outcome',
    (draft, secret) => {
      draft.endings[0].consequence = secret
    },
  ],
])('rejects a hidden phrase leaking through %s', (_field, mutate) => {
  const draft = structuredClone(sluice)
  const secret = draft.facts.find(
    ({ key }) => key === 'private-valve',
  )!.statement
  mutate(draft, ' ' + secret.toUpperCase())
  expect(() => checkDefinitionReferences(draft)).toThrow(
    'Public text contains a private phrase',
  )
})

it('schedules a preset future event once and discards a move of an event already resolved', () => {
  const draft = structuredClone(sluice)
  const event = draft.mechanics!.effects[0]
  event.afterInspection = null
  event.requires = [knows('ledger')]
  const { world, scenario, entity, play } = game(draft)
  const inspected = play(world, {
    type: 'inspect',
    locationId: entity('location', 'office'),
  })
  const cause = inspected.world.playerKnowledge.find(
    ({ factId }) => factId === entity('fact', 'ledger'),
  )!.learnedEventSeq!
  const plan: ActionPlan = {
    steps: [{ command: { type: 'wait', minutes: 1 }, requires: [] }],
  }
  const applied = resolveTurn(inspected.world, scenario, plan, randomUUID(), {
    cause,
    proposal: { action: 'schedule', effect: event.key },
  })
  expect(applied.appliedAdvice).toBe(true)
  expect(applied.events).toContainEqual(
    expect.objectContaining({
      type: 'director.schedule',
      causeEventSeq: cause,
    }),
  )
  expect(applied.world.scheduledEvents).toHaveLength(1)
  expect(applied.world.scheduledEvents[0].dueTick).toBe(16)
  // Replaying a proposal after the first commit cannot create a duplicate.
  const duplicate = resolveTurn(applied.world, scenario, plan, randomUUID(), {
    cause,
    proposal: { action: 'schedule', effect: event.key },
  })
  expect(duplicate.appliedAdvice).toBe(false)
  const past = structuredClone(applied.world)
  delete past.narrative?.directed?.[event.key]
  const throughDeadline = resolveTurn(
    past,
    scenario,
    {
      steps: [{ command: { type: 'wait', minutes: 12 }, requires: [] }],
    },
    randomUUID(),
    { cause, proposal: { action: 'reschedule', effect: event.key, shift: 2 } },
  )
  expect(throughDeadline.appliedAdvice).toBe(false)
  expect(throughDeadline.world.scheduledEvents[0]).toMatchObject({
    dueTick: 16,
    resolvedEventSeq: expect.any(Number),
  })
})

it('does not complete fieldwork or grant NPC knowledge if its prerequisites or circumstances fail', () => {
  const draft = structuredClone(sluice)
  const relocation = draft.mechanics!.effects[0]
  relocation.npc = 'dima'
  relocation.from = 'depot'
  relocation.to = 'pier'
  relocation.delay = 6
  const { world, entity, play } = game(draft)
  const task = {
    type: 'assign' as const,
    npcId: entity('npc', 'dima'),
    taskId: entity('task', 'bolts'),
  }
  expect(() => play(world, task)).toThrow('invalid_provider_response')
  const inspected = play(world, {
    type: 'inspect',
    locationId: entity('location', 'office'),
  })
  const depot = play(inspected.world, {
    type: 'move',
    destinationId: entity('location', 'depot'),
  })
  const sent = play(depot.world, task)
  expect(sent.world.assignments[0].dueTick).toBe(9)
  const fellThrough = play(sent.world, {
    type: 'move',
    destinationId: entity('location', 'pier'),
  })
  const result = play(fellThrough.world, {
    type: 'inspect',
    locationId: entity('location', 'pier'),
  })
  expect(result.world.assignments[0].status).toBe('failed')
  expect(result.events.map(({ type }) => type)).toEqual([
    'scheduled.relocate',
    'assignment.failed',
    'location.inspected',
    'fact.disclosed',
  ])
  expect(
    result.world.npcKnowledge.some(
      ({ factId }) => factId === entity('fact', 'nuts'),
    ),
  ).toBe(false)
  expect(
    result.world.playerKnowledge.some(
      ({ factId }) => factId === entity('fact', 'nuts'),
    ),
  ).toBe(false)
})
