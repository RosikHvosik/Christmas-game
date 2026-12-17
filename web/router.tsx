import { useEffect, useState } from 'react'
import type { ComponentType, FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { DeviceAccess, SessionLinks } from '../shared/api.js'
import type { Role } from '../shared/commands.js'
import { scenarios, type Scenario } from '../shared/fixtures.js'
import type { GameTransport } from '../shared/game.js'
import AdminPage from './admin/AdminPage.js'
import { HostPage } from './host/HostPage.js'
import { PlayerPage } from './play/PlayerPage.js'
import { ScreenPage } from './screen/ScreenPage.js'
import {
  connectGame, issueScreenAccess, joinSession, loadAccess, mockGame,
  pairHostFromLocation, recoverPlayer, saveAccess,
} from './connection/index.js'
import './style.css'

type Access<R extends Role> = DeviceAccess & { role: R }
type RolePage<R extends Role> = ComponentType<{ transport: GameTransport<R>; mediaToken?: string }>
const roles = { screen: 'Общий экран', host: 'Ведущий', player: 'Игрок' } satisfies Record<Role, string>
const joinCodeStorageKey = 'quiz.join-code'

async function openScreen(): Promise<Access<'screen'>> {
  const response = await fetch('/api/sessions/current')
  if (!response.ok) throw new Error('Откройте экран на ноутбуке организатора')
  const session = await response.json() as Omit<SessionLinks, 'hostPairUrl'> | null
  if (!session) throw new Error('Запустите партию в админке')
  const previous = loadAccess('screen')
  if (previous?.sessionId === session.sessionId) return previous
  return issueScreenAccess(session.sessionId)
}

function JoinForm({ onAccess }: { onAccess: (access: Access<'player'>, joinCode: string) => void }) {
  const [recovering, setRecovering] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const code = new URLSearchParams(location.search).get('code') ?? ''

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const joinCode = String(data.get('joinCode') ?? '')
    const identity = String(data.get('identity') ?? '')
    setBusy(true)
    setError('')
    try {
      onAccess(await (recovering ? recoverPlayer(joinCode, identity) : joinSession(joinCode, identity)), joinCode)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Не удалось войти в игру')
    } finally {
      setBusy(false)
    }
  }

  return <main className="route-entry">
    <h1>{recovering ? 'Восстановление доступа' : 'Вход в игру'}</h1>
    <form onSubmit={submit}>
      <label>Код игры<input name="joinCode" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} defaultValue={code} required /></label>
      <label>{recovering ? 'Код восстановления' : 'Имя игрока или команды'}
        <input key={String(recovering)} name="identity" maxLength={recovering ? undefined : 24} required />
      </label>
      <button disabled={busy}>{recovering ? 'Восстановить доступ' : 'Войти'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <button type="button" onClick={() => { setRecovering(!recovering); setError('') }} disabled={busy}>
      {recovering ? 'Войти как новый игрок' : 'У меня есть код восстановления'}
    </button>
  </main>
}

function LiveRoute<R extends Role>({ role, Page, access }: { role: R; Page: RolePage<R>; access: Access<R> }) {
  const [transport, setTransport] = useState<GameTransport<R> | null>(null)
  useEffect(() => {
    const connection = connectGame<R>(access)
    setTransport(connection)
    return () => connection.close()
  }, [access])
  if (!transport) return <main className="route-entry"><p role="status">Подключение к игре…</p></main>
  return <Page transport={transport} mediaToken={role === 'screen' ? access.token : undefined} key={role} />
}

function DemoRoute<R extends Role>({ role, Page, scenario }: { role: R; Page: RolePage<R>; scenario: Scenario }) {
  const [transport] = useState(() => mockGame(role, scenario))
  useEffect(() => () => transport.close(), [transport])
  return <Page transport={transport} />
}

function Route<R extends Role>({ role, Page }: { role: R; Page: RolePage<R> }) {
  const demo = new URLSearchParams(location.search).get('demo')
  const scenario = scenarios.find(value => value === demo)
  if (scenario) return <DemoRoute role={role} Page={Page} scenario={scenario} />
  if (role === 'player') return <PlayerRoute Page={Page as RolePage<'player'>} />
  if (role === 'host') return <DeviceRoute role="host" Page={Page as RolePage<'host'>} />
  return <DeviceRoute role="screen" Page={Page as RolePage<'screen'>} />
}

function PlayerRoute({ Page }: { Page: RolePage<'player'> }) {
  const [access, setAccess] = useState(() => {
    const query = new URLSearchParams(location.search)
    const code = query.get('code')
    if (query.get('join') === '1' || code && code !== localStorage.getItem(joinCodeStorageKey)) return null
    return loadAccess('player')
  })
  if (!access) return <JoinForm onAccess={(value, joinCode) => {
    saveAccess(value)
    localStorage.setItem(joinCodeStorageKey, joinCode)
    history.replaceState(null, '', `/play?code=${encodeURIComponent(joinCode)}`)
    setAccess(value)
  }} />
  return <LiveRoute role="player" Page={Page} access={access} />
}

function DeviceRoute<R extends 'host' | 'screen'>({ role, Page }: { role: R; Page: RolePage<R> }) {
  const [access, setAccess] = useState<Access<R> | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    async function open() {
      try {
        const value = role === 'screen' ? await openScreen()
          : location.hash ? await pairHostFromLocation() : loadAccess('host')
        if (!value) throw new Error('Откройте приглашение ведущего со страницы организатора')
        if (!active) return
        saveAccess(value)
        setAccess(value as Access<R>)
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : 'Не удалось подключиться')
      }
    }
    void open()
    return () => { active = false }
  }, [role])
  if (access) return <LiveRoute role={role} Page={Page} access={access} />
  return <main className="route-entry">
    <h1>{roles[role]}</h1>
    <p role={error ? 'alert' : 'status'}>{error || 'Подключение к игре…'}</p>
    {error && role === 'screen' && <a href="/admin">К организатору</a>}
  </main>
}

function App() {
  switch (location.pathname) {
    case '/':
    case '/admin': return <AdminPage />
    case '/screen': return <Route role="screen" Page={ScreenPage} />
    case '/host': return <Route role="host" Page={HostPage} />
    case '/play': return <Route role="player" Page={PlayerPage} />
    default: return <main className="route-entry"><h1>Страница не найдена</h1><a href="/admin">К организатору</a></main>
  }
}

createRoot(document.getElementById('root')!).render(<App />)
