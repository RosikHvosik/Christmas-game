import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { ackSchema, commandSchema, settingsSchema } from '../shared/commands.js'
import { createMockTransport, fixtureGame, fixtureIds, fixtureViews, scenarios } from '../shared/fixtures.js'
import { playablePackSchema } from '../shared/pack.js'
import { openDatabase } from '../server/db/index.js'

test('схемы команд проверяют ставки, UUID и независимое отключение интервалов', () => {
  const command = { id: fixtureIds.window, revision: 0, type: 'setBid', payload: { playerId: fixtureIds.anya, amount: 700 } }
  assert.equal(commandSchema.safeParse(command).success, true)
  assert.equal(commandSchema.safeParse({ ...command, id: 'bad' }).success, false)
  assert.equal(commandSchema.safeParse({ ...command, payload: { ...command.payload, amount: 7.5 } }).success, false)
  assert.equal(settingsSchema.safeParse({ penaltyEnabled: true, answerSeconds: 0, falseStartSeconds: 0 }).success, true)
  assert.equal(settingsSchema.safeParse({ penaltyEnabled: true, answerSeconds: 4 }).success, false)
  assert.equal(settingsSchema.safeParse({ penaltyEnabled: true, falseStartSeconds: 6 }).success, false)
})

test('пакет поддерживает разные поля раундов и проверяет форму внутри раунда', () => {
  const { pack } = fixtureGame()
  assert.deepEqual(pack.rounds.map(round => round.topics[0].questions.length), [3, 1])
  const inconsistent = { ...pack.rounds[0].topics[0], id: fixtureIds.reading, name: 'Другая', questions: [] }
  pack.rounds[0].topics.push(inconsistent)
  assert.equal(playablePackSchema.safeParse(pack).success, false)
})

test('публичные снимки скрывают ответ до раскрытия, заметку и материал торгов', async () => {
  for (const scenario of scenarios) {
    const { player, screen } = fixtureViews(scenario, 100_000)
    const json = JSON.stringify(screen)
    assert.equal(json.includes('"note"'), false)
    assert.equal(JSON.stringify(player).includes('"answer"'), false)
    assert.equal(/"answer"/.test(json), scenario === 'REVEAL')
    if (scenario === 'AUCTION') assert.equal(screen.question, null)
  }
  assert.equal(fixtureViews('BLOCKED', 100_000).host.falseStarts[0].blockedUntilMs, 102_000)
  assert.equal(fixtureViews('TIMER_EXPIRED', 100_000).screen.timer?.deadlineMs, 99_000)
  assert.deepEqual(fixtureViews('AUCTION_LOCKED').host.judging, { correctDelta: 700, wrongDelta: -700 })
  const transport = createMockTransport('player')
  const states: number[] = []
  transport.subscribe(view => states.push(view.revision))
  transport.show('BLOCKED')
  assert.equal(states.length, 2)
  transport.close()
  const ack = await transport.send({ id: fixtureIds.reading, revision: 0, type: 'buzz', payload: { windowId: fixtureIds.window } })
  assert.equal(ackSchema.parse(ack).ok, false)
})

test('миграции, версия пакета и атомарное сохранение переживают повторное открытие', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Викторина тест '))
  const filename = join(dir, 'игра.sqlite')
  const migrations = resolve('server/migrations')
  const state = fixtureGame()
  const ack = { id: fixtureIds.reading, revision: 1, ok: true } as const
  const database = openDatabase(filename, migrations)
  const { stores } = database
  try {
    stores.packs.create(state.pack)
    assert.equal(stores.packs.replace({ ...state.pack, name: 'Готовый пакет' }, 1), true)
    assert.equal(stores.packs.replace(state.pack, 1), false)
    stores.sessions.createCurrent(state)
    assert.throws(() => stores.transaction(() => {
      stores.sessions.save({ ...state, revision: 1 }, 0)
      stores.sessions.recordResult(state.sessionId, 'host', ack)
      throw new Error('rollback')
    }), /rollback/)
    assert.equal(stores.sessions.current()?.revision, 0)
    assert.equal(stores.sessions.result(state.sessionId, 'host', ack.id), null)
    stores.transaction(() => {
      assert.equal(stores.sessions.save({ ...state, revision: 1 }, 0), true)
      stores.sessions.recordResult(state.sessionId, 'host', ack)
    })
  } finally {
    database.close()
    try {
      const reopened = openDatabase(filename, migrations)
      try {
        assert.equal(reopened.stores.sessions.current()?.revision, 1)
        assert.deepEqual(reopened.stores.sessions.result(state.sessionId, 'host', ack.id), ack)
        assert.equal(reopened.stores.packs.get(state.pack.id)?.version, 2)
        assert.equal(reopened.stores.sessions.current()?.pack.name, state.pack.name)
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
