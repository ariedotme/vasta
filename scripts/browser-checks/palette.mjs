// ⌘K's highlighted row (test env only): after a lower row was picked with the arrows, typing a new
// line puts the highlight back on its first row, so Enter right away acts on it (a "/Page …" line
// creates the page); a row picked among a "/" line's suggestions stays picked when the search for
// the line lands late, and a new list of suggestions that lands late starts on its first row; Esc
// on a list of suggestions puts the highlight on the line that is left; reopening starts on the
// first row.
//   node palette.mjs [chromium|webkit] [base]        MODE=json: the replica turned off (HTTP mode)
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)

const options = { viewport: { width: 1400, height: 900 }, locale: 'en-US' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const context = launched ? await launched.newContext(options) : await webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-palette-')), options)
const browser = launched ?? context
if (process.env.MODE === 'json') await context.addInitScript(() => localStorage.setItem('vasta.replica', 'off'))
const page = context.pages()[0] ?? (await context.newPage())
const problems = []
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && !/401|TextSelection endpoint|due to access control checks/.test(m.text()) && problems.push(`${m.type()}: ${m.text()}`))
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = (name) => console.log(`• ${name}`)
async function until(check, what, timeout = 10000) {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - start > timeout) {
      console.log(problems.join('\n'))
      throw new Error(`timed out: ${what}`)
    }
    await sleep(100)
  }
}
const get = async (url) => (await page.request.get(`${base}${url}`)).json()

await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { timeout: 30000 })
await sleep(1000)
// Keep the pointer off the list: hovering a row highlights it.
await page.mouse.move(5, 5)

const space = (await get('/api/spaces'))[0]
const types = (await get(`/api/spaces/${space.id}`)).types
const pageType = types.find((t) => t.system === 'page')
const taskType = types.find((t) => t.system === 'task')
const headers = { 'x-requested-with': 'vasta' }
const tag = Date.now() % 100000
const palette = page.locator('input[placeholder="Search or create…"]')
const rows = page.locator('.bg-surface.shadow-2xl button.rounded-xl')
const highlighted = () => rows.evaluateAll((buttons) => buttons.findIndex((b) => b.classList.contains('bg-hover')))
const open = async () => {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await palette.waitFor()
}

step('a new line after a lower row was picked: Enter takes its first row')
await open()
await palette.fill('e')
await until(async () => (await rows.count()) >= 4, 'four results')
for (let i = 0; i < 3; i++) await palette.press('ArrowDown')
await until(async () => (await highlighted()) === 3, 'the fourth row highlighted')
const title = `Palette check ${Date.now() % 100000}`
await palette.fill(`/${pageType.name} ${title}`)
await palette.press('Enter')
await until(async () => !(await palette.isVisible()), 'the palette closes', 5000).catch(async (error) => {
  console.log('highlighted row:', await highlighted(), 'rows:', await rows.count())
  throw error
})
const made = await until(async () => (await get(`/api/types/${pageType.id}/objects`)).find((o) => o.title === title), 'the page is made')
console.log('  made', made.title)

step('reopening starts on the first row')
await open()
await palette.fill('e')
await until(async () => (await rows.count()) >= 4, 'four results')
for (let i = 0; i < 3; i++) await palette.press('ArrowDown')
await palette.press('Escape')
await open()
await until(async () => (await rows.count()) >= 1, 'results')
if ((await highlighted()) !== 0) throw new Error(`reopened on row ${await highlighted()}`)
await palette.press('Escape')

step('Esc on a list of suggestions, after a lower one was picked: Enter takes the line')
await open()
const taskTitle = `Esc check ${tag}`
await palette.fill(`/${taskType.name} ${taskTitle} priority:`)
await until(async () => (await rows.count()) === 3, 'the three priorities')
await palette.press('ArrowDown')
await palette.press('ArrowDown')
await until(async () => (await highlighted()) === 2, 'the third priority highlighted')
await palette.press('Escape')
await until(async () => (await rows.count()) === 1, 'the line left')
await palette.press('Enter')
await until(async () => !(await palette.isVisible()), 'the palette closes', 5000).catch(async (error) => {
  console.log('highlighted row:', await highlighted(), 'rows:', await rows.count())
  throw error
})
const task = await until(async () => (await get(`/api/types/${taskType.id}/objects`)).find((o) => o.title.startsWith(taskTitle)), 'the task is made')
console.log('  made', task.title)
const extra = [task]

if (process.env.MODE === 'json') {
  step('a new list of suggestions that lands late starts on its first row')
  const bookName = `Libro${tag}`
  const book = await (await page.request.post(`${base}/api/types`, { headers, data: { spaceId: space.id, name: bookName, pluralName: `${bookName}s` } })).json()
  await page.request.put(`${base}/api/types/${book.id}`, { headers, data: { ...book, properties: [...book.properties, { id: 'author', kind: 'relation', name: 'Autor', targetTypeIds: [], multiple: false }] } })
  for (const title of [`Q${tag} one`, `Q${tag} two`, `Q${tag} three`, `Q${tag}z four`])
    extra.push(await (await page.request.post(`${base}/api/objects`, { headers, data: { typeId: pageType.id, title } })).json())
  await page.reload()
  await page.waitForSelector('nav', { timeout: 30000 })
  await sleep(1000)
  await page.mouse.move(5, 5)
  await page.route('**/api/spaces/*/search?*', async (route) => {
    await sleep(900)
    await route.continue().catch(() => {})
  })
  await open()
  await palette.fill(`/${bookName} Dune autor:q${tag}`)
  await until(async () => (await rows.count()) === 4, 'four authors offered')
  await palette.press('z')
  await palette.press('ArrowDown')
  await palette.press('ArrowDown')
  await until(async () => (await rows.count()) === 1, 'one author offered')
  await sleep(300)
  if ((await highlighted()) !== 0) throw new Error(`the new list landed on row ${await highlighted()}`)
  await palette.press('Enter')
  await until(async () => (await palette.inputValue()).includes(`Q${tag}z four`), 'the author picked').catch(async (error) => {
    console.log('line:', await palette.inputValue())
    throw error
  })
  while (await palette.isVisible()) await palette.press('Escape')
  await page.unroute('**/api/spaces/*/search?*')
  await page.request.delete(`${base}/api/types/${book.id}`, { headers })

  step('a row picked among the suggestions stays picked when the search lands late')
  await page.route('**/api/spaces/*/search?*', async (route) => {
    await sleep(1500)
    await route.continue()
  })
  await open()
  await palette.fill('/')
  await until(async () => (await rows.count()) >= 3, 'the types suggested')
  await palette.press('ArrowDown')
  await palette.press('ArrowDown')
  await until(async () => (await highlighted()) === 2, 'the third suggestion highlighted')
  await sleep(2500)
  if ((await highlighted()) !== 2) throw new Error(`the highlight moved to row ${await highlighted()} when the search landed`)
  await palette.press('Escape')
  await page.unroute('**/api/spaces/*/search?*')
}

for (const object of [made, ...extra]) await page.request.delete(`${base}/api/objects/${object.id}`, { headers })
if (problems.length) throw new Error(problems.join('\n'))
console.log('ok')
await browser.close()
