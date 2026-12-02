import {
  type CampaignError,
  type TurnProgress,
  campaignErrorSchema,
  campaignCreationRequestSchema,
  campaignCreationStatusSchema,
  campaignIdParamsSchema,
  campaignListQuerySchema,
  createCampaignRequestSchema,
  journalQuerySchema,
  turnFailurePolicy,
  turnRequestSchema,
  turnStatusParamsSchema,
  turnStatusSchema,
} from '@infinite-worlds/contracts'
import { type FastifyInstance } from 'fastify'
import { type OpenAiConfig } from '../ai/config.ts'
import { type AiTransportOptions } from '../ai/responses.ts'
import { ZodError } from 'zod'
import { GameError } from '../game/game-error.ts'
import { type NarrativeProvider } from '../game/narrative.ts'
import { createTurnService } from '../game/turn-service.ts'
import { createCampaignCreationService } from '../game/campaign-creation.ts'
import { createNarrativeDirector } from '../game/narrative-director.ts'
import { openCampaignStorage } from '../storage/campaign-storage.ts'
import { StorageError } from '../storage/errors.ts'

export type CampaignRoutesOptions = {
  databasePath?: string
  provider?: NarrativeProvider
  clock?: () => number
  deadlineMs?: number
  leaseMs?: number
  openAi?: OpenAiConfig
  aiTransport?: AiTransportOptions
}

const origins = new Set(
  ['127.0.0.1', 'localhost', '[::1]'].flatMap((host) =>
    [3001, 5173].map((port) => `http://${host}:${port}`),
  ),
)
const allowedHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/iu

function safeError(code: CampaignError['code'], retryable = false) {
  return campaignErrorSchema.parse({ code, retryable })
}

function publicError(error: unknown): [number, CampaignError] {
  if (error instanceof ZodError) return [400, safeError('invalid_input')]
  if (error instanceof GameError) {
    const { httpStatus, retryable } = turnFailurePolicy[error.code]
    return [httpStatus, safeError(error.code, retryable)]
  }
  if (error instanceof StorageError) {
    switch (error.code) {
      case 'campaign_missing':
        return [404, safeError(error.code)]
      case 'attempt_inactive':
        return [409, safeError(error.code, true)]
      case 'campaign_busy':
        return [409, safeError(error.code, true)]
      case 'version_conflict':
      case 'key_conflict':
        return [409, safeError(error.code)]
      case 'busy':
      case 'unavailable':
        return [503, safeError('storage_unavailable', true)]
    }
  }
  if (
    error instanceof Error &&
    'statusCode' in error &&
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    return [400, safeError('invalid_input')]
  }
  return [500, safeError('storage_unavailable')]
}

