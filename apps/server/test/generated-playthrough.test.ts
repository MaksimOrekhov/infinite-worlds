import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { type TurnRequest, type CampaignView } from '@infinite-worlds/contracts'
import { buildApp } from '../src/app.ts'
import {
  campaignEntity,
  compileCampaign,
} from '../src/game/compiled-campaign.ts'
import { initialWorld } from '../src/game/model.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'
import {
  creatorEnvironment,
  offlineCampaignTransport,
  ResponseSse,
  sampleBrief,
} from './creation-transport.ts'
import { sluice } from './sluice-fixture.ts'

let directory: string
let databasePath: string
let app: ReturnType<typeof buildApp>
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'infinite-worlds-playthrough-'))
  databasePath = join(directory, 'campaigns.sqlite')
  await migrateDatabase(databasePath)
})
afterEach(async () => {
  await app?.close()
  await rm(directory, { recursive: true, force: true })
})

it.each([
  { route: 'the 16-turn diversion', alternate: false },
  { route: 'the 17-turn closure after a refusal', alternate: true },
])(
  'plays $route with parallel fieldwork and a Director milestone',
  async ({ alternate }) => {
    const artisticClosing =
      'По стеклу ползли тонкие струйки. В тишине отчётливо слышался дождь.'
    const transport = offlineCampaignTransport({
      async intercept(phase, count, body) {
        if (count) return
        const input = JSON.parse(body.input[1].content)
        if (phase === 'iw_campaign_definition_v1')
          return ResponseSse(body.model, sluice)
        if (phase === 'iw_director_v1')
          return ResponseSse(body.model, {
            opportunity: null,
            event: { action: 'reschedule', effect: 'mira-moves', shift: 4 },
          })
        if (phase === 'iw_intent_v1') {
          let command: unknown
          if (input.text.startsWith('Попросим обоих')) {
            command = {
              type: 'parallelAssign',
              orders: input.targets.tasks.map(
                ({ id, npcId }: { id: string; npcId: string }) => ({
                  type: 'assign',
                  npcId,
                  taskId: id,
                }),
              ),
            }
          } else {
            const topic = input.targets.generated.conversations.find(
              ({ label }: { label: string }) =>
                label === 'Дежурство на площади',
            )
            const basis = topic.arguments.find(
              ({ label }: { label: string }) =>
                label ===
                (input.text.includes('по двое')
                  ? 'Парные дежурства по списку соседей'
                  : 'Район уже предупреждён'),
            )
            command = {
              type: 'persuade',
              npcId: topic.npcId,
              topicId: topic.id,
              argument: 'sharedInterest',
              evidenceId: null,
              basisId: basis.id,
            }
          }
          return ResponseSse(body.model, {
            result: { kind: 'plan', steps: [{ command, requires: [] }] },
          })
        }
        if (phase === 'iw_narration_v1') {
          const lines = input.outcomes.flatMap(
            ({ id, kind }: { id: string; kind: string }) =>
              kind === 'closingImage'
                ? [{ outcomeId: id, text: artisticClosing }]
                : kind === 'epilogue'
                  ? [
                      {
                        outcomeId: id,
                        text: 'Район затоплен. Никто не спасся.',
                      },
                    ]
                  : [],
          )
          if (lines.length) return ResponseSse(body.model, { lines })
        }
      },
    })
    app = buildApp(creatorEnvironment, {
      databasePath,
      aiTransport: { fetch: transport.fetch },
    })
    const key = randomUUID()
    const created = await app.inject({
      method: 'POST',
      url: '/api/campaign-creations',
      payload: { idempotencyKey: key, brief: sampleBrief },
    })
    expect(created.statusCode).toBe(202)
    let id = ''
    await expect
      .poll(async () => {
        const status = (
          await app.inject('/api/campaign-creations/' + key)
        ).json()
        id = status.campaignId
        return status.status
      })
      .toBe('ready')
    const base = '/api/campaigns/' + id
    const read = async () => (await app.inject(base)).json<CampaignView>()
    async function turn(input: string | TurnRequest['action']) {
      const current = await read()
      let action: TurnRequest['action']
      if (typeof input === 'string') {
        const choice = current.scene.choices.find(
          ({ label }) => label === input,
        )
        expect(choice, input).toBeDefined()
        action = { type: 'choose', choiceId: choice!.id }
      } else action = input
      const idempotencyKey = randomUUID()
      const sent = await app.inject({
        method: 'POST',
        url: base + '/turns',
        payload: {
          idempotencyKey,
          expectedWorldVersion: current.scene.worldVersion,
          action,
        },
      })
      expect(sent.statusCode, JSON.stringify(sent.json())).toBe(202)
      await expect
        .poll(
          async () =>
            (await app.inject(base + '/turns/' + idempotencyKey)).json().status,
        )
        .toBe('committed')
      const view = await read()
      expect(view.scene.worldVersion).toBe(current.scene.worldVersion + 1)
      expect(JSON.stringify(view)).not.toContain('клапан тайно забит монетами')
      return view
    }
    const db = openMigratedDatabase(databasePath)
    const storage = openCampaignStorage(databasePath)
    const world = () => storage.loadWorld(id)!
    try {
      const scenario = compileCampaign(id, sluice, 'ru')
      const witnessed = initialWorld(
        {
          ...scenario.seed,
          id,
          scene: { title: sluice.title, blocks: [], choices: [] },
        },
        true,
      )
      const saved = world()
      const relationships = (state: typeof witnessed) =>
        state.relationships?.map(({ sourceNpcId, targetNpcId, trust }) => ({
          sourceNpcId,
          targetNpcId,
          trust,
        }))
      expect(relationships(saved)).toEqual(
        expect.arrayContaining(relationships(witnessed)!),
      )
      expect(relationships(saved)).toHaveLength(2)
      expect(saved.campaign.gameTick).toBe(witnessed.campaign.gameTick)
      expect(saved.campaign.playerLocationId).toBe(
        witnessed.campaign.playerLocationId,
      )
      expect(
        saved.playerKnowledge.map(({ factId, disclosedText }) => ({
          factId,
          disclosedText,
        })),
      ).toEqual(
        witnessed.playerKnowledge.map(({ factId, disclosedText }) => ({
          factId,
          disclosedText,
        })),
      )
      expect(saved.assignments).toEqual(witnessed.assignments)
      expect(saved.scheduledEvents).toEqual(witnessed.scheduledEvents)
      expect(saved.narrative).toEqual(witnessed.narrative)
      await turn('Осмотр: управа')
      const original = world().scheduledEvents[0]
      expect(original.dueTick).toBe(15)
      await expect
        .poll(() =>
          db
            .prepare(
              "SELECT status FROM campaign_jobs WHERE campaign_id = ? AND kind = 'director'",
            )
            .pluck()
            .get(id),
        )
        .toBe('ready')
      expect(world().scheduledEvents[0].dueTick).toBe(15)
      await turn('Обсудить · Дома под мостом')
      expect(world().scheduledEvents[0]).toMatchObject({
        id: original.id,
        dueTick: 19,
        originEventSeq: original.originEventSeq,
        resolvedEventSeq: null,
      })
      const causality = db
        .prepare(
          `SELECT origin.type AS cause FROM world_events change
        JOIN world_events origin ON change.campaign_id = origin.campaign_id AND change.cause_event_seq = origin.seq
        WHERE change.campaign_id = ? AND change.type = 'director.reschedule'`,
        )
        .get(id)
      expect(causality).toEqual({ cause: 'fact.disclosed' })
      await turn('Перейти: депо')
      await turn({
        type: 'freeText',
        text: 'Попросим обоих работать параллельно: Дима проверит болты, Илья сверит нагрузку.',
      })
      expect(world().assignments.map(({ status }) => status)).toEqual([
        'active',
        'active',
      ])
      await turn('Перейти: пристань')
      await turn('Осмотр: пристань')
      expect(world().assignments.map(({ status }) => status)).toEqual([
        'completed',
        'completed',
      ])
      expect(world().npcKnowledge).toContainEqual(
        expect.objectContaining({
          npcId: campaignEntity(id, 'npc', 'dima'),
          factId: campaignEntity(id, 'fact', 'nuts'),
          learnedEventSeq: expect.any(Number),
        }),
      )
      expect(world().scheduledEvents[0].resolvedEventSeq).toBeNull()
      await turn('Проверить улику «Сервисный ход»')
      await turn('Разговор: Лада · Восточная лестница')
      await turn('Перейти: площадь')
      expect(world().npcs.find(({ name }) => name === 'Мира')?.locationId).toBe(
        campaignEntity(id, 'location', 'office'),
      )
      await turn('Осмотр: площадь')
      expect(world().npcs.find(({ name }) => name === 'Мира')?.locationId).toBe(
        campaignEntity(id, 'location', 'pier'),
      )
      if (alternate) {
        const refused = await turn({
          type: 'freeText',
          text: 'Ника, ведь район уже предупреждён. Смены можно начинать.',
        })
        expect(JSON.stringify(refused.scene.blocks)).toContain(
          'Готовность важнее красивых слов',
        )
        expect(world().narrative?.markers).not.toHaveProperty('crew')
        await turn('Предложить договорённость · Дежурство на площади')
        await turn('Принять предложение · Дежурство на площади')
      } else {
        await turn({
          type: 'freeText',
          text: 'Ника, посмотри на список. Соседи встанут на посты по двое, так что никто не останется один.',
        })
        expect(
          world().relationships?.find(({ targetNpcId }) => targetNpcId === null)
            ?.trust,
        ).toBe(20)
        await turn('Разместить инструкцию')
      }
      await turn('Перейти: станция')
      await turn('Осмотр: станция')
      await turn('Разговор: Ян · Резервное питание')
      const final = await turn(
        alternate ? 'Закрыть шлюз' : 'Запустить обходной водовод',
      )
      expect(final.status).toBe('completed')
      expect(final.scene.worldVersion).toBe(alternate ? 17 : 16)
      const blocks = JSON.stringify(final.scene.blocks)
      expect(blocks).toContain(artisticClosing)
      expect(blocks).toContain(
        alternate ? 'Эпилог. Ворота закрыты' : 'Эпилог. Вода пошла в обход',
      )
      expect(blocks).not.toContain('Район затоплен')
      const journal = (await app.inject(base + '/journal')).json()
      expect(JSON.stringify(journal)).not.toMatch(
        /mira-moves|клапан тайно|witnessTargets|shared-roster|director\.reschedule/u,
      )
    } finally {
      storage.close()
      db.close()
    }
    expect(
      transport.calls.filter(
        ({ phase, count }) => phase === 'iw_director_v1' && !count,
      ),
    ).toHaveLength(1)
  },
  15_000,
)
