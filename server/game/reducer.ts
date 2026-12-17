import type { Command, HostAction } from '../../shared/commands.js'
import { BOARD_PAGE_SIZE } from '../../shared/game.js'
import type { Actor, GameFrame, GameState, ReduceContext, ReduceResult, ScoreEntry } from '../../shared/game.js'
import type { Question } from '../../shared/pack.js'

type HostCommand = Exclude<Command, { type: 'buzz' | 'earlyPress' | 'mediaStatus' }>

const reject = (code: string, message?: string): ReduceResult => ({ ok: false, code, message })
const questionFor = (state: GameState, questionId: string): Question | null => {
  for (const topic of state.pack.rounds[state.roundIndex]?.topics ?? []) {
    const question = topic.questions.find(item => item.id === questionId)
    if (question) return question
  }
  return null
}
const allQuestions = (state: GameState) => state.pack.rounds[state.roundIndex]?.topics.flatMap(topic => topic.questions) ?? []
const activeQuestion = (state: GameState) => state.attempt && questionFor(state, state.attempt.questionId)
const frame = (state: GameState): GameFrame => ({
  phase: state.phase, paused: state.paused, roundIndex: state.roundIndex, boardPage: state.boardPage,
  chooserId: state.chooserId, closedQuestionIds: [...state.closedQuestionIds], scores: { ...state.scores },
  attempt: state.attempt ? structuredClone(state.attempt) : null,
})
const scoreEntry = (context: ReduceContext, playerId: string, questionId: string | null, delta: number, reason: string): ScoreEntry => ({
  id: context.newId(), playerId, questionId, delta, reason, atMs: context.nowMs,
})
const connectedPlayers = (context: ReduceContext) => context.players.filter(player => player.admitted && context.connected.playerIds.includes(player.id))
const errorCode = 'INVALID_TRANSITION'

export function judging(state: GameState): { correctDelta: number; wrongDelta: number } | null {
  if (state.phase !== 'LOCKED') return null
  const question = activeQuestion(state)
  if (!question || !state.attempt) return null
  const amount = state.attempt.auction?.bidAmount ?? question.points
  const isBonus = state.attempt.event === 'bonus'
  return { correctDelta: amount * (isBonus ? 2 : 1), wrongDelta: state.settings.penaltyEnabled && !isBonus ? -amount : 0 }
}

export function allowedActions(state: GameState, actor: Actor, context: ReduceContext): HostAction[] {
  if (actor.role !== 'host') return []
  if (state.paused) return context.connected.host && context.connected.screen ? ['resume'] : []
  const byPhase: Partial<Record<GameState['phase'], HostAction[]>> = {
    LOBBY: ['start', 'admit', 'configure'],
    BOARD: ['select', 'setChooser', 'adjust', 'configure', 'finish', 'admit', 'boardPage'],
    AUCTION: ['setBid'],
    TRANSFER: ['transfer', 'fallbackNormal'],
    READING: ['open', 'skip', 'clearFalseStarts', 'textPage', 'zoom', 'audio'],
    OPEN: ['skip', 'clearFalseStarts', 'textPage', 'zoom', 'audio'],
    LOCKED: ['judge', 'resetLock', 'textPage', 'zoom'],
    REVEAL: ['close'],
    ROUND_END: ['nextRound', 'finish'],
    FINISHED: [],
  }
  const actions = [...(byPhase[state.phase] ?? [])]
  if (state.undo && (state.phase === 'READING' || state.phase === 'REVEAL')) actions.push('undo')
  if (state.phase === 'LOCKED' && state.attempt?.event === 'cat') actions.push('skip')
  if (state.phase !== 'FINISHED') actions.push('recoveryCode')
  if (state.phase === 'ROUND_END' && state.roundIndex + 1 >= state.pack.rounds.length) actions.splice(actions.indexOf('nextRound'), 1)
  if (state.phase === 'READING' && state.attempt?.recipientId) {
    actions.splice(actions.indexOf('open'), 1)
    actions.push('callRecipient')
    if (state.attempt.auction && !state.attempt.auction.answerStarted) actions.push('setBid')
  }
  if (state.phase === 'LOCKED' && state.attempt?.timer) {
    if (state.attempt.timer.deadlineMs !== undefined) actions.push('pauseTimer')
    if (state.attempt.timer.remainingMs !== undefined) actions.push('resumeTimer')
    actions.push('addTime')
  }
  if (state.phase === 'LOCKED' && !context.connected.host) return []
  return actions
}

