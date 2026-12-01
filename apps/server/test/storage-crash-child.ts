import Database from 'better-sqlite3'
import { openCampaignStorage } from '../src/storage/campaign-storage.ts'

const [path, campaignId, idempotencyKey] = process.argv.slice(2)
const storage = openCampaignStorage(path, () => 1000)
const reservation = storage.reserveTurn(
  campaignId,
  {
    idempotencyKey,
    expectedWorldVersion: 0,
    action: { type: 'freeText', text: 'Inspect' },
  },
  100,
)
if (reservation.status !== 'reserved' || !process.send) {
  throw new Error('Expected a new reservation in a child process')
}

const sqlite = new Database(path)
sqlite.exec('BEGIN IMMEDIATE')
sqlite
  .prepare('UPDATE campaigns SET game_tick = 999 WHERE id = ?')
  .run(campaignId)
process.on('message', () => {})
process.send('uncommitted write ready')
