import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { type ActionPlan, type Command } from '../src/game/action-plan.ts'
import { type CampaignDefinition } from '../src/game/campaign-definition.ts'
import { validatePlayableCampaign } from '../src/game/campaign-validation.ts'
import { campaignEntity } from '../src/game/compiled-campaign.ts'
import {
  permitsFutureEvent,
  type FutureEventProposal,
} from '../src/game/future-events.ts'
import { initialWorld, type GameWorld } from '../src/game/model.ts'
import { resolveTurn } from '../src/game/resolve-turn.ts'
import { workshop } from './generated-fixture.ts'
import { clockAt, knows } from './sluice-fixture.ts'

type Step = CampaignDefinition['witnesses'][number]['steps'][number]
const step = (action: Step['action'], target: string): Step => ({
  action,
  target,
  argument: action === 'offer' ? 'request' : null,
  minutes: null,
})
const plan = (command: Command): ActionPlan => ({
  steps: [{ command, requires: [] }],
})

function campaign(action: FutureEventProposal['action'], fallback = false) {
  const draft = structuredClone(workshop)
  const letter = knows('letter')
  draft.facts.push({
    key: 'ledger',
    statement: 'В журнале зафиксированы утренние обходы.',
    disclosure: 'В журнале зафиксированы утренние обходы.',
    initiallyKnown: false,
  })
  draft.locations.push({
    key: 'stockroom',
    name: 'кладовая',
    publicDescription: 'На полках стоят пустые ящики.',
    visible: true,
  })
  // The door is reachable only after the player learns what Vera alone can say.
  draft.routes.push({ from: 'yard', to: 'stockroom', requires: [letter] })
  draft.observations.push({ location: 'yard', fact: 'ledger' })
  draft.conversations[0].asks = 'letter'
  draft.endings = draft.endings.slice(0, 2)
  for (const ending of draft.endings) ending.conditions.push(letter)
  for (const decision of draft.opportunities) decision.requires.push(letter)
  draft.witnesses = [
    {
      ending: 'share',
      steps: [
        step('inspect', 'yard'),
        step('ask', 'hours'),
        step('offer', 'hours'),
        step('accept', 'hours'),
        step('move', 'shop'),
        step('decide', 'publish'),
      ],
    },
    {
      ending: 'daytime',
      steps: [
        step('inspect', 'yard'),
        step('ask', 'hours'),
        step('decide', 'withdraw'),
      ],
    },
  ]
  draft.mechanics = {
    tasks: [],
    leads: [],
    topics: [],
    arguments: [],
    witnessTargets: [],
    fulfillment: [{ conversation: 'hours', decision: 'publish' }],
    effects: [
      {
        key: 'vera-leaves',
        npc: 'vera',
        from: 'yard',
        to: 'stockroom',
        label: 'Вера уходит в кладовую',
        afterInspection: action === 'reschedule' ? 'ledger' : null,
        delay: action === 'reschedule' ? 11 : 5,
        shift: action === 'reschedule' ? 8 : 0,
        director: true,
        requires: [],
      },
    ],
  }
  if (fallback) {
    draft.endings.push({
      key: 'expired',
      kind: 'failure',
      title: 'Время вышло',
      consequence: 'Жильцы разошлись без нового расписания.',
      conditions: [clockAt(18)],
    })
    draft.witnesses.push({
      ending: 'expired',
      steps: [{ action: 'wait', target: null, argument: null, minutes: 18 }],
    })
  }
  return draft
}