export function registerCampaignRoutes(
  app: FastifyInstance,
  options: CampaignRoutesOptions,
) {
  let storage: ReturnType<typeof openCampaignStorage> | undefined
  const getStorage = () =>
    (storage ??= openCampaignStorage(options.databasePath, options.clock, true))
  const director = createNarrativeDirector(getStorage, options)
  const service = createTurnService(getStorage, {
    ...options,
    direct: director.schedule,
  })
  const creation = createCampaignCreationService(getStorage, options)
  const connections = new Set<() => void>()
  const openAi = options.openAi

  if (openAi)
    app.addHook('onReady', async () => {
      const finance = getStorage().finance
      finance.recover()
      try {
        finance.configure(openAi.budget)
      } catch (error) {
        if (!(error instanceof GameError && error.code === 'budget_exceeded'))
          throw error
      }
      creation.startRecovery()
    })
  app.addHook('preClose', async () => {
    for (const close of connections) close()
    await Promise.all([service.stop(), creation.stop(), director.stop()])
  })
  app.addHook('onClose', async () => {
    storage?.close()
  })

  app.register(async (api) => {
    api.setErrorHandler((error, _request, reply) => {
      const [status, payload] = publicError(error)
      return reply.code(status).send(payload)
    })
    api.addHook('onRequest', async (request, reply) => {
      const { host, origin } = request.headers
      if (
        !host ||
        !allowedHost.test(host) ||
        (origin !== undefined && !origins.has(origin))
      ) {
        return reply.code(403).send(safeError('forbidden_origin'))
      }
    })

    api.get('/api/narrative/settings', async () =>
      openAi
        ? {
            mode: 'openai',
            interpret: {
              model: openAi.profiles.interpret.model,
              effort: openAi.profiles.interpret.effort,
            },
            narrate: {
              model: openAi.profiles.narrate.model,
              effort: openAi.profiles.narrate.effort,
            },
          }
        : { mode: 'mock' },
    )

    function usage(campaignId?: string) {
      const result = getStorage().finance.usage(campaignId, openAi?.budget)
      if (openAi && !service.hasVerifiedCounts && !result.blocked)
        result.blocked = 'input_unverified'
      return result
    }

    api.get('/api/usage', async () => usage())
    api.get('/api/campaigns/:campaignId/usage', async (request, reply) => {
      const { campaignId } = campaignIdParamsSchema.parse(request.params)
      if (!getStorage().loadPublicCampaign(campaignId))
        return reply.code(404).send(safeError('campaign_missing'))
      return usage(campaignId)
    })

    api.post('/api/campaigns', async (request, reply) => {
      const { scenarioKey } = createCampaignRequestSchema.parse(request.body)
      const campaign = service.createCampaign(scenarioKey)
      return reply
        .code(201)
        .header('Location', `/api/campaigns/${campaign.id}`)
        .send(campaign)
    })

    api.post('/api/campaign-creations', async (request, reply) => {
      const result = campaignCreationStatusSchema.parse(
        creation.submit(campaignCreationRequestSchema.parse(request.body)),
      )
      return reply.code(result.status === 'pending' ? 202 : 200).send(result)
    })

    api.post(
      '/api/campaign-creations/:idempotencyKey/recover',
      async (request, reply) => {
        const { campaignId: key } = campaignIdParamsSchema.parse({
          campaignId: (request.params as { idempotencyKey?: string })
            .idempotencyKey,
        })
        const result = creation.recover(key)
        return result
          ? reply
              .code(result.status === 'pending' ? 202 : 200)
              .send(campaignCreationStatusSchema.parse(result))
          : reply.code(404).send(safeError('campaign_missing'))
      },
    )

    api.get(
      '/api/campaign-creations/:idempotencyKey',
      async (request, reply) => {
        const { campaignId: idempotencyKey } = campaignIdParamsSchema.parse({
          campaignId: (request.params as { idempotencyKey?: string })
            .idempotencyKey,
        })
        const result = creation.status(idempotencyKey)
        return result
          ? campaignCreationStatusSchema.parse(result)
          : reply.code(404).send(safeError('campaign_missing'))
      },
    )

    api.get('/api/campaigns', async (request) => {
      const { offset, limit } = campaignListQuerySchema.parse(request.query)
      return getStorage().listCampaigns(offset, limit)
    })

    api.get('/api/campaigns/:campaignId', async (request, reply) => {
      const { campaignId } = campaignIdParamsSchema.parse(request.params)
      const result = getStorage().loadCampaignView(campaignId)
      return result ?? reply.code(404).send(safeError('campaign_missing'))
    })

    api.get('/api/campaigns/:campaignId/journal', async (request, reply) => {
      const { campaignId } = campaignIdParamsSchema.parse(request.params)
      const { afterVersion, limit } = journalQuerySchema.parse(request.query)
      return (
        getStorage().loadPublicJournal(campaignId, afterVersion, limit) ??
        reply.code(404).send(safeError('campaign_missing'))
      )
    })

    api.post('/api/campaigns/:campaignId/turns', async (request, reply) => {
      const { campaignId } = campaignIdParamsSchema.parse(request.params)
      const input = turnRequestSchema.parse(request.body)
      const result = turnStatusSchema.parse(
        await service.submit(campaignId, input),
      )
      if (result.status === 'pending') {
        return reply
          .code(202)
          .header(
            'Location',
            `/api/campaigns/${campaignId}/turns/${input.idempotencyKey}`,
          )
          .send(result)
      }
      if (result.status === 'failed') {
        return reply
          .code(turnFailurePolicy[result.error.code].httpStatus)
          .send(result.error)
      }
      return result
    })

    api.get(
      '/api/campaigns/:campaignId/turns/:idempotencyKey/events',
      (request, reply) => {
        const { campaignId, idempotencyKey } = turnStatusParamsSchema.parse(
          request.params,
        )
        const store = getStorage()
        const initial = store.loadTurnProgress(campaignId, idempotencyKey)
        if (initial === undefined)
          return reply.code(404).send(safeError('turn_missing'))
        if (connections.size >= 16)
          return reply.code(429).send(safeError('provider_busy', true))
        reply.hijack()
        const response = reply.raw
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
        })
        response.flushHeaders()

        let last: TurnProgress | undefined
        const resources: {
          unsubscribe?: () => void
          interval?: ReturnType<typeof setInterval>
          lifetime?: ReturnType<typeof setTimeout>
          heartbeat?: ReturnType<typeof setInterval>
        } = {}
        function close() {
          connections.delete(close)
          resources.unsubscribe?.()
          clearInterval(resources.interval)
          clearInterval(resources.heartbeat)
          clearTimeout(resources.lifetime)
          response.end()
        }
        function write(chunk: string) {
          if (
            response.destroyed ||
            response.writableEnded ||
            response.writableLength > 4096
          ) {
            close()
            return
          }
          response.write(chunk)
        }
        function emit(event: TurnProgress) {
          if (
            last &&
            (event.attempt < last.attempt ||
              (event.attempt === last.attempt &&
                event.sequence <= last.sequence))
          )
            return
          last = event
          write(
            `id: ${event.attempt}:${event.sequence}\nevent: progress\ndata: ${JSON.stringify(event)}\n\n`,
          )
        }
        function snapshot() {
          try {
            const value = store.loadTurnProgress(campaignId, idempotencyKey)
            if (!value) return close()
            const { attempt, pending } = value
            if (!pending) {
              emit({
                attempt,
                sequence: (last?.attempt === attempt ? last.sequence : 0) + 1,
                stage: 'finished',
              })
              close()
            } else if (last?.attempt !== attempt) {
              emit({ attempt, sequence: 0, stage: 'processing' })
            }
          } catch {
            close()
          }
        }

        connections.add(close)
        response.once('close', close)
        response.once('error', close)
        resources.unsubscribe = service.progress(
          campaignId,
          idempotencyKey,
          (event) => {
            if (event.stage === 'finished') snapshot()
            else emit(event)
          },
        )
        resources.interval = setInterval(snapshot, 500)
        resources.heartbeat = setInterval(
          () => write(': heartbeat\n\n'),
          10_000,
        )
        resources.lifetime = setTimeout(close, 75_000)
        snapshot()
        return reply
      },
    )

    api.get(
      '/api/campaigns/:campaignId/turns/:idempotencyKey',
      async (request, reply) => {
        const { campaignId, idempotencyKey } = turnStatusParamsSchema.parse(
          request.params,
        )
        const result = getStorage().loadTurnStatus(campaignId, idempotencyKey)
        return result
          ? turnStatusSchema.parse(result)
          : reply.code(404).send(safeError('turn_missing'))
      },
    )
  })
}
