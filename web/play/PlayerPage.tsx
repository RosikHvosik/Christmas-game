import { useEffect, useRef, useState } from 'react'
import type { Command } from '../../shared/commands.js'
import type { GameTransport, PlayerView, WaitingView } from '../../shared/game.js'
import { commandId, useServerTime } from '../connection/ui.js'
import './play.css'

function isAdmitted(view: PlayerView | WaitingView): view is PlayerView { return view.admitted }

export function PlayerPage({ transport }: { transport: GameTransport<'player'> }) {
  const [view, setView] = useState<PlayerView | WaitingView | null>(null)
  const [connected, setConnected] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const busyRef = useRef(false)
  const suppressClick = useRef(false)

  useEffect(() => transport.subscribe(setView), [transport])
  useEffect(() => transport.subscribeConnection(setConnected), [transport])
  const admittedView = view?.admitted ? view : null
  const currentServerTime = useServerTime(admittedView?.serverNowMs ?? null,
    Boolean(admittedView?.timer?.deadlineMs || admittedView?.blockedUntilMs))
  const blockedMs = Math.max(0, (admittedView?.blockedUntilMs ?? 0) - currentServerTime)
  useEffect(() => { setNotice('') }, [admittedView?.phase, admittedView?.readingId])

  async function press() {
    if (!view || !isAdmitted(view) || busyRef.current || !connected || view.paused || blockedMs > 0) return
    let type: 'buzz' | 'earlyPress'
    let payload: { windowId: string } | { readingId: string }
    if (view.phase === 'READING' && view.readingId) {
      type = 'earlyPress'; payload = { readingId: view.readingId }
    } else if (view.phase === 'OPEN' && view.canBuzz && view.windowId) {
      type = 'buzz'; payload = { windowId: view.windowId }
    } else return

    busyRef.current = true
    setBusy(true)
    setNotice(type === 'buzz' ? 'Отправлено…' : 'Рано')
    const command: Command = { id: commandId(), revision: view.revision, type, payload } as Command
    try {
      const ack = await transport.send(command)
      if (!ack.ok) setNotice(ack.message ?? (ack.code === 'MOCK_READ_ONLY' ? 'В демонстрации кнопки не отправляют ответы' : 'Не удалось отправить ответ'))
      else setNotice(type === 'buzz' ? 'Отправлено' : 'Рано')
    } catch { setNotice('Не удалось отправить ответ') }
    finally { busyRef.current = false; setBusy(false) }
  }

  if (!view) return <main className="player-page"><p role="status">Подключение к игре…</p></main>
  if (!isAdmitted(view)) return <main className="player-page player-waiting"><section><h1>Вы в списке ожидания</h1><p>Ведущий должен допустить вас к игре.</p>{!connected && <p role="status">Переподключение…</p>}</section></main>

  const score = view.scores.find(entry => entry.playerId === view.playerId)?.points ?? 0
  const allowed = connected && !view.paused && !busy && blockedMs === 0 && (view.phase === 'READING' && view.readingId !== null || view.phase === 'OPEN' && view.canBuzz && view.windowId !== null)
  let buttonText = 'Ждите сигнал ведущего'
  if (!connected) buttonText = 'Нет связи'
  else if (view.paused) buttonText = 'Игра на паузе'
  else if (view.race === 'won' || view.phase === 'LOCKED' && view.responderId === view.playerId) buttonText = 'Вы отвечаете'
  else if (view.phase === 'LOCKED' && view.responderId) buttonText = 'Отвечает другой игрок'
  else if (blockedMs > 0) buttonText = `Рано · ${Math.ceil(blockedMs / 1000)} сек.`
  else if (view.phase === 'READING') buttonText = 'Рано'
  else if (view.phase === 'OPEN' && view.canBuzz) buttonText = busy ? 'Отправлено…' : 'Ответить'
  else if (view.phase === 'REVEAL') buttonText = 'Ответ принят'
  else if (view.phase === 'BOARD') buttonText = 'Идёт выбор вопроса'
  else if (view.phase === 'AUCTION') buttonText = 'Идут торги'

  return <main className="player-page">
    <header className="player-header"><div><h1>{view.name}</h1><p>{view.round.name}</p></div><p className={connected ? 'player-connection is-online' : 'player-connection'} role="status">{connected ? 'На связи' : 'Переподключение…'}</p></header>
    <section className="player-score"><span>Ваш счёт</span><strong>{score}</strong></section>
    {view.phase === 'AUCTION' && <section className="player-stage"><h2>Идут торги</h2></section>}
    {view.phase === 'READING' && <section className="player-stage"><h2>Ведущий читает вопрос</h2></section>}
    {view.phase === 'OPEN' && <section className="player-stage"><h2>Можно отвечать</h2></section>}
    {view.phase === 'LOCKED' && <section className="player-stage"><h2>{view.responderId === view.playerId ? 'Вы отвечаете' : 'Отвечает другой игрок'}</h2></section>}
    {view.timer && <Timer timer={view.timer} now={currentServerTime} />}
    {view.blockedUntilMs !== null && blockedMs > 0 && <p className="player-blocked" role="status">Вы нажали раньше. Повторите после сигнала через {Math.ceil(blockedMs / 1000)} сек.</p>}
    <button className="player-answer" disabled={!allowed}
      onPointerDown={event => {
        if (event.button !== 0 || !allowed) return
        event.preventDefault()
        suppressClick.current = true
        window.setTimeout(() => { suppressClick.current = false }, 500)
        void press()
      }}
      onClick={event => {
        if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return }
        void press()
      }}>
      {buttonText}
    </button>
    {notice && <p className="player-notice" role="status">{notice}</p>}
    {view.race === 'lost' && <p className="player-stage">Отвечает другой игрок</p>}
  </main>
}

function Timer({ timer, now }: { timer: PlayerView['timer']; now: number }) {
  if (!timer) return null
  const remaining = timer === null ? 0 : typeof timer.remainingMs === 'number' ? timer.remainingMs : timer.deadlineMs - now
  return <p className={`player-timer${remaining <= 0 ? ' is-expired' : ''}`} role="timer">{remaining <= 0 ? 'Время вышло' : `Осталось ${Math.ceil(remaining / 1000)} сек.`}</p>
}
