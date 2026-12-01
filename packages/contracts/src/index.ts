import { z } from 'zod'

const id = z.uuid().transform((id) => id.toLowerCase())
const version = z.int().nonnegative()
const label = z.string().trim().min(1).max(200)
const description = z.string().min(1).max(8000)
const choice = z.strictObject({ id, label })

export const playerActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('choose'), choiceId: id }),
  z.strictObject({
    type: z.literal('freeText'),
    text: z.string().trim().min(1).max(4000),
  }),
])

export const turnRequestSchema = z.strictObject({
  idempotencyKey: id,
  expectedWorldVersion: version,
  action: playerActionSchema,
})

export const visualPassportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  presetId: z.enum(['neutral', 'sci-fi', 'psychological-horror']),
})

export const publicSceneSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    worldVersion: version,
    title: label,
    blocks: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('description'), text: description }),
          z.strictObject({
            type: z.literal('dialogue'),
            speaker: label,
            text: description,
          }),
          z.strictObject({ type: z.literal('location'), name: label }),
          z.strictObject({ type: z.literal('clue'), text: description }),
        ]),
      )
      .max(40),
    choices: z.array(choice).max(12),
  })
  .refine(
    (scene) =>
      new Set(scene.choices.map(({ id }) => id)).size === scene.choices.length,
    {
      path: ['choices'],
      message: 'Choice IDs must be unique',
    },
  )

export const publicCampaignSchema = z.strictObject({
  id,
  visualPassport: visualPassportSchema,
  scene: publicSceneSchema,
  knowledge: z.array(z.strictObject({ text: description })),
})

export type TurnRequest = z.infer<typeof turnRequestSchema>
export type VisualPassport = z.infer<typeof visualPassportSchema>
export type PublicScene = z.infer<typeof publicSceneSchema>
export type PublicCampaign = z.infer<typeof publicCampaignSchema>
