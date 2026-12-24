import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createServer as createVite } from 'vite'

// Use Vite's SSR loader to run the unchanged TypeScript database and shared rules.
const vite = await createVite({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom' })
const { createHandler } = await vite.ssrLoadModule('/web/server.ts')
const root = resolve(process.env.SECOND_BRAIN_DATA || '.second-brain-data')
const port = Number(process.env.PORT || 4174)
const origin = new URL(process.env.SECOND_BRAIN_ORIGIN || 'http://127.0.0.1:' + port)
const server = createServer(createHandler(root, origin, resolve('dist-web')))
server.listen(port, '127.0.0.1', () => console.log('Second Brain: http://127.0.0.1:' + port))
