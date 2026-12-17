import { randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parse as parseCsv } from 'csv-parse/sync'
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate'
import type { FastifyInstance } from 'fastify'
import { commitImportBody, deletePackBody, type ImportIssue, type ImportPreview, type MediaInfo } from '../../shared/api.js'
import { csvColumns, csvRowSchema, draftPackSchema, playablePackSchema, type DraftPack } from '../../shared/pack.js'
import type { ModuleContext } from '../main.js'
import type { PlayablePackSource, Stores } from '../db/stores.js'
import { isLocalAdmin } from '../admin-access.js'
import { authorizeMedia } from '../live/index.js'

type PendingImport = { draft: DraftPack; media: Array<{ id: string; info: MediaInfo; bytes: Uint8Array }> }
const pending = new Map<string, PendingImport & { expires: number }>()
const MAX_IMAGE = 10 * 1024 * 1024
const MAX_AUDIO = 25 * 1024 * 1024
const MAX_ARCHIVE = 300 * 1024 * 1024

export function createPlayablePackSource(stores: Stores): PlayablePackSource {
  return { async loadPlayablePack(packId) {
    const draft = stores.packs.get(packId)
    if (!draft) return null
    const result = playablePackSchema.safeParse(draft)
    return result.success ? result.data : null
  } }
}

export function csvToDraft(text: string, name = 'Импортированный пакет', allowMedia = false): ImportPreview {
  const issues: ImportIssue[] = []
  let records: string[][]
  try {
    records = parseCsv(text.replace(/^\uFEFF/, ''), { delimiter: ';', bom: true, skip_empty_lines: true, relax_column_count: false }) as string[][]
  } catch (error) {
    return { importId: null, issues: [{ message: error instanceof Error ? error.message : 'Некорректный CSV' }], questionCount: 0, pack: null }
  }
  if (!records.length || records[0].join(';') !== csvColumns.join(';')) {
    return { importId: null, issues: [{ row: 1, message: `Заголовки должны быть: ${csvColumns.join(';')}` }], questionCount: 0, pack: null }
  }
  const rounds = new Map<string, { id: string; name: string; topics: Map<string, { id: string; name: string; questions: Array<DraftPack['rounds'][number]['topics'][number]['questions'][number] | null> }> }>()
  const seen = new Set<string>()
  records.slice(1).forEach((record, idx) => {
    const rowNo = idx + 2
    const parsed = csvRowSchema.safeParse(Object.fromEntries(csvColumns.map((key, i) => [key, record[i] ?? ''])))
    if (!parsed.success) {
      for (const issue of parsed.error.issues) issues.push({ row: rowNo, field: String(issue.path[0] ?? ''), message: issue.message })
      return
    }
    const row = parsed.data
    if (row.media && !allowMedia) issues.push({ row: rowNo, field: 'media', message: 'Для медиа используйте ZIP с файлами в media/' })
    const key = `${row.round}\0${row.topic}\0${row.slot}`
    if (seen.has(key)) { issues.push({ row: rowNo, field: 'slot', message: 'Повтор round, topic, slot' }); return }
    seen.add(key)
    let round = rounds.get(row.round)
    if (!round) { round = { id: randomUUID(), name: row.round, topics: new Map() }; rounds.set(row.round, round) }
    let topic = round.topics.get(row.topic)
    if (!topic) { topic = { id: randomUUID(), name: row.topic, questions: [] }; round.topics.set(row.topic, topic) }
    while (topic.questions.length < row.slot) topic.questions.push(null)
    topic.questions[row.slot - 1] = { id: randomUUID(), points: row.points, type: row.type, prompt: row.prompt, mediaId: null, answer: row.answer, event: row.event, ...(row.note ? { note: row.note } : {}) }
  })
  for (const [roundName, round] of rounds) for (const [topicName, topic] of round.topics) {
    if (topic.questions.some(question => question === null)) issues.push({ field: `${roundName}.${topicName}.slot`, message: 'Позиции ячеек должны идти подряд без пропусков' })
  }
  const pack: DraftPack = { id: randomUUID(), version: 1, name, rounds: [...rounds.values()].map(round => ({ id: round.id, name: round.name, kind: 'board', topics: [...round.topics.values()].map(topic => ({ id: topic.id, name: topic.name, questions: topic.questions.filter((q): q is NonNullable<typeof q> => q !== null) })) })) }
  const parsedPack = draftPackSchema.safeParse(pack)
  if (!parsedPack.success) for (const issue of parsedPack.error.issues) issues.push({ field: String(issue.path.join('.')), message: issue.message })
  return { importId: null, issues, questionCount: seen.size, pack: parsedPack.success && !issues.length ? parsedPack.data : null }
}

