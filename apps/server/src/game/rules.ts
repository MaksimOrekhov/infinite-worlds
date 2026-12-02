import { type ActionPlan, type Command } from './action-plan.ts'
import { GameError } from './game-error.ts'
import { type GameWorld, type Scenario, stableId } from './model.ts'
import { campaignEntity, meetsConditions } from './compiled-campaign.ts'
import { type CampaignDefinition } from './campaign-definition.ts'

type PlayerKnowledge = { playerKnowledge: readonly { factId: string }[] }

function knownByPlayer(world: PlayerKnowledge, id: string) {
  return world.playerKnowledge.some((fact) => fact.factId === id)
}

export function visibleTargets(world: GameWorld, scenario: Scenario) {
  const locations = world.locations
    .filter((location) => location.knownToPlayer)
    .map(({ id, name }) => ({ id, name }))
  const npcs = world.npcs
    .filter((npc) => npc.knownToPlayer)
    .map(({ id, name }) => ({ id, name }))
  const topics = scenario.topics
    .filter(
      ({ npcId, requires, conditions }) =>
        (!requires || knownByPlayer(world, requires)) &&
        (!conditions || meetsConditions(world, conditions)) &&
        npcs.some(({ id }) => id === npcId),
    )
    .map(({ id, npcId, label }) => ({ id, npcId, label }))
  const tasks = scenario.tasks
    .filter(
      ({ npcId, requires, conditions }) =>
        (!requires || knownByPlayer(world, requires)) &&
        (!conditions || meetsConditions(world, conditions)) &&
        npcs.some(({ id }) => id === npcId),
    )
    .map(({ id, npcId, label }) => ({ id, npcId, label }))
  const leads = scenario.leads
    .filter(
      ({ requires, conditions }) =>
        requires.every((id) => knownByPlayer(world, id)) &&
        (!conditions || meetsConditions(world, conditions)),
    )
    .map(({ id, label }) => ({ id, label }))
  const generated = scenario.generated && {
    conversations: scenario.generated.conversations
      .filter(
        (topic) =>
          npcs.some(
            ({ id }) =>
              id === campaignEntity(world.campaign.id, 'npc', topic.npc),
          ) && meetsConditions(world, topic.availableWhen),
      )
      .map((topic) => ({
        id: campaignEntity(world.campaign.id, 'conversation', topic.key),
        npcId: campaignEntity(world.campaign.id, 'npc', topic.npc),
        label: topic.label,
        situation: topic.situation,
        counterOffered: Object.hasOwn(world.narrative?.offers ?? {}, topic.key),
        ...(scenario.generated?.mechanics && {
          arguments: scenario.generated.mechanics.arguments
            .filter(({ conversation }) => conversation === topic.key)
            .map(({ key, kind, label, requires }) => ({
              id: campaignEntity(world.campaign.id, 'argument', key),
              kind,
              label,
              supported: meetsConditions(world, requires),
            })),
        }),
      })),
    opportunities: scenario.generated.opportunities
      .filter(
        (item) =>
          world.campaign.playerLocationId ===
            campaignEntity(world.campaign.id, 'location', item.location) &&
          meetsConditions(world, item.requires) &&
          !Object.hasOwn(world.narrative?.markers ?? {}, item.settles),
      )
      .map(({ key, label }) => ({
        id: campaignEntity(world.campaign.id, 'opportunity', key),
        label,
      })),
    facts: world.playerKnowledge.map(({ factId, disclosedText }) => ({
      id: factId,
      text: disclosedText,
    })),
  }
  return {
    locations,
    npcs,
    topics,
    tasks,
    leads,
    ...(generated && { generated }),
  }
}

export type VisibleTargets = ReturnType<typeof visibleTargets>

function hasTarget(command: Command, targets: VisibleTargets): boolean {
  switch (command.type) {
    case 'inspect':
      return targets.locations.some(({ id }) => id === command.locationId)
    case 'move':
      return targets.locations.some(({ id }) => id === command.destinationId)
    case 'talk':
      return targets.topics.some(
        ({ id, npcId }) => id === command.topicId && npcId === command.npcId,
      )
    case 'assign':
      return targets.tasks.some(
        ({ id, npcId }) => id === command.taskId && npcId === command.npcId,
      )
    case 'parallelAssign':
      return command.orders.every((order) => hasTarget(order, targets))
    case 'discoverClue':
      return targets.leads.some(({ id }) => id === command.leadId)
    case 'wait':
      return true
    case 'ask':
    case 'persuade':
    case 'offer':
    case 'accept':
    case 'decline':
      return (
        targets.generated?.conversations.some(
          ({ id, npcId, arguments: bases }) =>
            id === command.topicId &&
            npcId === command.npcId &&
            (!('basisId' in command) ||
              !command.basisId ||
              bases?.some(({ id }) => id === command.basisId)),
        ) === true &&
        (!('evidenceId' in command) ||
          command.evidenceId === null ||
          targets.generated.facts.some(({ id }) => id === command.evidenceId))
      )
    case 'decide':
      return (
        targets.generated?.opportunities.some(
          ({ id }) => id === command.opportunityId,
        ) === true
      )
  }
}