export const reduceGame = (state: GameState, command: Command, actor: Actor, context: ReduceContext): ReduceResult => {
  if (command.type !== 'buzz' && command.type !== 'earlyPress' && command.type !== 'mediaStatus' && command.revision !== state.revision) return reject('STALE_REVISION')
  if (actor.role === 'player') return reducePlayer(state, command, actor, context)
  if (actor.role !== 'host' && command.type !== 'mediaStatus') return reject('FORBIDDEN')
  if (command.type === 'mediaStatus') {
    if (actor.role !== 'screen' || activeQuestion(state)?.type !== 'audio' || state.attempt?.questionId !== command.payload.questionId) return reject('FORBIDDEN')
    return { ok: true, state, entries: [] }
  }
  if (!allowedActions(state, actor, context).includes(command.type as HostAction)) return reject(errorCode)
  return reduceHost(state, command as HostCommand, context)
}

function reducePlayer(state: GameState, command: Command, actor: Actor, context: ReduceContext): ReduceResult {
  if (!actor.playerId || !context.players.some(player => player.id === actor.playerId && player.admitted)) return reject('NOT_ADMITTED')
  if (state.paused) return reject('PAUSED')
  if (command.type === 'earlyPress' && state.phase === 'READING' && state.attempt?.readingId === command.payload.readingId) {
    if (state.attempt.recipientId || state.attempt.auction || state.attempt.excludedIds.includes(actor.playerId)) return reject(errorCode)
    const attempt = structuredClone(state.attempt)
    if (['normal', 'bonus'].includes(state.attempt.event) && !state.attempt.auction && !attempt.earlyPlayerIds.includes(actor.playerId)) {
      attempt.earlyPlayerIds.push(actor.playerId)
    }
    return { ok: true, state: { ...state, attempt }, entries: [] }
  }
  if (command.type === 'buzz' && state.phase === 'OPEN' && state.attempt?.windowId === command.payload.windowId) {
    if (!context.connected.playerIds.includes(actor.playerId)) return reject('DISCONNECTED')
    if ((state.attempt.auction || state.attempt.recipientId) && actor.playerId !== state.attempt.recipientId) return reject('NOT_RECIPIENT')
    if ((state.attempt.blockedUntilMs[actor.playerId] ?? 0) > context.nowMs) return reject('FALSE_START_BLOCKED')
    if (state.attempt.excludedIds.includes(actor.playerId)) return reject('ALREADY_ANSWERED')
    const attempt = { ...structuredClone(state.attempt), responderId: actor.playerId, timer: state.settings.answerSeconds ? { deadlineMs: context.nowMs + state.settings.answerSeconds * 1000 } : null }
    return success(state, { phase: 'LOCKED', attempt: { ...attempt, audio: { ...attempt.audio, action: 'pause' } } }, [])
  }
  return reject('FORBIDDEN')
}

