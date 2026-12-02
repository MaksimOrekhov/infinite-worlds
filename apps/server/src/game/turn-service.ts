import { randomUUID } from 'node:crypto'
import {
  failedTurn,
  publicSceneSchema,
  visualVariants,
  visualPassportSchema,
  type ScenarioKey,
  type TurnFailureCode,
  type TurnRequest,
  type TurnStatus,
  type TurnProgress,
} from '@infinite-worlds/contracts'
import { qualityTiming, type OpenAiConfig } from '../ai/config.ts'
import {
  createOpenAiProvider,
  type AiTransportOptions,
} from '../ai/responses.ts'
import { type FundedTurn } from '../storage/finance.ts'
import { type openCampaignStorage } from '../storage/campaign-storage.ts'
import {
  campaignSettingsSchema,
  choicePlansSchema,
  type SceneDraft,
} from '../storage/contracts.ts'
import { StorageError } from '../storage/errors.ts'
import { findScenario } from './fixtures.ts'
import { campaignEntity, compileCampaign } from './compiled-campaign.ts'
import { GameError } from './game-error.ts'
import { futureEventOptions } from './future-events.ts'
import { initialWorld, type GameWorld } from './model.ts'
import {
  mockNarrative,
  narrationBlocks,
  narrationInput,
  parseIntent,
  providerNarrationInput,
  type NarrativeProvider,
} from './narrative.ts'
import {
  preparePublicNarration,
  publicNarrativeContext,
} from './public-narration.ts'
import { resolveTurn } from './resolve-turn.ts'
import { conflictResolved, sceneChoices, visibleTargets } from './rules.ts'

type Settings = {
  provider?: NarrativeProvider
  clock?: () => number
  deadlineMs?: number
  leaseMs?: number
  openAi?: OpenAiConfig
  aiTransport?: AiTransportOptions
  direct?: (campaignId: string) => void
}

function stopWaiting<T>(operation: () => Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new GameError('temporary'))
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    void Promise.resolve()
      .then(() => {
        if (signal.aborted) throw new GameError('temporary')
        return operation()
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort))
  })
}

