import type { Ack, Command, HostAction, Phase, Role, Settings, mediaStatusSchema } from './commands.js'
import type { MaterialType, Pack, QuestionEvent } from './pack.js'
import type { z } from 'zod'

export type Timer = { deadlineMs: number; remainingMs?: never } | { remainingMs: number; deadlineMs?: never }
export type MediaStatus = z.infer<typeof mediaStatusSchema>
export type Player = { id: string; name: string; admitted: boolean }
export type Score = { playerId: string; name: string; points: number; place?: number }
export type Presence = { host: boolean; screen: boolean; playerIds: string[] }
export const BOARD_PAGE_SIZE = 6
export type Page = { row: number; col: number }
export type Auction = {
  startingAmount: number
  recipientId: string | null
  bidAmount: number | null
  answerStarted: boolean
}
export type ScoreEntry = {
  id: string
  playerId: string
  questionId: string | null
  delta: number
  reason: string
  atMs: number
}

export interface Attempt {
  questionId: string
  event: QuestionEvent
  recipientId: string | null
  responderId: string | null
  excludedIds: string[]
  readingId: string | null
  windowId: string | null
  earlyPlayerIds: string[]
  blockedUntilMs: Record<string, number>
  auction: Auction | null
  timer: Timer | null
  textPage: number
  zoom: boolean
  audio: { action: 'play' | 'pause' | 'restart'; sequence: number }
}

export interface GameFrame {
  phase: Phase
  paused: boolean
  roundIndex: number
  boardPage: Page
  chooserId: string | null
  closedQuestionIds: string[]
  scores: Record<string, number>
  attempt: Attempt | null
}

// Undo stores a frame and the journal entries it reverses, without recursive snapshots.
export interface GameState extends GameFrame {
  sessionId: string
  joinCode: string
  lanOrigin?: string
  pack: Pack
  settings: Settings
  revision: number
  undo: { frame: GameFrame; entries: ScoreEntry[] } | null
}

export interface Actor {
  role: Role
  playerId?: string
}
export interface ReduceContext {
  nowMs: number
  newId(): string
  players: readonly Player[]
  connected: Presence
}
export type ReduceResult =
  | { ok: true; state: GameState; entries: ScoreEntry[] }
  | { ok: false; code: string; message?: string }
export type Reduce = (state: GameState, command: Command, actor: Actor, context: ReduceContext) => ReduceResult

export type Board = {
  page: Page
  rows: number
  cols: number
  topics: { id: string; name: string; cells: { id: string; points: number | null; status: 'available' | 'closed' }[] }[]
}
export type VisibleQuestion = {
  id: string
  topic: string
  points: number
  event: QuestionEvent
  type: MaterialType
  prompt: string
  mediaUrl: string | null
  textPage: number
  textPageCount: number
  zoom: boolean
  audio: Attempt['audio']
}
export type ScreenQuestion = VisibleQuestion & { answer?: string; note?: never }
export type HostQuestion = VisibleQuestion & { answer: string; note?: string }

interface ViewBase {
  sessionId: string
  revision: number
  phase: Phase
  paused: boolean
  connected: Presence
  round: { id: string; index: number; name: string; total: number; kind: 'board' | 'final' }
  chooserId: string | null
  responderId: string | null
  scores: Score[]
  serverNowMs: number
  timer: Timer | null
}
export interface HostView extends ViewBase {
  role: 'host'
  board: Board
  question: HostQuestion | null
  auction: (Auction & { topic: string; bounds: Record<string, { min: number; max: number }> }) | null
  recipientId: string | null
  eligibleIds: string[]
  allowedActions: HostAction[]
  journal: ScoreEntry[]
  pendingPlayers: Player[]
  settings: Settings
  falseStarts: { playerId: string; blockedUntilMs?: number }[]
  judging: { correctDelta: number; wrongDelta: number } | null
  mediaStatus: MediaStatus | null
}
export interface ScreenView extends ViewBase {
  role: 'screen'
  board: Board | null
  question: ScreenQuestion | null
  auction: { topic: string; startingAmount: number } | null
  revealDeltas: ScoreEntry[]
  join: { code: string; url: string } | null
}
export interface PlayerView extends ViewBase {
  role: 'player'
  playerId: string
  name: string
  admitted: true
  canBuzz: boolean
  windowId: string | null
  readingId: string | null
  blockedUntilMs: number | null
  race: 'idle' | 'early' | 'won' | 'lost'
}
export interface WaitingView {
  role: 'player'
  sessionId: string
  playerId: string
  revision: number
  admitted: false
}
export interface Views {
  host: HostView
  screen: ScreenView
  player: PlayerView | WaitingView
}
export type GameView = Views[Role]

export interface ClientToServerEvents {
  command: (command: Command, ack: (result: Ack) => void) => void
}
export interface ServerToClientEvents {
  state: (state: GameView) => void
  presence: (presence: Presence) => void
}
export type SocketAuth = { token: string }
export interface GameTransport<R extends Role> {
  subscribe(onState: (state: Views[R]) => void): () => void
  subscribePresence(onPresence: (presence: Presence) => void): () => void
  subscribeConnection(onConnection: (connected: boolean) => void): () => void
  send(command: Command): Promise<Ack>
  close(): void
}
