import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { commandSchema } from '../../shared/commands.js'
import type { Ack, Role } from '../../shared/commands.js'
import { BOARD_PAGE_SIZE } from '../../shared/game.js'
import type { Attempt, Board, GameState, HostView, Player, Presence, Reduce, ReduceContext, Views } from '../../shared/game.js'
import type { Pack, Question } from '../../shared/pack.js'
import type { LiveSocket, ModuleContext } from '../main.js'

export type LiveModuleOptions = {
  reduce: Reduce
  now?: () => number
  newId?: () => string
  allowedActions?: (state: GameState, actor: { role: Role; playerId?: string }, context: ReduceContext) => HostView['allowedActions']
  judging?: (state: GameState) => HostView['judging']
}
type Peer = { role: Role; playerId: string | null; sessionId: string; hash: string }
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const noPresence: Presence = { host: false, screen: false, playerIds: [] }

function currentQuestion(state: GameState): { question: Question; topic: string } | null {
  const attempt = state.attempt
  if (!attempt) return null
  const round = state.pack.rounds[state.roundIndex]
  for (const topic of round?.topics ?? []) {
    const question = topic.questions.find(item => item.id === attempt.questionId)
    if (question) return { question, topic: topic.name }
  }
  return null
}

function makeBoard(state: GameState): Board {
  const round = state.pack.rounds[state.roundIndex]
  const cols = Math.max(0, ...round.topics.map(topic => topic.questions.length))
  return {
    page: state.boardPage, rows: round.topics.length, cols,
    topics: round.topics.map(topic => ({ id: topic.id, name: topic.name, cells: topic.questions.map(question => ({
      id: question.id,
      points: state.closedQuestionIds.includes(question.id) ? null : question.points,
      status: state.closedQuestionIds.includes(question.id) ? 'closed' as const : 'available' as const,
    })) })),
  }
}

function screenBoard(board: Board): Board {
  const row = board.page.row * BOARD_PAGE_SIZE
  const col = board.page.col * BOARD_PAGE_SIZE
  return { ...board, rows: Math.min(BOARD_PAGE_SIZE, board.rows - row), cols: Math.min(BOARD_PAGE_SIZE, board.cols - col),
    topics: board.topics.slice(row, row + BOARD_PAGE_SIZE).map(topic => ({
      ...topic, cells: topic.cells.slice(col, col + BOARD_PAGE_SIZE),
    })) }
}

