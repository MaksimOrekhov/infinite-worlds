import { fileURLToPath } from 'node:url'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { buildApp, localAddress } from '../apps/server/src/app.ts'
import { migrateDatabase } from '../apps/server/src/storage/database.ts'

const testDirectory =
  process.env.INFINITE_WORLDS_BROWSER_TEST === '1'
    ? await mkdtemp(join(tmpdir(), 'infinite-worlds-browser-'))
    : undefined
const databasePath = testDirectory && join(testDirectory, 'world.sqlite')
if (databasePath) await migrateDatabase(databasePath)
const api = buildApp(
  testDirectory
    ? { ...process.env, IW_NARRATIVE_PROVIDER: 'mock' }
    : process.env,
  { databasePath },
)
const web = await createServer({
  root: fileURLToPath(new URL('../apps/web/', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': `http://${localAddress.host}:${localAddress.port}` },
  },
})

let closing: Promise<void> | undefined

function close() {
  closing ??= Promise.allSettled([web.close(), api.close()]).then(
    async (results) => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.error(result.reason)
          process.exitCode = 1
        }
      }
      if (testDirectory)
        await rm(testDirectory, { recursive: true, force: true })
    },
  )

  return closing
}

try {
  await api.listen(localAddress)
  await web.listen()
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  web.printUrls()
} catch (error) {
  console.error(error)
  process.exitCode = 1
  await close()
}
