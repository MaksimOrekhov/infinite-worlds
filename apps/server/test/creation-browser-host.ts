import { createInterface } from 'node:readline'
import { buildApp } from '../src/app.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
} from '../src/storage/database.ts'
import { runFinanceCli } from '../src/storage/finance-cli.ts'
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
if (mode === 'allow-unknown') {
  input.on('line', (line) => {
    if (!line.startsWith('{')) return
    const command = JSON.parse(line) as
      { inspect: string } | { allow: string; reserve: number }
    try {
      if ('inspect' in command) {
        const db = openMigratedDatabase(databasePath)
        try {
          const charge = db
            .prepare(
              "SELECT operation_id, billing_state, actual_nano, reserved_nano, slot_held, provider_response_id FROM usage_records WHERE job_id = ? AND operation = 'generate'",
            )
            .get(command.inspect)
          console.log(JSON.stringify({ operator: { charge } }))
        } finally {
          db.close()
        }
      } else {
        runFinanceCli(
          [
            'allow-unknown',
            command.allow,
            '--expect-reserve-nanousd',
            String(command.reserve),
            '--evidence',
            'Offline Chromium recovery verification',
            '--accept-remote-inflight-risk',
          ],
          (output) =>
            console.log(JSON.stringify({ operator: JSON.parse(output) })),
          databasePath,
        )
      }
    } catch (error) {
      console.log(JSON.stringify({ operator: { error: String(error) } }))
    }
  })
}
let openingCountFailed = false
let retrieveCount = 0
let generationCount = 0
const backgroundId = 'resp_browser_background'
const generated = 'iw_campaign_definition_v1'
const transport = offlineCampaignTransport({
  async intercept(phase, count) {
    console.log(JSON.stringify({ phase, count }))
    if (
      mode === 'allow-unknown' &&
      phase === generated &&
      !count &&
      ++generationCount !== 2
    )
      throw new Error('Offline connection closed before Response ID')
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
