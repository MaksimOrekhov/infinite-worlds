import { createInterface } from 'node:readline'
import { buildApp } from '../src/app.ts'
import { migrateDatabase } from '../src/storage/database.ts'
import {
  creatorEnvironment,
  offlineCampaignTransport,
} from './creation-transport.ts'

const [, , databasePath, mode] = process.argv
await migrateDatabase(databasePath)
const input = createInterface({ input: process.stdin })
const resumed = new Promise<void>((resolve) => input.on('line', resolve))
let openingCountFailed = false
const transport = offlineCampaignTransport({
  async intercept(phase, count) {
    console.log(JSON.stringify({ phase, count }))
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
const app = buildApp(creatorEnvironment, {
  databasePath,
  aiTransport: { fetch: transport.fetch },
})
console.log(
  JSON.stringify({ address: await app.listen({ host: '127.0.0.1', port: 0 }) }),
)
process.once('SIGTERM', () => void app.close().finally(() => input.close()))
