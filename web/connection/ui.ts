import { useEffect, useState } from 'react'

export function commandId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function useServerTime(serverNowMs: number | null, ticking: boolean) {
  const [time, setTime] = useState(serverNowMs ?? 0)
  useEffect(() => {
    if (serverNowMs === null) return
    const receivedAt = performance.now()
    setTime(serverNowMs)
    if (!ticking) return
    const interval = window.setInterval(() => setTime(serverNowMs + performance.now() - receivedAt), 200)
    return () => window.clearInterval(interval)
  }, [serverNowMs, ticking])
  return time
}
