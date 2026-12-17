import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { io } from 'socket.io-client'
import { requireLocalAdmin } from '../server/admin-access.js'
import { createApp } from '../server/main.js'
import { createGameModules } from '../server/modules.js'

test('рабочие модули открывают четыре страницы и защищают HTTP и Socket.IO', { timeout: 8000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'Моя викторина '))
  try {
    const app = await createApp({ dataDir, modules: createGameModules() })
    try {
      const url = await app.listen({ host: '127.0.0.1', port: 0 })
      const local = { remoteAddress: '127.0.0.1', headers: { host: new URL(url).host } }
      for (const path of ['/admin', '/host', '/screen', '/play']) {
        const result = await app.inject({ ...local, url: path })
        assert.equal(result.statusCode, 200, path)
        assert.match(result.body, /id="root"/)
      }
      assert.deepEqual((await app.inject('/api/health')).json(), { status: 'ok' })
      assert.equal((await app.inject('/api/packs')).statusCode, 403)
      const admin = await app.inject({ ...local, url: '/admin' })
      const cookie = String(admin.headers['set-cookie']).split(';', 1)[0]
      const headers = { ...local.headers, cookie }
      assert.deepEqual((await app.inject({ ...local, url: '/api/packs', headers })).json(), [])
      assert.equal((await app.inject({ ...local, url: '/api/sessions/current', headers })).json(), null)
      assert.equal((await app.inject('/api/unknown')).statusCode, 404)
      const handshake = await fetch(new URL('/socket.io/?EIO=4&transport=polling', url), { signal: AbortSignal.timeout(2000) })
      assert.equal(handshake.status, 200)
      assert.match(await handshake.text(), /^0\{.*"sid":/)
      const socket = io(url, { reconnection: false, timeout: 2000, autoConnect: false })
      try {
        const error = new Promise<Error>(resolve => socket.once('connect_error', resolve))
        socket.connect()
        assert.match((await error).message, /Ключ доступа недействителен/)
      } finally {
        socket.close()
      }
    } finally {
      await app.close()
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('админский доступ требует loopback, локальную сессию и Origin для записи', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'Админ викторины '))
  const remoteAddress = '127.0.0.1'
  const host = 'localhost:3000'
  try {
    const app = await createApp({ dataDir, modules: { content(app) {
      app.post('/admin-test', (request, reply) => {
        if (!requireLocalAdmin(request, reply)) return reply
        return { status: 'ok' }
      })
    } } })
    try {
      const admin = await app.inject({ url: '/admin', remoteAddress, headers: { host } })
      assert.equal(admin.statusCode, 200)
      const cookie = String(admin.headers['set-cookie']).split(';', 1)[0]
      assert.match(cookie, /^quiz-local-admin=/)
      const mutation = { method: 'POST' as const, url: '/api/admin-test', remoteAddress }
      const origin = `http://${host}`
      assert.equal((await app.inject({ ...mutation, headers: { host, cookie, origin } })).statusCode, 200)
      assert.equal((await app.inject({ ...mutation, headers: { host, origin } })).statusCode, 403)
      assert.equal((await app.inject({ ...mutation, headers: { host, cookie, origin: 'http://example.com' } })).statusCode, 403)
      assert.equal((await app.inject({ ...mutation, remoteAddress: '192.168.1.2', headers: { host, cookie, origin } })).statusCode, 403)
      assert.equal((await app.inject({ url: '/admin', remoteAddress, headers: { host: 'example.com' } })).statusCode, 403)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
