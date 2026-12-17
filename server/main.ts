import { mkdirSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Fastify, { type FastifyInstance, type FastifyPluginAsync } from 'fastify'
import fastifyStatic from '@fastify/static'
import { Server } from 'socket.io'
import { ZodError } from 'zod'
import { apiPrefix, modules } from '../shared/api.js'
import type { ClientToServerEvents, ServerToClientEvents } from '../shared/game.js'
import type { PlayablePackSource, Stores } from './db/stores.js'
import { openDatabase } from './db/index.js'
import { startLocalAdminSession } from './admin-access.js'

export type LiveSocket = Server<ClientToServerEvents, ServerToClientEvents>
export type ModuleContext = { stores: Stores; mediaDir: string; io: LiveSocket; packSource: PlayablePackSource }
type Register = (app: FastifyInstance, context: ModuleContext) => Promise<void> | void
export type AppModules = {
  content?: Register
  sessions?: Register
  live?: Register
  packSource?: PlayablePackSource
  createPackSource?: (stores: Stores) => PlayablePackSource
}

function stub(endpoints: readonly string[]): Register {
  return app => {
    for (const endpoint of endpoints) {
      const [method, url] = endpoint.split(' ')
      app.route({
        method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
        url,
        handler: (_request, reply) => reply.code(501).send({
          code: 'NOT_IMPLEMENTED',
          message: 'Этот модуль ещё не подключён',
        }),
      })
    }
  }
}

export async function createApp({
  projectDir = process.cwd(),
  dataDir = resolve(projectDir, 'data'),
  modules: features = {},
}: { projectDir?: string; dataDir?: string; modules?: AppModules } = {}) {
  const mediaDir = join(dataDir, 'media')
  mkdirSync(mediaDir, { recursive: true })
  const database = openDatabase(join(dataDir, 'quiz.sqlite'), join(projectDir, 'server', 'migrations'))
  const app = Fastify()
  const io: LiveSocket = new Server(app.server, { serveClient: false })
  const packSource = features.packSource ?? features.createPackSource?.(database.stores) ?? {
    async loadPlayablePack() { return null },
  }
  const context = { stores: database.stores, mediaDir, io, packSource }
  app.addHook('preClose', async () => {
    io.disconnectSockets(true)
    io.engine.close()
  })
  app.addHook('onClose', async () => { database.close() })

  if (features.live) await features.live(app, context)
  else io.use((_socket, next) => next(new Error('Модуль игры ещё не подключён')))

  const api: FastifyPluginAsync = async child => {
    child.setErrorHandler((error, _request, reply) => {
      if (error instanceof ZodError) {
        return reply.code(400).send({ code: 'INVALID_REQUEST', message: 'Некорректный запрос', details: error.issues })
      }
      const candidate = (error as { statusCode?: number } | null)?.statusCode
      const status = candidate && candidate >= 400 && candidate <= 599 ? candidate : 500
      return reply.code(status).send({
        code: status >= 500 ? 'INTERNAL' : 'INVALID_REQUEST',
        message: status >= 500 ? 'Ошибка сервера' : 'Некорректный запрос',
      })
    })
    child.get('/health', async () => ({ status: 'ok' }))
    await (features.content ?? stub(modules.content))(child, context)
    await (features.sessions ?? stub(modules.sessions))(child, context)
  }
  await app.register(api, { prefix: apiPrefix })
  await app.register(fastifyStatic, { root: join(projectDir, 'dist', 'web'), wildcard: false, index: false })
  app.get('/', (_request, reply) => reply.redirect('/admin'))
  app.get('/admin', (request, reply) => {
    if (startLocalAdminSession(request, reply)) return reply.sendFile('index.html')
    return reply
  })
  for (const url of ['/screen', '/host', '/play']) {
    app.get(url, (_request, reply) => reply.sendFile('index.html'))
  }
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ code: 'NOT_FOUND', message: 'Страница или ресурс не найдены' }))
  return app
}

async function main() {
  const port = Number(process.env.QUIZ_PORT ?? 3000)
  const host = process.env.QUIZ_HOST ?? '0.0.0.0'
  const dataDir = process.env.QUIZ_DATA_DIR ? resolve(process.env.QUIZ_DATA_DIR) : undefined
  const { createGameModules } = await import('./modules.js')
  const app = await createApp({ dataDir, modules: createGameModules() })
  await app.listen({ host, port })
  const address = app.server.address()
  const actualPort = address && typeof address === 'object' ? address.port : port
  const localOrigin = `http://localhost:${actualPort}`
  console.log(`Админ-панель на компьютере         ${localOrigin}/admin`)
  console.log(`Общий экран с QR-кодом игроков     ${localOrigin}/screen`)
  console.log(`Вход игрока на компьютере          ${localOrigin}/play`)

  if (host === '0.0.0.0') {
    for (const [name, addresses] of Object.entries(networkInterfaces())) {
      for (const network of addresses ?? []) {
        if (network.family !== 'IPv4' || network.internal) continue
        const origin = `http://${network.address}:${actualPort}`
        console.log(`Вход игроков с телефона (${name})  ${origin}/play`)
        console.log(`Адрес для QR в админке (${name})   ${origin}`)
      }
    }
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void app.close().catch(error => { console.error(error); process.exitCode = 1 }) })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error); process.exitCode = 1 })
}
