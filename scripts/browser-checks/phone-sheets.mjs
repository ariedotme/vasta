// Menus on a phone (390×844, touch) come up as a bottom sheet, not a small pop-up: the type page's
// More menu is a panel along the bottom with a grab handle and rows at least 44px high over a dimmed
// page; a tap on the dimmed area closes it without touching what is under it; the handle pulled down
// closes it (a short pull springs back); Back closes only the sheet and the page stays; a long press
// on a task (the right-click menu) is a sheet too, and its "Pin to sidebar" submenu takes the list's
// place with a Back row; the Sort menu is one; at desktop width (1280×800), and in a narrow
// window with a mouse (420×800), the same menus are still pop-ups. SHOTS=<dir> also saves screenshots of the sheets.
//   node phone-sheets.mjs [chromium|webkit] [base]      ALL=1: go on after a failing step
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, ...(engine === 'webkit' ? {} : { isMobile: true }), locale: 'en-US', timezoneId: 'America/Toronto' }
const desktop = { viewport: { width: 1280, height: 800 }, locale: 'en-US', timezoneId: 'America/Toronto' }
// A narrow window on a desktop (the app's can be 420px wide): a mouse, so no sheets.
const narrowWindow = { viewport: { width: 420, height: 800 }, locale: 'en-US', timezoneId: 'America/Toronto' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const open = (options) => (launched ? launched.newContext(options) : webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-phone-sheets-')), options))
const problems = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = (name) => console.log(`• ${name}`)
async function until(check, what, timeout = 10000) {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - start > timeout) throw new Error(`timed out: ${what}`)
    await sleep(200)
  }
}

/** A signed-in page on the Tasks list. */
async function session(options) {
  const context = await open(options)
  const page = context.pages()[0] ?? (await context.newPage())
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && !/401|TextSelection endpoint|due to access control checks|async component loader|linkifyjs: already initialized|Failed to load resource/.test(m.text()) && problems.push(`${m.type()}: ${m.text()}`))
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  await page.goto(base)
  await page.fill('#login-username', 'tester')
  await page.fill('#login-password', 'test-password')
  await page.click('button[type=submit]')
  await page.waitForSelector('main', { timeout: 30000 })
  const space = (await (await page.request.get(`${base}/api/spaces`)).json())[0]
  const bundle = await (await page.request.get(`${base}/api/spaces/${space.id}`)).json()
  const listPath = `/t/${bundle.types.find((t) => t.system === 'task').id}`
  await page.waitForLoadState('networkidle') // a page left while its modules still load reports an import error
  await page.goto(base + listPath)
  await page.locator('main a[href^="/o/"]').first().waitFor({ timeout: 30000 })
  return { context, page, listPath }
}

const sheet = '.vasta-sheet'
const backdrop = '[data-sheet-backdrop]'
const where = (page) => page.evaluate(() => location.pathname + location.search)
const gone = (page, selector, what) => until(async () => (await page.locator(selector).count()) === 0, what)
/** Back as the phone's own button does, then time for the router to put the entry back. */
async function back(page) {
  await page.evaluate(() => history.back())
  await sleep(700)
}
const moreButton = (page) => page.locator('main button[title="More"]').first()
const rowsOf = (page, panel = sheet) => page.locator(`${panel} button`).evaluateAll((buttons) => buttons.filter((b) => b.offsetParent && !b.closest('[data-sheet-grabber]')).map((b) => ({ text: b.textContent.trim(), height: b.getBoundingClientRect().height })))
const box = (page, selector) => page.locator(selector).first().boundingBox()
async function shot(page, name) {
  await sleep(350) // the slide-up ends
  if (shots) await page.screenshot({ path: path.join(shots, name) })
}
/** The rows of a sheet are all 44px or more, and there are some. */
async function tallRows(page, what) {
  const rows = await rowsOf(page)
  if (!rows.length) throw new Error(`${what}: no rows`)
  const small = rows.filter((r) => r.height < 43.5)
  if (small.length) throw new Error(`${what}: rows under 44px: ${small.map((r) => `${r.text} ${r.height}`).join(', ')}`)
}
/** A task link in the page above the sheet, to press through the dimmed area. */
async function linkAbove(page, y) {
  return page.evaluate((y) => {
    const link = [...document.querySelectorAll('main a[href^="/o/"]')].find((a) => {
      const r = a.getBoundingClientRect()
      return r.height > 10 && r.top > 120 && r.bottom < y - 10
    })
    if (!link) return null
    const r = link.getBoundingClientRect()
    return { href: link.getAttribute('href'), x: r.left + 40, y: r.top + r.height / 2 }
  }, y)
}
/** The context menu a long press opens (iOS never fires `contextmenu`; the app dispatches one after a still press). */
const longPress = (page, href) => page.locator(`main a[href="${href}"]`).first().dispatchEvent('contextmenu', { clientX: 120, clientY: 300 })
async function firstTask(page) {
  return page.evaluate(() => document.querySelector('main a[href^="/o/"]').getAttribute('href'))
}

