import { type ActionPlan, type Command } from './action-plan.ts'
import { GameError } from './game-error.ts'
import { type GameWorld, type Scenario, stableId } from './model.ts'
import { meetsConditions } from './compiled-campaign.ts'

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
      ({ npcId, requires }) =>
        (!requires || knownByPlayer(world, requires)) &&
        npcs.some(({ id }) => id === npcId),
    )
    .map(({ id, npcId, label }) => ({ id, npcId, label }))
  const tasks = scenario.tasks
    .filter(
      ({ npcId, requires }) =>
        (!requires || knownByPlayer(world, requires)) &&
        npcs.some(({ id }) => id === npcId),
    )
    .map(({ id, npcId, label }) => ({ id, npcId, label }))
  const leads = scenario.leads
    .filter(({ requires }) => requires.every((id) => knownByPlayer(world, id)))
    .map(({ id, label }) => ({ id, label }))
  return { locations, npcs, topics, tasks, leads }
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
        !world.assignments.some(
          ({ npcId, status }) => npcId === npc.id && status === 'active',
        )
      )
    }
    case 'discoverClue':
      return scenario.leads.some(
        ({ id, locationId, requires }) =>
          id === command.leadId &&
          locationId === here &&
          requires.every((fact) => knownByPlayer(world, fact)),
      )
    case 'wait':
      return true
  }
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

  const candidates: {
    label: string
    command: Exclude<Command, { type: 'parallelAssign' }>
  }[] = [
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
