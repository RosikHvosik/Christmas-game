import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { chromium } from 'playwright'

const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:3107'
const packPath = resolve('examples/demo.zip')
await access(packPath)

const browser = await chromium.launch({ headless: true })
const contexts = []
const publicFrames = []

function recordPublicFrames(context, role) {
  context.on('page', page => {
    page.on('websocket', socket => {
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string' || !payload.startsWith('42')) return
        try {
          const packet = JSON.parse(payload.slice(2))
          if (packet[0] === 'state') publicFrames.push({ role, state: packet[1] })
        } catch { /* Engine.IO heartbeat and binary frames are not JSON state packets. */ }
      })
    })
  })
}

async function newContext(role) {
  const context = await browser.newContext()
  contexts.push(context)
  if (role !== 'host') recordPublicFrames(context, role)
  return context
}

async function waitText(locator, text) {
  await locator.getByText(text, { exact: true }).waitFor({ timeout: 10_000 })
}

async function clickText(page, text) {
  await page.getByRole('button', { name: text, exact: true }).click({ timeout: 10_000 })
}

async function mediaStatus(page, role, id) {
  return page.evaluate(async ({ role, id }) => {
    const { token } = JSON.parse(localStorage.getItem(`quiz.access.${role}`))
    const response = await fetch(`/api/media/${id}`, {
      credentials: 'omit',
      headers: { authorization: `Bearer ${token}` },
    })
    return response.status
  }, { role, id })
}

function inspectPublicState(role, state, { revealed = false } = {}) {
  const serialized = JSON.stringify(state)
  assert.equal(Object.hasOwn(state ?? {}, 'note'), false, `${role} public snapshot must never have a note property`)
  assert.equal(Object.hasOwn(state?.question ?? {}, 'note'), false, `${role} question must never have a note property`)
  if (!revealed) {
    assert.equal(Object.hasOwn(state?.question ?? {}, 'answer'), false, `${role} must not receive an answer before reveal`)
    assert.equal(serialized.includes('Семь'), false, `${role} payload leaks the fixture answer before reveal`)
    if (state?.phase === 'AUCTION') {
      assert.equal(serialized.includes('Вопрос торгов 1'), false, `${role} payload leaks auction material before bid`)
    }
  }
}

