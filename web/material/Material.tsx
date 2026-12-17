import { useEffect, useRef, useState } from 'react'
import type { VisibleQuestion } from '../../shared/game.js'

/** Shared public rendering for a question's text, image or audio attachment. */
export function Material({
  question,
  answer,
  mediaToken,
  onAudioStatus,
}: {
  question: VisibleQuestion
  answer?: string
  mediaToken?: string
  onAudioStatus?: (status: 'playing' | 'paused' | 'ended' | 'error', positionMs: number, error?: string) => void
}) {
  const [authorizedUrl, setAuthorizedUrl] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const mediaUrl = mediaToken ? authorizedUrl : question.mediaUrl
  useEffect(() => {
    if (!mediaToken || !question.mediaUrl) { setAuthorizedUrl(null); return }
    const controller = new AbortController()
    let objectUrl: string | null = null
    void fetch(question.mediaUrl, { headers: { Authorization: `Bearer ${mediaToken}` }, signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error(`Медиа недоступно (${response.status})`); return response.blob() })
      .then(blob => { if (!controller.signal.aborted) { objectUrl = URL.createObjectURL(blob); setAuthorizedUrl(objectUrl) } })
      .catch(() => { if (!controller.signal.aborted) setAuthorizedUrl(null) })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [mediaToken, question.mediaUrl])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio || question.type !== 'audio') return
    if (question.audio.action === 'restart') audio.currentTime = 0
    if (question.audio.action === 'pause') { audio.pause(); return }
    if (question.audio.action === 'play' || question.audio.action === 'restart') {
      void audio.play().catch(() => onAudioStatus?.('error', Math.round(audio.currentTime * 1000), 'Браузер не разрешил воспроизведение'))
    }
  }, [question.id, question.audio.sequence, question.audio.action, mediaUrl])

  return <section className={`quiz-material${question.zoom ? ' quiz-material--zoom' : ''}`} aria-label="Материал вопроса">
    <p className="quiz-material__topic">{question.topic} · {question.points} очков</p>
    <p className="quiz-material__prompt">{question.prompt.split('\n\n')[question.textPage] ?? question.prompt}</p>
    {question.type === 'image' && mediaUrl &&
      <img className="quiz-material__image" src={mediaUrl} alt="Иллюстрация к вопросу" />}
    {question.type === 'audio' && mediaUrl && <audio
      ref={audioRef}
      key={question.id}
      className="quiz-material__audio"
      src={mediaUrl}
      controls
      preload="metadata"
      onPlay={event => onAudioStatus?.('playing', Math.round(event.currentTarget.currentTime * 1000))}
      onPause={event => onAudioStatus?.('paused', Math.round(event.currentTarget.currentTime * 1000))}
      onEnded={event => onAudioStatus?.('ended', Math.round(event.currentTarget.currentTime * 1000))}
      onError={event => onAudioStatus?.('error', Math.round(event.currentTarget.currentTime * 1000), 'Не удалось загрузить аудио')}
    />}
    {question.textPageCount > 1 && <p className="quiz-material__page">Страница {question.textPage + 1} из {question.textPageCount}</p>}
    {answer !== undefined && <p className="quiz-material__answer"><strong>Ответ:</strong> {answer}</p>}
  </section>
}
