import { z } from 'zod'
import { settingsSchema } from './commands.js'
import { idSchema, nameSchema } from './pack.js'
import type { DraftPack, MaterialType } from './pack.js'

export const apiPrefix = '/api'
export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
})
export type ApiError = z.infer<typeof apiErrorSchema>
const joinCode = z.string().regex(/^\d{6}$/)
const secret = z.string().min(1)
const lanOrigin = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value)
  return url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password
}, 'Укажите адрес сервера без пути').transform(value => new URL(value).origin)
export const playerName = z.string().trim().min(1).max(24)
export const createSessionBody = settingsSchema.extend({ packId: idSchema, lanOrigin: lanOrigin.optional() })
export const joinBody = z.object({ joinCode, name: playerName })
export const pairBody = z.object({ key: secret })
export const recoverBody = z.object({ joinCode, code: secret })
export const commitImportBody = z.object({ importId: idSchema, name: nameSchema })
export const deletePackBody = z.object({ confirmed: z.literal(true) })
export const rePairBody = z.object({ lanOrigin: lanOrigin.optional() })
export type SessionLinks = { sessionId: string; joinCode: string; joinUrl: string; hostPairUrl: string }
export type DeviceAccess = { sessionId: string; token: string } & (
  { role: 'host' | 'screen'; playerId?: never } | { role: 'player'; playerId: string }
)
export type MediaInfo = {
  id: string
  type: Exclude<MaterialType, 'text'>
  mime: string
  bytes: number
}
export type ImportIssue = { row?: number; field?: string; message: string }
export type ImportPreview = {
  importId: string | null
  issues: ImportIssue[]
  questionCount: number
  pack: DraftPack | null
}
type Endpoint<B, R> = { body: B; response: R }
export interface Api {
  'GET /packs': Endpoint<never, Pick<DraftPack, 'id' | 'name' | 'version'>[]>
  'POST /packs': Endpoint<{ name: string }, DraftPack>
  'GET /packs/:id': Endpoint<never, DraftPack>
  'PUT /packs/:id': Endpoint<DraftPack, DraftPack>
  'DELETE /packs/:id': Endpoint<z.input<typeof deletePackBody>, void>
  'POST /media': Endpoint<FormData, MediaInfo>
  'GET /media/:id': Endpoint<never, Blob>
  'POST /imports/preview': Endpoint<FormData, ImportPreview>
  'POST /imports/commit': Endpoint<z.input<typeof commitImportBody>, DraftPack>
  'GET /packs/:id/export': Endpoint<never, Blob>
  'POST /sessions': Endpoint<z.input<typeof createSessionBody>, SessionLinks>
  'GET /sessions/current': Endpoint<never, Omit<SessionLinks, 'hostPairUrl'> | null>
  'POST /sessions/:id/pair': Endpoint<z.input<typeof rePairBody>, Pick<SessionLinks, 'hostPairUrl'>>
  'POST /sessions/:id/screen': Endpoint<never, DeviceAccess & { role: 'screen' }>
  'POST /join': Endpoint<z.input<typeof joinBody>, DeviceAccess & { role: 'player' }>
  'POST /pair': Endpoint<z.input<typeof pairBody>, DeviceAccess & { role: 'host' }>
  'POST /recover': Endpoint<z.input<typeof recoverBody>, DeviceAccess & { role: 'player' }>
}
export const modules = {
  content: [
    'GET /packs', 'POST /packs', 'GET /packs/:id', 'PUT /packs/:id', 'DELETE /packs/:id',
    'POST /media', 'GET /media/:id', 'POST /imports/preview', 'POST /imports/commit', 'GET /packs/:id/export',
  ],
  sessions: [
    'POST /sessions', 'GET /sessions/current', 'POST /sessions/:id/pair', 'POST /sessions/:id/screen',
    'POST /join', 'POST /pair', 'POST /recover',
  ],
} as const satisfies Record<string, readonly (keyof Api)[]>