function validMedia(bytes: Uint8Array, type: string): string | null {
  if (type === 'image') {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
    if (bytes.length >= 8 && bytes[0] === 0x89 && strFromU8(bytes.subarray(1, 4)) === 'PNG') return 'image/png'
    if (bytes.length >= 12 && strFromU8(bytes.subarray(0, 4)) === 'RIFF' && strFromU8(bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  }
  if (type === 'audio') {
    if (bytes.length >= 12 && strFromU8(bytes.subarray(0, 4)) === 'RIFF' && strFromU8(bytes.subarray(8, 12)) === 'WAVE') return 'audio/wav'
    if (bytes.length >= 3 && strFromU8(bytes.subarray(0, 3)) === 'ID3' || bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg'
  }
  return null
}

function cleanExpired() { const now = Date.now(); for (const [id, item] of pending) if (item.expires < now) pending.delete(id) }
function packMediaIds(pack: DraftPack): Set<string> { return new Set(pack.rounds.flatMap(r => r.topics.flatMap(t => t.questions.map(q => q.mediaId).filter((id): id is string => id !== null)))) }

function csvEscape(value: unknown) { const text = String(value ?? ''); return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text }
function packCsv(pack: DraftPack, mediaNames = new Map<string, string>()) {
  const rows = [csvColumns.join(';')]
  for (const round of pack.rounds) for (const topic of round.topics) topic.questions.forEach((q, i) => rows.push([
    round.name, topic.name, i + 1, q.points ?? '', q.type, q.prompt, q.mediaId ? `media/${mediaNames.get(q.mediaId) ?? q.mediaId}` : '', q.answer, q.event, q.note ?? '',
  ].map(csvEscape).join(';')))
  return `\uFEFF${rows.join('\r\n')}\r\n`
}

export async function registerContent(app: FastifyInstance, context: ModuleContext): Promise<void> {
  const { stores, mediaDir } = context
  await app.register((await import('@fastify/multipart')).default, { limits: { fileSize: MAX_ARCHIVE, files: 1 } })
  const admin = isLocalAdmin
  const fail = (reply: { code: (status: number) => { send: (body: unknown) => unknown } }, status: number, code: string, message: string) => reply.code(status).send({ code, message })

  app.get('/packs', async (_req, reply) => admin(_req) ? stores.packs.list() : fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера'))
  app.post('/packs', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const body = req.body as { name?: unknown }
    if (typeof body?.name !== 'string' || !body.name.trim()) return fail(reply, 400, 'INVALID_REQUEST', 'Укажите название пакета')
    const pack: DraftPack = { id: randomUUID(), version: 1, name: body.name.trim(), rounds: [{ id: randomUUID(), name: 'Раунд 1', kind: 'board', topics: Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), name: `Тема ${i + 1}`, questions: Array.from({ length: 6 }, () => ({ id: randomUUID(), points: null, type: 'text', prompt: '', mediaId: null, answer: '', event: 'normal' })) })) }] }
    stores.packs.create(pack); return reply.code(201).send(pack)
  })
  app.get<{ Params: { id: string } }>('/packs/:id', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const pack = stores.packs.get(req.params.id); return pack ?? fail(reply, 404, 'NOT_FOUND', 'Пакет не найден')
  })
  app.put<{ Params: { id: string } }>('/packs/:id', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const current = stores.packs.get(req.params.id); if (!current) return fail(reply, 404, 'NOT_FOUND', 'Пакет не найден')
    const parsed = draftPackSchema.safeParse(req.body)
    if (!parsed.success || parsed.data.id !== req.params.id) return fail(reply, 400, 'INVALID_PACK', 'Проверьте поля черновика')
    if (parsed.data.version !== current.version) return fail(reply, 409, 'VERSION_CONFLICT', 'Пакет изменён в другой вкладке')
    const changed = { ...parsed.data, version: current.version + 1 }
    return stores.packs.replace(changed, current.version) ? changed : fail(reply, 409, 'VERSION_CONFLICT', 'Пакет изменён в другой вкладке')
  })
  app.delete<{ Params: { id: string } }>('/packs/:id', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    if (!deletePackBody.safeParse(req.body).success) return fail(reply, 400, 'CONFIRM_REQUIRED', 'Подтвердите удаление')
    return stores.packs.remove(req.params.id) ? reply.code(204).send() : fail(reply, 404, 'NOT_FOUND', 'Пакет не найден')
  })
  app.post('/media', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const part = await req.file(); if (!part) return fail(reply, 400, 'INVALID_MEDIA', 'Файл не передан')
    const bytes = await part.toBuffer(); const type = part.mimetype.startsWith('image/') ? 'image' : part.mimetype.startsWith('audio/') ? 'audio' : null
    if (!type) return fail(reply, 400, 'INVALID_MEDIA', 'Формат или размер медиа не поддерживается')
    const mime = validMedia(bytes, type); if (!mime || bytes.length > (type === 'image' ? MAX_IMAGE : MAX_AUDIO)) return fail(reply, 400, 'INVALID_MEDIA', 'Формат или размер медиа не поддерживается')
    const info: MediaInfo = { id: randomUUID(), type, mime, bytes: bytes.length }
    await writeFile(join(mediaDir, info.id), bytes, { flag: 'wx' })
    try { stores.transaction(() => stores.media.add(info)) }
    catch (error) { await unlink(join(mediaDir, info.id)).catch(() => undefined); throw error }
    return reply.code(201).send(info)
  })
  app.get<{ Params: { id: string } }>('/media/:id', async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return fail(reply, 404, 'NOT_FOUND', 'Медиа не найдено')
    const info = stores.media.get(req.params.id); if (!info) return fail(reply, 404, 'NOT_FOUND', 'Медиа не найдено')
    const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
    if (!admin(req) && (!bearer || !authorizeMedia(context, bearer, info.id))) return fail(reply, 403, 'FORBIDDEN', 'Доступ к медиа запрещён')
    const bytes = await readFile(join(mediaDir, info.id)); return reply.header('content-type', info.mime).header('content-length', bytes.length).header('cache-control', 'no-store').send(bytes)
  })
  app.post('/imports/preview', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const part = await req.file(); if (!part) return fail(reply, 400, 'INVALID_IMPORT', 'Файл не передан')
    const bytes = await part.toBuffer(); if (bytes.length > MAX_ARCHIVE) return fail(reply, 413, 'TOO_LARGE', 'Архив слишком большой')
    let text: string; let media: PendingImport['media'] = []
    try {
      if (part.filename.toLowerCase().endsWith('.zip')) {
        const files = unzipSync(bytes)
        const paths = Object.keys(files).filter(path => !path.endsWith('/')); let total = 0; const seen = new Set<string>();
        for (const path of paths) {
          const normalized = path.replaceAll('\\', '/');
          if (normalized.startsWith('/') || normalized.split('/').some(bit => !bit || bit === '.' || bit === '..') || seen.has(normalized) || normalized.toLowerCase().endsWith('.zip')) throw new Error('Опасный путь или вложенный архив')
          if (normalized !== 'questions.csv' && !normalized.startsWith('media/')) throw new Error('В ZIP допускаются только questions.csv и файлы в media/')
          seen.add(normalized); total += files[path].length; if (total > MAX_ARCHIVE) throw new Error('Распакованный архив превышает 300 МБ')
        }
        if (paths.length !== seen.size) throw new Error('Повтор пути в ZIP')
        const csv = files['questions.csv']; if (!csv) throw new Error('В ZIP отсутствует questions.csv'); text = strFromU8(csv)
        // Media staging is intentionally committed only after the complete import validates.
        const preview = csvToDraft(text, basename(part.filename, '.zip'), true)
        if (preview.pack) {
          const byPath = new Map<string, { id: string; info: MediaInfo; bytes: Uint8Array }>()
          for (const [idx, record] of (parseCsv(text.replace(/^\uFEFF/, ''), { delimiter: ';', bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[]).entries()) {
            if (!record.media) continue
            const raw = files[record.media]
            if (!raw) { preview.issues.push({ row: idx + 2, field: 'media', message: 'Файл не найден в ZIP' }); preview.pack = null; continue }
            const type = record.type === 'image' || record.type === 'audio' ? record.type : null
            const mime = type ? validMedia(raw, type) : null; if (!mime || !type || raw.length > (type === 'image' ? MAX_IMAGE : MAX_AUDIO)) { preview.issues.push({ row: idx + 2, field: 'media', message: 'Формат или размер медиа не поддерживается' }); preview.pack = null; continue }
            if (!byPath.has(record.media)) byPath.set(record.media, { id: randomUUID(), info: { id: '', type, mime, bytes: raw.length }, bytes: raw })
          }
          media = [...byPath.values()];
          if (preview.pack) {
            const map = new Map([...byPath].map(([path, item]) => [path, item.id]))
            const rowsByCell = new Map<string, string>()
            for (const record of parseCsv(text.replace(/^\uFEFF/, ''), { delimiter: ';', bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[]) {
              if (record.media) rowsByCell.set(`${record.round}\0${record.topic}\0${record.slot}`, record.media)
            }
            for (const round of preview.pack.rounds) for (const topic of round.topics) for (let slot = 0; slot < topic.questions.length; slot++) {
              const mediaPath = rowsByCell.get(`${round.name}\0${topic.name}\0${slot + 1}`)
              if (mediaPath) topic.questions[slot].mediaId = map.get(mediaPath) ?? null
            }
          }
        }
        const result = preview
        if (result.pack) {
          const importId = randomUUID(); pending.set(importId, { draft: result.pack, media, expires: Date.now() + 30 * 60_000 }); return { ...result, importId }
        }
        return result
      }
      text = strFromU8(bytes)
    } catch (error) { return { importId: null, issues: [{ message: error instanceof Error ? error.message : 'Не удалось прочитать архив' }], questionCount: 0, pack: null } }
    const result = csvToDraft(text, basename(part.filename).replace(/\.[^.]+$/, ''))
    if (!result.pack) return result
    const importId = randomUUID(); pending.set(importId, { draft: result.pack, media, expires: Date.now() + 30 * 60_000 }); return { ...result, importId }
  })
  app.post('/imports/commit', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const parsed = commitImportBody.safeParse(req.body); if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Некорректный запрос')
    cleanExpired(); const item = pending.get(parsed.data.importId); if (!item) return fail(reply, 404, 'IMPORT_EXPIRED', 'Импорт истёк или уже завершён')
    const draft = { ...item.draft, name: parsed.data.name }
    try {
      await mkdir(mediaDir, { recursive: true })
      for (const media of item.media) { const info = { ...media.info, id: media.id }; await writeFile(join(mediaDir, media.id), media.bytes, { flag: 'wx' }); media.info = info }
      stores.transaction(() => { for (const media of item.media) stores.media.add(media.info); stores.packs.create(draft) })
      pending.delete(parsed.data.importId); return reply.code(201).send(draft)
    } catch (error) {
      for (const media of item.media) { await unlink(join(mediaDir, media.id)).catch(() => undefined) }
      return fail(reply, 500, 'IMPORT_FAILED', 'Не удалось сохранить пакет и медиа')
    }
  })
  app.get<{ Params: { id: string } }>('/packs/:id/export', async (req, reply) => {
    if (!admin(req)) return fail(reply, 403, 'FORBIDDEN', 'Доступ только с этого компьютера')
    const pack = stores.packs.get(req.params.id); if (!pack) return fail(reply, 404, 'NOT_FOUND', 'Пакет не найден')
    const files: Record<string, Uint8Array> = { 'questions.csv': strToU8(packCsv(pack)) }
    try {
      const ids = packMediaIds(pack); const names = new Map<string, string>()
      for (const id of ids) { const info = stores.media.get(id); if (!info) continue; const name = `${id}.${info.mime.split('/')[1] === 'jpeg' ? 'jpg' : info.mime.split('/')[1]}`; names.set(id, name); files[`media/${name}`] = await readFile(join(mediaDir, id)) }
      files['questions.csv'] = strToU8(packCsv(pack, names))
      const zip = zipSync(files); return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${encodeURIComponent(pack.name)}.zip"`).send(zip)
    } catch { return fail(reply, 500, 'EXPORT_FAILED', 'Не удалось собрать архив') }
  })
}
