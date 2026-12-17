import type { DeviceAccess } from '../../shared/api.js'
import type { ClientToServerEvents, GameTransport, Presence, ServerToClientEvents, Views } from '../../shared/game.js'
import type { Role } from '../../shared/commands.js'
import type { Scenario } from '../../shared/fixtures.js'
import { createMockTransport } from '../../shared/fixtures.js'
import { io, type Socket } from 'socket.io-client'
import QRCode from 'qrcode'

export type Connection = DeviceAccess
export function makeJoinUrl(origin: string, joinCode: string): string {
  return `${origin.replace(/\/$/, '')}/play?code=${encodeURIComponent(joinCode)}`
}
export function makeQrDataUrl(value: string): Promise<string> {
  return QRCode.toDataURL(value, { errorCorrectionLevel: 'M', margin: 2, width: 320 })
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result: unknown = await response.json()
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'message' in result && typeof result.message === 'string'
      ? result.message : `Ошибка запроса (${response.status})`
    throw new Error(message)
  }
  return result as T
}

export const joinSession = (joinCode: string, name: string) => api<DeviceAccess & { role: 'player'; playerId: string }>('/join', { joinCode, name })
export const recoverPlayer = (joinCode: string, code: string) => api<DeviceAccess & { role: 'player'; playerId: string }>('/recover', { joinCode, code })
export const issueScreenAccess = (sessionId: string) => api<DeviceAccess & { role: 'screen' }>(`/sessions/${encodeURIComponent(sessionId)}/screen`, {})

export async function pairHostFromLocation(location = window.location, history = window.history) {
  const key = decodeURIComponent(location.hash.slice(1))
  if (!key) throw new Error('В приглашении ведущего нет ключа')
  history.replaceState(null, '', `${location.pathname}${location.search}`)
  return api<DeviceAccess & { role: 'host' }>('/pair', { key })
}

export function connectGame<R extends Role>(access: DeviceAccess & { role: R }, origin = window.location.origin): GameTransport<R> {
  const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(origin, {
    auth: { token: access.token }, reconnection: true, transports: ['websocket', 'polling'],
  })
  const states = new Set<(value: Views[R]) => void>()
  const presences = new Set<(value: Presence) => void>()
  const connections = new Set<(value: boolean) => void>()
  let lastState: Views[R] | null = null
  let lastPresence: Presence | null = null
  socket.on('state', value => {
    lastState = value as Views[R]
    states.forEach(listener => listener(lastState!))
  })
  socket.on('presence', value => {
    lastPresence = value
    presences.forEach(listener => listener(lastPresence!))
  })
  socket.on('connect', () => connections.forEach(listener => listener(true)))
  socket.on('disconnect', () => connections.forEach(listener => listener(false)))
  socket.on('connect_error', () => connections.forEach(listener => listener(false)))
  return {
    subscribe(listener) { states.add(listener); if (lastState) listener(lastState); return () => { states.delete(listener) } },
    subscribePresence(listener) { presences.add(listener); if (lastPresence) listener(lastPresence); return () => { presences.delete(listener) } },
    subscribeConnection(listener) { connections.add(listener); listener(socket.connected); return () => { connections.delete(listener) } },
    send(command) {
      return new Promise(resolve => {
        if (!socket.connected) return resolve({ id: command.id, revision: command.revision, ok: false, code: 'DISCONNECTED' })
        const timeout = window.setTimeout(() => resolve({ id: command.id, revision: command.revision,
          ok: false, code: 'ACK_TIMEOUT', message: 'Сервер не подтвердил команду' }), 8_000)
        socket.emit('command', command, result => { window.clearTimeout(timeout); resolve(result) })
      })
    },
    close() { socket.disconnect(); states.clear(); presences.clear(); connections.clear(); lastState = null; lastPresence = null },
  }
}

export function mockGame<R extends Role>(role: R, scenario: Scenario = 'LOBBY') {
  return createMockTransport(role, scenario)
}

export function accessStorageKey(role: Role) { return `quiz.access.${role}` }
export function saveAccess(access: DeviceAccess) { localStorage.setItem(accessStorageKey(access.role), JSON.stringify(access)) }
export function loadAccess<R extends Role>(role: R): (DeviceAccess & { role: R }) | null {
  try {
    const value = localStorage.getItem(accessStorageKey(role))
    return value ? JSON.parse(value) as DeviceAccess & { role: R } : null
  } catch { return null }
}
export function clearAccess(role: Role) { localStorage.removeItem(accessStorageKey(role)) }
