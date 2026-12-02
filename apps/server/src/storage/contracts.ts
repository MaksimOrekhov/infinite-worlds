import {
  MAX_SCENE_BLOCKS,
  MAX_SCENE_TEXT_LENGTH,
  sceneCueSchema,
  visualPassportSchema,
} from '@infinite-worlds/contracts'
import { z } from 'zod'
import { narrativeStateSchema } from '../game/campaign-definition.ts'
import { actionPlanSchema } from '../game/action-plan.ts'

export const idSchema = z.uuid().transform((id) => id.toLowerCase())
export const nonnegative = z.int().nonnegative()
const positive = z.int().positive()
const label = z.string().trim().min(1).max(200)
const text = z.string().min(1).max(MAX_SCENE_TEXT_LENGTH)
const npcStatus = z.enum(['active', 'dead'])
const failureCode = z.enum(['temporary', 'rejected'])
export type FailureCode = z.infer<typeof failureCode>

const fact = z.strictObject({ id: idSchema, statement: text })
const npcKnowledge = z.strictObject({ npcId: idSchema, factId: idSchema })
const playerKnowledge = z.strictObject({
  factId: idSchema,
  disclosedText: text,
})
const relationship = z.strictObject({
  sourceNpcId: idSchema,
  targetNpcId: idSchema.nullable(),
  trust: z.int().min(-100).max(100),
})

export const sceneDraftSchema = z.strictObject({
  title: label,
  cue: sceneCueSchema.optional(),
  blocks: z
    .array(
      z.discriminatedUnion('type', [
        z.strictObject({ type: z.literal('description'), text }),
        z.strictObject({ type: z.literal('dialogue'), npcId: idSchema, text }),
        z.strictObject({ type: z.literal('location'), locationId: idSchema }),
        z.strictObject({ type: z.literal('clue'), factId: idSchema }),
      ]),
    )
    .max(MAX_SCENE_BLOCKS),
  choices: z.array(z.strictObject({ id: idSchema, label })).max(12),
})

export const choicePlansSchema = z
  .array(z.strictObject({ id: idSchema, plan: actionPlanSchema }))
  .max(12)

export const campaignSettingsSchema = z.strictObject({
  title: label,
  setting: label,
  language: label,
  scenario: z.strictObject({ key: label, version: positive }).optional(),
})

export const campaignSeedSchema = z.strictObject({
  id: idSchema,
  settings: campaignSettingsSchema,
  visualPassport: visualPassportSchema,
  playerLocationId: idSchema,
  startingGameTick: nonnegative,
  storyBible: z.strictObject({
    schemaVersion: z.literal(1),
    mysteryFactId: idSchema,
    backdropFactIds: z.array(idSchema),
    planningNotes: z.string().max(8000),
  }),
  facts: z.array(fact),
  locations: z.array(
    z.strictObject({
      id: idSchema,
      name: label,
      description: text,
      knownToPlayer: z.boolean(),
    }),
  ),
  npcs: z.array(
    z.strictObject({
      id: idSchema,
      name: label,
      locationId: idSchema,
      status: npcStatus,
      knownToPlayer: z.boolean(),
      profile: z.strictObject({ biography: text, motivation: text }),
    }),
  ),
  npcKnowledge: z.array(npcKnowledge),
  playerKnowledge: z.array(playerKnowledge),
  relationships: z.array(relationship),
  scene: sceneDraftSchema,
  choicePlans: choicePlansSchema.optional(),
})

export const generatedSeedSchema = campaignSeedSchema.omit({ storyBible: true })
export type GeneratedSeed = z.input<typeof generatedSeedSchema>

export const worldChangeSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('npc.move'),
    npcId: idSchema,
    locationId: idSchema,
  }),
  z.strictObject({
    type: z.literal('npc.setStatus'),
    npcId: idSchema,
    status: npcStatus,
  }),
  z.strictObject({ type: z.literal('npc.reveal'), npcId: idSchema }),
  z.strictObject({ type: z.literal('location.reveal'), locationId: idSchema }),
  z.strictObject({ type: z.literal('player.move'), locationId: idSchema }),
  z.strictObject({
    type: z.literal('fact.establish'),
    fact,
    eventSeq: positive,
  }),
  npcKnowledge.extend({ type: z.literal('npc.learnFact'), eventSeq: positive }),
  playerKnowledge.extend({
    type: z.literal('player.learnFact'),
    eventSeq: positive,
  }),
  relationship.extend({ type: z.literal('relationship.setTrust') }),
  z.strictObject({
    type: z.literal('assignment.create'),
    id: idSchema,
    npcId: idSchema,
    summary: text,
    taskKey: label.optional(),
    dueTick: nonnegative,
    originEventSeq: positive,
  }),
  z.strictObject({
    type: z.literal('assignment.resolve'),
    id: idSchema,
    status: z.enum(['completed', 'failed']),
    resolvedEventSeq: positive,
  }),
  z.strictObject({
    type: z.literal('schedule.create'),
    id: idSchema,
    effectKey: label,
    dueTick: nonnegative,
    originEventSeq: positive,
  }),
  z.strictObject({
    type: z.literal('schedule.reschedule'),
    id: idSchema,
    previousTick: nonnegative,
    dueTick: nonnegative,
    eventSeq: positive,
  }),
  z.strictObject({
    type: z.literal('schedule.resolve'),
    id: idSchema,
    resolvedEventSeq: positive,
  }),
])

export const turnAttemptSchema = z.strictObject({
  campaignId: idSchema,
  turnId: idSchema,
  attemptNo: positive,
  expectedVersion: nonnegative,
})
export const turnCommitSchema = z.strictObject({
  gameTick: nonnegative,
  narrative: narrativeStateSchema.optional(),
  directorAdviceId: idSchema.optional(),
  enableDirector: z.boolean().optional(),
  events: z
    .array(
      z.strictObject({
        type: label,
        payload: z.json(),
        causeEventSeq: positive.nullable(),
        gameTick: nonnegative.optional(),
      }),
    )
    .min(1),
  changes: z.array(worldChangeSchema),
  scene: sceneDraftSchema,
  choicePlans: choicePlansSchema.optional(),
})

export type CampaignSeed = z.input<typeof campaignSeedSchema>
export type TurnAttempt = z.infer<typeof turnAttemptSchema>
export type TurnCommit = z.input<typeof turnCommitSchema>
export type WorldChange = z.infer<typeof worldChangeSchema>
export type SceneDraft = z.infer<typeof sceneDraftSchema>

export { failureCode as failureCodeSchema }
