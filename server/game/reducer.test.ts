import test from 'node:test'
import assert from 'node:assert/strict'
import type { Actor, GameState, ReduceContext } from '../../shared/game.js'
import type { Command } from '../../shared/commands.js'
import { fixtureGame, fixtureIds } from '../../shared/fixtures.js'
import { allowedActions, judging, reduceGame } from './reducer.js'

const players = [
  { id: fixtureIds.anya, name: 'Аня', admitted: true },
  { id: fixtureIds.boris, name: 'Борис', admitted: true },
]
const baseContext = (nowMs = 10_000): ReduceContext => ({
  nowMs, players, connected: { host: true, screen: true, playerIds: players.map(player => player.id) },
  newId: (() => { let n = 100; return () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}` })(),
})
const host: Actor = { role: 'host' }
const player = (playerId: string): Actor => ({ role: 'player', playerId })
const command = (state: GameState, type: Command['type'], payload: Record<string, unknown> = {}): Command => ({
  id: '00000000-0000-4000-8000-999999999999', revision: state.revision, type, payload,
} as Command)
function apply(state: GameState, type: Command['type'], payload: Record<string, unknown> = {}, actor = host, context = baseContext()) {
  const result = reduceGame(state, command(state, type, payload), actor, context)
  assert.equal(result.ok, true, result.ok ? '' : `${result.code}: ${result.message ?? ''}`)
  return result.state
}
function selected(state = fixtureGame(), id = '00000000-0000-4000-8000-000000000013') {
  state = apply(state, 'start', { chooserId: fixtureIds.anya })
  if (id.endsWith('000000000018')) state = { ...state, roundIndex: 1, chooserId: fixtureIds.boris, scores: { ...state.scores, [fixtureIds.anya]: 800 } }
  return apply(state, 'select', { questionId: id })
}

test('accepted sequence: false start, intercept, wrong answer, repeat and correct answer', () => {
  let state = selected()
  const readingId = state.attempt!.readingId!
  state = apply(state, 'earlyPress', { readingId }, player(fixtureIds.boris))
  state = apply(state, 'open')
  assert.equal(state.attempt!.blockedUntilMs[fixtureIds.boris], 11_000)
  assert.equal(reduceGame(state, command(state, 'buzz', { windowId: state.attempt!.windowId }), player(fixtureIds.boris), baseContext(10_999)).ok, false)
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.boris), baseContext(11_000))
  state = apply(state, 'judge', { correct: false })
  assert.equal(state.scores[fixtureIds.boris], -200)
  assert.equal(state.phase, 'READING')
  const restored = apply(state, 'undo')
  assert.equal(restored.phase, 'LOCKED')
  assert.equal(restored.attempt?.responderId, fixtureIds.boris)
  assert.equal(restored.scores[fixtureIds.boris], 0)
  state = apply(state, 'open')
  assert.equal(reduceGame(state, command(state, 'undo'), host, baseContext()).ok, false)
  assert.equal(reduceGame(state, command(state, 'buzz', { windowId: state.attempt!.windowId }), player(fixtureIds.boris), baseContext()).ok, false)
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.anya))
  assert.deepEqual(judging(state), { correctDelta: 200, wrongDelta: -200 })
  state = apply(state, 'judge', { correct: true })
  assert.equal(state.scores[fixtureIds.anya], 200)
  assert.equal(state.chooserId, fixtureIds.anya)
})

test('undo restores LOCKED, score and responder; repeated judge is not allowed', () => {
  let state = selected()
  state = apply(state, 'open')
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.anya))
  state = apply(state, 'judge', { correct: true })
  assert.equal(reduceGame(state, command(state, 'judge', { correct: true }), host, baseContext()).ok, false)
  state = apply(state, 'undo')
  assert.equal(state.phase, 'LOCKED')
  assert.equal(state.scores[fixtureIds.anya], 0)
  assert.equal(state.attempt?.responderId, fixtureIds.anya)
})

test('cat can only be transferred to another connected player and has no intercept', () => {
  let state = selected(fixtureGame(), '00000000-0000-4000-8000-000000000014')
  assert.equal(state.phase, 'TRANSFER')
  assert.equal(reduceGame(state, command(state, 'transfer', { playerId: fixtureIds.anya }), host, baseContext()).ok, false)
  state = apply(state, 'transfer', { playerId: fixtureIds.boris })
  state = apply(state, 'callRecipient')
  assert.equal(state.phase, 'LOCKED')
  assert.equal(reduceGame(state, command(state, 'buzz', { windowId: fixtureIds.window }), player(fixtureIds.anya), baseContext()).ok, false)
  const skipped = apply(state, 'skip')
  assert.equal(skipped.phase, 'REVEAL')
  assert.equal(skipped.scores[fixtureIds.boris], 0)
  state = apply(state, 'judge', { correct: true })
  assert.equal(state.phase, 'REVEAL')
})

test('auction bids respect limits, hide material until accepted and disallow intercept', () => {
  let state = selected(fixtureGame(), '00000000-0000-4000-8000-000000000018')
  assert.equal(state.phase, 'AUCTION')
  assert.equal(reduceGame(state, command(state, 'setBid', { playerId: fixtureIds.anya, amount: 900 }), host, baseContext()).ok, false)
  state = apply(state, 'setBid', { playerId: fixtureIds.anya, amount: 700 })
  assert.equal(state.phase, 'READING')
  assert.equal(state.attempt?.auction?.bidAmount, 700)
  assert.equal(judging(state), null)
  state = apply(state, 'callRecipient')
  assert.equal(judging(state)?.correctDelta, 700)
  assert.equal(reduceGame(state, command(state, 'buzz', { windowId: fixtureIds.window }), player(fixtureIds.boris), baseContext()).ok, false)
  state = apply(state, 'judge', { correct: false })
  assert.equal(state.scores[fixtureIds.anya], 100)
})

test('zero score supports negative scores, disabled penalty and bonus multiplier', () => {
  let state = selected()
  state.settings.penaltyEnabled = false
  state = apply(state, 'open')
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.anya))
  assert.deepEqual(judging(state), { correctDelta: 200, wrongDelta: 0 })
  state = apply(state, 'judge', { correct: false })
  assert.equal(state.scores[fixtureIds.anya], 0)
  state = apply(state, 'skip')
  state = apply(state, 'close')
  state = apply(state, 'select', { questionId: '00000000-0000-4000-8000-000000000015' })
  state.settings.penaltyEnabled = true
  state = apply(state, 'open')
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.boris))
  assert.deepEqual(judging(state), { correctDelta: 800, wrongDelta: 0 })
})

test('closed question and stale revision are rejected; round transition keeps scores', () => {
  let state = selected()
  state = apply(state, 'open')
  state = apply(state, 'skip')
  state = apply(state, 'close')
  assert.equal(reduceGame(state, command(state, 'select', { questionId: '00000000-0000-4000-8000-000000000013' }), host, baseContext()).ok, false)
  const stale = { ...command(state, 'select', { questionId: '00000000-0000-4000-8000-000000000014' }), revision: state.revision - 1 }
  assert.equal(reduceGame(state, stale, host, baseContext()).ok, false)
  state = apply(state, 'select', { questionId: '00000000-0000-4000-8000-000000000014' })
  state = apply(state, 'fallbackNormal')
  state = apply(state, 'skip')
  state = apply(state, 'close')
  state = apply(state, 'select', { questionId: '00000000-0000-4000-8000-000000000015' })
  state = apply(state, 'skip')
  state = apply(state, 'close')
  assert.equal(state.phase, 'ROUND_END')
  state = apply(state, 'nextRound')
  assert.equal(state.roundIndex, 1)
  assert.deepEqual(state.closedQuestionIds, [])
  assert.ok(state.scores)
})

test('timer expires without automatic decision; pause and add time retain remaining duration', () => {
  let state = selected()
  state = apply(state, 'open')
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.anya), baseContext(10_000))
  state = apply(state, 'pauseTimer', {}, host, baseContext(30_000))
  assert.deepEqual(state.attempt?.timer, { remainingMs: 0 })
  assert.equal(state.phase, 'LOCKED')
  state = apply(state, 'addTime', {}, host, baseContext(30_000))
  assert.deepEqual(state.attempt?.timer, { remainingMs: 10_000 })
  state = apply(state, 'resumeTimer', {}, host, baseContext(30_000))
  assert.deepEqual(state.attempt?.timer, { deadlineMs: 40_000 })
  assert.ok(allowedActions(state, host, baseContext()).includes('judge'))
})

test('judge after timer reaches zero remains a manual host decision', () => {
  let state = selected()
  state = apply(state, 'open')
  state = apply(state, 'buzz', { windowId: state.attempt!.windowId }, player(fixtureIds.anya), baseContext(0))
  const expiredContext = baseContext(15_000)
  assert.equal(state.phase, 'LOCKED')
  state = apply(state, 'judge', { correct: true }, host, expiredContext)
  assert.equal(state.phase, 'REVEAL')
})