function reduceHost(state: GameState, command: HostCommand, context: ReduceContext): ReduceResult {
  switch (command.type) {
    case 'start':
      if (!state.pack.rounds.length || !state.scores[command.payload.chooserId] && !context.players.some(p => p.id === command.payload.chooserId && p.admitted)) return reject(errorCode)
      const scores = { ...Object.fromEntries(context.players.filter(p => p.admitted).map(p => [p.id, 0])), ...state.scores }
      return success(state, { phase: 'BOARD', chooserId: command.payload.chooserId, scores }, [])
    case 'admit': {
      const player = context.players.find(item => item.id === command.payload.playerId)
      if (!player || player.admitted || state.phase !== 'LOBBY' && state.phase !== 'BOARD') return reject(errorCode)
      return success(state, { scores: { ...state.scores, [player.id]: state.scores[player.id] ?? 0 } }, [])
    }
    case 'setChooser':
      if (!state.scores[command.payload.playerId] && !context.players.some(p => p.id === command.payload.playerId && p.admitted)) return reject(errorCode)
      return success(state, { chooserId: command.payload.playerId }, [])
    case 'select': return selectQuestion(state, command.payload.questionId, context)
    case 'transfer': {
      if (!state.attempt || activeQuestion(state)?.event !== 'cat' || !connectedPlayers(context).some(p => p.id === command.payload.playerId && p.id !== state.chooserId)) return reject(errorCode)
      return success(state, { phase: 'READING', attempt: { ...state.attempt, recipientId: command.payload.playerId, readingId: context.newId(), windowId: null, responderId: null, timer: null, blockedUntilMs: {}, earlyPlayerIds: [] } }, [])
    }
    case 'fallbackNormal':
      if (!state.attempt || activeQuestion(state)?.event !== 'cat') return reject(errorCode)
      return success(state, { phase: 'READING', attempt: { ...state.attempt, event: 'normal', readingId: context.newId() } }, [])
    case 'open': {
      if (!state.attempt || state.attempt.recipientId || state.attempt.auction) return reject(errorCode)
      const earlyPlayerIds = [...state.attempt.earlyPlayerIds]
      const attempt: NonNullable<GameState['attempt']> = { ...structuredClone(state.attempt), readingId: null, windowId: context.newId(), blockedUntilMs: {} }
      for (const playerId of earlyPlayerIds) if (state.settings.falseStartSeconds) attempt.blockedUntilMs[playerId] = context.nowMs + state.settings.falseStartSeconds * 1000
      return success(state, { phase: 'OPEN', attempt, undo: null }, [])
    }
    case 'callRecipient':
      if (state.phase !== 'READING' || !state.attempt?.recipientId) return reject(errorCode)
      return success(state, { phase: 'LOCKED', attempt: { ...state.attempt, responderId: state.attempt.recipientId, audio: { ...state.attempt.audio, action: 'pause' }, auction: state.attempt.auction ? { ...state.attempt.auction, answerStarted: true } : null, timer: state.settings.answerSeconds ? { deadlineMs: context.nowMs + state.settings.answerSeconds * 1000 } : null } }, [])
    case 'setBid': return setBid(state, command.payload.playerId, command.payload.amount, context)
    case 'judge': return judge(state, command.payload.correct, context)
    case 'undo': return undo(state, context)
    case 'skip':
      if (state.phase !== 'READING' && state.phase !== 'OPEN' &&
          !(state.phase === 'LOCKED' && state.attempt?.event === 'cat')) return reject(errorCode)
      if (state.attempt?.auction && state.attempt.recipientId) {
        const amount = state.attempt.auction.bidAmount ?? state.attempt.auction.startingAmount
        const delta = state.settings.penaltyEnabled ? -amount : 0
        const entry = scoreEntry(context, state.attempt.recipientId, state.attempt.questionId, delta, 'wrong')
        return success(state, {
          phase: 'REVEAL',
          attempt: { ...state.attempt, responderId: null, timer: null },
          scores: { ...state.scores, [entry.playerId]: (state.scores[entry.playerId] ?? 0) + delta },
          undo: { frame: frame(state), entries: [entry] },
        }, [entry])
      }
      return success(state, { phase: 'REVEAL', attempt: state.attempt ? { ...state.attempt, responderId: null, timer: null } : null }, [])
    case 'resetLock':
      if (!state.attempt || state.phase !== 'LOCKED') return reject(errorCode)
      return success(state, { phase: 'READING', attempt: { ...state.attempt, responderId: null, timer: null, windowId: null, readingId: context.newId() } }, [])
    case 'close': {
      if (!state.attempt) return reject(errorCode)
      const closedQuestionIds = state.closedQuestionIds.includes(state.attempt.questionId) ? state.closedQuestionIds : [...state.closedQuestionIds, state.attempt.questionId]
      const roundComplete = allQuestions(state).every(item => closedQuestionIds.includes(item.id))
      return success(state, { phase: roundComplete ? 'ROUND_END' : 'BOARD', attempt: null, closedQuestionIds, undo: null }, [])
    }
    case 'nextRound':
      if (state.roundIndex + 1 >= state.pack.rounds.length) return reject(errorCode)
      return success(state, { phase: 'BOARD', roundIndex: state.roundIndex + 1, boardPage: { row: 0, col: 0 }, chooserId: state.chooserId, closedQuestionIds: [], attempt: null }, [])
    case 'finish': return success(state, { phase: 'FINISHED' }, [])
    case 'adjust': {
      const entry = scoreEntry(context, command.payload.playerId, state.attempt?.questionId ?? null, command.payload.delta, command.payload.reason)
      if (!(command.payload.playerId in state.scores)) return reject(errorCode)
      return success(state, { scores: { ...state.scores, [entry.playerId]: state.scores[entry.playerId] + entry.delta } }, [entry])
    }
    case 'configure': return success(state, { settings: { ...state.settings, ...command.payload } }, [])
    case 'clearFalseStarts':
      if (!state.attempt) return reject(errorCode)
      return success(state, { attempt: { ...state.attempt, blockedUntilMs: {}, earlyPlayerIds: [] } }, [])
    case 'pauseTimer': return updateTimer(state, context, true)
    case 'resumeTimer': return updateTimer(state, context, false)
    case 'addTime': return addTime(state, context)
    case 'resume': return success(state, { paused: false }, [])
    case 'boardPage': {
      const { row, col } = command.payload
      const topics = state.pack.rounds[state.roundIndex]?.topics ?? []
      const cols = Math.max(0, ...topics.map(topic => topic.questions.length))
      if (row * BOARD_PAGE_SIZE >= topics.length || col * BOARD_PAGE_SIZE >= cols) return reject(errorCode)
      return success(state, { boardPage: command.payload }, [])
    }
    case 'textPage':
      if (!state.attempt || command.payload.index >= (activeQuestion(state)?.prompt.split('\n\n').length ?? 0)) return reject(errorCode)
      return success(state, { attempt: { ...state.attempt, textPage: command.payload.index } }, [])
    case 'zoom':
      if (!state.attempt) return reject(errorCode)
      return success(state, { attempt: { ...state.attempt, zoom: command.payload.enabled } }, [])
    case 'audio':
      if (!state.attempt) return reject(errorCode)
      return success(state, { attempt: { ...state.attempt, audio: { action: command.payload.action, sequence: state.attempt.audio.sequence + 1 } } }, [])
    case 'recoveryCode': return success(state, {}, [])
  }
}

