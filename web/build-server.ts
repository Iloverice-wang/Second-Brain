import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createServer as createVite } from 'vite'

// Use Vite's SSR loader to run the unchanged TypeScript database and shared rules.
const vite = await createVite({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom' })
const { createHandler } = await vite.ssrLoadModule('/web/server.ts')
const root = resolve(process.env.SECOND_BRAIN_DATA || '.second-brain-data')
const port = Number(process.env.PORT || 4174)
const origin = new URL(process.env.SECOND_BRAIN_ORIGIN || 'http://127.0.0.1:' + port)
const host = process.env.SECOND_BRAIN_BIND || '127.0.0.1'
if (host !== '127.0.0.1' && (origin.protocol !== 'https:' || !process.env.SECOND_BRAIN_DATA)) {
  throw new Error('非本机部署必须配置 HTTPS 站点源和持久数据目录。')
}
process.umask(0o077)
const server = createServer(createHandler(root, origin, resolve('dist-web')))
server.listen(port, host, () => console.log('Second Brain:', origin.origin))
