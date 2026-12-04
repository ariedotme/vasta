// A link to a type of another space (/t/<id>) opens that space and shows the type's page, as a link
// to an object of another space does: on a page load and when the app moves there itself. A type
// that does not exist, is in the trash or is in a space the account is not in still shows "Type not
// found", without switching spaces. Without the replica, with a slow lookup: no "Type not found"
// while it looks, and leaving before it ends does not switch spaces under the next page.
//   node typelink.mjs [chromium|webkit] [base]        MODE=json: the replica turned off (HTTP mode)
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, request, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)

const options = { viewport: { width: 1400, height: 900 }, locale: 'en-US' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const context = launched ? await launched.newContext(options) : await webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-typelink-')), options)
const browser = launched ?? context
if (process.env.MODE === 'json') await context.addInitScript(() => localStorage.setItem('vasta.replica', 'off'))
const page = context.pages()[0] ?? (await context.newPage())
const problems = []
page.on('console', (m) => m.type() === 'error' && !/401|403|404|Failed to load resource|TextSelection endpoint/.test(m.text()) && problems.push(`error: ${m.text()}`))
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
const step = (name) => console.log(`• ${name}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const headers = { 'x-requested-with': 'vasta' }
const get = async (url) => (await page.request.get(`${base}${url}`)).json()
const post = async (url, data) => (await page.request.post(`${base}${url}`, { headers, data })).json()
const space = () => page.evaluate(() => localStorage.getItem('vasta.space'))
const sidebarSpace = () => page.locator('aside button[title] span.truncate').first().textContent()
const notFound = () => page.getByText('Type not found.').waitFor({ timeout: 15000 })

await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { timeout: 30000 })

const spaces = await get('/api/spaces')
if (spaces.length < 2) throw new Error('needs two spaces')
const current = (await space()) ?? spaces[0].id
const here = spaces.find((s) => s.id === current)
const other = spaces.find((s) => s.id !== current)
const typeOf = async (spaceId) => {
  const { types } = await get(`/api/spaces/${spaceId}`)
  return types.find((t) => t.system === 'task') ?? types[0]
}
const target = await typeOf(other.id)
const homeType = await typeOf(here.id)

step(`a link to ${target.pluralName} of ${other.name} opens that space`)
await page.goto(`${base}/t/${target.id}`)
await page.getByRole('heading', { name: target.pluralName }).first().waitFor({ timeout: 15000 })
if ((await space()) !== other.id) throw new Error(`space not switched: ${await space()}`)
if ((await sidebarSpace())?.trim() !== other.name) throw new Error(`the sidebar shows ${await sidebarSpace()}`)
if (!page.url().endsWith(`/t/${target.id}`)) throw new Error(`the address changed: ${page.url()}`)

step('moving within the app from a type of one space to a type of the other')
const navigate = (to) => page.evaluate((to) => {
  history.pushState(history.state, '', to)
  dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
}, to)
await navigate(`/t/${homeType.id}`)
await page.getByRole('heading', { name: homeType.pluralName }).first().waitFor({ timeout: 15000 })
if ((await space()) !== here.id) throw new Error(`space not switched back: ${await space()}`)
await navigate(`/t/${target.id}`)
await page.getByRole('heading', { name: target.pluralName }).first().waitFor({ timeout: 15000 })
if ((await space()) !== other.id) throw new Error(`space not switched again: ${await space()}`)

if (process.env.MODE === 'json') {
  step('a slow lookup: no "Type not found" while it looks; leaving before it ends stays put')
  const heading = (type) => page.getByRole('heading', { name: type.pluralName }).first().waitFor({ timeout: 15000 })
  const slow = `**/api/types/${target.id}`
  await navigate(`/t/${homeType.id}`)
  await heading(homeType)
  await page.route(slow, async (route) => {
    await sleep(1500)
    await route.continue().catch(() => {})
  })
  await navigate(`/t/${target.id}`)
  await sleep(700)
  if (await page.getByText('Type not found.').isVisible()) throw new Error('"Type not found" while looking the type up')
  await heading(target)
  await navigate(`/t/${homeType.id}`)
  await heading(homeType)
  await navigate(`/t/${target.id}`)
  await sleep(300)
  await navigate(`/t/${homeType.id}`)
  await sleep(2500)
  if ((await space()) !== here.id) throw new Error(`the late lookup switched spaces: ${await space()}`)
  if (await page.getByText('Type not found.').isVisible()) throw new Error('the late lookup left "Type not found"')
  await heading(homeType)
  await page.unroute(slow)
  await navigate(`/t/${target.id}`)
  await heading(target)
}

step('a type that does not exist: not found, same space')
await page.goto(`${base}/t/no-such-type`)
await notFound()
if ((await space()) !== other.id) throw new Error(`space switched for a missing type: ${await space()}`)

step('a type in the trash of the other space: not found, same space')
await page.goto(`${base}/t/${homeType.id}`)
await page.getByRole('heading', { name: homeType.pluralName }).first().waitFor({ timeout: 15000 })
const trashed = await post('/api/types', { spaceId: other.id, name: `Gone${Date.now() % 100000}`, pluralName: 'Gones' })
await page.request.delete(`${base}/api/types/${trashed.id}`, { headers })
await page.goto(`${base}/t/${trashed.id}`)
await notFound()
if ((await space()) !== here.id) throw new Error(`space switched for a trashed type: ${await space()}`)

step('a type of a space the account is not in: not found, same space')
const ana = await request.newContext({ baseURL: base })
await ana.post('/api/auth/login', { headers, data: { username: 'anatest', password: 'test-password' } })
const anaSpace = await (await ana.post('/api/spaces', { headers, data: { name: `Ana only ${Date.now() % 100000}` } })).json()
const hidden = (await (await ana.get(`/api/spaces/${anaSpace.id}`)).json()).types[0]
await page.goto(`${base}/t/${hidden.id}`)
await notFound()
if ((await space()) !== here.id) throw new Error(`space switched for a space the account is not in: ${await space()}`)
// Without the replica the page's request for the objects is refused and nothing catches it (on main too).
// WebKit words it "Error: not found".
const refused = problems.findIndex((p) => /^pageerror: (Error: )?not found$/.test(p))
if (process.env.MODE === 'json' && refused >= 0) problems.splice(refused, 1)
await ana.delete(`/api/spaces/${anaSpace.id}`, { headers })
await ana.dispose()

if (problems.length) throw new Error(problems.join('\n'))
await browser.close()
console.log('ok')
