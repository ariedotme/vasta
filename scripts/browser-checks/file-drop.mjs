// A file dropped on a note is embedded: on the text where it lands, and on the rest of the note at the end.
// A drop on the sidebar does not leave the note. Test env only.
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)
const png = readFileSync(new URL('./dot.png', import.meta.url)).toString('base64')
const browser = await chromium.launch()
const page = await browser.newPage()
const problems = []
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && !/401/.test(m.text()) && problems.push(`${m.type()}: ${m.text()}`))
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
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

await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { timeout: 30000 })
const spaces = await (await page.request.get(`${base}/api/spaces`)).json()
const bundle = await (await page.request.get(`${base}/api/spaces/${spaces[0].id}`)).json()
const pageType = bundle.types.find((t) => t.system === 'page')
const created = await (
  await page.request.post(`${base}/api/objects`, {
    headers: { 'x-requested-with': 'vasta' },
    data: { typeId: pageType.id, title: 'File drop' },
  })
).json()
await page.goto(`${base}/o/${created.id}`)
await page.waitForSelector('.vasta-doc')

/** Dispatch a file drag at a point and return how many pictures the note shows. */
async function dropFile(point) {
  return page.evaluate(
    async ({ png, point }) => {
      const docEl = document.querySelector('.vasta-doc')
      const articleEl = document.querySelector('article')
      if (point === 'below') {
        const docBottom = docEl.getBoundingClientRect().bottom
        if (docBottom + 70 > window.innerHeight) window.scrollBy(0, docBottom + 70 - (window.innerHeight - 40))
      }
      const doc = docEl.getBoundingClientRect()
      const article = articleEl.getBoundingClientRect()
      const nav = document.querySelector('nav').getBoundingClientRect()
      const gutter = document.querySelector('[data-block-gutter]').getBoundingClientRect()
      const at = {
        text: { x: doc.left + Math.min(doc.width / 2, 80), y: Math.min(doc.top + 12, window.innerHeight - 8) },
        gutter: { x: Math.max(gutter.left + 4, 2), y: Math.min(doc.top + 12, window.innerHeight - 8) },
        below: {
          x: article.left + Math.min(article.width / 2, 200),
          y: Math.min(article.bottom - 12, Math.max(doc.bottom + 36, doc.bottom + 8), window.innerHeight - 8),
        },
        sidebar: { x: nav.left + nav.width / 2, y: nav.top + 40 },
      }[point]
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'dot.png', { type: 'image/png' }))
      const hit = document.elementFromPoint(at.x, at.y)
      if (!hit) throw new Error(`no element at ${point} ${JSON.stringify(at)} docBottom=${doc.bottom} articleBottom=${article.bottom}`)
      let targeted = false
      for (const type of ['dragenter', 'dragover', 'drop']) {
        hit.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, dataTransfer: data }),
        )
        if (type === 'dragover') targeted = !!document.querySelector('.vasta-drop-line:not([hidden])')
      }
      return { inside: !!hit.closest('.vasta-doc'), className: String(hit.className).slice(0, 80), targeted }
    },
    { png, point },
  )
}

const embeds = async () => {
  const object = await (await page.request.get(`${base}/api/objects/${created.id}`)).json()
  return (object.content?.body?.content ?? []).filter((node) => node.type === 'objectEmbed').length
}

console.log('• drop on the text')
const onText = await dropFile('text')
if (!onText.inside) throw new Error('text point missed the editor')
if (onText.targeted) throw new Error('the end-of-note bar showed over the text')
await until(async () => (await embeds()) >= 1, 'picture from a drop on the text')

console.log('• drop below the text')
const below = await dropFile('below')
if (below.inside) throw new Error(`below point hit the editor (${below.className})`)
if (!below.targeted) throw new Error('no drop target while dragging over the page')
await until(async () => (await embeds()) >= 2, 'picture from a drop below the text')

console.log('• drop on the gutter')
const gutter = await dropFile('gutter')
if (gutter.inside) throw new Error(`gutter point hit the editor (${gutter.className})`)
if (!gutter.targeted) throw new Error('no drop target while dragging over the gutter')
await until(async () => (await embeds()) >= 3, 'picture from a drop on the gutter')

console.log('• drop on the sidebar stays on the note')
const here = page.url()
const sidebar = await dropFile('sidebar')
if (sidebar.targeted) throw new Error('sidebar showed the note drop target')
await sleep(600)
if (page.url() !== here) throw new Error(`sidebar drop left the note: ${page.url()}`)
if ((await embeds()) !== 3) throw new Error('sidebar drop embedded a file')

if (problems.length) console.log(`console problems:\n  ${problems.join('\n  ')}`)
console.log('OK')
await browser.close()
