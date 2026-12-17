import { useEffect, useState } from 'react'
import type { DraftPack } from '../../shared/pack.js'
import type { ImportPreview, MediaInfo } from '../../shared/api.js'
import type { SessionLinks } from '../../shared/api.js'
import { makeQrDataUrl } from '../connection/index.js'
import './admin.css'

type PackItem = Pick<DraftPack, 'id' | 'name' | 'version'>

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { ...init, headers: { ...(init?.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...init?.headers } })
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { message?: string } | null
    throw new Error(error?.message ?? `Ошибка ${response.status}`)
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

export function AdminPage() {
  const [packs, setPacks] = useState<PackItem[]>([])
  const [selected, setSelected] = useState<DraftPack | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [previewName, setPreviewName] = useState('Импортированный пакет')
  const [session, setSession] = useState<Pick<SessionLinks, 'sessionId' | 'joinCode' | 'joinUrl'> | null>(null)
  const [hostPairUrl, setHostPairUrl] = useState('')
  const [joinQr, setJoinQr] = useState('')
  const [hostQr, setHostQr] = useState('')
  const [penaltyEnabled, setPenaltyEnabled] = useState(true)
  const [answerSeconds, setAnswerSeconds] = useState(15)
  const [falseStartSeconds, setFalseStartSeconds] = useState(1)
  const [lanOrigin, setLanOrigin] = useState('')

  async function refresh() {
    try { setPacks(await api<PackItem[]>('/packs')); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось загрузить пакеты') }
  }
  useEffect(() => { void refresh() }, [])
  useEffect(() => {
    if (!session?.joinUrl) { setJoinQr(''); return }
    let active = true
    void makeQrDataUrl(session.joinUrl).then(value => { if (active) setJoinQr(value) }).catch(() => { if (active) setJoinQr('') })
    return () => { active = false }
  }, [session?.joinUrl])
  useEffect(() => {
    if (!hostPairUrl) { setHostQr(''); return }
    let active = true
    void makeQrDataUrl(hostPairUrl).then(value => { if (active) setHostQr(value) }).catch(() => { if (active) setHostQr('') })
    return () => { active = false }
  }, [hostPairUrl])

  useEffect(() => {
    void api<Pick<SessionLinks, 'sessionId' | 'joinCode' | 'joinUrl'> | null>('/sessions/current')
      .then(value => setSession(value)).catch(() => undefined)
  }, [])

  async function create() {
    setBusy(true)
    try { const pack = await api<DraftPack>('/packs', { method: 'POST', body: JSON.stringify({ name: name.trim() || 'Новая викторина' }) }); setSelected(pack); setName(''); await refresh() }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось создать пакет') }
    finally { setBusy(false) }
  }
  async function open(id: string) {
    try { setSelected(await api<DraftPack>(`/packs/${id}`)); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось открыть пакет') }
  }
  async function save() {
    if (!selected) return
    setBusy(true)
    try { setSelected(await api<DraftPack>(`/packs/${selected.id}`, { method: 'PUT', body: JSON.stringify(selected) })); setError('Черновик сохранён'); await refresh() }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось сохранить пакет') }
    finally { setBusy(false) }
  }
  async function uploadFile(roundIndex: number, topicIndex: number, questionIndex: number, file?: File) {
    if (!file) return
    const form = new FormData(); form.append('file', file)
    setBusy(true)
    try {
      const media = await api<MediaInfo>('/media', { method: 'POST', body: form })
      updateQuestion(roundIndex, topicIndex, questionIndex, { type: media.type, mediaId: media.id })
      setError('Файл загружен. Сохраните черновик.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось загрузить файл') }
    finally { setBusy(false) }
  }
  async function importFile(file?: File) {
    if (!file) return
    const form = new FormData(); form.append('file', file)
    setBusy(true)
    try { const result = await api<ImportPreview>('/imports/preview', { method: 'POST', body: form }); setPreview(result); setPreviewName(result.pack?.name || file.name.replace(/\.[^.]+$/, '')); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось проверить импорт') }
    finally { setBusy(false) }
  }
  async function commitPreview() {
    if (!preview?.importId) return
    setBusy(true)
    try { const pack = await api<DraftPack>('/imports/commit', { method: 'POST', body: JSON.stringify({ importId: preview.importId, name: previewName }) }); setSelected(pack); setPreview(null); await refresh() }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось завершить импорт') }
    finally { setBusy(false) }
  }
  async function startSession() {
    if (!selected) return
    setBusy(true)
    try {
      const saved = await api<DraftPack>(`/packs/${selected.id}`, { method: 'PUT', body: JSON.stringify(selected) })
      setSelected(saved)
      const links = await api<SessionLinks>('/sessions', { method: 'POST', body: JSON.stringify({
        packId: saved.id, penaltyEnabled, answerSeconds, falseStartSeconds,
        ...(lanOrigin.trim() ? { lanOrigin: lanOrigin.trim() } : {}),
      }) })
      setSession(links)
      setHostPairUrl(links.hostPairUrl)
      setError('Партия создана. Покажите QR игрокам и ведущему.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось запустить партию') }
    finally { setBusy(false) }
  }
  async function rePairHost() {
    if (!session) return
    setBusy(true)
    try {
      const result = await api<Pick<SessionLinks, 'hostPairUrl'>>(`/sessions/${session.sessionId}/pair`, {
        method: 'POST', body: JSON.stringify(lanOrigin.trim() ? { lanOrigin: lanOrigin.trim() } : {}),
      })
      setHostPairUrl(result.hostPairUrl)
      setError('Новое приглашение ведущего готово. Предыдущее приглашение отозвано.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось создать приглашение') }
    finally { setBusy(false) }
  }

  return <main className="admin-page">
    <header><h1>Викторина</h1><p>Пакеты вопросов</p></header>
    {error && <p role="status" className="admin-message">{error}</p>}
    <section className="admin-layout">
      <aside className="admin-list">
        <form onSubmit={event => { event.preventDefault(); void create() }}>
          <label>Новый пакет<input value={name} onChange={event => setName(event.target.value)} placeholder="Название викторины" /></label>
          <button disabled={busy}>Создать пакет</button>
        </form>
        <h2>Сохранённые пакеты</h2>
        <label>Импорт CSV или ZIP<input type="file" accept=".csv,.zip,text/csv,application/zip" onChange={event => void importFile(event.target.files?.[0])} /></label>
        {preview && <section className="admin-import"><h3>Предпросмотр импорта</h3><p>{preview.questionCount} ячеек</p>{preview.issues.map((issue, i) => <p key={i}>{issue.row ? `Строка ${issue.row}: ` : ''}{issue.field ? `${issue.field}: ` : ''}{issue.message}</p>)}{preview.importId && <><label>Название пакета<input value={previewName} onChange={event => setPreviewName(event.target.value)} /></label><button disabled={busy} onClick={() => void commitPreview()}>Создать пакет</button></>}</section>}
        {packs.map(pack => <button className="admin-pack" key={pack.id} onClick={() => void open(pack.id)}>{pack.name}<small>Версия {pack.version}</small></button>)}
      </aside>
      <section className="admin-editor">
        {!selected ? <p>Выберите пакет или создайте новый.</p> : <>
          <label>Название<input value={selected.name} onChange={event => setSelected({ ...selected, name: event.target.value })} /></label>
          <h2>{selected.rounds.length} раунд(а)</h2>
          {selected.rounds.map((round, ri) => <fieldset key={round.id}><legend><input aria-label="Название раунда" value={round.name} onChange={event => updateRound(ri, { name: event.target.value })} /></legend>
            <div className="admin-grid">{round.topics.map((topic, ti) => <section key={topic.id}><h3><input aria-label="Название темы" value={topic.name} onChange={event => updateTopic(ri, ti, { name: event.target.value })} /></h3>{topic.questions.map((question, qi) => <div className="admin-cell" key={question.id}>
              <label>{qi + 1}. Цена<input aria-label={`${topic.name}, ячейка ${qi + 1}, цена`} type="number" min="1" max="99999" value={question.points ?? ''} onChange={event => updateQuestion(ri, ti, qi, { points: event.target.value ? Number(event.target.value) : null })} /></label>
              <select aria-label="Событие" value={question.event} onChange={event => updateQuestion(ri, ti, qi, { event: event.target.value as typeof question.event })}><option value="normal">Обычный</option><option value="cat">Кот</option><option value="bonus">Бонус</option><option value="auction">Аукцион</option></select>
              <input aria-label="Вопрос" placeholder="Вопрос" value={question.prompt} onChange={event => updateQuestion(ri, ti, qi, { prompt: event.target.value })} />
              <input aria-label="Ответ" placeholder="Ответ" value={question.answer} onChange={event => updateQuestion(ri, ti, qi, { answer: event.target.value })} />
              <input aria-label="Заметка ведущему" placeholder="Заметка ведущему" value={question.note ?? ''} onChange={event => updateQuestion(ri, ti, qi, { note: event.target.value })} />
              <label>Медиа<input aria-label="Файл к вопросу" type="file" accept="image/jpeg,image/png,image/webp,audio/mpeg,audio/wav" onChange={event => void uploadFile(ri, ti, qi, event.target.files?.[0])} /></label>
            </div>)}</section>)}</div>
            <button onClick={() => addTopic(ri)}>Добавить тему</button><button onClick={() => addSlot(ri)}>Добавить позицию</button>
          </fieldset>)}
          <button onClick={addRound}>Добавить раунд</button>
          <button disabled={busy} onClick={() => void save()}>Сохранить черновик</button>
          <a href={`/api/packs/${selected.id}/export`}>Экспортировать ZIP</a>
          <section className="admin-session">
            <h2>Запуск партии</h2>
            <label>Адрес для телефонов в локальной сети<input value={lanOrigin} onChange={event => setLanOrigin(event.target.value)} placeholder="Например, http://192.168.1.20:3000" /></label>
            <label><input type="checkbox" checked={penaltyEnabled} onChange={event => setPenaltyEnabled(event.target.checked)} /> Штраф за неправильный ответ</label>
            <label>Таймер ответа, секунд (0 — выключен)<input type="number" min="0" max="120" value={answerSeconds} onChange={event => setAnswerSeconds(Number(event.target.value))} /></label>
            <label>Задержка за фальстарт, секунд (0 — выключена)<input type="number" min="0" max="5" value={falseStartSeconds} onChange={event => setFalseStartSeconds(Number(event.target.value))} /></label>
            <button disabled={busy} onClick={() => void startSession()}>Сохранить пакет и запустить партию</button>
            {session && <div className="admin-session-links">
              <section><h3>Игроки</h3><p>Код входа: <strong>{session.joinCode}</strong></p><a href={session.joinUrl}>{session.joinUrl}</a>{joinQr && <img src={joinQr} alt="QR-код входа игроков" />}</section>
              <section><h3>Ведущий</h3>{hostPairUrl ? <><a href={hostPairUrl}>Открыть приглашение ведущего</a>{hostQr && <img src={hostQr} alt="QR-код приглашения ведущего" />}</> : <p>Создайте приглашение ведущего.</p>}<button disabled={busy} onClick={() => void rePairHost()}>Перепривязать ведущего</button></section>
            </div>}
          </section>
        </>}
      </section>
    </section>
    {session && !selected && <section className="admin-session">
      <h2>Текущая партия</h2>
      <p>Код входа игроков: <strong>{session.joinCode}</strong></p>
      <a href={session.joinUrl}>{session.joinUrl}</a>
      {joinQr && <img src={joinQr} alt="QR-код входа игроков" />}
      <p>{hostPairUrl ? 'Приглашение ведущего уже выпущено.' : 'Выпустите новое приглашение для подключения ведущего.'}</p>
      {hostQr && <img src={hostQr} alt="QR-код приглашения ведущего" />}
      <button disabled={busy} onClick={() => void rePairHost()}>Перепривязать ведущего</button>
    </section>}
  </main>

  function updateQuestion(roundIndex: number, topicIndex: number, questionIndex: number, patch: Partial<DraftPack['rounds'][number]['topics'][number]['questions'][number]>) {
    setSelected(current => {
      if (!current) return current
      const rounds = [...current.rounds]
      const round = rounds[roundIndex]
      const topics = [...round.topics]
      const topic = topics[topicIndex]
      const questions = [...topic.questions]
      questions[questionIndex] = { ...questions[questionIndex], ...patch }
      topics[topicIndex] = { ...topic, questions }
      rounds[roundIndex] = { ...round, topics }
      return { ...current, rounds }
    })
  }
  function updateRound(roundIndex: number, patch: Partial<DraftPack['rounds'][number]>) {
    setSelected(current => current ? { ...current, rounds: current.rounds.map((round, i) => i === roundIndex ? { ...round, ...patch } : round) } : current)
  }
  function updateTopic(roundIndex: number, topicIndex: number, patch: Partial<DraftPack['rounds'][number]['topics'][number]>) {
    setSelected(current => current ? { ...current, rounds: current.rounds.map((round, ri) => ri !== roundIndex ? round : { ...round, topics: round.topics.map((topic, ti) => ti === topicIndex ? { ...topic, ...patch } : topic) }) } : current)
  }
  function addTopic(roundIndex: number) {
    setSelected(current => current ? { ...current, rounds: current.rounds.map((round, ri) => ri !== roundIndex ? round : { ...round, topics: [...round.topics, { id: crypto.randomUUID(), name: `Тема ${round.topics.length + 1}`, questions: round.topics[0].questions.map(() => ({ id: crypto.randomUUID(), points: null, type: 'text' as const, prompt: '', mediaId: null, answer: '', event: 'normal' as const })) }] }) } : current)
  }
  function addSlot(roundIndex: number) {
    setSelected(current => current ? { ...current, rounds: current.rounds.map((round, ri) => ri !== roundIndex ? round : { ...round, topics: round.topics.map(topic => ({ ...topic, questions: [...topic.questions, { id: crypto.randomUUID(), points: null, type: 'text', prompt: '', mediaId: null, answer: '', event: 'normal' }] })) }) } : current)
  }
  function addRound() {
    setSelected(current => current ? { ...current, rounds: [...current.rounds, { id: crypto.randomUUID(), name: `Раунд ${current.rounds.length + 1}`, kind: 'board', topics: [{ id: crypto.randomUUID(), name: 'Тема 1', questions: Array.from({ length: 6 }, () => ({ id: crypto.randomUUID(), points: null, type: 'text', prompt: '', mediaId: null, answer: '', event: 'normal' })) }] }] } : current)
  }
}

export default AdminPage
