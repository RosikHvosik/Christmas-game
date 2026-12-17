import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'csv-parse/sync'
import { strFromU8, unzipSync } from 'fflate'
import { csvColumns, csvRowSchema, playablePackSchema } from '../shared/pack.js'

function validateExample(csv: string, entries: Record<string, Uint8Array>) {
  const parsed: string[][] = parse(csv, { bom: true, delimiter: ';', skip_empty_lines: true })
  assert.deepEqual(parsed.shift(), [...csvColumns])
  const rounds = new Map<string, Map<string, Map<number, ReturnType<typeof csvRowSchema.parse>>>>()
  for (const row of parsed) {
    const cell = csvRowSchema.parse(Object.fromEntries(csvColumns.map((key, index) => [key, row[index]])))
    if (cell.media) assert.ok(entries[cell.media]?.length, cell.media)
    const topics = rounds.get(cell.round) ?? new Map()
    rounds.set(cell.round, topics)
    const slots = topics.get(cell.topic) ?? new Map()
    topics.set(cell.topic, slots)
    assert.equal(slots.has(cell.slot), false)
    slots.set(cell.slot, cell)
  }
  const result = playablePackSchema.parse({
    id: randomUUID(), version: 1, name: 'Пример',
    rounds: [...rounds].map(([name, topics]) => ({
      id: randomUUID(), name,
      topics: [...topics].map(([name, slots]) => ({
        id: randomUUID(), name,
        questions: [...slots].sort(([a], [b]) => a - b).map(([position, cell], index) => {
          assert.equal(position, index + 1)
          return { ...cell, id: randomUUID(), mediaId: cell.media ? randomUUID() : null }
        }),
      })),
    })),
  })
  return result.rounds.flatMap(round => round.topics.flatMap(topic => topic.questions))
}

test('проверка схемами шаблона CSV и ZIP с медиа', () => {
  assert.equal(validateExample(readFileSync('examples/template.csv', 'utf8'), {}).length, 36)
  const archive = unzipSync(readFileSync('examples/demo.zip'))
  const questions = validateExample(strFromU8(archive['questions.csv']), archive)
  assert.equal(questions.length, 4)
  assert.ok(questions.some(q => q.event === 'cat'))
  assert.ok(questions.some(q => q.type === 'audio' && q.event === 'bonus'))
})
