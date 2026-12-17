import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { createSessionBody, joinBody, pairBody, recoverBody, rePairBody } from '../../shared/api.js'
import { defaultSettings } from '../../shared/commands.js'
import type { GameState } from '../../shared/game.js'
import type { ModuleContext } from '../main.js'
import { requireLocalAdmin } from '../admin-access.js'

export type SessionServicesOptions = {
  now?: () => number
  newId?: () => string
  makeJoinUrl?: (origin: string, code: string) => string
  makeHostPairUrl?: (origin: string, key: string) => string
}
export type SessionServices = ReturnType<typeof createSessionServices>
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const token = () => randomBytes(32).toString('base64url')

export function createSessionServices(options: SessionServicesOptions = {}) {
  const now = options.now ?? Date.now
  const newId = options.newId ?? randomUUID
  const joinUrl = options.makeJoinUrl ?? ((origin, code) => `${origin}/play?code=${code}`)
  const hostPairUrl = options.makeHostPairUrl ?? ((origin, key) => `${origin}/host#${encodeURIComponent(key)}`)
  const createKey = (context: ModuleContext, sessionId: string, role: 'host' | 'screen' | 'player', playerId: string | null,
    kind: 'device' | 'pair' | 'recovery', raw = token(), expiresAtMs: number | null = null) => {
    context.stores.access.add({ hash: hash(raw), sessionId, kind, role, playerId, expiresAtMs })
    return raw
  }
  const sessions = async (app: FastifyInstance, context: ModuleContext) => {
    const attempts = new Map<string, { count: number; expires: number }>()
    app.addHook('onRequest', async (request, reply) => {
      if (request.method !== 'POST' || !['/api/join', '/api/pair', '/api/recover'].includes(request.url.split('?')[0])) return
      const received = now()
      for (const [ip, entry] of attempts) if (entry.expires <= received) attempts.delete(ip)
      const attempt = attempts.get(request.ip) ?? { count: 0, expires: received + 60_000 }
      attempt.count += 1
      attempts.set(request.ip, attempt)
      if (attempt.count > 30) return reply.code(429).send({ code: 'RATE_LIMITED', message: 'Повторите попытку через минуту' })
    })
    app.post('/sessions', async (request, reply) => {
      if (!requireLocalAdmin(request, reply)) return
      const { packId, lanOrigin, ...settings } = createSessionBody.parse(request.body)
      const pack = await context.packSource.loadPlayablePack(packId)
      if (!pack) return reply.code(404).send({ code: 'PACK_NOT_FOUND', message: 'Игровой пакет не найден' })
      let joinCode = String(randomInt(0, 1_000_000)).padStart(6, '0')
      while (context.stores.sessions.byJoinCode(joinCode)) joinCode = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const sessionId = newId()
      const pairKey = token()
      const state: GameState = {
        sessionId, joinCode, pack, settings: { ...defaultSettings, ...settings }, revision: 0,
        ...(lanOrigin ? { lanOrigin } : {}),
        phase: 'LOBBY', paused: false, roundIndex: 0, boardPage: { row: 0, col: 0 },
        chooserId: null, closedQuestionIds: [], scores: {}, attempt: null, undo: null,
      }
      // createCurrent owns its transaction in the SQLite store.
      context.stores.sessions.createCurrent(state)
      createKey(context, sessionId, 'host', null, 'pair', pairKey, now() + 5 * 60_000)
      const origin = lanOrigin ?? `http://${String(request.headers.host)}`
      return { sessionId, joinCode, joinUrl: joinUrl(origin, joinCode), hostPairUrl: hostPairUrl(origin, pairKey) }
    })
    app.get('/sessions/current', async (request, reply) => {
      if (!requireLocalAdmin(request, reply)) return
      const state = context.stores.sessions.current()
      return state ? { sessionId: state.sessionId, joinCode: state.joinCode,
        joinUrl: joinUrl(state.lanOrigin ?? `http://${String(request.headers.host)}`, state.joinCode) } : null
    })
    app.post('/sessions/:id/pair', async (request, reply) => {
      if (!requireLocalAdmin(request, reply)) return
      const { id } = request.params as { id: string }
      const state = context.stores.sessions.get(id)
      if (!state) return reply.code(404).send({ code: 'SESSION_NOT_FOUND', message: 'Партия не найдена' })
      const input = rePairBody.parse(request.body)
      const key = token()
      context.stores.access.revoke(id, 'host', null, 'pair')
      createKey(context, id, 'host', null, 'pair', key, now() + 5 * 60_000)
      const origin = input.lanOrigin ?? state.lanOrigin ?? `http://${String(request.headers.host)}`
      if (input.lanOrigin && input.lanOrigin !== state.lanOrigin) {
        const updated = { ...state, lanOrigin: input.lanOrigin }
        context.stores.sessions.save(updated, state.revision)
      }
      return { hostPairUrl: hostPairUrl(origin, key) }
    })
    app.post('/sessions/:id/screen', async (request, reply) => {
      if (!requireLocalAdmin(request, reply)) return
      const { id } = request.params as { id: string }
      if (!context.stores.sessions.get(id)) return reply.code(404).send({ code: 'SESSION_NOT_FOUND', message: 'Партия не найдена' })
      const accessToken = createKey(context, id, 'screen', null, 'device')
      return { sessionId: id, role: 'screen' as const, token: accessToken }
    })
    app.post('/join', async (request, reply) => {
      const input = joinBody.parse(request.body)
      const state = context.stores.sessions.byJoinCode(input.joinCode)
      if (!state) return reply.code(404).send({ code: 'SESSION_NOT_FOUND', message: 'Партия с таким кодом не найдена' })
      const existing = context.stores.sessions.players(state.sessionId).find(player => player.name.toLocaleLowerCase('ru') === input.name.toLocaleLowerCase('ru'))
      if (existing) return reply.code(409).send({ code: 'NAME_IN_USE', message: 'Это имя уже занято. Используйте код восстановления' })
      const player = { id: newId(), name: input.name, admitted: state.phase === 'LOBBY' }
      if (context.stores.sessions.current()?.sessionId !== state.sessionId || state.phase === 'FINISHED') {
        return reply.code(404).send({ code: 'SESSION_NOT_FOUND', message: 'Партия с таким кодом завершена' })
      }
      const accessToken = context.stores.transaction(() => {
        context.stores.sessions.addPlayer(state.sessionId, player)
        return createKey(context, state.sessionId, 'player', player.id, 'device')
      })
      return { sessionId: state.sessionId, role: 'player' as const, playerId: player.id, token: accessToken }
    })
    app.post('/pair', async (request, reply) => {
      const { key } = pairBody.parse(request.body)
      const stored = context.stores.access.get(hash(key))
      if (!stored || stored.kind !== 'pair' || stored.role !== 'host' || (stored.expiresAtMs !== null && stored.expiresAtMs <= now()) ||
          context.stores.sessions.current()?.sessionId !== stored.sessionId) {
        return reply.code(401).send({ code: 'PAIR_INVALID', message: 'Приглашение ведущего недействительно или истекло' })
      }
      const accessToken = context.stores.transaction(() => {
        context.stores.access.remove(stored.hash)
        context.stores.access.revoke(stored.sessionId, 'host', null, 'device')
        return createKey(context, stored.sessionId, 'host', null, 'device')
      })
      return { sessionId: stored.sessionId, role: 'host' as const, token: accessToken }
    })
    app.post('/recover', async (request, reply) => {
      const input = recoverBody.parse(request.body)
      const state = context.stores.sessions.byJoinCode(input.joinCode)
      if (!state || context.stores.sessions.current()?.sessionId !== state.sessionId) {
        return reply.code(401).send({ code: 'RECOVERY_INVALID', message: 'Код восстановления недействителен' })
      }
      const stored = context.stores.access.get(hash(input.code))
      if (!stored || stored.sessionId !== state.sessionId || stored.kind !== 'recovery' || stored.role !== 'player' ||
        stored.expiresAtMs === null || stored.expiresAtMs <= now()) {
        return reply.code(401).send({ code: 'RECOVERY_INVALID', message: 'Код восстановления недействителен или истек' })
      }
      const accessToken = context.stores.transaction(() => {
        context.stores.access.remove(stored.hash)
        context.stores.access.revoke(state.sessionId, 'player', stored.playerId, 'device')
        return createKey(context, state.sessionId, 'player', stored.playerId, 'device')
      })
      return { sessionId: state.sessionId, role: 'player' as const, playerId: stored.playerId!, token: accessToken }
    })
  }
  return { sessions, hash, createKey, now, newId }
}

