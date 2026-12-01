import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  clientCampaignViewSchema,
  publicSceneSchema,
  visualPassportSchema,
} from '../src/index.js'

const view = {
  id: randomUUID(),
  title: 'Archive',
  status: 'active',
  gameTick: 0,
  location: null,
  knowledge: [],
  knownLocations: [],
  knownNpcs: [],
  assignments: [],
  visualPassport: { schemaVersion: 1, presetId: 'neutral' },
  scene: {
    schemaVersion: 1,
    worldVersion: 0,
    title: 'Opening',
    choices: [],
    blocks: [],
  },
}

it('keeps strict storage passports and accepts both supported versions', () => {
  expect(visualPassportSchema.parse(view.visualPassport)).toEqual(
    view.visualPassport,
  )
  expect(
    visualPassportSchema.safeParse({
      schemaVersion: 2,
      presetId: 'sci-fi',
      variantId: 'relay',
    }).success,
  ).toBe(true)
  expect(
    visualPassportSchema.safeParse({
      schemaVersion: 2,
      presetId: 'neutral',
      variantId: 'relay',
    }).success,
  ).toBe(false)
  expect(
    clientCampaignViewSchema.parse({
      ...view,
      visualPassport: { schemaVersion: 99, css: 'invalid' },
    }).visualPassport,
  ).toEqual({ schemaVersion: 1, presetId: 'neutral' })
})

it('isolates unknown future blocks, rejects damaged known blocks, and drops future effect cues', () => {
  const scene = {
    ...view.scene,
    blocks: [
      { type: 'future', html: '<b>private</b>' },
      { type: 'description', text: 'Public' },
    ],
  }
  expect(publicSceneSchema.safeParse(scene).success).toBe(false)
  const parsed = clientCampaignViewSchema.parse({
    ...view,
    scene: { ...scene, cue: { schemaVersion: 99, effect: 'foreign' } },
  })
  expect(parsed.scene.blocks).toEqual([
    { type: 'unknown' },
    { type: 'description', text: 'Public' },
  ])
  expect(parsed.scene.cue).toBeUndefined()
  expect(
    clientCampaignViewSchema.safeParse({
      ...view,
      scene: {
        ...view.scene,
        blocks: [{ type: 'dialogue', text: 'Missing speaker' }],
      },
    }).success,
  ).toBe(false)
  expect(
    publicSceneSchema.safeParse({
      ...view.scene,
      cue: { schemaVersion: 1, effect: 'emergency' },
    }).success,
  ).toBe(false)
})
