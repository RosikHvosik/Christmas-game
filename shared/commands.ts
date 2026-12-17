import { z } from 'zod'
import { idSchema } from './pack.js'

export const phaseSchema = z.enum([
  'LOBBY', 'BOARD', 'AUCTION', 'TRANSFER', 'READING', 'OPEN', 'LOCKED', 'REVEAL', 'ROUND_END', 'FINISHED',
])
export type Phase = z.infer<typeof phaseSchema>
export type Role = 'host' | 'screen' | 'player'

const seconds = (min: number, max: number) => z.union([z.literal(0), z.number().int().min(min).max(max)])
export const answerSeconds = seconds(5, 120)
export const falseStartSeconds = seconds(1, 5)
export const settingsSchema = z.object({
  penaltyEnabled: z.boolean(),
  answerSeconds: answerSeconds.default(15),
  falseStartSeconds: falseStartSeconds.default(1),
})
export type Settings = z.output<typeof settingsSchema>
export const defaultSettings = settingsSchema.parse({ penaltyEnabled: true })

const envelope = z.object({ id: idSchema, revision: z.number().int().nonnegative() })
const command = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  envelope.extend({ type: z.literal(type), payload })
const empty = z.strictObject({})
const player = z.object({ playerId: idSchema })
const index = z.number().int().nonnegative()
export const mediaStatusSchema = z.object({
  questionId: idSchema,
  status: z.enum(['idle', 'playing', 'paused', 'ended', 'error']),
  positionMs: index,
  error: z.string().optional(),
})
export const commandSchema = z.discriminatedUnion('type', [
  command('start', z.object({ chooserId: idSchema })),
  command('admit', player),
  command('setChooser', player),
  command('select', z.object({ questionId: idSchema })),
  command('transfer', player),
  command('fallbackNormal', empty),
  command('open', empty),
  command('callRecipient', empty),
  command('resetLock', empty),
  command('judge', z.object({ correct: z.boolean() })),
  command('undo', empty),
  command('skip', empty),
  command('close', empty),
  command('nextRound', empty),
  command('finish', empty),
  command('adjust', player.extend({ delta: z.number().int(), reason: z.string().trim().min(1) })),
  command('resume', empty),
  command('recoveryCode', player),
  command('boardPage', z.object({ row: index, col: index })),
  command('textPage', z.object({ index })),
  command('zoom', z.object({ enabled: z.boolean() })),
  command('audio', z.object({ action: z.enum(['play', 'pause', 'restart']) })),
  command('mediaStatus', mediaStatusSchema),
  command('configure', z.object({ answerSeconds, falseStartSeconds })),
  command('setBid', player.extend({ amount: z.number().int().positive() })),
  command('clearFalseStarts', empty),
  command('pauseTimer', empty),
  command('resumeTimer', empty),
  command('addTime', empty),
  command('buzz', z.object({ windowId: idSchema })),
  command('earlyPress', z.object({ readingId: idSchema })),
])
export type Command = z.infer<typeof commandSchema>
export type CommandType = Command['type']
export type HostAction = Exclude<CommandType, 'buzz' | 'earlyPress' | 'mediaStatus'>
export const ackSchema = z.discriminatedUnion('ok', [
  envelope.extend({
    ok: z.literal(true),
    recovery: z.object({ code: z.string(), expiresAtMs: index }).optional(),
  }),
  envelope.extend({
    ok: z.literal(false),
    code: z.string(),
    message: z.string().optional(),
  }),
])
export type Ack = z.infer<typeof ackSchema>
