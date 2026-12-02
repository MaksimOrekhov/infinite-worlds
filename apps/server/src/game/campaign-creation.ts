import { randomUUID } from 'node:crypto'
import {
  type CampaignCreationRequest,
  type CampaignCreationStatus,
  type TurnFailureCode,
} from '@infinite-worlds/contracts'
import { campaignProfiles, type OpenAiConfig } from '../ai/config.ts'
import {
  CreationFailure,
  creationAbortReason,
  type CreationDiagnostic,
} from '../ai/creation-diagnostics.ts'
import {
  createOpenAiProvider,
  type AiTransportOptions,
} from '../ai/responses.ts'
import { type openCampaignStorage } from '../storage/campaign-storage.ts'
import { type FundedWork, type JobAttempt } from '../storage/finance.ts'
import { GameError } from './game-error.ts'
import { initialWorld, stableId } from './model.ts'
import {
  preparePublicNarration,
  publicNarrativeContext,
} from './public-narration.ts'
import { sceneChoices } from './rules.ts'
import { validatePlayableCampaign } from './campaign-validation.ts'
import { type CampaignDefinition } from './campaign-definition.ts'

const creationDeadlineMs = 420_000
const creationLeaseMs = 20_000
const creationRenewMs = 5_000

export function createCampaignCreationService(
  getStorage: () => ReturnType<typeof openCampaignStorage>,
  options: {
    openAi?: OpenAiConfig
    aiTransport?: AiTransportOptions
    clock?: () => number
  },
) {
  const config = options.openAi
  const provider = config && createOpenAiProvider(config, options.aiTransport)
  const clock = options.clock ?? Date.now
  const shutdown = new AbortController()
  const running = new Set<Promise<void>>()

  return {
    status(key: string) {
      return getStorage().jobs.creationStatus(key)
    },
    submit(request: CampaignCreationRequest): CampaignCreationStatus {
      shutdown.signal.throwIfAborted()
      const { brief } = request
      const storage = getStorage()
      let funded: FundedWork<JobAttempt> | undefined
      const reserved = storage.jobs.startCreation(
        request,
        creationLeaseMs,
        (attempt, resumed) => {
          if (!provider || !config) throw new GameError('provider_auth')
          if (!config.budget.work) throw new GameError('budget_exceeded')
          funded = storage.finance.reserve(
            attempt,
            campaignProfiles,
            resumed ? ['opening'] : ['generate', 'opening'],
            config.budget,
          )
        },
      )
      if (reserved.kind === 'existing') return reserved.status
      if (!provider || !funded) throw new GameError('storage_unavailable')
      const { attempt, checkpoint } = reserved
      const work = funded
      const active = provider
      const abort = new AbortController()
      const endsAt = clock() + creationDeadlineMs
      const signal = AbortSignal.any([shutdown.signal, abort.signal])
      const deadline = setTimeout(
        () => abort.abort('job_deadline'),
        creationDeadlineMs,
      )
      const checkDeadline = () => {
        if (clock() >= endsAt) abort.abort('job_deadline')
        signal.throwIfAborted()
      }
      const heartbeat = setInterval(() => {
        try {
          checkDeadline()
          // Keep the lease through the deadline so the owner can finalize failure.
          storage.jobs.renew(attempt, clock() + creationLeaseMs)
        } catch {
          abort.abort('lease_lost')
        }
      }, creationRenewMs)

      async function execute() {
        let phase: CreationDiagnostic['phase'] = checkpoint
          ? 'opening'
          : 'generate'
        try {
          const definition =
            checkpoint ??
            (await active.generate(
              { brief, variety: randomUUID() },
              work,
              storage.finance,
              signal,
            ))
          checkDeadline()
          const scenario = checked(definition, phase)
          checkDeadline()
          if (!checkpoint) storage.jobs.saveDefinition(attempt, definition)

          phase = 'opening'
          const seed = {
            ...scenario.seed,
            id: attempt.campaignId,
            scene: { title: definition.title, choices: [], blocks: [] },
          }
          const world = initialWorld(seed, true)
          const intro = [definition.role, definition.premise].join(' ')
          const narration = preparePublicNarration(
            world,
            [
              {
                id: stableId(attempt.campaignId, 'opening'),
                visibility: 'required',
                kind: 'description',
                detail: intro,
              },
            ],
            publicNarrativeContext(world, brief.language),
            seed.facts,
            { definition },
          )
          checkDeadline()
          const draft = await active.opening(
            narration.input,
            work,
            storage.finance,
            signal,
          )
          checkDeadline()
          const { choices, choicePlans } = sceneChoices(world, scenario)
          const blocks = narration.render(draft).blocks
          checkDeadline()
          storage.createCampaign(
            {
              ...seed,
              scene: {
                ...seed.scene,
                blocks,
                choices,
              },
              choicePlans,
            },
            definition,
            () => storage.jobs.completeCreation(attempt),
          )
        } catch (error) {
          const reason = creationAbortReason(signal)
          const code: TurnFailureCode =
            reason === 'server_shutdown'
              ? 'interrupted'
              : error instanceof GameError && error.code !== 'input_unverified'
                ? error.code
                : 'temporary'
          const diagnostic =
            error instanceof CreationFailure
              ? error.diagnostic
              : reason
                ? { phase, step: 'response' as const, reason }
                : undefined
          storage.jobs.fail(attempt, code, diagnostic)
        } finally {
          clearTimeout(deadline)
          clearInterval(heartbeat)
          storage.finance.releaseUnused(work)
        }
      }

      function checked(
        definition: CampaignDefinition,
        phase: CreationDiagnostic['phase'],
      ) {
        try {
          return validatePlayableCampaign(
            attempt.campaignId,
            definition,
            brief.language,
          )
        } catch {
          throw new CreationFailure('invalid_provider_response', {
            phase,
            step: 'validation',
            reason: 'invalid_definition',
          })
        }
      }

      const task = execute()
      running.add(task)
      void task.then(
        () => running.delete(task),
        () => running.delete(task),
      )
      return { status: 'pending', stage: checkpoint ? 'opening' : 'generating' }
    },
    async stop() {
      shutdown.abort('server_shutdown')
      await Promise.allSettled(running)
    },
  }
}
