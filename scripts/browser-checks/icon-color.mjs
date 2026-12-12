// An object's own icon color (test env only): picked next to the icon picker, it overrides its
// type's color on the object page, in the type's list and in ⌘K; "Type's color" takes it away.
//   node icon-color.mjs [chromium|webkit] [base]
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)

const options = { viewport: { width: 1200, height: 800 }, locale: 'en-US' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const context = launched ? await launched.newContext(options) : await webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-icon-color-')), options)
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
// A color the type does not have, so the icon can only show it through the override.
const color = pageType.color === 'red' ? 'teal' : 'red'
const label = color === 'red' ? 'Red' : 'Teal'
const title = `Icon color ${Date.now()}`
const created = await (await page.request.post(`${base}/api/objects`, { headers, data: { typeId: pageType.id, title, icon: { kind: 'icon', value: 'ph:folder' } } })).json()
await sleep(1500)

/** Whether an icon (or its box) near the element holding `text` is tinted with `name`. */
const tinted = (root, text, name) =>
  page.evaluate(
    ([root, text, name]) => {
      const holder = [...document.querySelectorAll(`${root} *`)].find((el) => el.children.length === 0 && el.textContent?.trim() === text)
      if (!holder) return null
      for (let row = holder.parentElement; row && row !== document.body; row = row.parentElement) {
        const icons = row.querySelectorAll('svg, span[class*="rounded"]')
        if (icons.length) return [...icons].some((icon) => [icon, icon.parentElement].some((el) => el && typeof el.className === 'string' ? el.className.includes(`-${name}-`) : el?.getAttribute('class')?.includes(`-${name}-`)))
      }
      return false
    },
    [root, text, name],
  )
/** The object's color on the server, once a save has had time to land. */
async function savedColor(expected) {
  let value
  for (let i = 0; i < 20; i++) {
    value = (await get(`/api/objects/${created.id}`)).color
    if (value === expected) break
    await sleep(500)
  }
  return value
}
const bigIcon = () => page.locator('button[title="Change icon"] svg').getAttribute('class')

try {
  console.log(`• the object page: pick ${label} next to the icon picker`)
  await page.goto(`${base}/o/${created.id}`)
  await page.waitForSelector('button[title="Change icon"] svg')
  if ((await bigIcon())?.includes(`-${color}-`)) throw new Error('the icon already shows the color before it is picked')
  await page.click('button[title="Change icon"]')
  await page.waitForSelector('[data-icon-color]')
  await page.click(`[data-icon-color] button[title="${label}"]`)
  await sleep(1200)
  if (!(await bigIcon())?.includes(`-${color}-`)) throw new Error(`the page's icon is not ${color}: ${await bigIcon()}`)
  const saved = await savedColor(color)
  if (saved !== color) throw new Error(`the color was not saved: ${JSON.stringify(saved)}`)
  await page.keyboard.press('Escape')

  console.log("• the type's list shows it")
  await page.goto(`${base}/t/${pageType.id}`)
  await page.waitForSelector(`text=${title}`)
  await sleep(500)
  if ((await tinted('main', title, color)) !== true) throw new Error(`the list row's icon is not ${color}`)

  console.log('• ⌘K shows it')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.keyboard.type(title)
  await sleep(800)
  if ((await tinted('[role=dialog], body', title, color)) !== true) throw new Error(`the ⌘K result's icon is not ${color}`)
  await page.keyboard.press('Escape')

  console.log("• Type's color takes it away")
  await page.goto(`${base}/o/${created.id}`)
  await page.waitForSelector('button[title="Change icon"] svg')
  await page.click('button[title="Change icon"]')
  await page.click(`[data-icon-color] button:has-text("Type’s color")`)
  await sleep(1200)
  if ((await bigIcon())?.includes(`-${color}-`)) throw new Error('the icon kept the color')
  if (await savedColor(undefined)) throw new Error('the color was not removed')
  console.log('ok')
} finally {
  await page.request.delete(`${base}/api/objects/${created.id}`, { headers })
  await browser.close()
}