function atMilestone(action: FutureEventProposal['action'], fallback = false) {
  const draft = campaign(action, fallback)
  const id = randomUUID()
  // Both of the original endings have a complete, validated witness.
  const scenario = validatePlayableCampaign(id, draft, 'ru')
  const play = (world: GameWorld, command: Command) =>
    resolveTurn(world, scenario, plan(command), randomUUID())
  const entity = (kind: Parameters<typeof campaignEntity>[1], key: string) =>
    campaignEntity(id, kind, key)
  const original = initialWorld(
    {
      ...scenario.seed,
      id,
      scene: { title: draft.title, blocks: [], choices: [] },
    },
    true,
  )
  const milestone = play(original, {
    type: 'inspect',
    locationId: entity('location', 'yard'),
  })
  const cause = milestone.world.playerKnowledge.find(
    ({ factId }) => factId === entity('fact', 'ledger'),
  )!.learnedEventSeq!
  const proposal: FutureEventProposal =
    action === 'schedule'
      ? { action, effect: 'vera-leaves' }
      : { action, effect: 'vera-leaves', shift: -8 }
  return {
    scenario,
    play,
    entity,
    milestone,
    proposal,
    ask: {
      type: 'ask' as const,
      npcId: entity('npc', 'vera'),
      topicId: entity('conversation', 'hours'),
    },
    plain: play(milestone.world, { type: 'wait', minutes: 1 }),
    attempt: () =>
      resolveTurn(
        milestone.world,
        scenario,
        plan({ type: 'wait', minutes: 1 }),
        randomUUID(),
        { proposal, cause },
      ),
  }
}

it.each(['schedule', 'reschedule'] as const)(
  'rejects %s when relocation would cut off the only route to a conclusion',
  (action) => {
    const { play, entity, proposal, plain, attempt, ask, scenario } =
      atMilestone(action)
    expect(plain.world.campaign.gameTick).toBe(4)
    expect(permitsFutureEvent(plain.world, scenario, proposal)).toBe(true)
    // The scheduled case still offers time to act early. The accelerated case
    // resolves at tick 6, before the two-minute conversation can complete.
    const counterfactual = structuredClone(plain.world)
    counterfactual.scheduledEvents = [
      {
        id: randomUUID(),
        effectKey: 'vera-leaves',
        dueTick: action === 'schedule' ? 9 : 6,
        originEventSeq: 1,
        resolvedEventSeq: null,
      },
    ]
    if (action === 'schedule')
      expect(play(counterfactual, ask).steps).toEqual(['success'])
    const beforeAsk =
      action === 'schedule'
        ? play(counterfactual, { type: 'wait', minutes: 5 }).world
        : counterfactual
    const cutOff = play(beforeAsk, ask)
    expect(cutOff.steps).toEqual(['failure'])
    expect(cutOff.world.npcs[0].locationId).toBe(
      entity('location', 'stockroom'),
    )
    expect(
      play(cutOff.world, {
        type: 'move',
        destinationId: entity('location', 'stockroom'),
      }).steps,
    ).toEqual(['failure'])
    expect(
      play(cutOff.world, { type: 'wait', minutes: 60 }).world.narrative?.ending,
    ).toBeNull()
    expect(
      cutOff.world.playerKnowledge.some(
        ({ factId }) => factId === entity('fact', 'letter'),
      ),
    ).toBe(false)

    const guarded = attempt()
    expect(guarded.appliedAdvice).toBe(false)
    expect(guarded.world).toEqual(plain.world)
    expect(guarded.events).toEqual(plain.events)
    expect(guarded.changes).toEqual(plain.changes)
    const answer = play(guarded.world, ask)
    expect(answer.steps).toEqual(['success'])
    const final = play(answer.world, {
      type: 'decide',
      opportunityId: entity('opportunity', 'withdraw'),
    })
    expect(final.world.narrative?.ending).toBe('daytime')
  },
)

it('allows a relocation when a loss still provides a reachable conclusion', () => {
  const { attempt, play, ask } = atMilestone('schedule', true)
  const accepted = attempt()
  expect(accepted.appliedAdvice).toBe(true)
  const delayed = play(accepted.world, { type: 'wait', minutes: 5 })
  expect(delayed.world.narrative?.ending).toBeNull()
  const cutOff = play(delayed.world, ask)
  expect(cutOff.steps).toEqual(['failure'])
  const ending = play(cutOff.world, { type: 'wait', minutes: 18 })
  expect(ending.world.narrative?.ending).toBe('expired')
  expect(ending.events).toContainEqual(
    expect.objectContaining({
      type: 'campaign.ended',
      payload: { ending: 'expired', kind: 'failure' },
    }),
  )
})
