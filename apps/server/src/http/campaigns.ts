import {
  type CampaignError,
  campaignErrorSchema,
  campaignIdParamsSchema,
  campaignListQuerySchema,
  createCampaignRequestSchema,
  journalQuerySchema,
  turnRequestSchema,
  turnStatusParamsSchema,
  turnStatusSchema,
} from '@infinite-worlds/contracts'
import { type FastifyInstance } from 'fastify'
import { ZodError } from 'zod'
import { GameError } from '../game/game-error.ts'
import { type NarrativeProvider } from '../game/narrative.ts'
import { createTurnService } from '../game/turn-service.ts'
import { openCampaignStorage } from '../storage/campaign-storage.ts'
import { StorageError } from '../storage/errors.ts'

export type CampaignRoutesOptions = {
  databasePath?: string
  provider?: NarrativeProvider
  clock?: () => number
  deadlineMs?: number
  leaseMs?: number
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
    switch (error.code) {
      case 'action_rejected':
      case 'unsupported_campaign':
      case 'turn_limit':
        return [422, safeError(error.code)]
      case 'invalid_provider_response':
        return [502, safeError(error.code, true)]
      case 'temporary':
        return [503, safeError(error.code, true)]
    }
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
    (storage ??= openCampaignStorage(options.databasePath, options.clock))
  const service = createTurnService(getStorage, options)

  app.addHook('preClose', async () => {
    await service.stop()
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

    api.post('/api/campaigns', async (request, reply) => {
      const { scenarioKey } = createCampaignRequestSchema.parse(request.body)
      const campaign = service.createCampaign(scenarioKey)
      return reply
        .code(201)
        .header('Location', `/api/campaigns/${campaign.id}`)
        .send(campaign)
    })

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
        return reply.code(422).send(safeError('action_rejected'))
      }
      return result
    })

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
