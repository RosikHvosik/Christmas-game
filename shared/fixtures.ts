import { defaultSettings, phaseSchema } from './commands.js'
import type { Ack, HostAction, Phase, Role } from './commands.js'
import type { Board, GameState, GameTransport, HostView, Views } from './game.js'
import { playablePackSchema } from './pack.js'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const fixtureIds = { session: id(1), anya: id(2), boris: id(3), window: id(4), reading: id(5) }
const { session, anya, boris, window, reading } = fixtureIds
export const phases = phaseSchema.options
export const demoPack = playablePackSchema.parse({
  id: id(10),
  version: 1,
  name: 'Проверочная партия',
  rounds: [
    {
      id: id(11), name: 'Разминка',
      topics: [{
        id: id(12), name: 'Календарь',
        questions: [
          { id: id(13), points: 200, type: 'text', prompt: 'Сколько месяцев имеют 31 день?', answer: 'Семь', note: 'Можно принять цифру 7', event: 'normal', mediaId: null },
          { id: id(14), points: 300, type: 'text', prompt: 'Какой месяц идёт после декабря?', answer: 'Январь', event: 'cat', mediaId: null },
          { id: id(15), points: 400, type: 'text', prompt: 'Сколько дней в високосном году?', answer: '366', event: 'bonus', mediaId: null },
        ],
      }],
    },
    {
      id: id(16), name: 'Второй раунд',
      topics: [{
        id: id(17), name: 'Музыка',
        questions: [
          { id: id(18), points: 300, type: 'text', prompt: 'Сколько струн у классической скрипки?', answer: 'Четыре', event: 'auction', mediaId: null },
        ],
      }],
    },
  ],
})
export function fixtureGame(): GameState {
  return {
    sessionId: session, joinCode: '123456', pack: structuredClone(demoPack), settings: { ...defaultSettings },
    revision: 0, phase: 'LOBBY', paused: false, roundIndex: 0, boardPage: { row: 0, col: 0 },
    chooserId: null, closedQuestionIds: [], scores: { [anya]: 0, [boris]: 0 }, attempt: null, undo: null,
  }
}

export const scenarios = [...phases, 'BLOCKED', 'TIMER_EXPIRED', 'TIMER_PAUSED', 'AUCTION_LOCKED', 'WAITING'] as const
export type Scenario = typeof scenarios[number]
const actions: Record<Phase, HostAction[]> = {
  LOBBY: ['start', 'admit', 'configure'],
  BOARD: ['select', 'setChooser', 'adjust', 'configure', 'finish'],
  AUCTION: ['setBid'],
  TRANSFER: ['transfer', 'fallbackNormal'],
  READING: ['open', 'skip', 'clearFalseStarts'],
  OPEN: ['skip', 'clearFalseStarts'],
  LOCKED: ['judge', 'resetLock', 'addTime', 'pauseTimer'],
  REVEAL: ['close', 'undo'],
  ROUND_END: ['nextRound', 'finish'],
  FINISHED: [],
}

