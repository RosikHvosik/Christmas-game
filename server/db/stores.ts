import type { MediaInfo } from '../../shared/api.js'
import type { Ack, Role } from '../../shared/commands.js'
import type { GameState, Player, ScoreEntry } from '../../shared/game.js'
import type { DraftPack, Pack } from '../../shared/pack.js'

export interface PackStore {
  list(): Pick<DraftPack, 'id' | 'version' | 'name'>[]
  get(id: string): DraftPack | null
  create(pack: DraftPack): void
  replace(pack: DraftPack, expectedVersion: number): boolean
  remove(id: string): boolean
}
export interface MediaStore {
  get(id: string): MediaInfo | null
  add(info: MediaInfo): void
}
export interface PlayablePackSource {
  loadPlayablePack(packId: string): Promise<Pack | null>
}
export interface SessionStore {
  current(): GameState | null
  get(sessionId: string): GameState | null
  byJoinCode(code: string): GameState | null
  createCurrent(state: GameState): void
  save(state: GameState, expectedRevision: number): boolean
  players(sessionId: string): Player[]
  addPlayer(sessionId: string, player: Player): void
  admit(sessionId: string, playerId: string): boolean
  journal(sessionId: string): ScoreEntry[]
  appendEntry(sessionId: string, entry: ScoreEntry): void
  result(sessionId: string, actorKey: string, commandId: string): Ack | null
  recordResult(sessionId: string, actorKey: string, ack: Ack): void
}
export interface AccessKey {
  hash: string
  sessionId: string
  kind: 'device' | 'pair' | 'recovery'
  role: Role
  playerId: string | null
  expiresAtMs: number | null
}
export interface AccessStore {
  get(hash: string): AccessKey | null
  add(key: AccessKey): void
  remove(hash: string): void
  revoke(sessionId: string, role: Role, playerId: string | null, kind: AccessKey['kind']): void
}
export interface Stores {
  packs: PackStore
  media: MediaStore
  sessions: SessionStore
  access: AccessStore
  transaction<T>(write: () => T): T
}
