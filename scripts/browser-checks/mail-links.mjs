// Link types, one list (packages/editor-schema/src/link-schemes.json; test env only): an Apple Mail
// message: link pasted into a captured item in today's note stays a link in the editor, is saved,
// and shows as a link in the Inbox's preview; a pasted javascript: link becomes plain text. A bare
// message://… pasted as text is one link to the whole address (not a mailto: to part of it), and
// typed Re:meeting stays text. A URL property holding javascript: shows as text, one holding
// message:// or https:// as a link.
//   node mail-links.mjs [base]      MODE=json: with the replica turned off (HTTP mode)
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)
const browser = await chromium.launch()
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 900 } })
if (process.env.MODE === 'json') await context.addInitScript(() => localStorage.setItem('vasta.replica', 'off'))
const page = await context.newPage()
const problems = []
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = (name) => console.log(`• ${name}`)
async function until(check, what, timeout = 15000) {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - start > timeout) {
      console.log(problems.join('\n'))
      throw new Error(`timed out: ${what}`)
    }
    await sleep(250)
  }
}
const headers = { 'x-requested-with': 'vasta' }
const get = async (url) => (await page.request.get(`${base}${url}`)).json()

await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { timeout: 30000 })

const href = 'message://%3Cabc123@mail.example.com%3E'
const tag = `Mail note ${Date.now() % 100000}`
const space = (await get('/api/spaces'))[0]
const captured = await (await page.request.post(`${base}/api/spaces/${space.id}/captures`, { headers, data: { text: tag } })).json()

step('a message: link pasted into a captured item stays a link')
await page.goto(`${base}/o/${captured.dailyNoteId}`)
const line = page.locator('.vasta-doc p', { hasText: tag })
await line.waitFor({ timeout: 15000 })
await line.click()
await sleep(300)
await page.keyboard.press('End')
await page.keyboard.type(' ')
const paste = (html, text) =>
  page.evaluate(([html, text]) => {
    const data = new DataTransfer()
    data.setData('text/html', html)
    data.setData('text/plain', text)
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [html, text])
await paste(`<a href="${href}">the email</a>`, 'the email')
await page.keyboard.type(' and ')
await paste('<a href="javascript:alert(1)">not a link</a>', 'not a link')
await sleep(300)
const links = await page.locator('.vasta-doc a').evaluateAll((as) => as.map((a) => [a.textContent, a.getAttribute('href')]))
console.log('  links in the editor:', JSON.stringify(links))
if (!links.some(([text, h]) => text === 'the email' && h === href)) throw new Error('the message: link was not kept in the editor')
if (links.some(([text, h]) => text === 'not a link' || /javascript/i.test(h ?? ''))) throw new Error('the javascript: link was kept')

step('it is saved')
await until(async () => JSON.stringify((await get(`/api/objects/${captured.dailyNoteId}`)).content).includes(href), 'the link on the server')

step('the Inbox shows it as a link')
await page.goto(`${base}/inbox`)
const item = page.locator('main a', { hasText: 'the email' })
await item.first().waitFor({ timeout: 15000 })
const shown = await item.first().getAttribute('href')
console.log('  inbox link:', shown)
if (shown !== href) throw new Error(`the Inbox links to ${shown}`)

step('a bare message://… pasted as text is one link to the whole address')
await page.goto(`${base}/o/${captured.dailyNoteId}`)
const again = page.locator('.vasta-doc p', { hasText: tag })
await again.waitFor({ timeout: 15000 })
await again.click()
await page.keyboard.press('End')
await page.keyboard.type(' ')
await paste('', href)
await sleep(300)
const bare = await page.locator('.vasta-doc a').evaluateAll((as) => as.map((a) => [a.textContent, a.getAttribute('href')]))
console.log('  links after the bare paste:', JSON.stringify(bare))
if (!bare.some(([text, h]) => text === href && h === href)) throw new Error('the bare message:// text did not become one link to the whole address')
if (bare.some(([, h]) => /^mailto:/i.test(h ?? ''))) throw new Error('part of the address became a mailto: link')

step('typed Re:meeting stays text')
await page.keyboard.type(' Re:meeting and Re:meeting.')
await page.keyboard.type(' ')
await sleep(300)
if ((await page.locator('.vasta-doc a').evaluateAll((as) => as.map((a) => a.textContent))).some((text) => /meeting/.test(text ?? ''))) throw new Error('Re:meeting became a link')

step('typed message://… (what autolink does with it)')
await page.keyboard.type(`typed ${href} `)
await sleep(300)
console.log('  typed text:', JSON.stringify(await page.locator('.vasta-doc p', { hasText: tag }).innerText()))
console.log('  links after typing:', JSON.stringify(await page.locator('.vasta-doc a').evaluateAll((as) => as.map((a) => [a.textContent, a.getAttribute('href')]))))

step('a URL property follows the list: javascript: is text, message:// and https:// are links')
const type = await (await page.request.post(`${base}/api/types`, { headers, data: { spaceId: space.id, name: `Linked ${tag}`, pluralName: `Linked ${tag}s` } })).json()
await page.request.put(`${base}/api/types/${type.id}`, { headers, data: { ...type, properties: [...type.properties, { id: 'link', kind: 'url', name: 'Link' }], views: [{ id: `${type.id}:all`, name: 'All', layout: 'table' }] } })
const make = async (title, value) => (await page.request.post(`${base}/api/objects`, { headers, data: { typeId: type.id, title, props: { link: { kind: 'url', value } } } })).json()
const bad = await make(`Script ${tag}`, 'javascript:alert(1)')
const mail = await make(`Mail ${tag}`, href)
const web = await make(`Web ${tag}`, 'https://example.com/')
await sleep(1500) // the replica pulls them
await page.goto(`${base}/t/${type.id}`)
console.log('  columns:', await page.locator('thead th').allInnerTexts())
for (const [object, value, isLink] of [[bad, 'javascript:alert(1)', false], [mail, href, true], [web, 'https://example.com/', true]]) {
  const row = page.locator('tr', { hasText: object.title })
  await row.waitFor({ timeout: 15000 })
  const anchors = await row.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))
  console.log(`  ${object.title}:`, JSON.stringify(anchors))
  if (anchors.includes(value) !== isLink) throw new Error(`${value} ${isLink ? 'is not' : 'is'} a link in the table`)
  if (!(await row.innerText()).includes(value)) throw new Error(`${value} is not shown`)
}

if (problems.length) throw new Error(problems.join('\n'))
await browser.close()
console.log('ok')
