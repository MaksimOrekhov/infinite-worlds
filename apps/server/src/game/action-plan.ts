import { z } from 'zod'
import { argumentKinds } from './campaign-definition.ts'

const id = z.uuid().transform((value) => value.toLowerCase())
const assign = z.strictObject({
  type: z.literal('assign'),
  npcId: id,
  taskId: id,
})

export function socialCommandSchemas<
  T extends z.ZodType<string>,
  B extends z.ZodType<string | null | undefined>,
>(identifier: T, basisId: B) {
  const topic = { npcId: identifier, topicId: identifier }
  const argument = {
    argument: z.enum(argumentKinds),
    evidenceId: identifier.nullable(),
    basisId,
  }
  return [
    z.strictObject({ type: z.literal('ask'), ...topic }),
    z.strictObject({ type: z.literal('persuade'), ...topic, ...argument }),
    z.strictObject({ type: z.literal('offer'), ...topic, ...argument }),
    z.strictObject({ type: z.literal('accept'), ...topic }),
    z.strictObject({ type: z.literal('decline'), ...topic }),
    z.strictObject({ type: z.literal('decide'), opportunityId: identifier }),
  ] as const
}

const command = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('inspect'), locationId: id }),
  z.strictObject({ type: z.literal('talk'), npcId: id, topicId: id }),
  z.strictObject({ type: z.literal('move'), destinationId: id }),
  assign,
  z.strictObject({ type: z.literal('discoverClue'), leadId: id }),
  z.strictObject({ type: z.literal('wait'), minutes: z.int().min(1).max(60) }),
  ...socialCommandSchemas(id, id.nullable().optional()),
  z.strictObject({
    type: z.literal('parallelAssign'),
    orders: z.array(assign).min(2).max(3),
  }),
])

export const actionPlanSchema = z
  .strictObject({
    steps: z
      .array(
        z.strictObject({
          command,
          requires: z.array(z.int().nonnegative()).max(5),
        }),
      )
      .min(1)
      .max(6),
  })
  .superRefine(({ steps }, ctx) => {
    for (const [index, step] of steps.entries()) {
      if (
        new Set(step.requires).size !== step.requires.length ||
        step.requires.some((ref) => ref >= index)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'requires'],
          message: 'Expected distinct earlier steps',
        })
      }
      if (
        step.command.type === 'parallelAssign' &&
        new Set(step.command.orders.map((order) => order.npcId)).size !==
          step.command.orders.length
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'command'],
          message: 'Parallel orders require distinct NPCs',
        })
      }
    }
  })

export type ActionPlan = z.infer<typeof actionPlanSchema>
export type Command = z.infer<typeof command>
export type Assign = z.infer<typeof assign>