export function validateTargets(
  plan: ActionPlan,
  world: GameWorld,
  scenario: Scenario,
) {
  const targets = visibleTargets(world, scenario)
  if (plan.steps.some(({ command }) => !hasTarget(command, targets))) {
    throw new GameError('invalid_provider_response')
  }
}

export function mayExecute(
  command: Exclude<Command, { type: 'parallelAssign' }>,
  world: GameWorld,
  scenario: Scenario,
) {
  const here = world.campaign.playerLocationId
  switch (command.type) {
    case 'inspect':
      return command.locationId === here
    case 'move':
      return scenario.routes.some(
        ({ from, to, requires, conditions }) =>
          (!requires || knownByPlayer(world, requires)) &&
          (!conditions || meetsConditions(world, conditions)) &&
          ((from === here && to === command.destinationId) ||
            (to === here && from === command.destinationId)),
      )
    case 'talk': {
      const npc = world.npcs.find(({ id }) => id === command.npcId)
      const topic = scenario.topics.find(
        ({ id, npcId }) => id === command.topicId && npcId === command.npcId,
      )
      return (
        npc?.status === 'active' &&
        npc.locationId === here &&
        !!topic &&
        (!topic.conditions || meetsConditions(world, topic.conditions)) &&
        world.npcKnowledge.some(
          ({ npcId, factId }) => npcId === npc.id && factId === topic.factId,
        )
      )
    }
    case 'assign': {
      const npc = world.npcs.find(({ id }) => id === command.npcId)
      const task = scenario.tasks.find(
        ({ id, npcId }) => id === command.taskId && npcId === command.npcId,
      )
      return (
        npc?.status === 'active' &&
        npc.locationId === here &&
        task?.origin === here &&
        (!task.conditions || meetsConditions(world, task.conditions)) &&
        !world.assignments.some(
          ({ npcId, status, taskKey }) =>
            npcId === npc.id &&
            (status === 'active' ||
              (Boolean(scenario.generated) &&
                status === 'completed' &&
                taskKey === task.id)),
        )
      )
    }
    case 'discoverClue':
      return scenario.leads.some(
        ({ id, locationId, requires, conditions, factId }) =>
          id === command.leadId &&
          locationId === here &&
          requires.every((fact) => knownByPlayer(world, fact)) &&
          (!conditions || meetsConditions(world, conditions)) &&
          (!scenario.generated || !knownByPlayer(world, factId)),
      )
    case 'wait':
      return true
    case 'ask':
    case 'persuade':
    case 'offer':
    case 'accept':
    case 'decline': {
      const person = world.npcs.find(({ id }) => id === command.npcId)
      const topic = campaignConversation(world, scenario, command.topicId)
      if (
        !topic ||
        person?.status !== 'active' ||
        person.locationId !== here ||
        campaignEntity(world.campaign.id, 'npc', topic.npc) !== person.id ||
        !meetsConditions(world, topic.availableWhen)
      )
        return false
      if (command.type === 'accept' || command.type === 'decline')
        return Object.hasOwn(world.narrative?.offers ?? {}, topic.key)
      return (
        command.type === 'ask' ||
        (!Object.hasOwn(world.narrative?.commitments ?? {}, topic.key) &&
          (world.narrative?.commitments !== undefined ||
            !Object.hasOwn(
              world.narrative?.markers ?? {},
              topic.successMark,
            )) &&
          !Object.hasOwn(world.narrative?.offers ?? {}, topic.key))
      )
    }
    case 'decide':
      return (
        visibleTargets(world, scenario).generated?.opportunities.some(
          ({ id }) => id === command.opportunityId,
        ) === true
      )
  }
}

export function fulfillsPromise(
  definition: CampaignDefinition,
  topic: CampaignDefinition['conversations'][number],
  item: CampaignDefinition['opportunities'][number],
) {
  return definition.mechanics
    ? definition.mechanics.fulfillment.some(
        ({ conversation, decision }) =>
          conversation === topic.key && decision === item.key,
      )
    : item.settles === topic.followThrough
}

