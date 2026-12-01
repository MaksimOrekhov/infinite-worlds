import { buildApp, localAddress } from './app.ts'

const app = buildApp()
await app.listen(localAddress)
