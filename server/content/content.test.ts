import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { csvToDraft, createPlayablePackSource } from './index.js'
import type { Stores } from '../db/stores.js'

test('template CSV previews as 36 editable draft cells', async () => {
  const csv = await readFile(new URL('../../examples/template.csv', import.meta.url), 'utf8')
  const preview = csvToDraft(csv, 'Шаблон')
  assert.equal(preview.questionCount, 36)
  assert.deepEqual(preview.issues, [])
  assert.equal(preview.pack?.rounds[0].topics.length, 6)
  assert.equal(preview.pack?.rounds[0].topics[0].questions.length, 6)
})

test('CSV reports malformed rows and non-contiguous slots', () => {
  const csv = [
    'round;topic;slot;points;type;prompt;media;answer;event;note',
    'Round;Topic;1;100;text;Q1;;A;normal;',
    'Round;Topic;3;300;text;Q3;;A;normal;',
  ].join('\n')
  const preview = csvToDraft(csv)
  assert.equal(preview.pack, null)
  assert.ok(preview.issues.some(issue => issue.field?.includes('slot')))
})

test('playable pack source rejects drafts that are not ready to play', async () => {
  const draft = csvToDraft([
    'round;topic;slot;points;type;prompt;media;answer;event;note',
    'Round;Topic;1;100;text;Q;;A;normal;',
  ].join('\n')).pack!
  const stores = { packs: { get: () => draft } } as unknown as Stores
  const source = createPlayablePackSource(stores)
  assert.deepEqual(await source.loadPlayablePack(draft.id), draft)

  draft.rounds[0].topics[0].questions[0].answer = ''
  assert.equal(await source.loadPlayablePack(draft.id), null)
})