export function canMakePromise(
  world: GameWorld,
  scenario: Scenario,
  topic: CampaignDefinition['conversations'][number],
) {
  if (topic.promiseMinutes === null) return true
  const definition = scenario.generated!
  const { id, playerLocationId, gameTick } = world.campaign
  const deadline = gameTick + topic.promiseMinutes
  const projected = {
    ...world,
    narrative: {
      ...world.narrative!,
      markers: {
        ...world.narrative!.markers,
        [topic.successMark]: world.lastEventSeq + 1,
      },
    },
  }
  const reachable = new Map([[playerLocationId, gameTick]])
  const queue = [playerLocationId]
  for (const place of queue) {
    const time = reachable.get(place)!
    for (const { from, to, conditions } of scenario.routes) {
      const destination = from === place ? to : to === place ? from : null
      if (
        !destination ||
        reachable.has(destination) ||
        !world.locations.some(
          ({ id, knownToPlayer }) => id === destination && knownToPlayer,
        )
      )
        continue
      if (
        !meetsConditions(
          {
            ...projected,
            campaign: {
              ...world.campaign,
              playerLocationId: place,
              gameTick: time,
            },
          },
          conditions ?? [],
        )
      )
        continue
      reachable.set(destination, time + 2)
      queue.push(destination)
    }
  }
  return definition.opportunities.some((item) => {
    if (
      !fulfillsPromise(definition, topic, item) ||
      Object.hasOwn(projected.narrative.markers, item.settles)
    )
      return false
    const place = campaignEntity(id, 'location', item.location)
    const earliest = reachable.get(place)
    if (earliest === undefined) return false
    const tick = Math.max(
      earliest + 1,
      ...item.requires.map(({ tick }) => tick ?? 0),
    )
    return (
      tick < deadline &&
      meetsConditions(
        {
          ...projected,
          campaign: {
            ...world.campaign,
            playerLocationId: place,
            gameTick: tick,
          },
        },
        item.requires,
      )
    )
  })
}

export function campaignConversation(
  world: GameWorld,
  scenario: Scenario,
  id: string,
) {
  return scenario.generated?.conversations.find(
    ({ key }) => campaignEntity(world.campaign.id, 'conversation', key) === id,
  )
}

export function conflictResolved(
  world: PlayerKnowledge & Pick<GameWorld, 'narrative'>,
  scenario: Scenario,
) {
  if (scenario.generated) return Boolean(world.narrative?.ending)
  const mystery = scenario.seed.storyBible?.mysteryFactId
  return mystery !== undefined && knownByPlayer(world, mystery)
}

export function sceneChoices(world: GameWorld, scenario: Scenario) {
  const choices: { id: string; label: string }[] = []
  const choicePlans: { id: string; plan: ActionPlan }[] = []
  if (conflictResolved(world, scenario)) return { choices, choicePlans }

  const targets = visibleTargets(world, scenario)
  const here = targets.locations.find(
    ({ id }) => id === world.campaign.playerLocationId,
  )
  if (!here) throw new GameError('unsupported_campaign')

  type Candidate = {
    label: string
    command: Exclude<Command, { type: 'parallelAssign' }>
  }
  const candidates: Candidate[] = [
    {
      label: `Осмотр: ${here.name}`,
      command: { type: 'inspect', locationId: here.id },
    },
    ...targets.leads.map(({ id, label }) => ({
      label: `Проверить улику «${label}»`,
      command: { type: 'discoverClue' as const, leadId: id },
    })),
    ...targets.locations.map(({ id, name }) => ({
      label: `Перейти: ${name}`,
      command: { type: 'move' as const, destinationId: id },
    })),
    ...targets.topics.map(({ id, npcId, label }) => ({
      label: `Разговор: ${targets.npcs.find((npc) => npc.id === npcId)!.name} · ${label}`,
      command: { type: 'talk' as const, npcId, topicId: id },
    })),
    ...targets.tasks.map(({ id, npcId, label }) => ({
      label: `Поручение: ${targets.npcs.find((npc) => npc.id === npcId)!.name} · ${label}`,
      command: { type: 'assign' as const, npcId, taskId: id },
    })),
    ...(targets.generated?.opportunities ?? []).map(({ id, label }) => ({
      label,
      command: { type: 'decide' as const, opportunityId: id },
    })),
    ...(targets.generated?.conversations ?? []).flatMap<Candidate>(
      ({ id, npcId, label, counterOffered }) =>
        counterOffered
          ? [
              {
                label: 'Принять предложение · ' + label,
                command: { type: 'accept' as const, npcId, topicId: id },
              },
              {
                label: 'Отклонить предложение · ' + label,
                command: { type: 'decline' as const, npcId, topicId: id },
              },
            ]
          : [
              {
                label: 'Обсудить · ' + label,
                command: { type: 'ask' as const, npcId, topicId: id },
              },
              {
                label: 'Предложить договорённость · ' + label,
                command: {
                  type: 'offer' as const,
                  npcId,
                  topicId: id,
                  argument: 'request' as const,
                  evidenceId: null,
                },
              },
            ],
    ),
    { label: 'Подождать 5 минут', command: { type: 'wait', minutes: 5 } },
  ]

  for (const { label, command } of candidates
    .filter(({ command }) => mayExecute(command, world, scenario))
    .slice(0, 12)) {
    const id = stableId(
      world.campaign.id,
      JSON.stringify([world.campaign.worldVersion, command]),
    )
    choices.push({ id, label })
    choicePlans.push({ id, plan: { steps: [{ command, requires: [] }] } })
  }
  return { choices, choicePlans }
}