function selectQuestion(state: GameState, questionId: string, context: ReduceContext): ReduceResult {
  if (state.phase !== 'BOARD' || state.closedQuestionIds.includes(questionId)) return reject('QUESTION_CLOSED')
  const question = questionFor(state, questionId)
  if (!question) return reject('QUESTION_NOT_FOUND')
  const attempt = {
    questionId, event: question.event, recipientId: null, responderId: null, excludedIds: [],
    readingId: question.event === 'auction' ? null : context.newId(), windowId: null,
    earlyPlayerIds: [], blockedUntilMs: {}, auction: question.event === 'auction' ? { startingAmount: question.points, recipientId: null, bidAmount: null, answerStarted: false } : null,
    timer: null, textPage: 0, zoom: false, audio: { action: 'pause' as const, sequence: 0 },
  }
  return success(state, { phase: question.event === 'auction' ? 'AUCTION' : question.event === 'cat' ? 'TRANSFER' : 'READING', attempt }, [])
}

function setBid(state: GameState, playerId: string, amount: number, context: ReduceContext): ReduceResult {
  const question = activeQuestion(state)
  const auction = state.attempt?.auction
  if (!auction || !question || (state.phase !== 'AUCTION' && (state.phase !== 'READING' || auction.answerStarted)) ||
      !context.players.some(p => p.id === playerId && p.admitted)) return reject(errorCode)
  const min = playerId === state.chooserId ? auction.startingAmount : auction.startingAmount + 1
  const max = Math.max(state.scores[playerId] ?? 0, auction.startingAmount)
  if (amount < min || amount > max) return reject('BID_OUT_OF_RANGE')
  return success(state, { phase: 'READING', attempt: { ...state.attempt!, recipientId: playerId, auction: { ...auction, recipientId: playerId, bidAmount: amount }, readingId: null } }, [])
}

