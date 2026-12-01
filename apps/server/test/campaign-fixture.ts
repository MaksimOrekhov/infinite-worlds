import { randomUUID } from 'node:crypto'
import { type CampaignSeed, type TurnCommit } from '../src/storage/contracts.ts'

export const secret = 'PRIVATE_MARKER_archive_truth'

export function campaignFixture(): CampaignSeed {
  const id = randomUUID()
  const room = randomUUID()
  const secretRoom = randomUUID()
  const guide = randomUUID()
  const secretNpc = randomUUID()
  const clue = randomUUID()
  const mystery = randomUUID()
  return {
    id,
    settings: { title: 'The archive', setting: 'Archive', language: 'en' },
    visualPassport: { schemaVersion: 1, presetId: 'neutral' },
    playerLocationId: room,
    startingGameTick: 0,
    storyBible: {
      schemaVersion: 1,
      mysteryFactId: mystery,
      backdropFactIds: [clue],
      planningNotes: secret,
    },
    facts: [
      { id: clue, statement: 'The archive has night hours' },
      { id: mystery, statement: secret },
    ],
    locations: [
      {
        id: room,
        name: 'Archive',
        description: 'Public room',
        knownToPlayer: true,
      },
      {
        id: secretRoom,
        name: secret,
        description: secret,
        knownToPlayer: false,
      },
    ],
    npcs: [
      {
        id: guide,
        name: 'Guide',
        locationId: room,
        status: 'active',
        knownToPlayer: true,
        profile: { biography: secret, motivation: secret },
      },
      {
        id: secretNpc,
        name: secret,
        locationId: secretRoom,
        status: 'active',
        knownToPlayer: false,
        profile: { biography: secret, motivation: secret },
      },
    ],
    npcKnowledge: [{ npcId: guide, factId: mystery }],
    playerKnowledge: [
      { factId: clue, disclosedText: 'The archive is open at night' },
    ],
    relationships: [{ sourceNpcId: guide, targetNpcId: null, trust: 0 }],
    scene: {
      title: 'Arrival',
      choices: [{ id: randomUUID(), label: 'Ask the guide' }],
      blocks: [
        { type: 'location', locationId: room },
        { type: 'location', locationId: secretRoom },
        { type: 'dialogue', npcId: guide, text: 'Welcome' },
        { type: 'dialogue', npcId: secretNpc, text: secret },
        { type: 'clue', factId: clue },
        { type: 'clue', factId: mystery },
      ],
    },
  }
}

export function commitFixture(title: string, gameTick = 0): TurnCommit {
  return {
    gameTick,
    events: [
      {
        type: 'action.resolved',
        payload: { privateNote: secret },
        causeEventSeq: null,
      },
    ],
    changes: [],
    scene: {
      title,
      blocks: [{ type: 'description', text: 'Public narration' }],
      choices: [],
    },
  }
}
