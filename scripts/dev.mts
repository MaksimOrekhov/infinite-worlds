import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { buildApp, localAddress } from '../apps/server/src/app.ts'

const api = buildApp()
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
  closing ??= Promise.allSettled([web.close(), api.close()]).then((results) => {
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error(result.reason)
        process.exitCode = 1
      }
    }
  })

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
