import Fastify from 'fastify'
import { z } from 'zod'
import { loadAiConfig } from './ai/config.ts'
import { claimLocalSpending } from './ai/local-spending.ts'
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
  if (
    ai.mode === 'openai' &&
    !options.aiTransport?.fetch &&
    !process.env.CI &&
    !process.env.INFINITE_WORLDS_BROWSER_TEST
  ) {
    let spending: ReturnType<typeof claimLocalSpending> | undefined
    app.addHook('onReady', async () => {
      spending = claimLocalSpending('production')
    })
    app.addHook('onClose', async () => spending?.close())
  }
  registerCampaignRoutes(app, {
    ...options,
    openAi: ai.mode === 'openai' ? ai : undefined,
  })

  return app
}
