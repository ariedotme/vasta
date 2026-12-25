// The calendar layout of a type's view, in the test env: picked from the layout menu, it places
// tasks on their due date; a task dragged to another day gets that due date, one without a due
// date is dragged from the side list onto a day, a click on an empty day makes a task due then,
// Week shows hour columns and is saved with the view, and the date shown can be another field.
//   node calendar-view.mjs [chromium|webkit] [base]
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)

const options = { viewport: { width: 1400, height: 900 }, locale: 'en-US', timezoneId: 'America/Sao_Paulo' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const context = launched ? await launched.newContext(options) : await webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-calendar-view-')), options)
const browser = launched ?? context
const page = context.pages()[0] ?? (await context.newPage())
const problems = []
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && !/401|TextSelection endpoint|due to access control checks/.test(m.text()) && problems.push(`${m.type()}: ${m.text()}`))
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = (name) => console.log(`• ${name}`)
const shot = path.join(tmpdir(), `vasta-calendar-view-${engine}.png`)
async function until(check, what, timeout = 10000) {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - start > timeout) {
      console.log(problems.join('\n'))
      await page.screenshot({ path: shot })
      console.log('screenshot:', shot)
      throw new Error(`timed out: ${what}`)
    }
    await sleep(200)
  }
}
const headers = { 'x-requested-with': 'vasta' }
const get = async (url) => (await page.request.get(`${base}${url}`)).json()
const post = async (url, data) => (await page.request.post(`${base}${url}`, { headers, data })).json()

await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { timeout: 30000 })

// A space of its own, so its Tasks hold only what this check makes.
const tag = `${engine}-${Date.now() % 100000}`
const space = await post('/api/spaces', { name: `Calendar view ${tag}` })
await page.evaluate((id) => localStorage.setItem('vasta.space', id), space.id)
const tasks = (await get(`/api/spaces/${space.id}`)).types.find((t) => t.system === 'task')

// Days of the month shown first (this month), in the browser's zone.
const month = await page.evaluate(() => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
})
const day = (n) => `${month}-${String(n).padStart(2, '0')}`
const allDay = (n) => ({ kind: 'date', value: { start: `${day(n)}T00:00:00.000Z`, resolution: 'day' } })
const report = await post('/api/objects', { typeId: tasks.id, title: `Report ${tag}`, props: { due: allDay(10) } })
const call = await post('/api/objects', { typeId: tasks.id, title: `Call ${tag}`, props: { due: { kind: 'date', value: { start: new Date(`${day(12)}T10:00:00-03:00`).toISOString(), end: new Date(`${day(12)}T11:00:00-03:00`).toISOString(), resolution: 'time' } } } })
const someday = await post('/api/objects', { typeId: tasks.id, title: `Someday ${tag}` })
const dueOf = async (id) => (await get(`/api/objects/${id}`)).props.due?.value

await page.goto(`${base}/t/${tasks.id}`)
await page.waitForSelector('main h1')
const entry = (title) => page.locator('[data-calendar-layout] .vasta-entry', { hasText: title }).first()
const cell = (n) => page.locator(`[data-calendar-layout] [data-day="${day(n)}"]`).first()
const viewOf = async () => (await get(`/api/types/${tasks.id}`)).views[0]

step('the layout menu has Calendar; tasks sit on their due dates')
await page.getByRole('button', { name: /^List$/ }).click()
await page.getByRole('button', { name: /^Calendar$/ }).click()
await page.waitForSelector('[data-calendar-layout]')
await until(async () => (await viewOf()).layout === 'calendar', 'layout saved')
await entry(report.title).waitFor()
await entry(call.title).waitFor()
if ((await page.locator('[data-calendar-field]').inputValue()) !== 'due') throw new Error('not placed by Due')
if (!(await cell(10).locator('.vasta-entry', { hasText: report.title }).count())) throw new Error('Report not on its day')

step('dragging a task to another day changes its due date')
async function mouseDrag(from, to) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8)
  await page.mouse.up()
}
const center = async (locator) => {
  const box = await locator.boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
await mouseDrag(await center(entry(report.title)), await center(cell(17)))
await until(async () => (await dueOf(report.id))?.start.startsWith(day(17)), 'Report due on the 17th')
await until(() => cell(17).locator('.vasta-entry', { hasText: report.title }).count(), 'Report shown on the 17th')

step('a task without a due date is dragged from the side list onto a day')
const undated = page.locator('[data-calendar-undated]')
await undated.getByText(someday.title).waitFor()
await mouseDrag(await center(undated.getByText(someday.title)), await center(cell(20)))
await until(async () => (await dueOf(someday.id))?.start.startsWith(day(20)), 'Someday due on the 20th')
await until(async () => (await undated.count()) === 0, 'side list gone once every task has a date')

step('a click on an empty day makes a task due that day')
const box = await cell(22).boundingBox()
await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8)
await page.locator('input[placeholder="Title"]').fill(`Made ${tag}`)
await page.keyboard.press('Enter')
await until(async () => {
  const made = (await get(`/api/spaces/${space.id}/search?q=Made&limit=20`)).find((o) => o.title === `Made ${tag}`)
  return made && (await dueOf(made.id))?.start.startsWith(day(22))
}, 'Made due on the 22nd')
await until(() => cell(22).locator('.vasta-entry', { hasText: `Made ${tag}` }).count(), 'Made shown on the 22nd')

step('Week shows hour columns and is saved with the view')
await page.locator('[data-calendar-layout] button', { hasText: /^\s*Week\s*$/ }).click()
await until(async () => (await viewOf()).calendar?.range === 'week', 'week saved')
await page.reload()
await page.waitForSelector('[data-calendar-layout] [data-timed]')
await page.locator('[data-calendar-layout] button', { hasText: /^\s*Month\s*$/ }).click()
await until(async () => !(await viewOf()).calendar?.range, 'month saved (the default)')

step('the date shown can be when they were created')
await page.locator('[data-calendar-field]').selectOption('createdAt')
await until(async () => (await viewOf()).calendar?.field === 'createdAt', 'field saved')
const today = await page.evaluate(() => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
})
await until(() => page.locator(`[data-calendar-layout] [data-day="${today}"] .vasta-entry`, { hasText: report.title }).count(), 'Report on the day it was made')
if ((await page.locator('[data-calendar-layout] .vasta-movable').count()) > 0) throw new Error('created dates can be dragged')
await page.screenshot({ path: shot })
console.log('screenshot:', shot)

if (problems.length) throw new Error(problems.join('\n'))
console.log('ok')
await browser.close()