export function fixtureViews(scenario: Scenario, now = Date.now()): Views {
  const phase: Phase = scenario === 'BLOCKED' ? 'OPEN'
    : scenario === 'WAITING' ? 'BOARD'
    : scenario === 'AUCTION_LOCKED' || scenario === 'TIMER_EXPIRED' || scenario === 'TIMER_PAUSED' ? 'LOCKED'
    : scenario
  const auction = phase === 'AUCTION' || scenario === 'AUCTION_LOCKED'
  const roundIndex = auction ? 1 : 0
  const round = demoPack.rounds[roundIndex]
  const topic = round.topics[0]
  const question = topic.questions[phase === 'TRANSFER' ? 1 : 0]
  const closed = phase === 'ROUND_END' || phase === 'FINISHED'
  const board: Board = {
    page: { row: 0, col: 0 }, rows: round.topics.length, cols: topic.questions.length,
    topics: round.topics.map(t => ({
      id: t.id, name: t.name,
      cells: t.questions.map(q => ({ id: q.id, points: closed ? null : q.points, status: closed ? 'closed' : 'available' })),
    })),
  }
  const scores = [
    { playerId: anya, name: 'Аня', points: auction ? 800 : closed ? 1000 : 0 },
    { playerId: boris, name: 'Борис', points: closed ? 100 : 0 },
  ]
  const base = {
    sessionId: session, revision: scenarios.indexOf(scenario), phase, paused: scenario === 'TIMER_PAUSED',
    connected: { host: true, screen: true, playerIds: [anya, boris] },
    round: { id: round.id, name: round.name, index: roundIndex, total: demoPack.rounds.length, kind: round.kind },
    chooserId: phase === 'LOBBY' ? null : auction ? boris : anya,
    responderId: phase === 'LOCKED' ? anya : null,
    scores, serverNowMs: now,
    timer: phase !== 'LOCKED' ? null : scenario === 'TIMER_PAUSED' ? { remainingMs: 5000 }
      : { deadlineMs: now + (scenario === 'TIMER_EXPIRED' ? -1000 : 15000) },
  }
  const showing = ['READING', 'OPEN', 'LOCKED', 'REVEAL'].includes(phase)
  const material = {
    id: question.id, points: question.points, event: question.event,
    type: question.type, topic: topic.name, prompt: question.prompt, mediaUrl: null,
    textPage: 0, textPageCount: 1, zoom: false, audio: { action: 'pause' as const, sequence: 0 },
  }
  const blockedUntilMs = scenario === 'BLOCKED' ? now + 2000 : null
  const correctDelta = scenario === 'AUCTION_LOCKED' ? 700 : question.points
  const host: HostView = {
    ...base, role: 'host', board,
    question: showing || ['AUCTION', 'TRANSFER'].includes(phase) ? { ...material, answer: question.answer, note: question.note } : null,
    auction: auction ? {
      topic: topic.name, startingAmount: question.points,
      recipientId: phase === 'LOCKED' ? anya : null, bidAmount: phase === 'LOCKED' ? 700 : null,
      answerStarted: phase === 'LOCKED', bounds: { [anya]: { min: 301, max: 800 }, [boris]: { min: 300, max: 300 } },
    } : null,
    recipientId: scenario === 'AUCTION_LOCKED' ? anya : null,
    eligibleIds: auction ? (phase === 'LOCKED' ? [anya] : []) : [anya, boris],
    allowedActions: scenario === 'TIMER_PAUSED' ? ['resume', 'judge'] : [...actions[phase]],
    journal: [], pendingPlayers: scenario === 'WAITING' ? [{ id: id(21), name: 'Вика', admitted: false }] : [],
    settings: { ...defaultSettings, falseStartSeconds: scenario === 'BLOCKED' ? 2 : 1 },
    falseStarts: blockedUntilMs === null ? [] : [{ playerId: anya, blockedUntilMs }],
    judging: phase === 'LOCKED' ? { correctDelta, wrongDelta: -correctDelta } : null,
    mediaStatus: null,
  }
  return {
    host,
    screen: {
      ...base, role: 'screen', board: phase === 'BOARD' ? board : null,
      question: showing ? { ...material, ...(phase === 'REVEAL' && { answer: question.answer }) } : null,
      auction: phase === 'AUCTION' ? { topic: topic.name, startingAmount: question.points } : null,
      revealDeltas: [],
      join: phase === 'LOBBY' ? { code: '123456', url: '/play?code=123456' } : null,
    },
    player: scenario === 'WAITING' ? { role: 'player', playerId: id(21), sessionId: session, revision: base.revision, admitted: false }
      : {
        ...base, role: 'player', playerId: anya, name: 'Аня', admitted: true,
        canBuzz: phase === 'OPEN', windowId: phase === 'OPEN' ? window : null,
        readingId: phase === 'READING' ? reading : null, blockedUntilMs,
        race: blockedUntilMs ? 'early' : phase === 'LOCKED' ? 'won' : 'idle',
      },
  }
}

export function createMockTransport<R extends Role>(role: R, initial: Scenario = 'LOBBY'): GameTransport<R> & {
  show(scenario: Scenario): void
} {
  let view = fixtureViews(initial)[role]
  let connected = true
  const states = new Set<(state: Views[R]) => void>()
  const connections = new Set<(connected: boolean) => void>()
  type Presence = Views['host']['connected']
  const presences = new Set<(presence: Presence) => void>()
  return {
    subscribe(listener) {
      if (!connected) return () => {}
      states.add(listener)
      listener(structuredClone(view))
      return () => { states.delete(listener) }
    },
    subscribePresence(listener) {
      if (!connected) return () => {}
      presences.add(listener)
      if ('connected' in view) listener(structuredClone(view.connected))
      return () => { presences.delete(listener) }
    },
    subscribeConnection(listener) {
      if (connected) connections.add(listener)
      listener(connected)
      return () => { connections.delete(listener) }
    },
    async send(command): Promise<Ack> {
      return { id: command.id, revision: view.revision, ok: false,
        code: connected ? 'MOCK_READ_ONLY' : 'DISCONNECTED',
        message: connected ? 'В демонстрации этап выбирается вручную' : 'Нет связи' }
    },
    show(scenario) {
      if (!connected) return
      view = fixtureViews(scenario)[role]
      for (const listener of states) listener(structuredClone(view))
      if ('connected' in view) {
        for (const listener of presences) listener(structuredClone(view.connected))
      }
    },
    close() {
      connected = false
      for (const listener of connections) listener(false)
      connections.clear()
      presences.clear()
      states.clear()
    },
  }
}
