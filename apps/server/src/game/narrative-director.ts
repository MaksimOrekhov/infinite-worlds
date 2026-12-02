import { publicKnowledge } from './public-narration.ts'
import {
  creationProfiles,
  qualityTiming,
  type OpenAiConfig,
} from '../ai/config.ts'
import {
  createOpenAiProvider,
  type AiTransportOptions,
} from '../ai/responses.ts'
import { publicSceneSchema } from '@infinite-worlds/contracts'
import { type openCampaignStorage } from '../storage/campaign-storage.ts'
import { type FundedWork, type JobAttempt } from '../storage/finance.ts'
import { campaignEntity, compileCampaign } from './compiled-campaign.ts'
import { visibleTargets } from './rules.ts'
import { GameError } from './game-error.ts'
import { futureEventOptions, permitsFutureEvent } from './future-events.ts'

export function createNarrativeDirector(
  getStorage: () => ReturnType<typeof openCampaignStorage>,
  options: {
    openAi?: OpenAiConfig
    aiTransport?: AiTransportOptions
    clock?: () => number
  },
) {
  const config = options.openAi
  const ai =
    config?.budget.work && createOpenAiProvider(config, options.aiTransport)
  const clock = options.clock ?? Date.now
  const shutdown = new AbortController()
  const active = new Set<Promise<void>>()

  async function run(campaignId: string) {
    if (!ai || !config || shutdown.signal.aborted) return
    const storage = getStorage()
    const world = storage.loadWorld(campaignId)
    if (!world?.definition || world.narrative?.ending) return
    const definition = world.definition
    const scenario = compileCampaign(campaignId, definition, 'ru')
    const visible =
      visibleTargets(world, scenario).generated?.opportunities ?? []
    const opportunities = definition.opportunities
      .filter(({ key }) =>
        visible.some(
          ({ id }) => id === campaignEntity(campaignId, 'opportunity', key),
        ),
      )
      .map(({ key, label }) => ({ key, label }))
    const events = definition.mechanics
      ? futureEventOptions(world, scenario)
      : undefined
    if (events ? !events.length : !opportunities.length) return
    let funded: FundedWork<JobAttempt> | undefined
    let job
    try {
      job = storage.jobs.startDirector(
        campaignId,
        config.leaseMs,
        (attempt) => {
          funded = storage.finance.reserve(
            attempt,
            creationProfiles(config.qualityFirst),
            ['direct'],
            config.budget,
          )
        },
      )
    } catch {
      // The foreground game remains playable when the optional job is inadmissible.
      return
    }
    if (!job || !funded) return
    const { attempt } = job
    const abort = new AbortController()
    const deadlineMs = config.qualityFirst
      ? qualityTiming.directorMs
      : config.deadlineMs
    const endsAt = clock() + deadlineMs
    const signal = AbortSignal.any([
      shutdown.signal,
      abort.signal,
      AbortSignal.timeout(deadlineMs),
    ])
    const heartbeat = setInterval(() => {
      try {
        storage.jobs.renew(attempt, Math.min(clock() + config.leaseMs, endsAt))
      } catch {
        abort.abort()
      }
    }, config.renewMs)
    try {
      if (job.version !== world.campaign.worldVersion) {
        storage.jobs.finishDirector(attempt, null)
        return
      }
      const scene = publicSceneSchema.safeParse(world.confirmedScene?.scene)
      const recent = scene.success
        ? scene.data.blocks
            .flatMap((block) =>
              'text' in block
                ? [block.text.slice(0, config.qualityFirst ? 320 : 180)]
                : [],
            )
            .slice(config.qualityFirst ? -6 : -4)
        : []
      const draft = await ai.direct(
        {
          conflict: definition.conflict,
          cause: job.cause,
          publicRecent: recent,
          ...(config.qualityFirst && {
            publicKnowledge: publicKnowledge(world),
          }),
          opportunities: events ? [] : opportunities,
          ...(events && { events }),
        },
        funded,
        storage.finance,
        signal,
      )
      storage.jobs.finishDirector(
        attempt,
        events
          ? draft.event &&
            !draft.opportunity &&
            permitsFutureEvent(world, scenario, draft.event)
            ? draft.event
            : null
          : opportunities.some(({ key }) => key === draft.opportunity)
            ? draft.opportunity
            : null,
      )
    } catch (error) {
      storage.jobs.fail(
        attempt,
        error instanceof GameError ? error.code : 'temporary',
      )
    } finally {
      clearInterval(heartbeat)
      storage.finance.releaseUnused(funded)
    }
  }

  return {
    schedule(campaignId: string) {
      const task = Promise.resolve().then(() => run(campaignId))
      active.add(task)
      void task.then(
        () => active.delete(task),
        () => active.delete(task),
      )
    },
    async stop() {
      shutdown.abort()
      await Promise.allSettled([...active])
    },
  }
}
