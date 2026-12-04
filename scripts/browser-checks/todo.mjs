// To-do checkboxes (test env only): each sits level with its item's first line of text, for a
// one-line item, one that wraps, and a nested one.
//   node todo.mjs [chromium|webkit] [base]
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)

const options = { viewport: { width: 1000, height: 700 }, locale: 'en-US' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const context = launched ? await launched.newContext(options) : await webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-todo-')), options)
const browser = launched ?? context
const page = context.pages()[0] ?? (await context.newPage())
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const headers = { 'x-requested-with': 'vasta' }
const get = async (url) => (await page.request.get(`${base}${url}`)).json()

await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { timeout: 30000 })
const space = (await get('/api/spaces'))[0]
const bundle = await get(`/api/spaces/${space.id}`)
const pageType = bundle.types.find((t) => t.system === 'page')
const created = await (await page.request.post(`${base}/api/objects`, { headers, data: { typeId: pageType.id, title: 'To-do check' } })).json()
await sleep(1500)

try {
  console.log('• a to-do list: one line, a wrapped item, a nested item')
  await page.goto(`${base}/o/${created.id}`)
  await page.waitForSelector('.vasta-doc')
  await page.click('.vasta-doc')
  await page.keyboard.type('/todo')
  await sleep(400)
  await page.keyboard.press('Enter')
  await sleep(200)
  await page.keyboard.type('Test1')
  await page.keyboard.press('Enter')
  await page.keyboard.type('A longer item that keeps going so that it wraps onto a second line at this page width, with more words to be sure')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.type('Nested')
  await sleep(500)

  console.log('• each checkbox is centred on its first line of text')
  const offsets = await page.evaluate(() =>
    [...document.querySelectorAll('.vasta-doc ul[data-type=taskList] li')].map((li) => {
      const box = li.querySelector(':scope > label input').getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(li.querySelector(':scope > div p'))
      const line = range.getClientRects()[0]
      return box.top + box.height / 2 - (line.top + line.height / 2)
    }),
  )
  if (offsets.length !== 3) throw new Error(`expected 3 to-do items, found ${offsets.length}`)
  // Glyphs sit a little off the middle of their line in some fonts; the old layout was 4 px off.
  const off = offsets.filter((d) => Math.abs(d) > 1.5)
  if (off.length) throw new Error(`checkboxes off their first line by ${offsets.map((d) => d.toFixed(1)).join(', ')} px`)
  console.log('ok')
} finally {
  await page.request.delete(`${base}/api/objects/${created.id}`, { headers })
  await browser.close()
}
