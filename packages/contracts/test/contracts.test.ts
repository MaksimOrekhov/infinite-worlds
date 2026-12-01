import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  publicSceneSchema,
  turnRequestSchema,
  visualPassportSchema,
} from '../src/index.js'

it('normalizes IDs and action text and rejects unknown actions and request fields', () => {
  const key = randomUUID()
  const input = {
    idempotencyKey: key.toUpperCase(),
    expectedWorldVersion: 0,
    action: { type: 'freeText', text: '  Examine door  ' },
  }
  expect(turnRequestSchema.parse(input)).toEqual({
    idempotencyKey: key,
    expectedWorldVersion: 0,
    action: { type: 'freeText', text: 'Examine door' },
  })
  expect(
    turnRequestSchema.safeParse({ ...input, storyBible: {} }).success,
  ).toBe(false)
  expect(
    turnRequestSchema.safeParse({ ...input, action: { type: 'exec' } }).success,
  ).toBe(false)
})

it('validates versioned scenes and passports and rejects internal data at any nesting level', () => {
  expect(
    visualPassportSchema.safeParse({ schemaVersion: 1, presetId: 'neutral' })
      .success,
  ).toBe(true)
  expect(
    visualPassportSchema.safeParse({ schemaVersion: 2, presetId: 'neutral' })
      .success,
  ).toBe(false)
  expect(
    visualPassportSchema.safeParse({ schemaVersion: 1, presetId: 'unknown' })
      .success,
  ).toBe(false)
  const scene = {
    schemaVersion: 1,
    worldVersion: 0,
    title: 'Opening',
    blocks: [],
    choices: [],
  }
  expect(publicSceneSchema.safeParse(scene).success).toBe(true)
  expect(
    publicSceneSchema.safeParse({ ...scene, schemaVersion: 2 }).success,
  ).toBe(false)
  expect(
    publicSceneSchema.safeParse({
      ...scene,
      blocks: [
        {
          type: 'dialogue',
          speaker: 'Guide',
          text: 'Welcome',
          privateFacts: ['secret'],
        },
      ],
    }).success,
  ).toBe(false)
})
