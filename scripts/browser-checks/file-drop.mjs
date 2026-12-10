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

// Settings is open before any note, and the editor module is blocked, so only a listener
// installed at startup can refuse the drag. The built app on 5184 names that module with a hash.
if (base === 'http://127.0.0.1:5183') {
  const early = await browser.newPage()
  await early.route('**/uploads.ts*', (route) => route.abort())
  await early.goto(base)
  await early.fill('#login-username', 'tester')
  await early.fill('#login-password', 'test-password')
  await early.click('button[type=submit]')
  await early.waitForSelector('nav', { timeout: 30000 })
  await early.goto(`${base}/settings`)
  const caught = await early.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'dot.png', { type: 'image/png' }))
    const event = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data })
    document.body.dispatchEvent(event)
    return event.defaultPrevented && data.dropEffect === 'none'
  }, png)
  if (!caught) throw new Error('a file drag on Settings was not refused before the editor loaded')
  await early.close()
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

// A synthetic file drag will not keep dropEffect 'copy' or 'link' in Chromium, so the proof is the
// bar: an earlier handler already accepted the drag, and the note target must not appear.
const leftAlone = await page.evaluate(() => {
  const article = document.querySelector('article')
  const doc = document.querySelector('.vasta-doc').getBoundingClientRect()
  const bounds = article.getBoundingClientRect()
  const x = bounds.left + Math.min(bounds.width / 2, 200)
  const y = Math.min(bounds.bottom - 12, Math.max(doc.bottom + 36, doc.bottom + 8), window.innerHeight - 8)
  const hit = document.elementFromPoint(x, y)
  const onEarly = (event) => event.preventDefault()
  hit.addEventListener('dragover', onEarly, true)
  const data = new DataTransfer()
  data.items.add(new File([new Uint8Array([1])], 'dot.png', { type: 'image/png' }))
  hit.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }))
  hit.removeEventListener('dragover', onEarly, true)
  return !!document.querySelector('.vasta-drop-line:not([hidden])')
})
if (leftAlone) throw new Error('an accepted drag still showed the note drop target')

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
      let barRect = null
      for (const type of ['dragenter', 'dragover', 'drop']) {
        hit.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, dataTransfer: data }),
        )
        if (type === 'dragover') {
          // Read the bar now: the drop that follows removes it.
          const bar = document.querySelector('.vasta-drop-line:not([hidden])')
          targeted = !!bar
          barRect = bar?.getBoundingClientRect() ?? null
        }
      }
      // The bar must line up with the text, not with the gutter box's parent (40px to the left).
      return {
        inside: !!hit.closest('.vasta-doc'),
        className: String(hit.className).slice(0, 80),
        targeted,
        bar: barRect && { left: Math.round(barRect.left), width: Math.round(barRect.width), textLeft: Math.round(doc.left), textWidth: Math.round(doc.width) },
      }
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
// The bar sits where the file lands: on the text's left edge, not 40px left of it.
if (!below.bar || Math.abs(below.bar.left - below.bar.textLeft) > 2 || Math.abs(below.bar.width - below.bar.textWidth) > 2)
  throw new Error(`the drop bar does not line up with the text: ${JSON.stringify(below.bar)}`)
await until(async () => (await embeds()) >= 2, 'picture from a drop below the text')

console.log('• drop on the gutter')
const gutter = await dropFile('gutter')
if (gutter.inside) throw new Error(`gutter point hit the editor (${gutter.className})`)
if (!gutter.targeted) throw new Error('no drop target while dragging over the gutter')
await until(async () => (await embeds()) >= 3, 'picture from a drop on the gutter')

// A file dragged from Finder also carries text/uri-list. The sidebar treats a link as something
// to pin and paints the copy cursor; a file is not that. The insert line must stay hidden.
console.log('• a file dragged over the sidebar is not a link')
const sidebarFile = await page.evaluate(async () => {
  const header = document.querySelector('aside [data-section]')
  if (!header) throw new Error('no sidebar section')
  const data = new DataTransfer()
  data.items.add(new File([new Uint8Array([1])], 'dot.png', { type: 'image/png' }))
  data.setData('text/uri-list', 'file:///tmp/dot.png')
  header.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }))
  // Vue draws the insert line on its next render, not during dispatch.
  await new Promise((resolve) => requestAnimationFrame(resolve))
  return !!header.closest('aside')?.innerHTML.includes('h-0.5')
})
if (sidebarFile) throw new Error('a file drag showed the sidebar insert line')
const here = page.url()
const sidebar = await dropFile('sidebar')
if (sidebar.targeted) throw new Error('sidebar showed the note drop target')
await sleep(600)
if (page.url() !== here) throw new Error(`sidebar drop left the note: ${page.url()}`)
if ((await embeds()) !== 3) throw new Error('sidebar drop embedded a file')

// Last, so the check never returns to a note it has already opened.
console.log('• an empty note becomes the file')
const empty = await (
  await page.request.post(`${base}/api/objects`, {
    headers: { 'x-requested-with': 'vasta' },
    data: { typeId: pageType.id, title: 'Empty drop' },
  })
).json()
await page.goto(`${base}/o/${empty.id}`)
await page.waitForSelector('.vasta-doc')
const belowEmpty = await dropFile('below')
if (belowEmpty.inside) throw new Error('empty-note drop hit the editor')
await until(async () => {
  const object = await (await page.request.get(`${base}/api/objects/${empty.id}`)).json()
  const content = object.content?.body?.content ?? []
  // The picture is the first block. A blank line may follow it, which is where typing continues.
  const paragraphAt = content.findIndex((node) => node.type === 'paragraph')
  return content[0]?.type === 'objectEmbed' && paragraphAt !== 0
}, 'empty note replaced by the file')

if (problems.length) console.log(`console problems:\n  ${problems.join('\n  ')}`)
console.log('OK')
await browser.close()