try {
  assert.equal((await fetch(`${baseUrl}/api/health`)).ok, true, 'server health endpoint must be available')

  // Four independent contexts: laptop organizer + screen tabs, host, and two players.
  const laptop = await newContext('screen')
  const hostContext = await newContext('host')
  const anyaContext = await newContext('player')
  const borisContext = await newContext('player')
  const admin = await laptop.newPage()
  await admin.goto(`${baseUrl}/admin`)
  await admin.getByRole('heading', { name: 'Викторина' }).waitFor()
  await admin.locator('input[type=file]').setInputFiles(packPath)
  await admin.getByRole('heading', { name: 'Предпросмотр импорта' }).waitFor({ timeout: 15_000 })
  await admin.getByRole('button', { name: 'Создать пакет', exact: true }).last().click()
  await admin.getByRole('button', { name: 'Сохранить пакет и запустить партию' }).waitFor()
  await admin.getByLabel('Таймер ответа, секунд (0 — выключен)').fill('5')
  await admin.getByLabel('Задержка за фальстарт, секунд (0 — выключена)').fill('2')

  // The shipped ZIP is a one-round sample. Add a valid six-cell auction round
  // through the editor so this test uses the same admin workflow as an organizer.
  await clickText(admin, 'Добавить раунд')
  const auctionRound = admin.locator('.admin-editor fieldset').last()
  await auctionRound.locator('input[aria-label="Название раунда"]').fill('Аукцион')
  const auctionCells = auctionRound.locator('.admin-cell')
  assert.equal(await auctionCells.count(), 6, 'the added round must have six configurable cells')
  for (let index = 0; index < 6; index += 1) {
    const cell = auctionCells.nth(index)
    await cell.locator('input[aria-label$="цена"]').fill(String(index === 0 ? 300 : 300 + index * 100))
    await cell.locator('input[aria-label="Вопрос"]').fill(`Вопрос торгов ${index + 1}`)
    await cell.locator('input[aria-label="Ответ"]').fill(`Ответ торгов ${index + 1}`)
    await cell.locator('select[aria-label="Событие"]').selectOption(index === 0 ? 'auction' : 'normal')
  }
  const demoFiles = unzipSync(new Uint8Array(await readFile(packPath)))
  const mediaUpload = admin.waitForResponse(response => response.url().endsWith('/api/media') && response.request().method() === 'POST')
  await auctionCells.nth(0).locator('input[aria-label="Файл к вопросу"]').setInputFiles({
    name: 'notes.wav', mimeType: 'audio/wav', buffer: Buffer.from(demoFiles['media/notes.wav']),
  })
  const uploadedMedia = await (await mediaUpload).json()
  assert.ok(uploadedMedia.id, 'auction fixture media must upload through the admin editor')
  await clickText(admin, 'Сохранить пакет и запустить партию')
  await admin.getByText('Код входа:', { exact: false }).waitFor()
  const joinCode = (await admin.locator('.admin-session-links strong').first().innerText()).trim()
  const hostHref = await admin.locator('.admin-session-links a').filter({ hasText: 'Открыть приглашение ведущего' }).getAttribute('href')
  assert.ok(hostHref, 'admin must provide a host pairing invitation')

  const screen = await laptop.newPage()
  await screen.goto(`${baseUrl}/screen`)
  await waitText(screen, 'Подключайтесь к игре')

  const host = await hostContext.newPage()
  await host.goto(new URL(hostHref, baseUrl).href)
  await host.getByRole('heading', { name: 'Ведущий' }).waitFor({ timeout: 15_000 })

  async function join(context, name) {
    const page = await context.newPage()
    await page.goto(`${baseUrl}/play?join=1&code=${joinCode}`)
    await page.getByLabel('Имя игрока или команды').fill(name)
    await clickText(page, 'Войти')
    await page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 15_000 })
    return page
  }

  const anya = await join(anyaContext, 'Аня')
  const boris = await join(borisContext, 'Борис')
  await host.getByLabel('Первый выбирающий').selectOption({ label: 'Аня' })
  await clickText(host, 'Начать партию')

  // Normal 200 question: early press, then deterministic first valid signal and undo.
  await clickText(host, '200')
  await waitText(host, 'Сколько месяцев в году имеют 31 день?')
  await clickText(boris, 'Рано')
  await host.getByRole('button', { name: 'Снять фальстарты', exact: true }).waitFor()
  await clickText(host, 'Можно отвечать')
  await boris.getByRole('button', { name: /^Рано ·/ }).waitFor()
  await boris.getByRole('button', { name: 'Ответить', exact: true }).click()
  await waitText(host, 'Отвечает Борис')
  await host.getByRole('button', { name: /Неверно.*200/ }).click()
  await clickText(host, 'Можно отвечать')
  await anya.getByRole('button', { name: 'Ответить', exact: true }).click()
  await waitText(host, 'Отвечает Аня')
  await clickText(host, 'Верно +200')
  await anya.locator('.player-score strong').getByText('200', { exact: true }).waitFor()
  await clickText(host, 'Отменить решение')
  await anya.locator('.player-score strong').getByText('0', { exact: true }).waitFor()
  await clickText(host, 'Верно +200')
  await anya.locator('.player-score strong').getByText('200', { exact: true }).waitFor()
  await clickText(host, 'К полю')

  // Cat in the bag: no public material, only the selected recipient can answer.
  await clickText(host, '300')
  await waitText(host, 'Передача вопроса')
  await waitText(screen, 'Вопрос передают другому игроку')
  assert.equal(await screen.getByText('Какой месяц идёт сразу после декабря?', { exact: true }).count(), 0)
  const recipient = host.getByLabel('Получатель')
  await recipient.selectOption({ label: 'Борис' })
  await clickText(host, 'Передать')
  await clickText(host, 'Отвечает получатель')
  await waitText(host, 'Отвечает Борис')
  await clickText(host, 'Верно +300')
  await clickText(host, 'К полю')

  // Bonus: mistake has no penalty; Anya intercepts for double value.
  await clickText(host, '400')
  await waitText(host, 'Сколько нот прозвучало?')
  await clickText(host, 'Можно отвечать')
  await boris.getByRole('button', { name: 'Ответить', exact: true }).click()
  await waitText(host, 'Отвечает Борис')
  await clickText(host, 'Неверно 0')
  await clickText(host, 'Можно отвечать')
  await anya.getByRole('button', { name: 'Ответить', exact: true }).click()
  await waitText(host, 'Отвечает Аня')
  await clickText(host, 'Верно +800')
  await waitText(anya, '1000')
  await waitText(boris, '100')
  await clickText(host, 'К полю')

  // Concurrent presses on a fresh question must produce only one lock owner.
  await clickText(host, '500')
  await clickText(host, 'Можно отвечать')
  const anyaBuzz = anya.getByRole('button', { name: 'Ответить', exact: true })
  const borisBuzz = boris.getByRole('button', { name: 'Ответить', exact: true })
  await Promise.all([anyaBuzz.waitFor(), borisBuzz.waitFor()])
  assert.equal(await anyaBuzz.isEnabled(), true, 'Anya must be able to buzz before the race')
  assert.equal(await borisBuzz.isEnabled(), true, 'Boris must be able to buzz before the race')
  const anyaButton = await anyaBuzz.elementHandle()
  const borisButton = await borisBuzz.elementHandle()
  assert.ok(anyaButton && borisButton, 'both buzz buttons must exist before the race')
  await Promise.all([
    anyaButton.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch', bubbles: true }),
    borisButton.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch', bubbles: true }),
  ])
  await host.getByText(/^Отвечает (Аня|Борис)$/).waitFor({ timeout: 10_000 })
  assert.equal(await host.getByText(/^Отвечает (Аня|Борис)$/).count(), 1,
    'one concurrent signal race must have exactly one winner')
  await clickText(host, 'Открыть снова')
  await clickText(host, 'Никто не ответил')
  await clickText(host, 'К полю')

  // Reloaded player tabs recover their own role token and current snapshot.
  await anya.reload()
  await boris.reload()
  await anya.getByRole('heading', { name: 'Аня', exact: true }).waitFor()
  await boris.getByRole('heading', { name: 'Борис', exact: true }).waitFor()

  // The custom second round is the auction extension point in the imported fixture.
  await clickText(host, 'Следующий раунд')
  await clickText(host, '300')
  await host.getByText(/^Торги ·/).waitFor()
  await waitText(screen.locator('.screen-auction'), 'Аукцион')
  assert.equal(await screen.getByText('Вопрос торгов 1', { exact: true }).count(), 0,
    'public screen must not see auction prompt before a valid bid')
  assert.equal(await anya.getByText('Вопрос торгов 1', { exact: true }).count(), 0,
    'player must not see auction prompt before a valid bid')
  assert.equal(await mediaStatus(anya, 'player', uploadedMedia.id), 403, 'player media request must be forbidden before the auction is resolved')
  assert.equal(await mediaStatus(screen, 'screen', uploadedMedia.id), 403, 'screen media request must be forbidden before the auction is resolved')
  await host.getByLabel('Итоговая ставка').fill('999999')
  await clickText(host, 'Зафиксировать ставку')
  await host.getByRole('alert').waitFor({ timeout: 5_000 })
  assert.equal(await screen.getByText('Вопрос торгов 1', { exact: true }).count(), 0,
    'invalid auction bid must not reveal material')

  // A valid positive bid reveals the media, starts the answer timer only when
  // the host calls the recipient, and permits judging after the timer expires.
  await host.getByLabel('Участник').selectOption({ label: 'Аня' })
  await host.getByLabel('Итоговая ставка').fill('400')
  await clickText(host, 'Зафиксировать ставку')
  await waitText(host, 'Вопрос торгов 1')
  await screen.getByText('Вопрос торгов 1', { exact: true }).waitFor()
  assert.equal(await mediaStatus(screen, 'screen', uploadedMedia.id), 200, 'screen media access must be granted after valid bid')
  assert.equal(await mediaStatus(anya, 'player', uploadedMedia.id), 403, 'player media access must remain forbidden after a valid bid')
  await clickText(host, 'Отвечает получатель')
  await waitText(host, 'Отвечает Аня')
  await screen.getByText('Время вышло', { exact: true }).waitFor({ timeout: 10_000 })
  await anya.locator('.player-score strong').getByText('1000', { exact: true }).waitFor()
  await clickText(host, 'Верно +400')
  await anya.locator('.player-score strong').getByText('1400', { exact: true }).waitFor()

  for (const role of ['screen', 'player']) {
    assert.ok(publicFrames.some(frame => frame.role === role && frame.state?.phase === 'AUCTION'),
      `${role} auction setup snapshots must be inspected`)
  }
  for (const frame of publicFrames) inspectPublicState(frame.role, frame.state, {
    revealed: frame.state?.phase === 'REVEAL',
  })
  console.log('E2E acceptance passed: lobby, early press, judging/undo, cat transfer, bonus, reload, auction privacy.')
} finally {
  await Promise.all(contexts.map(context => context.close()))
  await browser.close()
}
