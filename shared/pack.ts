import { z } from 'zod'

export const idSchema = z.uuid()
export const nameSchema = z.string().trim().min(1)
export const pointsSchema = z.number().int().min(1).max(99_999)
export const materialTypeSchema = z.enum(['text', 'image', 'audio'])
export const eventSchema = z.enum(['normal', 'cat', 'bonus', 'auction'])

const draftQuestion = z.object({
  id: idSchema,
  points: pointsSchema.nullable(),
  type: materialTypeSchema,
  prompt: z.string().max(1500),
  mediaId: idSchema.nullable(),
  answer: z.string().max(500),
  event: eventSchema,
  note: z.string().optional(),
})

const playableQuestion = draftQuestion.extend({
  points: pointsSchema,
  prompt: z.string().trim().min(1).max(1500),
  answer: z.string().trim().min(1).max(500),
}).refine(q => (q.type === 'text') === (q.mediaId === null), {
  path: ['mediaId'],
  message: 'Для картинки или звука нужен файл, для текста поле должно быть пустым',
})

function packShape<Q extends typeof draftQuestion | typeof playableQuestion>(question: Q) {
  const topic = z.object({ id: idSchema, name: nameSchema, questions: z.array(question).min(1).max(12) })
  const round = z.object({
    id: idSchema,
    name: nameSchema,
    kind: z.enum(['board', 'final']).default('board'),
    topics: z.array(topic).min(1).max(12),
  })
  return z.object({
    id: idSchema,
    version: z.number().int().positive(),
    name: nameSchema,
    rounds: z.array(round).min(1),
  }).superRefine((pack, ctx) => {
    const ids = new Set<string>([pack.id])
    const checkId = (id: string, path: (string | number)[]) => {
      if (ids.has(id)) ctx.addIssue({ code: 'custom', path, message: 'ID встречается повторно' })
      ids.add(id)
    }
    const checkName = (names: Set<string>, name: string, path: (string | number)[]) => {
      const key = name.toLowerCase()
      if (names.has(key)) ctx.addIssue({ code: 'custom', path, message: 'Название уже используется' })
      names.add(key)
    }
    const rounds = new Set<string>()
    pack.rounds.forEach((round, r) => {
      const path = ['rounds', r]
      checkId(round.id, [...path, 'id'])
      checkName(rounds, round.name, [...path, 'name'])
      const topics = new Set<string>()
      round.topics.forEach((topic, t) => {
        const topicPath = [...path, 'topics', t]
        checkId(topic.id, [...topicPath, 'id'])
        checkName(topics, topic.name, [...topicPath, 'name'])
        if (topic.questions.length !== round.topics[0].questions.length) {
          ctx.addIssue({ code: 'custom', path: [...topicPath, 'questions'], message: 'В темах раунда должно быть одинаковое число ячеек' })
        }
        topic.questions.forEach((q, i) => checkId(q.id, [...topicPath, 'questions', i, 'id']))
      })
    })
  })
}
export const draftPackSchema = packShape(draftQuestion)
export const playablePackSchema = packShape(playableQuestion)
export type DraftPack = z.infer<typeof draftPackSchema>
export type Pack = z.infer<typeof playablePackSchema>
export type Question = Pack['rounds'][number]['topics'][number]['questions'][number]
export type QuestionEvent = Question['event']
export type MaterialType = Question['type']

export const csvColumns = ['round', 'topic', 'slot', 'points', 'type', 'prompt', 'media', 'answer', 'event', 'note'] as const
const csvNumber = z.string().regex(/^\d+$/).transform(Number)
export const csvRowSchema = z.object({
  round: nameSchema,
  topic: nameSchema,
  slot: csvNumber.pipe(z.number().int().min(1).max(12)),
  points: csvNumber.pipe(pointsSchema),
  type: materialTypeSchema,
  prompt: z.string().trim().min(1).max(1500),
  media: z.string().refine(value => value === '' || (
    value.startsWith('media/') && !/[:\\\x00]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..')
  )),
  answer: z.string().trim().min(1).max(500),
  event: z.union([z.literal('').transform(() => 'normal' as const), eventSchema]),
  note: z.string(),
}).refine(row => (row.type === 'text') === (row.media === ''), { path: ['media'] })
