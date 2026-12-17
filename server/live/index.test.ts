import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fixtureGame, fixtureIds } from '../../shared/fixtures.js'
import type { Presence, Player } from '../../shared/game.js'
import { authorizeMedia, projectGameView } from './index.js'
import type { ModuleContext } from '../main.js'

const connected: Presence = { host: true, screen: true, playerIds: [fixtureIds.anya, fixtureIds.boris] }
const players: Player[] = [
  { id: fixtureIds.anya, name: 'Аня', admitted: true },
  { id: fixtureIds.boris, name: 'Борис', admitted: false },
]

test('role projections keep answers private and give pending players only WaitingView', () => {
  const game = fixtureGame()
  const question = game.pack.rounds[0].topics[0].questions[0]
  game.phase = 'OPEN'
  game.attempt = {
    questionId: question.id, event: question.event, recipientId: null, responderId: null,
    excludedIds: [], readingId: fixtureIds.reading, windowId: fixtureIds.window, earlyPlayerIds: [],
    blockedUntilMs: {}, auction: null, timer: null, textPage: 0, zoom: false,
    audio: { action: 'pause', sequence: 0 },
  }
  const screen = projectGameView(game, 'screen', players, connected, 10_000)
  const host = projectGameView(game, 'host', players, connected, 10_000)
  const publicPlayer = projectGameView(game, 'player', players, connected, 10_000, undefined, undefined, players[0])
  const waiting = projectGameView(game, 'player', players, connected, 10_000, undefined, undefined, players[1])
  assert.equal(screen.role, 'screen')
  assert.equal('answer' in (screen.question ?? {}), false)
  assert.equal(host.role, 'host')
  assert.equal(host.question?.answer, question.answer)
  assert.equal('answer' in (publicPlayer as object), false)
  assert.equal(waiting.role, 'player')
})

test('media authorization is phase and role scoped', () => {
  const game = fixtureGame()
  const q = game.pack.rounds[0].topics[0].questions[0]
  q.type = 'image'
  q.mediaId = '00000000-0000-4000-8000-000000000777'
  game.phase = 'OPEN'
  game.attempt = {
    questionId: q.id, event: q.event, recipientId: null, responderId: null,
    excludedIds: [], readingId: fixtureIds.reading, windowId: fixtureIds.window, earlyPlayerIds: [],
    blockedUntilMs: {}, auction: null, timer: null, textPage: 0, zoom: false,
    audio: { action: 'pause', sequence: 0 },
  }
  const token = 'screen-token'
  const hash = createHash('sha256').update(token).digest('hex')
  const context = {
    stores: {
      access: { get: (candidate: string) => candidate === hash ? { hash, sessionId: game.sessionId, kind: 'device', role: 'screen', playerId: null, expiresAtMs: null } : null },
      sessions: { get: () => game, players: () => players },
    },
  } as unknown as ModuleContext
  assert.equal(authorizeMedia(context, token, q.mediaId), true)
  game.phase = 'AUCTION'
  assert.equal(authorizeMedia(context, token, q.mediaId), false)
  assert.equal(authorizeMedia(context, token, '00000000-0000-4000-8000-000000000778'), false)
})
