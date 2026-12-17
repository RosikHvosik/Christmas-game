import { useEffect, useState } from 'react'
import type { GameTransport, Presence, ScreenView } from '../../shared/game.js'
import type { Command } from '../../shared/commands.js'
import { makeQrDataUrl } from '../connection/index.js'
import { Material } from '../material/Material.js'
import '../material/material.css'
import { commandId, useServerTime } from '../connection/ui.js'
import './screen.css'

export function ScreenPage({ transport, mediaToken }: { transport: GameTransport<'screen'>; mediaToken?: string }) {
  const [view, setView] = useState<ScreenView | null>(null)
  const [presence, setPresence] = useState<Presence | null>(null)
  const [connected, setConnected] = useState(false)
  const [qr, setQr] = useState('')
  const [mediaError, setMediaError] = useState('')
  const [audioEnabled, setAudioEnabled] = useState(false)
  const now = useServerTime(view?.serverNowMs ?? null, Boolean(view?.timer?.deadlineMs))

  useEffect(() => transport.subscribe(setView), [transport])
  useEffect(() => transport.subscribePresence(setPresence), [transport])
  useEffect(() => transport.subscribeConnection(setConnected), [transport])
  useEffect(() => {
    let active = true
    const url = view?.join?.url
    if (!url) { setQr(''); return }
    void makeQrDataUrl(new URL(url, location.origin).toString()).then(value => { if (active) setQr(value) }).catch(() => { if (active) setQr('') })
    return () => { active = false }
  }, [view?.join?.url])

  async function reportAudio(questionId: string, status: 'playing' | 'paused' | 'ended' | 'error', positionMs: number, error?: string) {
    setMediaError(error ?? '')
    if (!view) return
    const command: Command = { id: commandId(), revision: view.revision, type: 'mediaStatus', payload: { questionId, status, positionMs, ...(error ? { error } : {}) } }
    await transport.send(command)
  }

  function enableSound() {
    const AudioContextConstructor = window.AudioContext
    if (!AudioContextConstructor) { setAudioEnabled(true); return }
    const context = new AudioContextConstructor()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.frequency.value = 440
    gain.gain.value = 0.03
    oscillator.connect(gain); gain.connect(context.destination)
    oscillator.start()
    oscillator.stop(context.currentTime + 0.12)
    void context.resume().then(() => window.setTimeout(() => void context.close(), 250))
    setAudioEnabled(true)
  }

  if (!view) return <main className="screen-page"><p role="status">Подключение к игре…</p></main>
  const ranking = [...view.scores].sort((a, b) => b.points - a.points)
  const place = (points: number) => ranking.findIndex(entry => entry.points === points) + 1
  const isResults = view.phase === 'ROUND_END' || view.phase === 'FINISHED'
  const names = Object.fromEntries(view.scores.map(player => [player.playerId, player.name]))
  const isMaterial = view.question !== null

  return <main className={`screen-page${view.paused ? ' is-paused' : ''}`}>
    <header className="screen-header">
      <div><h1>{view.round.name}</h1><p>Раунд {view.round.index + 1} из {view.round.total}</p></div>
      <p className={connected ? 'screen-link is-online' : 'screen-link'} role="status">{connected ? 'Связь с игрой' : 'Переподключение…'}</p>
    </header>
    {view.phase === 'LOBBY' && <section className="screen-lobby">
      <div><h2>Подключайтесь к игре</h2><p className="screen-code">{view.join?.code ?? 'Ожидание игры'}</p>{view.join && <p className="screen-url">{new URL(view.join.url, location.origin).host}/play?code={view.join.code}</p>}</div>
      {qr && <img src={qr} className="screen-qr" alt="QR-код для входа игроков" />}
      <p>Игроков онлайн: {presence?.playerIds.length ?? view.connected.playerIds.length}</p>
      {view.scores.length > 0 && <ul aria-label="Участники">{view.scores.map(player => <li key={player.playerId}>{player.name}</li>)}</ul>}
      {!audioEnabled && <button className="screen-enable-audio" onClick={enableSound}>Включить звук и открыть игру</button>}
    </section>}
    {view.phase === 'BOARD' && view.board && <section className="screen-board" aria-label="Игровое поле">
      <div className="screen-board__grid" style={{ gridTemplateColumns: `minmax(10rem, 1.5fr) repeat(${view.board.cols}, minmax(5rem, 1fr))` }}>
        {view.board.topics.map(topic => <div className="screen-board__row" key={topic.id}>
          <strong>{topic.name}</strong>{topic.cells.map(cell => <span className={`screen-board__cell${cell.status === 'closed' ? ' is-closed' : ''}`} key={cell.id}>{cell.status === 'available' ? cell.points : ''}</span>)}
        </div>)}
      </div>
    </section>}
    {view.phase === 'AUCTION' && view.auction && <section className="screen-auction"><p>Аукцион</p><h2>{view.auction.topic}</h2><strong>Начальная ставка: {view.auction.startingAmount}</strong><p>Ведущий принимает итоговые ставки</p></section>}
    {isMaterial && view.question && view.phase !== 'REVEAL' && <section className={`screen-question${view.phase === 'OPEN' ? ' is-open' : ''}`}>
      {view.phase === 'OPEN' && <p className="screen-signal" role="status">Можно отвечать</p>}
      {view.phase === 'LOCKED' && <p className="screen-responder" role="status">Отвечает: {names[view.responderId ?? ''] ?? 'игрок'}</p>}
      <Material key={view.question.id} question={view.question} mediaToken={mediaToken} onAudioStatus={(status, position, error) => void reportAudio(view.question!.id, status, position, error)} />
    </section>}
    {view.phase === 'READING' && !view.question && <section className="screen-message"><h2>Ведущий читает вопрос</h2></section>}
    {view.phase === 'LOCKED' && !view.question && <section className="screen-message"><h2>Отвечает: {names[view.responderId ?? ''] ?? 'игрок'}</h2></section>}
    {view.phase === 'REVEAL' && view.question && <section className="screen-reveal"><h2>Ответ</h2><Material question={view.question} answer={view.question.answer} mediaToken={mediaToken} /></section>}
    {view.phase === 'REVEAL' && view.revealDeltas.length > 0 && <section className="screen-deltas" aria-label="Изменения очков">
      {view.revealDeltas.map(entry => <p key={entry.id}>{names[entry.playerId] ?? 'Игрок'}: {entry.delta > 0 ? '+' : ''}{entry.delta}</p>)}
    </section>}
    {view.phase === 'TRANSFER' && <section className="screen-message"><h2>Вопрос передают другому игроку</h2></section>}
    {isResults && <section className="screen-message">
      <h2>{view.phase === 'FINISHED' ? 'Итоги игры' : 'Итоги раунда'}</h2>
      <ul aria-label="Рейтинг">{ranking.map(entry => <li key={entry.playerId}>{place(entry.points)}. {entry.name}: {entry.points}</li>)}</ul>
    </section>}
    {view.paused && <p className="screen-paused" role="status">Игра приостановлена</p>}
    {view.timer && <p className="screen-timer">{timerText(view.timer, now)}</p>}
    {mediaError && <p className="screen-media-error" role="alert">{mediaError}</p>}
    <footer className="screen-footer">
      <p>Выбирает: <strong>{names[view.chooserId ?? ''] ?? '—'}</strong></p>
      {!isResults && <div className="screen-leaders">{ranking.slice(0, 3).map(entry => <span key={entry.playerId}>{place(entry.points)}. {entry.name}: {entry.points}</span>)}</div>}
      <p className="screen-count">{view.connected.playerIds.length} игроков</p>
    </footer>
  </main>
}

function timerText(timer: ScreenView['timer'], now: number): string {
  if (!timer) return ''
  const ms = timer === null ? 0 : typeof timer.remainingMs === 'number' ? timer.remainingMs : timer.deadlineMs - now
  if (ms <= 0) return 'Время вышло'
  return `Осталось ${Math.ceil(ms / 1000)} сек.`
}
