import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { type Command } from '../src/game/action-plan.ts'
import { validatePlayableCampaign } from '../src/game/campaign-validation.ts'
import {
  campaignEntity,
  compileCampaign,
} from '../src/game/compiled-campaign.ts'
import { initialWorld, type GameWorld } from '../src/game/model.ts'
import { resolveTurn } from '../src/game/resolve-turn.ts'
import { sceneChoices } from '../src/game/rules.ts'
import { workshop } from './generated-fixture.ts'

function game() {
  const id = randomUUID()
  const scenario = compileCampaign(id, workshop, 'ru')
  const world = initialWorld({
    ...scenario.seed,
    id,
    scene: { title: workshop.title, blocks: [], choices: [] },
  })
  const npcId = campaignEntity(id, 'npc', 'vera')
  const topicId = campaignEntity(id, 'conversation', 'hours')
  const play = (state: GameWorld, command: Command) =>
    resolveTurn(
      state,
      scenario,
      {
        steps: [{ command, requires: [] }],
      },
      randomUUID(),
    )
  return { id, scenario, world, npcId, topicId, play }
}

it('validates every declared ending using the real simulator and rejects an unreachable one', () => {
  expect(
    validatePlayableCampaign(randomUUID(), workshop, 'ru').generated,
  ).toEqual(workshop)
  const invalid = structuredClone(workshop)
  invalid.endings[0].conditions.push({
    kind: 'marked',
    key: 'withdrawn',
    tick: null,
  })
  expect(() => validatePlayableCampaign(randomUUID(), invalid, 'ru')).toThrow(
    'declared ending',
  )
  const circular = structuredClone(workshop)
  circular.routes[0].requires = [{ kind: 'marked', key: 'kept', tick: null }]
  expect(() => validatePlayableCampaign(randomUUID(), circular, 'ru')).toThrow()
})

it('gives evidence and threats distinct consequences and rejects private evidence', () => {
  const { id, world, npcId, topicId, play } = game()
  const evidence = play(world, {
    type: 'persuade',
    npcId,
    topicId,
    argument: 'evidence',
    evidenceId: campaignEntity(id, 'fact', 'schedule'),
  })
  const threat = play(world, {
    type: 'persuade',
    npcId,
    topicId,
    argument: 'threat',
    evidenceId: null,
  })
  expect(evidence.steps).toEqual(['success'])
  expect(evidence.world.narrative?.markers).toHaveProperty('accord')
  expect(evidence.changes).toContainEqual({
    type: 'relationship.setTrust',
    sourceNpcId: npcId,
    targetNpcId: null,
    trust: 7,
  })
  expect(threat.steps).toEqual(['failure'])
  expect(threat.events.map(({ type }) => type)).toEqual([
    'conversation.refuse',
    'relationship.changed',
  ])
  expect(threat.world.narrative?.markers).not.toHaveProperty('accord')
  expect(threat.world.relationships?.[0].trust).toBe(-8)
  expect(() =>
    play(world, {
      type: 'persuade',
      npcId,
      topicId,
      argument: 'evidence',
      evidenceId: campaignEntity(id, 'fact', 'letter'),
    }),
  ).toThrow('invalid_provider_response')
})

it('records a causal counteroffer, breach and terminal epilogue without a fixed turn count', () => {
  const { scenario, world, npcId, topicId, play } = game()
  const counter = play(world, {
    type: 'offer',
    npcId,
    topicId,
    argument: 'assurance',
    evidenceId: null,
  })
  expect(counter.events[0].type).toBe('conversation.counter')
  expect(counter.world.narrative?.markers).not.toHaveProperty('accord')
  const accepted = play(counter.world, { type: 'accept', npcId, topicId })
  expect(accepted.events[0].causeEventSeq).toBe(1)
  expect(accepted.world.narrative?.promises.hours.dueTick).toBe(15)
  const breached = play(accepted.world, { type: 'wait', minutes: 25 })
  expect(breached.world.campaign.gameTick).toBe(15)
  expect(breached.events[0]).toMatchObject({
    type: 'promise.broken',
    causeEventSeq: 2,
  })
  expect(breached.world.narrative?.ending).toBe('break')
  expect(breached.outcomes.at(-1)).toMatchObject({
    kind: 'epilogue',
    detail: expect.stringContaining('График не опубликован'),
  })
  expect(sceneChoices(breached.world, scenario).choices).toEqual([])
  expect(() => play(breached.world, { type: 'wait', minutes: 1 })).toThrow(
    'action_rejected',
  )
})

it('permits the early decision to abandon the goal without knowing a secret', () => {
  const { id, world, play } = game()
  const early = play(world, {
    type: 'decide',
    opportunityId: campaignEntity(id, 'opportunity', 'withdraw'),
  })
  expect(early.world.campaign.worldVersion).toBe(1)
  expect(early.world.narrative?.ending).toBe('daytime')
  expect(early.world.playerKnowledge).toEqual(world.playerKnowledge)
  expect(early.outcomes.at(-1)).toMatchObject({ kind: 'epilogue' })
})
