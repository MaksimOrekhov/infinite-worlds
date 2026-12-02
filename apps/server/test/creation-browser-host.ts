import { createInterface } from 'node:readline'
import { buildApp } from '../src/app.ts'
import { migrateDatabase } from '../src/storage/database.ts'
import {
  backgroundResponse,
  creatorEnvironment,
  offlineCampaignTransport,
} from './creation-transport.ts'

import { workshop } from './generated-fixture.ts'

const [, , databasePath, mode] = process.argv
await migrateDatabase(databasePath)
const input = createInterface({ input: process.stdin })
const resumed = new Promise<void>((resolve) => input.on('line', resolve))
let openingCountFailed = false
let retrieveCount = 0
const backgroundId = 'resp_browser_background'
const generated = 'iw_campaign_definition_v1'
const transport = offlineCampaignTransport({
  async intercept(phase, count) {
    console.log(JSON.stringify({ phase, count }))
    if (mode === 'background' && phase === generated && !count)
      return backgroundResponse(
        'gpt-6.2-sol',
        backgroundId,
        undefined,
        'queued',
        null,
      )
    if (mode === 'pause' && phase === 'iw_campaign_definition_v1' && !count)
      await resumed
    if (
      mode === 'generation-http-error' &&
      phase === 'iw_campaign_definition_v1' &&
      !count
    )
      return Response.json(
        { error: { code: 'server_error', message: 'private fixture error' } },
        { status: 503 },
      )
    if (
      mode === 'opening-count-error' &&
      phase === 'iw_opening_v1' &&
      count &&
      !openingCountFailed
    ) {
      openingCountFailed = true
      return Response.json(
        { error: { code: 'server_error', message: 'private fixture error' } },
        { status: 503 },
      )
    }
  },
})
const fetch: typeof globalThis.fetch = async (url, init) => {
  if (
    mode === 'background' &&
    new URL(String(url)).pathname === '/v1/responses/' + backgroundId
  ) {
    console.log(JSON.stringify({ phase: 'retrieve', count: false }))
    if (retrieveCount++ === 0)
      return backgroundResponse(
        'gpt-6.2-sol',
        backgroundId,
        undefined,
        'in_progress',
        null,
      )
    await resumed
    return backgroundResponse('gpt-6.2-sol', backgroundId, workshop)
  }
  return transport.fetch(url, init)
}
const app = buildApp(creatorEnvironment, {
  databasePath,
  aiTransport: { fetch },
})
console.log(
  JSON.stringify({ address: await app.listen({ host: '127.0.0.1', port: 0 }) }),
)
process.once('SIGTERM', () => void app.close().finally(() => input.close()))
