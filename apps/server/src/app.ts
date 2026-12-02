import Fastify from 'fastify'
import { z } from 'zod'
import { loadAiConfig } from './ai/config.ts'
import {
  type CampaignRoutesOptions,
  registerCampaignRoutes,
} from './http/campaigns.ts'

const environmentSchema = z.object({
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
})

export const localAddress = { host: '127.0.0.1', port: 3001 }

export function buildApp(
  environment: NodeJS.ProcessEnv = process.env,
  options: CampaignRoutesOptions = {},
) {
  const { LOG_LEVEL: level } = environmentSchema.parse(environment)
  const app = Fastify({ logger: { level } })

  app.get('/api/health', async () => ({ status: 'ok' }))
  const ai = loadAiConfig(environment)
  registerCampaignRoutes(app, {
    ...options,
    openAi: ai.mode === 'openai' ? ai : undefined,
  })

  return app
}
