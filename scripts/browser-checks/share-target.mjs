// Android PWA share target (test env, built app on 5184 where the service worker runs):
// checks manifest.webmanifest has share_target, posts a multipart share (text + file) to /share
// through the service worker, verifies the 303 redirect to /share?id=…, submits it, and checks
// that the image and caption land in today's note with channel "share".
//   pnpm --filter @vasta/web build && node share-target.mjs [base]
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://127.0.0.1:5184'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error('test env only (5183/5184)')
const here = path.dirname(fileURLToPath(import.meta.url))
const dotPng = readFileSync(path.join(here, 'dot.png'))

const browser = await chromium.launch()
setTimeout(() => (console.log('timed out'), process.exit(1)), 90000).unref()
const context = await browser.newContext()
const page = await context.newPage()

// 1. Manifest declares share_target for links, text and files.
const manifest = await (await page.request.get(`${base}/manifest.webmanifest`)).json()
if (manifest.share_target?.action !== '/share' || manifest.share_target?.method !== 'POST' || !manifest.share_target?.params?.files?.length) {
  throw new Error(`unexpected share_target: ${JSON.stringify(manifest.share_target)}`)
}
console.log('manifest share_target ok')

// 2. Log in and wait for the service worker to control the page.
await page.goto(base)
await page.fill('#login-username', 'tester')
await page.fill('#login-password', 'test-password')
await page.click('button[type=submit]')
await page.waitForSelector('nav', { state: 'attached', timeout: 30000 })
await page.evaluate(async () => {
  await navigator.serviceWorker.register('/sw.js')
  await navigator.serviceWorker.ready
})
await page.reload()
await page.waitForSelector('nav', { state: 'attached', timeout: 30000 })
const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller)
if (!controlled) throw new Error('service worker is not controlling the page (run against built app on 5184)')
console.log('service worker controlling ok')

// 3. Submit a multipart POST /share form (same as Android's Web Share Target) with text + image.
const marker = `Shared photo ${Date.now() % 100000}`
await page.evaluate(
  ({ bytes, text }) => {
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = '/share'
    form.enctype = 'multipart/form-data'
    const inputText = document.createElement('input')
    inputText.name = 'text'
    inputText.value = text
    form.appendChild(inputText)
    const inputFile = document.createElement('input')
    inputFile.type = 'file'
    inputFile.name = 'files'
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(bytes)], 'shared-dot.png', { type: 'image/png' }))
    inputFile.files = dt.files
    form.appendChild(inputFile)
    document.body.appendChild(form)
    form.submit()
  },
  { bytes: [...dotPng], text: marker }
)

await page.waitForURL(/\/share\?id=/, { timeout: 15000 })
await page.locator('[data-testid=share-files]').waitFor({ timeout: 15000 })
const shownText = await page.locator('[data-testid=share-text]').inputValue()
if (shownText !== marker) throw new Error(`expected "${marker}", got "${shownText}"`)
const filesText = await page.locator('[data-testid=share-files]').textContent()
if (!filesText?.includes('shared-dot.png')) throw new Error(`missing shared file in preview: ${filesText}`)
console.log('share preview ok')

// 4. Submit and verify it arrives in today's inbox with channel "share".
await page.locator('[data-testid=share-submit]').click()
await page.waitForURL(/\/calendar/, { timeout: 20000 })
await page.waitForTimeout(1000)

const spaces = await (await page.request.get(`${base}/api/spaces`)).json()
const today = new Date().toLocaleDateString('sv')
let found = false
for (const space of spaces) {
  const inbox = await (await page.request.get(`${base}/api/spaces/${space.id}/inbox?today=${today}`)).json()
  if (inbox.items.some((item) => item.channel === 'share' && item.objectIds.length > 0 && JSON.stringify(item.content).includes(marker))) {
    found = true
    break
  }
}
if (!found) throw new Error('shared capture did not arrive in today’s note with channel "share"')
console.log('share-target ok')
await browser.close()