function judge(state: GameState, correct: boolean, context: ReduceContext): ReduceResult {
  if (state.phase !== 'LOCKED' || !state.attempt?.responderId) return reject(errorCode)
  const deltas = judging(state)!
  const playerId = state.attempt.responderId
  const delta = correct ? deltas.correctDelta : deltas.wrongDelta
  const entry = scoreEntry(context, playerId, state.attempt.questionId, delta, correct ? 'correct' : 'wrong')
  const scores = { ...state.scores, [playerId]: (state.scores[playerId] ?? 0) + delta }
  const attempt = { ...state.attempt, timer: null, responderId: null }
  const undoFrame = frame(state)
  if (undoFrame.attempt?.timer?.deadlineMs !== undefined) {
    undoFrame.attempt.timer = { remainingMs: Math.max(0, undoFrame.attempt.timer.deadlineMs - context.nowMs) }
  }
  const next: GameState = { ...state, phase: 'REVEAL', scores, attempt, undo: { frame: undoFrame, entries: [entry] } }
  if (correct) next.chooserId = playerId
  if (!correct && state.attempt.event !== 'cat' && !state.attempt.auction) {
    attempt.excludedIds = [...attempt.excludedIds, playerId]
    const hasOtherEligible = connectedPlayers(context).some(player => !attempt.excludedIds.includes(player.id))
    next.phase = hasOtherEligible ? 'READING' : 'REVEAL'
    if (hasOtherEligible) {
      attempt.readingId = context.newId()
      attempt.windowId = null
      attempt.earlyPlayerIds = []
      attempt.blockedUntilMs = {}
    }
  }
  return { ok: true, state: { ...next, revision: state.revision + 1 }, entries: [entry] }
}

function undo(state: GameState, context: ReduceContext): ReduceResult {
  if (!state.undo) return reject(errorCode)
  const restored = state.undo.frame
  const entries = state.undo.entries.map(entry => scoreEntry(context, entry.playerId, entry.questionId, -entry.delta, 'undo'))
  return { ok: true, state: { ...state, ...structuredClone(restored), revision: state.revision + 1, undo: null }, entries }
}

function updateTimer(state: GameState, context: ReduceContext, pause: boolean): ReduceResult {
  const timer = state.attempt?.timer
  if (state.phase !== 'LOCKED' || !timer) return reject(errorCode)
  if (pause && timer.deadlineMs !== undefined) return success(state, { attempt: { ...state.attempt!, timer: { remainingMs: Math.max(0, timer.deadlineMs - context.nowMs) } } }, [])
  if (!pause && timer.remainingMs !== undefined) return success(state, { attempt: { ...state.attempt!, timer: { deadlineMs: context.nowMs + timer.remainingMs } } }, [])
  return reject(errorCode)
}

function addTime(state: GameState, context: ReduceContext): ReduceResult {
  const timer = state.attempt?.timer
  if (!timer || state.phase !== 'LOCKED') return reject(errorCode)
  if (timer.deadlineMs !== undefined) return success(state, { attempt: { ...state.attempt!, timer: { deadlineMs: Math.max(context.nowMs, timer.deadlineMs) + 10_000 } } }, [])
  return success(state, { attempt: { ...state.attempt!, timer: { remainingMs: timer.remainingMs + 10_000 } } }, [])
}

function success(state: GameState, patch: Partial<GameState>, entries: ScoreEntry[]): ReduceResult {
  return { ok: true, state: { ...state, ...patch, revision: state.revision + 1 }, entries }
}