const failed = []
async function scenario(name, run) {
  step(name)
  try {
    await run()
  } catch (error) {
    if (!process.env.ALL) throw error
    failed.push(name)
    console.log(`  FAIL: ${error.message}`)
  }
}

let current
try {
  const { context, page, listPath } = await session(phone)
  current = page
  // From Home through the drawer, as a person gets there: one more step in history, so Back has a page to leave to.
  const reset = async () => {
    await page.goto(base)
    await page.waitForSelector('main', { timeout: 30000 })
    await page.locator('header button[title="Menu"]').click()
    await page.locator(`nav a[href="${listPath}"]`).first().click()
    await until(async () => (await where(page)).startsWith(listPath), 'the Tasks list')
    await page.locator('main a[href^="/o/"]').first().waitFor({ timeout: 30000 })
  }

  await scenario("the type page's More menu is a sheet along the bottom, with a grab handle and rows of 44px", async () => {
    await reset()
    await moreButton(page).click()
    await page.locator(sheet).waitFor({ timeout: 3000 })
    await page.locator(`${sheet} [data-sheet-grabber]`).waitFor()
    await shot(page, 'sheet-type-menu.png')
    const panel = await box(page, sheet)
    if (Math.abs(panel.y + panel.height - 844) > 1 || Math.abs(panel.width - 390) > 1) throw new Error(`the sheet is not along the bottom: ${JSON.stringify(panel)}`)
    if (panel.y < 100) throw new Error(`the sheet leaves no page above it: ${panel.y}`)
    const dim = await page.locator(backdrop).evaluate((el) => ({ color: getComputedStyle(el).backgroundColor, box: el.getBoundingClientRect().toJSON() }))
    if (/rgba?\(0, 0, 0, 0\)/.test(dim.color) || dim.box.width < 390 || dim.box.height < 844) throw new Error(`no dimmed page: ${JSON.stringify(dim)}`)
    await tallRows(page, 'the More menu')
    await page.getByText('Type settings…').waitFor()
  })

  await scenario('a tap on the dimmed area closes it and does not press what is under it', async () => {
    await reset()
    await moreButton(page).click()
    await page.locator(sheet).waitFor()
    await sleep(350)
    const top = (await box(page, sheet)).y
    const link = await linkAbove(page, top)
    if (!link) throw new Error('no task above the sheet to tap through to')
    const start = await where(page)
    await page.touchscreen.tap(link.x, link.y)
    await gone(page, sheet, 'a tap on the dimmed area closes the sheet')
    await sleep(500)
    if ((await where(page)) !== start) throw new Error(`the tap reached the page under the sheet: ${await where(page)}`)
  })

  await scenario('pulling the handle down closes the sheet; a short pull springs back', async () => {
    await reset()
    await moreButton(page).click()
    await page.locator(sheet).waitFor()
    await sleep(350)
    const grab = await box(page, `${sheet} [data-sheet-grabber]`)
    const x = grab.x + grab.width / 2
    const y = grab.y + grab.height / 2
    const top = (await box(page, sheet)).y
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 20, { steps: 4 })
    await sleep(300) // a slow pull: no flick
    await page.mouse.up()
    await sleep(400)
    const back = await box(page, sheet)
    if (!back || Math.abs(back.y - top) > 2) throw new Error(`a short pull did not spring back: ${back?.y} (was ${top})`)
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(x, y + i * 25)
      await sleep(40)
    }
    await sleep(200)
    await page.mouse.up()
    await gone(page, sheet, 'a long pull closes the sheet')
  })

  await scenario('Back closes only the sheet; the page stays', async () => {
    await reset()
    const start = await where(page)
    await moreButton(page).click()
    await page.locator(sheet).waitFor()
    await back(page)
    await gone(page, sheet, 'Back closes the sheet')
    if ((await where(page)) !== start) throw new Error(`Back left the page: ${await where(page)}`)
    await page.locator('main button[title="More"]').first().waitFor()
  })

  await scenario('Sort is a sheet too (it stays open while a field is chosen; Escape closes it)', async () => {
    await reset()
    // The button after Filter shows the field the list is sorted by.
    await page.locator('main button', { hasText: 'Filter' }).locator('xpath=following-sibling::button[1]').click()
    await page.locator(sheet).waitFor({ timeout: 3000 })
    await shot(page, 'sheet-other.png')
    await tallRows(page, 'the Sort menu')
    await page.locator(`${sheet} button`).nth(1).click()
    if (!(await page.locator(sheet).count())) throw new Error('choosing a field closed the Sort menu, which stays open on desktop')
    await page.keyboard.press('Escape')
    await gone(page, sheet, 'Escape closes the sheet')
  })

  await scenario('a long press on a task is a sheet; "Pin to sidebar" slides its list in with a Back row', async () => {
    await reset()
    const href = await firstTask(page)
    await longPress(page, href)
    await page.locator(`${sheet}[role=menu]`).waitFor({ timeout: 3000 })
    await shot(page, 'sheet-context-menu.png')
    const panel = await box(page, sheet)
    if (Math.abs(panel.y + panel.height - 844) > 1) throw new Error(`the menu is not along the bottom: ${JSON.stringify(panel)}`)
    await tallRows(page, 'the context menu')
    await page.locator(`${sheet} [role=menuitem][aria-haspopup=menu]`).first().click()
    await page.locator('[data-menu-back]').waitFor({ timeout: 3000 })
    await shot(page, 'sheet-submenu.png')
    await tallRows(page, 'the submenu')
    if ((await page.locator(sheet).count()) !== 1) throw new Error('the submenu opened another panel')
    await page.locator('[data-menu-back]').click()
    await gone(page, '[data-menu-back]', 'the Back row returns to the list')
    await page.locator(`${sheet} [role=menuitem][aria-haspopup=menu]`).first().click()
    await page.locator('[data-menu-back]').waitFor()
    await back(page)
    await gone(page, '[data-menu-back]', 'Back in a submenu steps out to the list')
    if (!(await page.locator(sheet).count())) throw new Error('Back in a submenu closed the whole sheet')
    await back(page)
    await gone(page, sheet, 'a second Back closes the sheet')
    if (!(await where(page)).startsWith(listPath)) throw new Error(`Back left the list: ${await where(page)}`)
  })

  await scenario('a tap on the dimmed area outside a context menu closes it without opening the task under it', async () => {
    await reset()
    const href = await firstTask(page)
    await longPress(page, href)
    await page.locator(sheet).waitFor()
    await sleep(350)
    const link = await linkAbove(page, (await box(page, sheet)).y)
    if (!link) throw new Error('no task above the sheet')
    await page.touchscreen.tap(link.x, link.y)
    await gone(page, sheet, 'the tap closes the menu')
    await sleep(500)
    if (!(await where(page)).startsWith(listPath)) throw new Error(`the tap opened the task under it: ${await where(page)}`)
  })
  await context.close()

  const wide = await session(desktop)
  current = wide.page
  await scenario('at desktop width the More menu and the context menu are still pop-ups', async () => {
    const { page } = wide
    await moreButton(page).click()
    await page.getByText('Type settings…').waitFor()
    if ((await page.locator(sheet).count()) || (await page.locator(backdrop).count())) throw new Error('a sheet at desktop width')
    const menu = await page.locator('[data-overlay]').first().boundingBox()
    if (menu.width > 300 || menu.y + menu.height > 700) throw new Error(`not a small pop-up: ${JSON.stringify(menu)}`)
    const row = await page.getByText('Type settings…').evaluate((el) => el.closest('button').getBoundingClientRect().height)
    if (row >= 40) throw new Error(`desktop rows grew to ${row}px`)
    await page.keyboard.press('Escape')
    await gone(page, '[data-overlay]', 'Escape closes the pop-up')
    await longPress(page, await firstTask(page))
    await page.locator('[role=menu]').waitFor()
    if ((await page.locator(sheet).count()) || (await page.locator(backdrop).count())) throw new Error('a sheet for the context menu at desktop width')
    await page.locator('[role=menu] [aria-haspopup=menu]').first().hover()
    await until(async () => (await page.locator('[role=menu]').count()) === 2, 'the submenu opens beside the menu')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await gone(page, '[role=menu]', 'Escape closes the menus')
  })
  await wide.context.close()

  const narrow = await session(narrowWindow)
  current = narrow.page
  await scenario('in a narrow window with a mouse the More menu and the context menu are still pop-ups', async () => {
    const { page } = narrow
    await moreButton(page).click()
    await page.getByText('Type settings…').waitFor()
    if ((await page.locator(sheet).count()) || (await page.locator(backdrop).count())) throw new Error('a sheet in a narrow window with a mouse')
    await page.keyboard.press('Escape')
    await gone(page, '[data-overlay]', 'Escape closes the pop-up')
    await longPress(page, await firstTask(page))
    await page.locator('[role=menu]').waitFor()
    if ((await page.locator(sheet).count()) || (await page.locator(backdrop).count())) throw new Error('a sheet for the context menu in a narrow window with a mouse')
    await page.keyboard.press('Escape')
    await gone(page, '[role=menu]', 'Escape closes the menu')
  })
  await narrow.context.close()

  if (failed.length) throw new Error(`failed: ${failed.join(' | ')}`)
  if (problems.length) throw new Error(problems.join('\n'))
  console.log(`\nAll phone-sheets checks passed for ${engine}.`)
} catch (error) {
  const shot = path.join(tmpdir(), `vasta-phone-sheets-${engine}.png`)
  await current?.screenshot({ path: shot }).catch(() => {})
  console.log('screenshot:', shot)
  if (problems.length) console.log(problems.join('\n'))
  // WebKit's run ends with process.exit below, which would drop the error and its exit code.
  console.error(error)
  process.exitCode = 1
} finally {
  await launched?.close()
  // WebKit's persistent contexts close with their pages.
  if (!launched) process.exit(process.exitCode ?? 0)
}
