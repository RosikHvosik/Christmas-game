import { randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'

const cookieName = 'quiz-local-admin'
const localSession = randomBytes(32).toString('base64url')
const loopbackHosts = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function isLoopback(request: FastifyRequest): boolean {
  return loopbackAddresses.has(request.ip) && loopbackHosts.test(request.headers.host ?? '')
}

function rejectAdmin(reply: FastifyReply) {
  return reply.code(403).send({ code: 'ADMIN_REQUIRED', message: 'Откройте админку на ноутбуке организатора' })
}

export function startLocalAdminSession(request: FastifyRequest, reply: FastifyReply): boolean {
  if (!isLoopback(request)) {
    rejectAdmin(reply)
    return false
  }
  reply.header('Cache-Control', 'no-store')
  reply.header('Set-Cookie', `${cookieName}=${localSession}; Path=/api; HttpOnly; SameSite=Strict`)
  return true
}

export function isLocalAdmin(request: FastifyRequest): boolean {
  if (!isLoopback(request)) return false
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (request.headers.origin !== `${request.protocol}://${request.headers.host}`) return false
  }
  return (request.headers.cookie ?? '').split(';').some(cookie => cookie.trim() === `${cookieName}=${localSession}`)
}

export function requireLocalAdmin(request: FastifyRequest, reply: FastifyReply): boolean {
  if (isLocalAdmin(request)) return true
  rejectAdmin(reply)
  return false
}
