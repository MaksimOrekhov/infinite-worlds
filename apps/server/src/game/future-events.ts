import { z } from 'zod'
import { type ActionPlan, type Command } from './action-plan.ts'
import { witnessCommand } from './campaign-witness.ts'
import { meetsConditions } from './compiled-campaign.ts'
import { GameError } from './game-error.ts'
import { type GameWorld, type Scenario } from './model.ts'

export const futureEventProposal = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('schedule'), effect: z.string().max(32) }),
  z.strictObject({
    action: z.literal('reschedule'),
    effect: z.string().max(32),
    shift: z.int().min(-8).max(8),
  }),
])
export type FutureEventProposal = z.infer<typeof futureEventProposal>

export function futureEventOptions(world: GameWorld, scenario: Scenario) {
  const tick = world.campaign.gameTick
  const mechanics = scenario.generated?.mechanics
  if (!mechanics || world.narrative?.ending) return []
  return mechanics.effects.flatMap<{
    effect: string
    label: string
    action: 'schedule' | 'reschedule'
    minShift: number
    maxShift: number
  }>((item) => {
    if (
      !item.director ||
      Object.hasOwn(world.narrative?.directed ?? {}, item.key) ||
      !meetsConditions(world, item.requires)
    )
      return []
    const effect = scenario.effects.find(({ key }) => key === item.key)!
    if (
      !world.npcs.some(
        ({ id, status, locationId, knownToPlayer }) =>
          id === effect.npcId &&
          status === 'active' &&
          locationId === effect.from &&
          knownToPlayer,
      )
    )
      return []
    const existing = world.scheduledEvents.find(
      ({ effectKey }) => effectKey === item.key,
    )
    if (existing) {
      if (
        existing.resolvedEventSeq !== null ||
        existing.dueTick <= tick ||
        !item.shift
      )
        return []
      return [
        {
          effect: item.key,
          label: item.label,
          action: 'reschedule',
          minShift: Math.max(-item.shift, tick + 1 - existing.dueTick),
          maxShift: item.shift,
        },
      ]
    }
    return item.afterInspection
      ? []
      : [
          {
            effect: item.key,
            label: item.label,
            action: 'schedule',
            minShift: 0,
            maxShift: 0,
          },
        ]
  })
}

export function permitsFutureEvent(
  world: GameWorld,
  scenario: Scenario,
  proposal: FutureEventProposal,
) {
  return futureEventOptions(world, scenario).some(
    ({ action, effect, minShift, maxShift }) =>
      action === proposal.action &&
      effect === proposal.effect &&
      (proposal.action === 'schedule' ||
        (proposal.shift !== 0 &&
          proposal.shift >= minShift &&
          proposal.shift <= maxShift)),
  )
}

export function hasEndingAfterEvent(
  projected: GameWorld,
  scenario: Scenario,
  dueTick: number,
  simulate: (world: GameWorld, plan: ActionPlan, key: string) => GameWorld,
) {
  const definition = scenario.generated
  const minutes = dueTick - projected.campaign.gameTick
  if (!definition || minutes < 1 || minutes > 60) return false
  const run = (world: GameWorld, command: Command, key: string) =>
    simulate(world, { steps: [{ command, requires: [] }] }, key)
  let afterEvent: GameWorld
  try {
    // Let the effect become due without assuming a timely intervention by the player.
    afterEvent = run(projected, { type: 'wait', minutes }, 'due')
  } catch {
    return false
  }
  if (afterEvent.narrative?.ending) return true

  // Replay only the definition's bounded witnesses. Targets can cease to be
  // visible since creation. Try the remaining actions from the state we have.
  return definition.witnesses.some((witness, index) => {
    let world = afterEvent
    for (const step of witness.steps.keys()) {
      try {
        const command = witnessCommand(
          world.campaign.id,
          definition,
          index,
          step,
        )
        world = run(world, command, `${index}/${step}`)
      } catch (error) {
        if (
          error instanceof GameError &&
          error.code === 'invalid_provider_response'
        )
          continue
        return false
      }
      if (world.narrative?.ending) return true
    }
    return false
  })
}
