// Object aliases in the isolated test env: node aliases.mjs [base] (MODE=json for HTTP saves).
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://127.0.0.1:5183'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)
const browser = await chromium.launch({ headless: true, args: ['--disable-gpu'] })
const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' })
if (process.env.MODE === 'json') {
  await context.addInitScript((origin) => {
    if (location.origin === origin) localStorage.setItem('vasta.replica', 'off')
  }, base)
}
const page = await context.newPage()
const problems = []
page.on('pageerror', (error) => problems.push(error.message))
const headers = { 'x-requested-with': 'vasta' }
async function api(path, data) {
  const response = await page.request.fetch(base + path, { headers, method: data ? 'POST' : 'GET', data })
  assert(response.ok(), `${path}: ${response.status()}`)
  return response.json()
}

try {
  await page.goto(base)
  await page.fill('#login-username', 'tester')
  await page.fill('#login-password', 'test-password')
  await page.click('button[type=submit]')
  await page.waitForSelector('nav')
  const [space] = await api('/api/spaces')
  const type = (await api(`/api/spaces/${space.id}`)).types.find((t) => t.system === 'page')
  const title = `Alias check ${Date.now()}`
  const { id } = await api('/api/objects', { typeId: type.id, title, aliases: ['Roadmap'] })
  const row = page.locator('.vasta-prop-row').filter({ has: page.getByText('Aliases', { exact: true }) })
  const button = (name) => row.getByRole('button', { name, exact: true })
  const prompt = page.locator('form').filter({ has: page.getByRole('heading', { name: /^(Add alias|Rename)$/ }) })
  const input = prompt.getByRole('textbox')
  async function edit(previous, value) {
    await button(previous || 'Add alias').click()
    assert.equal(await input.inputValue(), previous)
    await input.fill(value)
    await input.press('Enter')
    await prompt.waitFor({ state: 'hidden' })
  }
  async function saved(aliases) {
    for (let i = 0; i < 100; i++) {
      const object = await api(`/api/objects/${id}`)
      assert.equal(object.title, title)
      if (JSON.stringify(object.aliases) === JSON.stringify(aliases)) return
      await page.waitForTimeout(150)
    }
    assert.fail(`aliases not saved: ${JSON.stringify(aliases)}`)
  }
  const matches = async () => (await api(`/api/spaces/${space.id}/search?q=Milestones`)).some((o) => o.id === id)

  await page.goto(`${base}/o/${id}`)
  await button('Roadmap').waitFor()
  await button('Add alias').click()
  await input.fill('   ')
  assert(await prompt.getByRole('button', { name: 'Add', exact: true }).isDisabled())
  await input.press('Escape')
  await edit('', ' 年度, 计划 ')
  await saved(['Roadmap', '年度, 计划'])
  await edit('', 'Roadmap')
  await edit('Roadmap', '年度, 计划')
  assert.equal(await row.getByRole('button', { name: /^Remove / }).count(), 2)
  await edit('Roadmap', 'Milestones')
  await saved(['Milestones', '年度, 计划'])
  assert(await matches())
  await page.reload()
  await button('Milestones').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Remove 年度, 计划').click()
  await saved(['Milestones'])
  await button('Remove Milestones').click()
  await saved([])
  assert(!(await matches()))
  await page.reload()
  await button('Add alias').waitFor()
  assert.equal(await row.getByRole('button').count(), 1)
  assert.deepEqual(problems, [])
  console.log('ok: existing aliases, cancel, trim, commas, duplicates, rename, search, reload and removal')
} finally {
  await browser.close()
}
