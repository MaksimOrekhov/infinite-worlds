import { z } from 'zod'
import { meetsConditions } from './compiled-campaign.ts'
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