export function createTurnService(
  getStorage: () => ReturnType<typeof openCampaignStorage>,
  settings: Settings = {},
) {
  const provider = settings.provider ?? mockNarrative
  const clock = settings.clock ?? Date.now
  const shutdown = new AbortController()
  const active = new Set<Promise<unknown>>()
  const config = settings.openAi
  const ai =
    config &&
    createOpenAiProvider(config, {
      ...settings.aiTransport,
      requireKnownCharges:
        Boolean(config.budget.work) ||
        settings.aiTransport?.requireKnownCharges,
    })
  const progress = new Map<string, TurnProgress>()
  const listeners = new Map<string, Set<(event: TurnProgress) => void>>()

  function track<T>(task: Promise<T>) {
    active.add(task)
    void task.then(
      () => active.delete(task),
      () => active.delete(task),
    )
    return task
  }

  return {
    hasVerifiedCounts: ai?.hasVerifiedCounts ?? false,
    async stop() {
      shutdown.abort()
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.allSettled([...active]),
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, 3000)
          }),
        ])
      } finally {
        clearTimeout(timeout)
      }
    },
    progress(
      campaignId: string,
      key: string,
      listener: (event: TurnProgress) => void,
    ) {
      const id = campaignId + ':' + key
      const callbacks = listeners.get(id) ?? new Set()
      callbacks.add(listener)
      listeners.set(id, callbacks)
      const current = progress.get(id)
      if (current) listener(current)
      return () => {
        callbacks.delete(listener)
        if (!callbacks.size) listeners.delete(id)
      }
    },
    createCampaign(scenarioKey: ScenarioKey) {
      const scenario = findScenario(scenarioKey, 1)
      if (!scenario) throw new GameError('unsupported_campaign')
      const seed = structuredClone(scenario.seed)
      const id = randomUUID()
      const presetId = seed.visualPassport.presetId
      const variants = visualVariants[presetId]
      const opening = {
        ...seed,
        id,
        visualPassport: visualPassportSchema.parse({
          schemaVersion: 2,
          presetId,
          variantId:
            variants[Number.parseInt(id.slice(-2), 16) % variants.length],
        }),
        scene: {
          title: seed.settings.title,
          blocks: [
            { type: 'location' as const, locationId: seed.playerLocationId },
            { type: 'description' as const, text: scenario.introduction },
          ],
          choices: [],
        },
      }
      const { choices, choicePlans } = sceneChoices(
        initialWorld(opening),
        scenario,
      )
      const storage = getStorage()
      storage.createCampaign({
        ...opening,
        scene: { ...opening.scene, choices },
        choicePlans,
      })
      return storage.loadCampaignView(opening.id)!
    },

    async submit(
      campaignId: string,
      request: TurnRequest,
    ): Promise<TurnStatus> {
      if (shutdown.signal.aborted) throw new GameError('temporary')
      const storage = getStorage()
      if (config) storage.finance.recover()
      const turnMs = config?.qualityFirst
        ? qualityTiming.turnMs
        : (config?.deadlineMs ?? settings.deadlineMs ?? 10_000) +
          (config?.budget.work &&
          storage.finance.waitingForDirector(config.budget)
            ? config.callMs
            : 0)
      const deadline = clock() + turnMs
      let funded: FundedTurn | undefined
      const leaseMs = config?.leaseMs ?? settings.leaseMs ?? 15_000
      const initialLease = config
        ? Math.min(leaseMs, deadline - clock())
        : leaseMs
      if (initialLease <= 0) throw new GameError('temporary')
      const reservation = storage.reserveTurn(
        campaignId,
        request,
        initialLease,
        config
          ? (attempt) => {
              storage.finance.configure(config.budget)
              if (!ai?.hasVerifiedCounts)
                throw new GameError('input_unverified')
              funded = storage.finance.reserve(
                attempt,
                config.profiles,
                request.action.type === 'choose'
                  ? ['narrate']
                  : ['interpret', 'narrate'],
                config.budget,
              )
            }
          : undefined,
      )
      if (reservation.status === 'failed') {
        return failedTurn(reservation.code ?? 'action_rejected')
      }
      if (reservation.status !== 'reserved') return reservation

      const { attempt } = reservation
      const id = campaignId + ':' + request.idempotencyKey
      let leaseUntil = reservation.leaseUntil
      const expiresAt = config ? deadline : Math.min(deadline, leaseUntil)
      const timer = new AbortController()
      const signal = AbortSignal.any([shutdown.signal, timer.signal])
      const timeout = setTimeout(
        () => timer.abort(),
        Math.max(0, expiresAt - clock()),
      )
      const heartbeat =
        config &&
        setInterval(() => {
          try {
            leaseUntil = storage.renewTurn(attempt, leaseMs, deadline)
          } catch {
            timer.abort()
          }
        }, config.renewMs)
      const checkDeadline = () => {
        if (signal.aborted || clock() >= expiresAt || clock() >= leaseUntil)
          throw new GameError('temporary')
      }
      let sequence = 0
      const publish = (stage: TurnProgress['stage']) => {
        if (!config || (progress.get(id)?.attempt ?? 0) > attempt.attemptNo)
          return
        const update = {
          attempt: attempt.attemptNo,
          sequence: sequence++,
          stage,
        }
        progress.set(id, update)
        for (const listener of listeners.get(id) ?? []) listener(update)
      }

      async function execute(): Promise<TurnStatus> {
        try {
          checkDeadline()
          const snapshot = storage.loadWorld(campaignId, attempt)
          if (!snapshot) throw new StorageError('campaign_missing')
          const campaignSettings = campaignSettingsSchema.parse(
            snapshot.campaign.settings,
          )
          const game = campaignSettings.scenario
          const scenario = snapshot.definition
            ? compileCampaign(
                campaignId,
                snapshot.definition,
                campaignSettings.language,
              )
            : game && findScenario(game.key, game.version)
          if (!scenario) throw new GameError('unsupported_campaign')
          const world: GameWorld = snapshot
          if (conflictResolved(world, scenario))
            throw new GameError('action_rejected')
          const previousScene = publicSceneSchema.safeParse(
            snapshot.confirmedScene?.scene,
          )
          const context = publicNarrativeContext(
            world,
            scenario.seed.settings.language,
            previousScene.success ? previousScene.data : undefined,
            config?.qualityFirst,
          )
          const action = request.action
          let plan
          if (action.type === 'choose') {
            const scene = publicSceneSchema.safeParse(
              snapshot.confirmedScene?.scene,
            )
            if (
              !scene.success ||
              scene.data.worldVersion !== request.expectedWorldVersion ||
              !scene.data.choices.some(({ id }) => id === action.choiceId)
            ) {
              throw new GameError('action_rejected')
            }
            const configured = choicePlansSchema.safeParse(
              snapshot.confirmedScene?.choicePlans,
            )
            plan = configured.success
              ? configured.data.find(({ id }) => id === action.choiceId)?.plan
              : undefined
            if (!plan) throw new GameError('action_rejected')
          } else {
            const input = {
              text: action.text,
              targets: visibleTargets(world, scenario),
            }
            publish('interpreting')
            plan = parseIntent(
              await stopWaiting(
                () =>
                  ai && funded
                    ? track(
                        ai.interpret(
                          { ...input, context },
                          funded,
                          storage.finance,
                          signal,
                        ),
                      )
                    : provider.interpret(input, signal),
                signal,
              ),
            )
          }

          publish('checking')
          checkDeadline()
          publish('simulating')
          const advice = snapshot.advice
          const result = resolveTurn(
            world,
            scenario,
            plan,
            attempt.turnId,
            advice && 'proposal' in advice && advice.proposal
              ? { cause: advice.cause, proposal: advice.proposal }
              : undefined,
          )
          const locationId = result.world.campaign.playerLocationId
          checkDeadline()
          publish('narrating')
          let blocks: SceneDraft['blocks']
          if (ai && funded) {
            const narration = preparePublicNarration(
              result.world,
              result.outcomes,
              context,
              snapshot.facts,
              scenario.generated && {
                definition: scenario.generated,
                playerAction:
                  action.type === 'freeText' ? action.text : undefined,
              },
              config?.qualityFirst,
            )
            try {
              const draft = await stopWaiting(
                () =>
                  track(
                    ai.narrate(
                      narration.input,
                      funded!,
                      storage.finance,
                      signal,
                    ),
                  ),
                signal,
              )
              publish('validating')
              blocks = narration.render(draft).blocks
            } catch (error) {
              if (!result.world.narrative?.ending || signal.aborted) throw error
              blocks = narration.render({ lines: [] }).blocks
            }
          } else {
            const narrative = narrationInput(result.outcomes)
            const narrationRequest = providerNarrationInput(narrative)
            blocks = narrationBlocks(
              narrative,
              await stopWaiting(
                () => provider.narrate(narrationRequest, signal),
                signal,
              ),
              locationId ? 1 : 0,
            )
            if (locationId) blocks.unshift({ type: 'location', locationId })
          }
          const { choices, choicePlans } = sceneChoices(result.world, scenario)
          const suggested =
            !result.world.narrative?.ending &&
            advice?.opportunity &&
            campaignEntity(campaignId, 'opportunity', advice.opportunity)
          const suggestedChoice =
            suggested &&
            choicePlans.find(({ plan }) =>
              plan.steps.some(
                ({ command }) =>
                  command.type === 'decide' &&
                  command.opportunityId === suggested,
              ),
            )
          if (suggestedChoice) {
            const index = choices.findIndex(
              ({ id }) => id === suggestedChoice.id,
            )
            choices.unshift(...choices.splice(index, 1))
          }
          const scene: SceneDraft = {
            title: scenario.seed.settings.title,
            blocks,
            choices,
            ...(result.outcomes.some(
              ({ visibility, ...outcome }) =>
                visibility === 'required' &&
                'kind' in outcome &&
                outcome.kind === 'completed',
            ) && { cue: { schemaVersion: 1, effect: 'transmission' } }),
          }
          checkDeadline()

          publish('saving')
          const committed = storage.commitTurn(
            attempt,
            {
              gameTick: result.world.campaign.gameTick,
              narrative: result.world.narrative,
              directorAdviceId:
                result.appliedAdvice || suggestedChoice
                  ? advice?.id
                  : undefined,
              enableDirector: Boolean(
                settings.direct &&
                config?.budget.work &&
                (!scenario.generated?.mechanics ||
                  futureEventOptions(result.world, scenario).length),
              ),
              events: result.events,
              changes: result.changes,
              scene,
              choicePlans,
            },
            expiresAt,
          )
          if (scenario.generated && !result.world.narrative?.ending)
            settings.direct?.(campaignId)
          return { status: 'committed', scene: committed }
        } catch (error) {
          if (clock() >= leaseUntil) return failedTurn('interrupted')
          if (
            error instanceof StorageError &&
            (error.code === 'version_conflict' ||
              (error.code === 'attempt_inactive' && clock() < expiresAt))
          ) {
            throw error
          }
          let code: TurnFailureCode = 'temporary'
          if (shutdown.signal.aborted) code = 'interrupted'
          else if (!signal.aborted && clock() < expiresAt) {
            if (error instanceof GameError) code = error.code
            else if (error instanceof StorageError) code = 'storage_unavailable'
          }
          try {
            storage.failTurn(attempt, code)
          } catch (failure) {
            if (
              failure instanceof StorageError &&
              failure.code === 'attempt_inactive' &&
              clock() >= leaseUntil
            ) {
              return failedTurn('interrupted')
            }
            throw failure
          }
          return failedTurn(code)
        } finally {
          clearTimeout(timeout)
          clearInterval(heartbeat)
          if (funded) {
            try {
              storage.finance.releaseUnused(funded)
            } catch {
              /* Reaped from the durable ledger after expiry. */
            }
          }
          publish('finished')
          if (progress.get(id)?.attempt === attempt.attemptNo)
            progress.delete(id)
        }
      }
      if (!config) return await track(execute())
      publish('processing')
      void track(Promise.resolve().then(execute)).catch(() => {
        // The persisted attempt remains recoverable if finalization failed.
      })
      return { status: 'pending' }
    },
  }
}
