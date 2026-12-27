// The bottom bar of a phone (390×844, touch): Today, Tasks, Inbox, Calendar and Search along the
// bottom, the place you are on marked; each place opens its page; Search opens ⌘K and the top bar
// has no search button; the round New button above the bar makes a Task on the Tasks page and
// elsewhere asks for a type, as the sidebar's New does, in a sheet that stays when its filter
// brings the keyboard up; the last row of a long list scrolls clear of the bar; the drawer and a
// bottom sheet cover it; it is gone while the on-screen keyboard is up (faked by shrinking
// visualViewport, as phone-keyboard.mjs does); tapping the place you are on scrolls to the top
// (Today too, which scrolls in a box of its own; the calendar goes back to today) without a new
// history entry; on a whiteboard's page the New button is away (the board's zoom buttons have that
// corner) and the bar stays, until the board is in full screen; no New button on the share page or
// a reminder's (their own buttons are there); the last row of the trash scrolls clear of the
// button; no label is cut short in any language; at desktop width, and in a narrow window with a
// mouse (420×800), there is no bar and the top bar keeps Search. SHOTS=<dir> also saves
// screenshots.
//   node phone-bar.mjs [chromium|webkit] [base]      ALL=1: go on after a failing step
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
// A narrow window on a desktop (the app's can be 420px wide): a mouse, so no bar.
const narrowWindow = { viewport: { width: 420, height: 800 }, locale: 'en-US', timezoneId: 'America/Toronto' }
const launched = engine === 'webkit' ? undefined : await chromium.launch()
const open = (options) => (launched ? launched.newContext(options) : webkit.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'vasta-phone-bar-')), options))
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

const headers = { 'x-requested-with': 'vasta' }
/** A signed-in page in a space of its own with a long Tasks list (an API call each: the check leaves no trace in the seed space). */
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
  const post = async (url, data) => (await page.request.post(`${base}${url}`, { headers, data })).json()
  const space = await post('/api/spaces', { name: `Bar ${engine} ${Date.now() % 100000}` })
  const types = (await (await page.request.get(`${base}/api/spaces/${space.id}`)).json()).types
  const task = types.find((t) => t.system === 'task')
  const whiteboard = await post('/api/objects', { typeId: types.find((t) => t.system === 'whiteboard').id, title: 'Bar board' })
  for (let i = 1; i <= 30; i++) await post('/api/objects', { typeId: task.id, title: `Bar task ${String(i).padStart(2, '0')}` })
  await page.evaluate((id) => localStorage.setItem('vasta.space', id), space.id)
  await page.goto(`${base}/t/${task.id}`)
  await page.locator('main a[href^="/o/"]').first().waitFor({ timeout: 30000 })
  return { context, page, listPath: `/t/${task.id}`, taskTypeId: task.id, boardPath: `/o/${whiteboard.id}` }
}

const bar = '[data-phone-bar]'
const plus = '[data-phone-new]'
const place = (name) => `${bar} [data-place=${name}]`
const where = (page) => page.evaluate(() => location.pathname + location.search)
const gone = (page, selector, what) => until(async () => (await page.locator(selector).count()) === 0, what)
const box = (page, selector) => page.locator(selector).first().boundingBox()
async function shot(page, name) {
  await sleep(350)
  if (shots) await page.screenshot({ path: path.join(shots, name) })
}
/** The page's element at a point of the screen, as the nearest of these selectors (or the tag). */
const topAt = (page, x, y) => page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el?.closest('[data-phone-bar]') ? 'bar' : el?.closest('aside') ? 'drawer' : el?.closest('[data-overlay]') ? 'overlay' : el?.tagName }, [x, y])
/** The on-screen keyboard, faked: the visual viewport ends at `top`; null puts it away. */
const keyboard = (page, top) =>
  page.evaluate((top) => {
    const viewport = window.visualViewport
    if (top === null) {
      delete viewport.height
      delete viewport.offsetTop
    } else {
      Object.defineProperty(viewport, 'height', { get: () => top, configurable: true })
      Object.defineProperty(viewport, 'offsetTop', { get: () => 0, configurable: true })
    }
    viewport.dispatchEvent(new Event('resize'))
  }, top)
