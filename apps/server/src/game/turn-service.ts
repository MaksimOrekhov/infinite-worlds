import { randomUUID } from 'node:crypto'
import {
  failedTurn,
  publicSceneSchema,
  visualVariants,
  type ScenarioKey,
  type TurnFailureCode,
  type TurnRequest,
  type TurnStatus,
} from '@infinite-worlds/contracts'
import { type openCampaignStorage } from '../storage/campaign-storage.ts'
import {
  campaignSettingsSchema,
  choicePlansSchema,
  type SceneDraft,
} from '../storage/contracts.ts'
import { StorageError } from '../storage/errors.ts'
import { findScenario } from './fixtures.ts'
import { GameError } from './game-error.ts'
import { initialWorld, type GameWorld } from './model.ts'
import {
  mockNarrative,
  narrationBlocks,
  narrationInput,
  parseIntent,
  providerNarrationInput,
  type NarrativeProvider,
} from './narrative.ts'
import { resolveTurn } from './resolve-turn.ts'
import { conflictResolved, sceneChoices, visibleTargets } from './rules.ts'

type Settings = {
  provider?: NarrativeProvider
  clock?: () => number
  deadlineMs?: number
  leaseMs?: number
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
  const active = new Set<Promise<void>>()

  return {
    async stop() {
      shutdown.abort()
      await Promise.all(active)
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
        visualPassport: {
          schemaVersion: 2 as const,
          presetId,
          variantId:
            variants[Number.parseInt(id.slice(-2), 16) % variants.length],
        },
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
      const deadline = clock() + (settings.deadlineMs ?? 10_000)
      if (shutdown.signal.aborted) throw new GameError('temporary')
      const storage = getStorage()
      const reservation = storage.reserveTurn(
        campaignId,
        request,
        settings.leaseMs ?? 15_000,
      )
      if (reservation.status === 'failed') {
        return failedTurn(reservation.code ?? 'action_rejected')
      }
      if (reservation.status !== 'reserved') return reservation

      const { attempt } = reservation
      const timer = new AbortController()
      const signal = AbortSignal.any([shutdown.signal, timer.signal])
      const expiresAt = Math.min(deadline, reservation.leaseUntil)
      const timeout = setTimeout(
        () => timer.abort(),
        Math.max(0, expiresAt - clock()),
      )
      const checkDeadline = () => {
        if (signal.aborted || clock() >= expiresAt)
          throw new GameError('temporary')
      }
      const { promise: finished, resolve } = Promise.withResolvers<void>()
      active.add(finished)

      try {
        checkDeadline()
        const snapshot = storage.loadWorld(campaignId, attempt)
        if (!snapshot) throw new StorageError('campaign_missing')
        const game = campaignSettingsSchema.parse(
          snapshot.campaign.settings,
        ).scenario
        const scenario = game && findScenario(game.key, game.version)
        if (!scenario) throw new GameError('unsupported_campaign')
        const world: GameWorld = snapshot
        if (conflictResolved(world, scenario))
          throw new GameError('action_rejected')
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
          plan = parseIntent(
            await stopWaiting(() => provider.interpret(input, signal), signal),
          )
        }

        checkDeadline()
        const result = resolveTurn(world, scenario, plan, attempt.turnId)
        const narrative = narrationInput(result.outcomes)
        const narrationRequest = providerNarrationInput(narrative)
        const locationId = result.world.campaign.playerLocationId
        checkDeadline()
        const blocks = narrationBlocks(
          narrative,
          await stopWaiting(
            () => provider.narrate(narrationRequest, signal),
            signal,
          ),
          locationId ? 1 : 0,
        )
        if (locationId) blocks.unshift({ type: 'location', locationId })
        const { choices, choicePlans } = sceneChoices(result.world, scenario)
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

        return {
          status: 'committed',
          scene: storage.commitTurn(
            attempt,
            {
              gameTick: result.world.campaign.gameTick,
              events: result.events,
              changes: result.changes,
              scene,
              choicePlans,
            },
            expiresAt,
          ),
        }
      } catch (error) {
        if (clock() >= reservation.leaseUntil) return failedTurn('interrupted')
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
            clock() >= reservation.leaseUntil
          ) {
            return failedTurn('interrupted')
          }
          throw failure
        }
        return failedTurn(code)
      } finally {
        clearTimeout(timeout)
        resolve()
        active.delete(finished)
      }
    },
  }
}
