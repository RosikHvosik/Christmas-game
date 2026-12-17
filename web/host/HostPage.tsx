import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Ack, Command, HostAction } from '../../shared/commands.js'
import { BOARD_PAGE_SIZE } from '../../shared/game.js'
import type { GameTransport, HostView } from '../../shared/game.js'
import { commandId, useServerTime } from '../connection/ui.js'
import './host.css'

type Props = { transport: GameTransport<'host'> }

export function HostPage({ transport }: Props) {
  const [view, setView] = useState<HostView | null>(null)
  const [connected, setConnected] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const now = useServerTime(view?.serverNowMs ?? null, Boolean(view?.timer?.deadlineMs || view?.phase === 'OPEN'))
  const [error, setError] = useState('')
  const [recovery, setRecovery] = useState<string | null>(null)
  const [playerId, setPlayerId] = useState('')
  const [firstChooser, setFirstChooser] = useState('')
  const [bidPlayer, setBidPlayer] = useState('')
  const [bidAmount, setBidAmount] = useState('')
  const [delta, setDelta] = useState('')
  const [reason, setReason] = useState('')
  const [answerSeconds, setAnswerSeconds] = useState<string | null>(null)
  const [falseStartSeconds, setFalseStartSeconds] = useState<string | null>(null)

  useEffect(() => {
    const offState = transport.subscribe(setView)
    const offConnection = transport.subscribeConnection(setConnected)
    return () => { offState(); offConnection() }
  }, [transport])

  async function send(type: HostAction, payload: Record<string, unknown> = {}) {
    if (!view || inFlight.current || !connected) return
    inFlight.current = true
    setBusy(true)
    setError('')
    const command = { id: commandId(), revision: view.revision, type, payload } as Command
    try {
      const ack: Ack = await transport.send(command)
      if (!ack.ok) setError(ack.message ?? `Команда отклонена: ${ack.code}`)
      else if (type === 'recoveryCode' && ack.recovery) setRecovery(ack.recovery.code)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Не удалось отправить команду')
    } finally { inFlight.current = false; setBusy(false) }
  }

  if (!view) return <main className="host-page"><p>Подключение к игре…</p></main>
  const allowed = new Set(view.allowedActions)
  const can = (action: HostAction) => allowed.has(action) && !busy && connected
  const label = (id: string | null) => view.scores.find(score => score.playerId === id)?.name ?? 'Игрок'
  const question = view.question

  function submitAdjust(event: FormEvent) {
    event.preventDefault()
    const amount = Number(delta)
    if (playerId && Number.isSafeInteger(amount) && reason.trim()) void send('adjust', { playerId, delta: amount, reason: reason.trim() })
  }

  return <main className="host-page">
    <header className="host-header"><div><h1>Ведущий</h1><p>Раунд {view.round.index + 1} из {view.round.total} · {view.round.name}</p></div>
      <span role="status" className={connected ? 'host-online' : 'host-offline'}>{connected ? 'На связи' : 'Нет связи'}</span>
    </header>
    {view.paused && <section className="host-alert"><p>Игра приостановлена</p>
      <button disabled={!can('resume')} onClick={() => void send('resume')}>Продолжить игру</button>
    </section>}
    {error && <p role="alert" className="host-alert">{error}</p>}
    {recovery && <p role="status" className="host-alert">Код восстановления. Покажите его игроку {label(playerId)}: <strong>{recovery}</strong></p>}

    <section className="host-card">
      <div className="host-score-list">{view.scores.map(score => <article key={score.playerId}>
        <strong>{score.name}</strong><span>{score.points}</span>{view.connected.playerIds.includes(score.playerId) ? <small>На связи</small> : <small>Отключён</small>}
        {view.pendingPlayers.some(player => player.id === score.playerId) && <button disabled={!can('admit')} onClick={() => void send('admit', { playerId: score.playerId })}>Допустить</button>}
        <button disabled={!can('recoveryCode')} onClick={() => { setPlayerId(score.playerId); setRecovery(null); void send('recoveryCode', { playerId: score.playerId }) }}>Код доступа</button>
      </article>)}</div>
      {view.pendingPlayers.filter(player => !view.scores.some(score => score.playerId === player.id)).map(player => <button key={player.id} disabled={!can('admit')} onClick={() => void send('admit', { playerId: player.id })}>Допустить {player.name}</button>)}
    </section>

    {view.board && <section className="host-card"><h2>Поле</h2><p>Выбирает {label(view.chooserId)}</p>
      {view.phase === 'BOARD' && (view.board.rows > BOARD_PAGE_SIZE || view.board.cols > BOARD_PAGE_SIZE) && <div className="host-actions">
        {(['row', 'col'] as const).map(axis => {
          const page = view.board!.page
          const total = Math.ceil((axis === 'row' ? view.board!.rows : view.board!.cols) / BOARD_PAGE_SIZE)
          if (total <= 1) return null
          return <label key={axis}>{axis === 'row' ? 'Страница тем' : 'Страница цен'}<select value={page[axis]} disabled={!can('boardPage')}
            onChange={event => void send('boardPage', { ...page, [axis]: Number(event.target.value) })}>
            {Array.from({ length: total }, (_, index) => <option key={index} value={index}>{index + 1}</option>)}
          </select></label>
        })}
      </div>}
      <div className="host-board">{view.board.topics.map(topic => <div key={topic.id} className="host-topic"><strong>{topic.name}</strong>{topic.cells.map(cell => <button key={cell.id} disabled={!can('select') || cell.status === 'closed'} onClick={() => void send('select', { questionId: cell.id })}>{cell.status === 'closed' ? '—' : cell.points}</button>)}</div>)}</div>
      <label>Назначить выбирающего<select value={playerId} onChange={event => setPlayerId(event.target.value)}><option value="">Игрок</option>{view.scores.map(score => <option key={score.playerId} value={score.playerId}>{score.name}</option>)}</select></label>
      <button disabled={!can('setChooser') || !playerId} onClick={() => void send('setChooser', { playerId })}>Назначить</button>
      <button disabled={!can('finish')} onClick={() => { if (window.confirm('Завершить игру?')) void send('finish') }}>Завершить игру</button>
    </section>}

    {view.phase === 'AUCTION' && view.auction && <section className="host-card"><h2>Торги · {view.auction.topic}</h2><p>Начальная ставка {view.auction.startingAmount}</p>
      <label>Участник<select value={bidPlayer} onChange={event => setBidPlayer(event.target.value)}><option value="">Выбирающий ({label(view.chooserId)})</option>{view.scores.map(score => <option key={score.playerId} value={score.playerId}>{score.name}</option>)}</select></label>
      <label>Итоговая ставка<input type="number" inputMode="numeric" min="1" value={bidAmount} onChange={event => setBidAmount(event.target.value)} /></label>
      {bidPlayer && view.auction.bounds[bidPlayer] && <small>Допустимо {view.auction.bounds[bidPlayer]!.min}–{view.auction.bounds[bidPlayer]!.max}</small>}
      <button disabled={!can('setBid') || !bidAmount} onClick={() => void send('setBid', { playerId: bidPlayer || view.chooserId, amount: Number(bidAmount) })}>Зафиксировать ставку</button>
    </section>}

    {question && <section className="host-card"><p className="host-phase">{view.phase}</p>
      {view.phase === 'TRANSFER' ? <><h2>Передача вопроса</h2><p>Материал пока закрыт</p><label>Получатель<select value={playerId} onChange={event => setPlayerId(event.target.value)}><option value="">Выберите игрока</option>{view.scores.filter(score => score.playerId !== view.chooserId).map(score => <option key={score.playerId} value={score.playerId}>{score.name}</option>)}</select></label><button disabled={!can('transfer') || !playerId} onClick={() => void send('transfer', { playerId })}>Передать</button><button disabled={!can('fallbackNormal')} onClick={() => void send('fallbackNormal')}>Обычный вопрос</button></>
        : <><h2>{question.topic} · {question.points}</h2><p className="host-prompt">{question.prompt}</p>{question.type === 'image' && question.mediaUrl && <button disabled={!can('zoom')} onClick={() => void send('zoom', { enabled: !question.zoom })}>{question.zoom ? 'Уменьшить картинку' : 'Увеличить картинку'}</button>}
          {question.type === 'audio' && question.mediaUrl && <div className="host-actions">
            <button disabled={!can('audio')} onClick={() => void send('audio', { action: 'play' })}>Воспроизвести</button>
            <button disabled={!can('audio')} onClick={() => void send('audio', { action: 'pause' })}>Остановить звук</button>
            <button disabled={!can('audio')} onClick={() => void send('audio', { action: 'restart' })}>С начала</button>
            {view.mediaStatus?.error && <p role="alert">{view.mediaStatus.error}</p>}
          </div>}
          {question.textPageCount > 1 && <div className="host-actions">
            <button disabled={!can('textPage') || question.textPage === 0} onClick={() => void send('textPage', { index: question.textPage - 1 })}>Предыдущая страница</button>
            <button disabled={!can('textPage') || question.textPage + 1 >= question.textPageCount} onClick={() => void send('textPage', { index: question.textPage + 1 })}>Следующая страница</button>
          </div>}
          {question.note && <details><summary>Комментарий ведущему</summary><p>{question.note}</p></details>}
          <aside className="host-answer"><strong>Правильный ответ</strong><p>{question.answer}</p></aside>
          {view.auction?.recipientId && <p>Отвечает {label(view.auction.recipientId)} · ставка {view.auction.bidAmount}</p>}
          {view.phase === 'READING' && <button disabled={!can('open')} onClick={() => void send('open')}>Можно отвечать</button>}
          {view.phase === 'OPEN' && <><p>Принимаются сигналы</p><button disabled={!can('clearFalseStarts')} onClick={() => void send('clearFalseStarts')}>Снять фальстарты</button></>}
          {view.phase === 'LOCKED' && <><p className="host-responder">Отвечает {label(view.responderId)}</p>{view.timer && <p role="timer">{Math.max(0, Math.ceil((view.timer.deadlineMs !== undefined ? view.timer.deadlineMs - now : view.timer.remainingMs) / 1000))} секунд</p>}
            <div className="host-actions"><button className="host-correct" disabled={!can('judge')} onClick={() => void send('judge', { correct: true })}>Верно +{view.judging?.correctDelta ?? question.points}</button><button className="host-wrong" disabled={!can('judge')} onClick={() => void send('judge', { correct: false })}>Неверно {view.judging?.wrongDelta ?? 0}</button></div>
            <button disabled={!can('resetLock')} onClick={() => void send('resetLock')}>Открыть снова</button>
            <div className="host-actions"><button disabled={!can('pauseTimer')} onClick={() => void send('pauseTimer')}>Пауза</button><button disabled={!can('resumeTimer')} onClick={() => void send('resumeTimer')}>Продолжить</button><button disabled={!can('addTime')} onClick={() => void send('addTime')}>+10 секунд</button></div>
          </>}
          {view.phase === 'READING' || view.phase === 'OPEN' ? <button disabled={!can('callRecipient')} onClick={() => void send('callRecipient')}>Отвечает получатель</button> : null}
          {view.allowedActions.includes('skip') && <button disabled={!can('skip')} onClick={() => void send('skip')}>Никто не ответил</button>}
          {view.allowedActions.includes('undo') && <button disabled={!can('undo')} onClick={() => void send('undo')}>Отменить решение</button>}
          {view.phase === 'REVEAL' && <button disabled={!can('close')} onClick={() => void send('close')}>К полю</button>}
        </>}
    </section>}

    {view.phase === 'ROUND_END' && can('nextRound') && <button onClick={() => void send('nextRound')}>Следующий раунд</button>}
    {view.phase === 'LOBBY' && <section className="host-card"><h2>Старт партии</h2>
      <label>Первый выбирающий<select value={firstChooser || view.scores[0]?.playerId || ''} onChange={event => setFirstChooser(event.target.value)}>
        {view.scores.map(score => <option key={score.playerId} value={score.playerId}>{score.name}</option>)}
      </select></label>
      <button disabled={!can('start') || !view.scores.length} onClick={() => void send('start', { chooserId: firstChooser || view.scores[0]?.playerId })}>Начать партию</button>
    </section>}
    {['LOBBY', 'BOARD'].includes(view.phase) && <form className="host-card" onSubmit={event => {
      event.preventDefault()
      void send('configure', {
        answerSeconds: Number(answerSeconds ?? view.settings.answerSeconds),
        falseStartSeconds: Number(falseStartSeconds ?? view.settings.falseStartSeconds),
      })
    }}>
      <h2>Время ответа</h2>
      <label>Таймер, секунд (0 или 5–120)<input type="number" min="0" max="120" value={answerSeconds ?? view.settings.answerSeconds} disabled={!can('configure')} onChange={event => setAnswerSeconds(event.target.value)} required /></label>
      <label>Фальстарт, секунд (0–5)<input type="number" min="0" max="5" value={falseStartSeconds ?? view.settings.falseStartSeconds} disabled={!can('configure')} onChange={event => setFalseStartSeconds(event.target.value)} required /></label>
      <button disabled={!can('configure')}>Сохранить время</button>
    </form>}

    {(view.phase === 'READING' || view.phase === 'OPEN') && <section className="host-card"><h2>Фальстарты</h2>{view.falseStarts.map(item => <p key={item.playerId}>{label(item.playerId)}{item.blockedUntilMs ? ` · до ${Math.max(0, Math.ceil((item.blockedUntilMs - now) / 1000))} с` : ''}</p>)}{view.phase === 'READING' && view.falseStarts.length > 0 && <button disabled={!can('clearFalseStarts')} onClick={() => void send('clearFalseStarts')}>Снять фальстарты</button>}</section>}

    {view.board && <form className="host-card" onSubmit={submitAdjust}><h2>Корректировка счёта</h2><label>Игрок<select value={playerId} onChange={event => setPlayerId(event.target.value)} required><option value="">Выберите</option>{view.scores.map(score => <option key={score.playerId} value={score.playerId}>{score.name}</option>)}</select></label><label>Изменение очков<input type="number" step="1" value={delta} onChange={event => setDelta(event.target.value)} required /></label><label>Причина<input value={reason} onChange={event => setReason(event.target.value)} required /></label><button disabled={!can('adjust')}>Сохранить</button></form>}
    {view.journal.length > 0 && <section className="host-card"><h2>Журнал</h2>{view.journal.map(entry => <p key={entry.id}>{label(entry.playerId)} · {entry.delta > 0 ? '+' : ''}{entry.delta} · {entry.reason}</p>)}</section>}
  </main>
}

export default HostPage