export function projectGameView(state: GameState, role: Role, players: readonly Player[], connected: Presence,
  nowMs = Date.now(), allowed: LiveModuleOptions['allowedActions'] = () => [], judging: LiveModuleOptions['judging'] = () => null,
  currentPlayer?: Player): Views[Role] {
  const attempt = state.attempt as Attempt | null
  const found = currentQuestion(state)
  const round = state.pack.rounds[state.roundIndex]
  const roundView = { id: round.id, index: state.roundIndex, name: round.name, total: state.pack.rounds.length, kind: round.kind }
  const scores = players.filter(player => player.admitted)
    .map(player => ({ playerId: player.id, name: player.name, points: state.scores[player.id] ?? 0 }))
  const timer = attempt?.timer ?? null
  const responderId = attempt?.responderId ?? null
  const base = { sessionId: state.sessionId, revision: state.revision, phase: state.phase, paused: state.paused, connected,
    round: roundView, chooserId: state.chooserId, responderId, scores, serverNowMs: nowMs, timer }
  const visible = found && ['READING', 'OPEN', 'LOCKED', 'REVEAL'].includes(state.phase)
  const material = visible && attempt ? {
    id: found.question.id, topic: found.topic, points: found.question.points, event: attempt.event,
    type: found.question.type, prompt: found.question.prompt,
    mediaUrl: found.question.mediaId ? `/api/media/${found.question.mediaId}` : null,
    textPage: attempt.textPage, textPageCount: Math.max(1, found.question.prompt.split('\n\n').length),
    zoom: attempt.zoom, audio: attempt.audio,
  } : null
  if (role === 'host') {
    const hostQuestionVisible = found && attempt && ['AUCTION', 'TRANSFER', 'READING', 'OPEN', 'LOCKED', 'REVEAL'].includes(state.phase)
    const hostMaterial = hostQuestionVisible ? {
      id: found.question.id, topic: found.topic, points: found.question.points, event: attempt.event,
      type: found.question.type, prompt: found.question.prompt,
      mediaUrl: visible && found.question.mediaId ? `/api/media/${found.question.mediaId}` : null,
      textPage: attempt.textPage, textPageCount: Math.max(1, found.question.prompt.split('\n\n').length),
      zoom: attempt.zoom, audio: attempt.audio,
    } : null
    const question = hostMaterial && found ? { ...hostMaterial, answer: found.question.answer,
      ...(found.question.note ? { note: found.question.note } : {}) } : null
    const connectedPlayers = new Set(connected.playerIds)
    const eligibleIds = players.filter(p => p.admitted && connectedPlayers.has(p.id) && p.id !== responderId &&
      !attempt?.excludedIds.includes(p.id)).map(p => p.id)
    const auction = attempt?.auction && found ? {
      ...attempt.auction, topic: found.topic,
      bounds: Object.fromEntries(players.map(player => [player.id, {
        min: attempt.auction!.startingAmount + (player.id === state.chooserId ? 0 : 1),
        max: Math.max(state.scores[player.id] ?? 0, attempt.auction!.startingAmount),
      }])),
    } : null
    return {
      ...base, role, board: makeBoard(state), question, auction, recipientId: attempt?.recipientId ?? null,
      eligibleIds, allowedActions: allowed?.(state, { role }, { nowMs, newId: () => '', players, connected }) ?? [],
      journal: [], pendingPlayers: players.filter(p => !p.admitted), settings: state.settings,
      falseStarts: (attempt?.earlyPlayerIds ?? []).map(playerId => ({ playerId,
        ...(attempt?.blockedUntilMs[playerId] !== undefined ? { blockedUntilMs: attempt.blockedUntilMs[playerId] } : {}) })),
      judging: state.phase === 'LOCKED' ? judging?.(state) ?? null : null,
      mediaStatus: null,
    }
  }
  if (role === 'screen') {
    const reveal = state.phase === 'REVEAL'
    return {
      ...base, role, board: state.phase === 'BOARD' ? screenBoard(makeBoard(state)) : null,
      question: material && found ? { ...material, ...(reveal ? { answer: found.question.answer } : {}) } : null,
      auction: state.phase === 'AUCTION' && found ? { topic: found.topic, startingAmount: attempt?.auction?.startingAmount ?? found.question.points } : null,
      revealDeltas: reveal && state.undo ? state.undo.entries : [],
      join: state.phase === 'LOBBY' ? { code: state.joinCode, url: `/play?code=${state.joinCode}` } : null,
    }
  }
  if (!currentPlayer?.admitted) return { role: 'player', sessionId: state.sessionId, playerId: currentPlayer?.id ?? '',
    revision: state.revision, admitted: false }
  return { ...base, role: 'player', playerId: currentPlayer.id, name: currentPlayer.name, admitted: true,
    canBuzz: state.phase === 'OPEN' && !state.paused && !attempt?.excludedIds.includes(currentPlayer.id),
    windowId: state.phase === 'OPEN' ? attempt?.windowId ?? null : null,
    readingId: state.phase === 'READING' && !state.paused && !attempt?.recipientId &&
      !attempt?.excludedIds.includes(currentPlayer.id) ? attempt?.readingId ?? null : null,
    blockedUntilMs: attempt?.blockedUntilMs[currentPlayer.id] ?? null,
    race: state.phase === 'LOCKED' && attempt?.responderId === currentPlayer.id ? 'won' :
      state.phase === 'LOCKED' ? 'lost' : attempt?.earlyPlayerIds.includes(currentPlayer.id) ? 'early' : 'idle' }
}

export function authorizeMedia(context: ModuleContext, accessToken: string, mediaId: string, nowMs = Date.now()): boolean {
  const access = context.stores.access.get(digest(accessToken))
  if (!access || access.kind !== 'device' || access.expiresAtMs !== null && access.expiresAtMs <= nowMs) return false
  const state = context.stores.sessions.get(access.sessionId)
  const current = state && currentQuestion(state)
  if (!state || !current || current.question.mediaId !== mediaId || !['READING', 'OPEN', 'LOCKED', 'REVEAL'].includes(state.phase)) return false
  return access.role === 'host' || access.role === 'screen'
}