async function tap(page, selector) {
  const b = await box(page, selector)
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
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
  const { context, page, listPath, taskTypeId, boardPath } = await session(phone)
  current = page
  const mark = () => page.evaluate(() => [...document.querySelectorAll('[data-phone-bar] [aria-current=page]')].map((a) => a.dataset.place))

  await scenario('the bar shows the five places along the bottom and marks the one you are on', async () => {
    await page.locator(bar).waitFor({ timeout: 5000 })
    const names = await page.locator(`${bar} [data-place]`).evaluateAll((els) => els.map((e) => e.textContent.trim()))
    if (names.join() !== 'Today,Tasks,Inbox,Calendar,Search') throw new Error(`places: ${names}`)
    const b = await box(page, bar)
    if (Math.abs(b.y + b.height - 844) > 1 || Math.abs(b.width - 390) > 1) throw new Error(`the bar is not along the bottom: ${JSON.stringify(b)}`)
    if ((await mark()).join() !== 'tasks') throw new Error(`marked: ${await mark()}`)
    const color = await page.locator(place('tasks')).evaluate((el) => getComputedStyle(el).color)
    const other = await page.locator(place('inbox')).evaluate((el) => getComputedStyle(el).color)
    if (color === other) throw new Error('the current place looks like the others')
    await shot(page, 'bar-tasks.png')
  })

  await scenario('each place opens its page and takes the mark; Today is the calendar on today, and choosing a Home page changes nothing', async () => {
    await tap(page, place('inbox'))
    await until(async () => (await where(page)) === '/inbox', 'Inbox opens')
    if ((await mark()).join() !== 'inbox') throw new Error(`marked: ${await mark()}`)
    await tap(page, place('calendar'))
    await until(async () => (await where(page)).startsWith('/calendar'), 'Calendar opens')
    if ((await mark()).join() !== 'calendar') throw new Error(`marked: ${await mark()}`)
    await shot(page, 'bar-calendar.png')
    await tap(page, place('tasks'))
    await until(async () => (await where(page)) === listPath, 'Tasks opens')
    await tap(page, place('today'))
    await until(async () => (await where(page)).startsWith('/calendar?view=day'), 'Today opens the day')
    await until(async () => (await mark()).join() === 'today', 'Today takes the mark, not Calendar')
    await shot(page, 'bar-today.png')
    // The bar is the same with a Home page chosen (as Settings › Home does): Home is a place to add, not a stand-in.
    const spaceId = taskTypeId.split(':')[1]
    const home = await (await page.request.post(`${base}/api/objects`, { headers: { 'x-requested-with': 'vasta' }, data: { typeId: `page:${spaceId}`, title: 'Bar home' } })).json()
    await page.request.put(`${base}/api/auth/me`, { headers: { 'x-requested-with': 'vasta' }, data: { home: { spaceId, objectId: home.id } } })
    await page.reload()
    await page.locator(place('today')).waitFor({ timeout: 10000 })
    const names = await page.locator(`${bar} [data-place]`).evaluateAll((els) => els.map((e) => e.textContent.trim()))
    if (names.join() !== 'Today,Tasks,Inbox,Calendar,Search') throw new Error(`places with a Home page: ${names}`)
    await page.request.put(`${base}/api/auth/me`, { headers: { 'x-requested-with': 'vasta' }, data: { home: { spaceId, objectId: null } } })
    await page.reload()
    await page.locator(place('today')).waitFor({ timeout: 10000 })
  })

  await scenario('a page that fills the screen (the calendar, and Today) ends at the bar, with no gap', async () => {
    for (const name of ['calendar', 'today']) {
      await tap(page, place(name))
      await until(async () => (await where(page)).startsWith('/calendar'), `${name} opens`)
      await sleep(600)
      const barTop = (await box(page, bar)).y
      const end = await page.locator('main > *').first().evaluate((el) => el.getBoundingClientRect().bottom)
      if (Math.abs(end - barTop) > 1) throw new Error(`${name}: the page ends at ${end}, the bar starts at ${barTop}`)
    }
    await shot(page, 'bar-calendar.png')
  })

  await scenario('Search opens the palette; the top bar has no search button', async () => {
    await page.goto(base + listPath)
    await page.locator(bar).waitFor()
    if (await page.locator('header button[title^="Search"]').count()) throw new Error('the top bar still has a search button')
    await tap(page, place('search'))
    await page.locator('input[placeholder]').first().waitFor({ timeout: 3000 })
    if (!(await page.locator('.fixed.inset-0.z-50 input').count())) throw new Error('the palette did not open')
    await page.keyboard.press('Escape')
    await gone(page, '.fixed.inset-0.z-50 input', 'Escape closes the palette')
  })

  await scenario('New on the Tasks page starts a new Task', async () => {
    await page.goto(base + listPath)
    await page.locator(plus).waitFor()
    const b = await box(page, plus)
    if (Math.abs(b.width - 52) > 1 || b.y + b.height > (await box(page, bar)).y) throw new Error(`the New button: ${JSON.stringify(b)}`)
    await tap(page, plus)
    await until(async () => /^\/o\/.+new=1/.test(await where(page)), 'a new object opens')
    const id = (await where(page)).split('/')[2].split('?')[0]
    // The replica saves it to the server a moment later.
    const made = await until(async () => { const o = await (await page.request.get(`${base}/api/objects/${id}`)).json(); return o.typeId && o }, 'the new object is saved')
    if (made.typeId !== taskTypeId) throw new Error(`made ${JSON.stringify(made).slice(0, 200)}, not a Task`)
  })

  await scenario('New elsewhere does what New in the sidebar does: asks for a type', async () => {
    await page.goto(`${base}/inbox`)
    await page.locator(plus).waitFor()
    await tap(page, plus)
    await page.locator('.vasta-sheet').waitFor({ timeout: 3000 })
    await shot(page, 'bar-new-sheet.png')
    // The sheet's filter takes the focus, so on a real phone the keyboard comes up: the bar goes, the sheet must not.
    await keyboard(page, 520)
    await gone(page, bar, 'the bar goes while the keyboard is up')
    if (!(await page.locator('.vasta-sheet').count())) throw new Error('the sheet went with the bar when the keyboard came up')
    await page.locator('.vasta-sheet button').first().click()
    await until(async () => /^\/o\/.+new=1/.test(await where(page)), 'the chosen type opens new')
    await gone(page, '.vasta-sheet', 'the sheet closes on a choice')
    await keyboard(page, null)
    await page.locator(bar).waitFor({ timeout: 3000 })
  })

  await scenario('the last row of a long list scrolls clear of the bar', async () => {
    await page.goto(base + listPath)
    await page.locator('main a[href^="/o/"]').first().waitFor()
    await page.locator('main').evaluate((m) => (m.scrollTop = m.scrollHeight))
    await sleep(500)
    const rows = await page.locator('main a[href^="/o/"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))
    const last = rows.at(-1)
    const barTop = (await box(page, bar)).y
    const newTop = (await box(page, plus)).y
    if (last.bottom > Math.min(barTop, newTop) + 0.5) throw new Error(`the last row ends at ${last.bottom}, under the bar (${barTop}) or the New button (${newTop})`)
  })

  await scenario('the drawer opens above the bar', async () => {
    await page.locator('header button[title="Menu"]').click()
    await until(async () => (await box(page, 'aside')).x >= -1, 'the drawer slides in')
    await sleep(300)
    if ((await topAt(page, 60, 830)) !== 'drawer') throw new Error(`under the finger at the bar's left: ${await topAt(page, 60, 830)}`)
    if ((await topAt(page, 350, 830)) === 'bar') throw new Error('the bar is above the drawer backdrop')
    await shot(page, 'bar-drawer.png')
  })

  await scenario('a bottom sheet covers the bar', async () => {
    await page.goto(base + listPath)
    await page.locator('main button[title="More"]').first().click()
    await page.locator('.vasta-sheet').waitFor()
    await sleep(350)
    for (const x of [40, 195, 350]) if ((await topAt(page, x, 835)) === 'bar') throw new Error(`the bar shows through the sheet at x=${x}`)
    await page.keyboard.press('Escape')
    await gone(page, '.vasta-sheet', 'Escape closes the sheet')
  })

  await scenario('the on-screen keyboard hides the bar and the New button', async () => {
    await page.goto(base + listPath)
    await page.locator(bar).waitFor()
    await keyboard(page, 520)
    await gone(page, bar, 'the bar goes while the keyboard is up')
    if (await page.locator(plus).count()) throw new Error('the New button stayed')
    await keyboard(page, null)
    await page.locator(bar).waitFor({ timeout: 3000 })
    await page.locator(plus).waitFor({ timeout: 3000 })
  })

  await scenario('tapping the place you are on scrolls to the top without a new history entry; the calendar goes back to today', async () => {
    await page.goto(base + listPath)
    await page.locator('main a[href^="/o/"]').first().waitFor()
    await page.locator('main').evaluate((m) => (m.scrollTop = 600))
    await sleep(300)
    const length = await page.evaluate(() => history.length)
    await tap(page, place('tasks'))
    await until(async () => (await page.locator('main').evaluate((m) => m.scrollTop)) === 0, 'scrolls to the top')
    if ((await page.evaluate(() => history.length)) !== length || (await where(page)) !== listPath) throw new Error('tapping the current place added a step or moved')
    await page.goto(`${base}/calendar?view=day&date=2020-01-15`)
    await page.locator(bar).waitFor()
    const calendarLength = await page.evaluate(() => history.length)
    await tap(page, place('calendar'))
    await until(async () => (await where(page)) === '/calendar', 'the calendar goes back to today')
    if ((await page.evaluate(() => history.length)) !== calendarLength) throw new Error('going back to today added a history step')
    // Today scrolls in a box of its own inside the page.
    await tap(page, place('today'))
    await until(async () => (await mark()).join() === 'today', 'Today opens')
    const scrolled = () => page.locator('main').evaluate((m) => Math.max(...[m, ...m.querySelectorAll('*')].filter((el) => getComputedStyle(el).overflowY === 'auto').map((el) => el.scrollTop)))
    await page.locator('main').evaluate((m) => [m, ...m.querySelectorAll('*')].filter((el) => getComputedStyle(el).overflowY === 'auto').forEach((el) => (el.scrollTop = 300)))
    if (!(await until(scrolled, 'today scrolls down'))) throw new Error('today is too short to scroll')
    await tap(page, place('today'))
    await until(async () => (await scrolled()) === 0, 'Today tapped again scrolls to the top')
  })
  await scenario("on a whiteboard's page the New button is away and the board's zoom buttons are clear above the bar", async () => {
    await page.goto(`${base}${boardPath}`)
    const zoom = page.locator('main .whiteboard button[aria-label="Fit everything"]').first()
    await zoom.waitFor({ timeout: 30000 })
    await until(async () => (await page.locator(plus).count()) === 0, 'the New button leaves on a whiteboard')
    await page.locator(bar).waitFor()
    const [button, top] = [await zoom.boundingBox(), (await box(page, bar)).y]
    if (button.y + button.height > top) throw new Error(`the zoom buttons are under the bar: ${button.y + button.height} > ${top}`)
    if (shots) await page.screenshot({ path: path.join(shots, 'bar-whiteboard.png') })
    await page.locator('main button[aria-label="Full screen"]').first().click()
    await gone(page, bar, 'the bar goes while the board has the whole screen')
    const full = await zoom.boundingBox()
    if (!(await zoom.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [full.x + full.width / 2, full.y + full.height / 2]))) throw new Error('something is over the zoom buttons in full screen')
    await page.locator('main button[aria-label="Leave full screen"]').first().click()
    await page.locator(bar).waitFor({ timeout: 3000 })
    await page.goto(`${base}${listPath}`)
    await page.locator(plus).waitFor({ timeout: 30000 })
  })

  await scenario('the last row of the trash scrolls clear of the New button', async () => {
    const spaceId = taskTypeId.split(':')[1]
    for (let i = 1; i <= 14; i++) {
      const object = await (await page.request.post(`${base}/api/objects`, { headers, data: { typeId: `page:${spaceId}`, title: `Bar trashed ${i}` } })).json()
      await page.request.delete(`${base}/api/objects/${object.id}`, { headers })
    }
    await page.goto(`${base}/trash`)
    const last = page.locator('main button[title="Delete forever"], main button:has-text("Delete forever")').last()
    await last.waitFor({ timeout: 30000 })
    await sleep(500)
    await page.locator('main').evaluate((m) => (m.scrollTop = m.scrollHeight))
    await sleep(500)
    const [button, top] = [await last.boundingBox(), (await box(page, plus)).y]
    if (button.y + button.height > top + 0.5) throw new Error(`the last row's buttons end at ${button.y + button.height}, under the New button (${top})`)
  })

  await scenario("on the share page and a reminder's the New button is away: they have their own buttons, on the same side", async () => {
    await page.goto(`${base}/share?text=Bar%20shared`)
    await page.locator('[data-testid=share-submit]').waitFor({ timeout: 30000 })
    await page.locator(bar).waitFor()
    if (await page.locator(plus).count()) throw new Error('the New button is on the share page')
    if (shots) await page.screenshot({ path: path.join(shots, 'bar-share.png') })
    await page.goto(`${base}/remind/none`)
    await page.locator(bar).waitFor()
    if (await page.locator(plus).count()) throw new Error("the New button is on a reminder's page")
  })

  await scenario('no label is cut short on a 360px phone, in any language', async () => {
    await page.setViewportSize({ width: 360, height: 640 })
    for (const language of ['en', 'es', 'pt-BR', 'ja', 'zh-CN']) {
      await page.evaluate((language) => localStorage.setItem('vasta.language', language), language)
      await page.goto(`${base}/inbox`)
      await page.locator(bar).waitFor()
      await until(() => page.evaluate((language) => document.documentElement.lang === language, language), `the app in ${language}`)
      await sleep(500)
      const cut = await page.locator(`${bar} [data-place]`).evaluateAll((els) => els.filter((el) => { const span = [...el.querySelectorAll('span')].at(-1); return span.scrollWidth > span.clientWidth }).map((el) => el.textContent.trim()))
      if (cut.length) throw new Error(`cut in ${language}: ${cut}`)
    }
  })
  await context.close()

  const narrow = await session(narrowWindow)
  current = narrow.page
  await scenario('in a narrow window with a mouse there is no bar, no New button and the top bar keeps Search', async () => {
    const { page } = narrow
    await sleep(500)
    if ((await page.locator(bar).count()) || (await page.locator(plus).count())) throw new Error('the phone bar in a narrow window with a mouse')
    await page.locator('header button[title^="Search"]').waitFor({ timeout: 3000 })
    if (shots) await page.screenshot({ path: path.join(shots, 'bar-narrow-window.png') })
  })
  await narrow.context.close()

  const wide = await session(desktop)
  current = wide.page
  await scenario('at desktop width there is no bar, no New button and the top bar keeps Search', async () => {
    const { page } = wide
    await sleep(500)
    if ((await page.locator(bar).count()) || (await page.locator(plus).count())) throw new Error('the phone bar at desktop width')
    await page.locator('aside button[title^="Search"]').first().waitFor()
    if (shots) await page.screenshot({ path: path.join(shots, 'bar-desktop.png') })
    // With the sidebar put away the top bar has Search (phones: the bar's).
    await page.locator('aside button[title^="Hide sidebar"]').click()
    await page.locator('header button[title^="Search"]').waitFor({ timeout: 3000 })
    await page.setViewportSize({ width: 800, height: 700 })
    await sleep(300)
    if (await page.locator(bar).count()) throw new Error('the phone bar at 800px')
  })
  await wide.context.close()

  if (failed.length) throw new Error(`failed: ${failed.join(' | ')}`)
  if (problems.length) throw new Error(problems.join('\n'))
  console.log(`\nAll phone-bar checks passed for ${engine}.`)
} catch (error) {
  const shot = path.join(tmpdir(), `vasta-phone-bar-${engine}.png`)
  await current?.screenshot({ path: shot }).catch(() => {})
  console.log('screenshot:', shot)
  if (problems.length) console.log(problems.join('\n'))
  // WebKit's run ends with process.exit below, which would drop the error and its exit code.
  console.error(error)
  process.exitCode = 1
} finally {
  await launched?.close()
  if (!launched) process.exit(process.exitCode ?? 0)
}
