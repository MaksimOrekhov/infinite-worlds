import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkDefinitionReferences } from '../src/game/campaign-definition.ts'
import { compileCampaign } from '../src/game/compiled-campaign.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import { migrateDatabase } from '../src/storage/database.ts'
import { workshop } from './generated-fixture.ts'

it('holds a campaign without a mystery across reopen and excludes its definition from public reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-definition-'))
  const path = join(directory, 'definition.sqlite')
  try {
    await migrateDatabase(path)
    const id = randomUUID()
    const { seed } = compileCampaign(id, workshop, 'ru')
    const storage = openCampaignStorage(path)
    try {
      storage.createCampaign(
        {
          ...seed,
          id,
          scene: { title: workshop.title, blocks: [], choices: [] },
        },
        workshop,
      )
    } finally {
      storage.close()
    }
    const reopened = openCampaignStorage(path)
    try {
      expect(reopened.loadWorld(id)).toMatchObject({
        definition: { version: 1, mystery: null },
        narrative: { ending: null },
      })
      const campaign = reopened.loadCampaignView(id)
      expect(campaign?.status).toBe('active')
      expect(
        JSON.stringify({
          campaign,
          journal: reopened.loadPublicJournal(id, -1, 10),
          list: reopened.listCampaigns(0, 10),
        }),
      ).not.toMatch(/witnesses|motive|рассчитывает|соседнего помещения/u)
    } finally {
      reopened.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('rejects unknown references and NPC access to a fact outside its knowledge', () => {
  const badRoute = structuredClone(workshop)
  badRoute.routes[0].to = 'unknown'
  expect(() => checkDefinitionReferences(badRoute)).toThrow(
    'Unknown definition reference',
  )
  const badReply = structuredClone(workshop)
  badReply.npcs[0].knowledge = []
  badReply.conversations[0].asks = 'letter'
  expect(() => checkDefinitionReferences(badReply)).toThrow(
    'Speaker cannot disclose',
  )
})