export function createLiveModule(options: LiveModuleOptions) {
  const now = options.now ?? Date.now
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID())
  function pause(state: GameState) {
    const paused = structuredClone(state)
    paused.paused = true
    paused.revision += 1
    if (paused.phase === 'OPEN' && paused.attempt) {
      paused.phase = 'READING'
      paused.attempt.windowId = null
      paused.attempt.readingId = newId()
      paused.attempt.earlyPlayerIds = []
      paused.attempt.blockedUntilMs = {}
    }
    if (paused.attempt) paused.attempt.audio = { ...paused.attempt.audio, action: 'pause' }
    if (paused.attempt?.timer?.deadlineMs !== undefined) {
      paused.attempt.timer = { remainingMs: Math.max(0, paused.attempt.timer.deadlineMs - now()) }
    }
    return paused
  }
  return async function liveModule(_app: FastifyInstance, context: ModuleContext) {
    const peers = new Map<string, Peer>()
    const queues = new Map<string, Promise<void>>()
    const mediaStatuses = new Map<string, NonNullable<HostView['mediaStatus']>>()
    const io = context.io
    const recovered = context.stores.sessions.current()
    if (recovered && !recovered.paused && recovered.phase !== 'FINISHED') {
      context.stores.sessions.save(pause(recovered), recovered.revision)
    }
    const sendState = (sessionId: string) => {
      const state = context.stores.sessions.get(sessionId)
      if (!state) return
      const sessionPeers = [...peers.entries()].filter(([, peer]) => peer.sessionId === sessionId)
      const connected: Presence = {
        host: sessionPeers.some(([, peer]) => peer.role === 'host'),
        screen: sessionPeers.some(([, peer]) => peer.role === 'screen'),
        playerIds: [...new Set(sessionPeers.flatMap(([, peer]) => peer.role === 'player' && peer.playerId ? [peer.playerId] : []))],
      }
      const players = context.stores.sessions.players(sessionId)
      for (const [socketId, peer] of sessionPeers) {
        const socket = io.sockets.sockets.get(socketId)
        if (!socket) continue
        const currentPlayer = peer.playerId ? players.find(item => item.id === peer.playerId) : undefined
        const view = projectGameView(state, peer.role, players, connected, now(), options.allowedActions, options.judging, currentPlayer)
        if (view.role === 'player') {
          socket.emit('state', view)
        } else if (view.role === 'host') socket.emit('state', { ...view, journal: context.stores.sessions.journal(sessionId),
          mediaStatus: mediaStatuses.get(sessionId)?.questionId === state.attempt?.questionId ? mediaStatuses.get(sessionId) ?? null : null })
        else {
          const advertisedHost = socket.handshake.headers.host ?? 'localhost:3000'
          socket.emit('state', { ...view, join: view.join ? {
            code: view.join.code, url: `${state.lanOrigin ?? `http://${advertisedHost}`}/play?code=${encodeURIComponent(view.join.code)}`,
          } : null })
        }
      }
      io.to(`session:${sessionId}`).emit('presence', connected)
    }

    io.use((rawSocket, next) => {
      const socket = rawSocket as typeof rawSocket & { data: { peer?: Peer } }
      const value = socket.handshake.auth as { token?: unknown } | undefined
      const accessToken = typeof value?.token === 'string' ? value.token : ''
      const stored = accessToken ? context.stores.access.get(digest(accessToken)) : null
      const state = stored && context.stores.sessions.get(stored.sessionId)
      if (!stored || stored.kind !== 'device' || stored.expiresAtMs !== null && stored.expiresAtMs <= now() ||
          !state || context.stores.sessions.current()?.sessionId !== stored.sessionId) return next(new Error('Ключ доступа недействителен'))
      socket.data.peer = { role: stored.role, playerId: stored.playerId, sessionId: stored.sessionId, hash: stored.hash }
      next()
    })
    io.on('connection', rawSocket => {
      const socket = rawSocket as typeof rawSocket & { data: { peer?: Peer } }
      const peer = socket.data.peer
      if (!peer) return socket.disconnect(true)
      // A device has one active socket; a replacement wins and receives the current projection.
      peers.set(socket.id, peer)
      for (const [id, existing] of peers) {
        if (id === socket.id || existing.sessionId !== peer.sessionId || existing.role !== peer.role) continue
        if (existing.playerId === peer.playerId) io.sockets.sockets.get(id)?.disconnect(true)
      }
      void socket.join(`session:${peer.sessionId}`)
      sendState(peer.sessionId)
      socket.on('command', (input, acknowledge) => {
        if (typeof acknowledge !== 'function') return
        const ackBad = (code: string, revision: number): Ack => ({ id: input?.id ?? '', revision, ok: false, code })
        const parsed = commandSchema.safeParse(input)
        const state = context.stores.sessions.get(peer.sessionId)
        if (!parsed.success || !state) return acknowledge(ackBad('INVALID', state?.revision ?? 0))
        const command = parsed.data
        const actorKey = `${peer.role}:${peer.playerId ?? ''}`
        const previous = context.stores.sessions.result(peer.sessionId, actorKey, command.id)
        if (previous) return acknowledge(previous)
        const exceptional = command.type === 'buzz' || command.type === 'earlyPress' || command.type === 'mediaStatus'
        if (!exceptional && command.revision !== state.revision) {
          const stale = { id: command.id, revision: state.revision, ok: false as const, code: 'STALE' }
          acknowledge(stale); sendState(peer.sessionId); return
        }
        const allowedRoleCommand = peer.role === 'host' || peer.role === 'screen' && command.type === 'mediaStatus' ||
          peer.role === 'player' && ['buzz', 'earlyPress'].includes(command.type)
        if (!allowedRoleCommand) {
          return acknowledge(ackBad('FORBIDDEN', state.revision))
        }
        const queueKey = peer.sessionId
        const prior = queues.get(queueKey) ?? Promise.resolve()
        const task = prior.then(() => {
          const latest = context.stores.sessions.get(peer.sessionId)
          if (!latest) return acknowledge(ackBad('SESSION_NOT_FOUND', state.revision))
          if (!context.stores.access.get(peer.hash) || context.stores.sessions.current()?.sessionId !== peer.sessionId) {
            acknowledge(ackBad('FORBIDDEN', latest.revision))
            socket.disconnect(true)
            return
          }
          const cached = context.stores.sessions.result(peer.sessionId, actorKey, command.id)
          if (cached) return acknowledge(cached)
          if (!exceptional && command.revision !== latest.revision) {
            const stale = { id: command.id, revision: latest.revision, ok: false as const, code: 'STALE' }
            acknowledge(stale); sendState(peer.sessionId); return
          }
          const players = context.stores.sessions.players(peer.sessionId)
          const connected: Presence = {
            host: [...peers.values()].some(item => item.sessionId === peer.sessionId && item.role === 'host'),
            screen: [...peers.values()].some(item => item.sessionId === peer.sessionId && item.role === 'screen'),
            playerIds: [...new Set([...peers.values()].flatMap(item => item.sessionId === peer.sessionId && item.role === 'player' && item.playerId ? [item.playerId] : []))],
          }
          const ctx: ReduceContext = { nowMs: now(), newId, players, connected }
          const actor = { role: peer.role, ...(peer.playerId ? { playerId: peer.playerId } : {}) }
          if (command.type === 'recoveryCode' && peer.role === 'host') {
            if (!players.some(player => player.id === command.payload.playerId)) {
              const ack: Ack = { id: command.id, revision: latest.revision, ok: false, code: 'PLAYER_NOT_FOUND' }
              context.stores.sessions.recordResult(peer.sessionId, actorKey, ack)
              acknowledge(ack)
              return
            }
            const code = randomBytes(6).toString('hex')
            const expiresAtMs = now() + 2 * 60_000
            const ack: Ack = { id: command.id, revision: latest.revision, ok: true, recovery: { code, expiresAtMs } }
            context.stores.transaction(() => {
              context.stores.access.revoke(peer.sessionId, 'player', command.payload.playerId, 'recovery')
              context.stores.access.add({ hash: digest(code), sessionId: peer.sessionId, kind: 'recovery', role: 'player',
                playerId: command.payload.playerId, expiresAtMs })
              context.stores.sessions.recordResult(peer.sessionId, actorKey, ack)
            })
            acknowledge(ack)
            return
          }
          const outcome = options.reduce(latest, command, actor, ctx)
          let ack: Ack
          if (!outcome.ok) ack = { id: command.id, revision: latest.revision, ok: false, code: outcome.code, ...(outcome.message ? { message: outcome.message } : {}) }
          else {
            const revision = outcome.state.revision
            ack = { id: command.id, revision, ok: true }
            context.stores.transaction(() => {
              if (!context.stores.sessions.save(outcome.state, latest.revision)) throw new Error('Снимок партии изменён параллельно')
              for (const entry of outcome.entries) context.stores.sessions.appendEntry(peer.sessionId, entry)
              if (command.type === 'admit') context.stores.sessions.admit(peer.sessionId, command.payload.playerId)
              context.stores.sessions.recordResult(peer.sessionId, actorKey, ack)
            })
          }
          if (!outcome.ok) context.stores.sessions.recordResult(peer.sessionId, actorKey, ack)
          if (outcome.ok && command.type === 'mediaStatus' && peer.role === 'screen') mediaStatuses.set(peer.sessionId, command.payload)
          acknowledge(ack)
          if (outcome.ok) sendState(peer.sessionId)
        }).catch(() => acknowledge(ackBad('INTERNAL', context.stores.sessions.get(peer.sessionId)?.revision ?? 0)))
        queues.set(queueKey, task.then(() => undefined, () => undefined))
      })
      socket.on('disconnect', () => {
        peers.delete(socket.id)
        if (peer.role !== 'player' && ![...peers.values()].some(item => item.sessionId === peer.sessionId && item.role === peer.role)) {
          const current = context.stores.sessions.get(peer.sessionId)
          if (current && !current.paused && current.phase !== 'FINISHED') {
            context.stores.sessions.save(pause(current), current.revision)
          }
        }
        sendState(peer.sessionId)
      })
    })
  }
}

export { noPresence }
