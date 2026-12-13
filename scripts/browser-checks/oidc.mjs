// Sign in with an identity provider (OpenID Connect) in the test env, against a stand-in provider
// this script runs itself on 127.0.0.1:5185 (it approves everyone, as the subject in `who`).
// Run it against the built app the server itself serves (`pnpm --filter @vasta/web build`, then
// port 5184): connecting an account only works at the server's public address, and through Vite's
// proxy (5183) the server sees its own address instead. Start the test env with the provider's
// settings (scripts/test-env.sh <dir>; its login: tester / test-password, nobody is connected at
// the start):
//   OIDC_ISSUER=http://127.0.0.1:5185 OIDC_CLIENT_ID=vasta-check OIDC_CLIENT_SECRET=check-secret \
//   OIDC_PUBLIC_URL=http://127.0.0.1:5184 OIDC_DISPLAY_NAME='Pocket ID' scripts/test-env.sh <dir>
//   node oidc.mjs [chromium|webkit] [base]   (SHOTS=<dir> keeps screenshots of the phone-width screens)
// The stand-in makes a new signing key on every run, and the server keeps a provider's keys for
// hours: restart the test env before running this again.
// The person connects their own account in Settings › Single Sign-On: no command-line step.
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import { chromium, webkit } from 'playwright'

const engine = process.argv[2] ?? 'chromium'
const base = process.argv[3] ?? 'http://127.0.0.1:5184'
if (!/^http:\/\/127\.0\.0\.1:518[34]$/.test(base)) throw new Error(`not the test env: ${base}`)
const ISSUER = 'http://127.0.0.1:5185'
const NAME = 'Pocket ID'
setTimeout(() => (console.log('timed out'), process.exit(1)), 120000).unref()
const step = (name) => console.log(`• ${name}`)

// The stand-in provider -----------------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
let who = 'tester-subject'
const codes = new Map()
// What the last round trip asked of the provider.
let asked = new URLSearchParams()
const provider = createServer(async (request, response) => {
  const url = new URL(request.url, ISSUER)
  const json = (body, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  if (url.pathname === '/.well-known/openid-configuration') return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` })
  if (url.pathname === '/jwks') return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'check', use: 'sig', alg: 'RS256' }] })
  if (url.pathname === '/authorize') {
    const q = url.searchParams
    asked = q
    const code = `code-${codes.size + 1}`
    codes.set(code, { nonce: q.get('nonce'), challenge: q.get('code_challenge'), sub: who })
    const back = new URL(q.get('redirect_uri'))
    back.searchParams.set('code', code)
    back.searchParams.set('state', q.get('state'))
    back.searchParams.set('iss', ISSUER)
    return response.writeHead(302, { location: back.toString() }).end()
  }
  if (url.pathname === '/token') {
    let body = ''
    for await (const chunk of request) body += chunk
    const form = new URLSearchParams(body)
    const entry = codes.get(form.get('code'))
    codes.delete(form.get('code'))
    const verified = entry && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === entry.challenge
    if (!verified) return json({ error: 'invalid_grant' }, 400)
    const at = Math.floor(Date.now() / 1000)
    const head = `${b64({ alg: 'RS256', kid: 'check' })}.${b64({ iss: ISSUER, aud: 'vasta-check', sub: entry.sub, nonce: entry.nonce, iat: at, exp: at + 300, preferred_username: 'tester' })}`
    return json({ id_token: `${head}.${createSign('sha256').update(head).sign(privateKey).toString('base64url')}`, access_token: 'unused', token_type: 'Bearer' })
  }
  json({ error: 'not found' }, 404)
})
await new Promise((resolve) => provider.listen(5185, '127.0.0.1', resolve))

// The checks ------------------------------------------------------------------------
const browser = await (engine === 'webkit' ? webkit : chromium).launch()
const fail = (message) => {
  throw new Error(message)
}
const cut = (locator) => locator.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
const me = (page) => page.evaluate(() => fetch('/api/auth/me').then((r) => (r.ok ? r.json() : { status: r.status })))
const logout = async (page) => {
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'x-requested-with': 'vasta' } }))
  await page.goto(base)
  await page.locator('#login-password').waitFor()
}
const passwordLogin = async (page, address = base, username = 'tester') => {
  await page.goto(address)
  await page.fill('#login-username', username)
  await page.fill('#login-password', 'test-password')
  await page.click('button[type=submit]')
  await page.waitForSelector('nav', { state: 'attached', timeout: 30000 })
}
const section = (page) => page.locator('section#oidc')

step('the login screen offers the provider below the password form, label whole')
const context = await browser.newContext({ serviceWorkers: 'block' })
const page = await context.newPage()
await page.goto(`${base}/settings`)
const button = page.getByRole('link', { name: `Continue with ${NAME}` })
await button.waitFor()
await page.locator('#login-password').waitFor()
const box = await button.boundingBox()
const logIn = await page.locator('button[type=submit]').boundingBox()
if (!(box.y > logIn.y + logIn.height)) fail('the button is not below the password form')
if (await cut(button)) fail('the button label is cut off')

step('nobody is connected yet: the provider is refused, with the message, and no session')
await button.click()
await page.getByText(`This ${NAME} account is not connected to a Vasta account. Sign in with your password and connect it in Settings.`).waitFor()
if (page.url().includes('signin=')) fail('the message stays in the address')
if ((await me(page)).status !== 401) fail('someone got a session')

step('password sign-in, then Settings › Single Sign-On › Connect')
await passwordLogin(page, `${base}/settings#oidc`)
await section(page).getByRole('heading', { name: 'Single Sign-On' }).waitFor()
await section(page).getByText(`${NAME} · Not connected`).waitFor()
await section(page).getByRole('button', { name: `Connect ${NAME}` }).click()
// It asks for the account's password first; a wrong one starts nothing.
await page.fill('#sso-password', 'not-the-password')
await section(page).getByRole('button', { name: `Continue to ${NAME}` }).click()
await section(page).getByText('the password is wrong').waitFor()
await page.fill('#sso-password', 'test-password')
await section(page).getByRole('button', { name: `Continue to ${NAME}` }).click()
await section(page).getByText(`${NAME} · Connected as tester`, { exact: true }).waitFor({ timeout: 30000 })
await section(page).getByText(/^Since .+/).waitFor()
await section(page).getByText(`Connected. You can now sign in with ${NAME}.`).waitFor()
// Connecting asks the provider for a new login, not for a session already open in the browser.
if (asked.get('prompt') !== 'login' || asked.get('max_age') !== '0') fail('the connect round trip did not ask for a new login')
if (page.url().includes('oidc=')) fail('the result stays in the address')
if (new URL(page.url()).pathname !== '/settings') fail(`landed on ${page.url()}`)
if ((await me(page)).username !== 'tester') fail('the session changed')
if (!(await section(page).getByRole('button', { name: 'Disconnect' }).isVisible())) fail('no Disconnect button')

step('log out; Continue with Pocket ID signs in as the same account')
await logout(page)
await page.getByRole('link', { name: `Continue with ${NAME}` }).click()
await page.waitForSelector('nav', { state: 'attached', timeout: 30000 })
if ((await me(page)).username !== 'tester') fail('not signed in as tester')
if (asked.has('prompt') || asked.has('max_age')) fail('a plain sign-in asked for a new login')

step('signing in through the provider over another person’s session ends that session')
const second = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
await passwordLogin(second, base, 'anatest')
const old = (await second.context().cookies()).find((cookie) => cookie.name === 'vasta_session')
await second.goto(`${base}/api/auth/oidc/login?next=%2F`)
await second.waitForSelector('nav', { state: 'attached', timeout: 30000 })
const now = await me(second)
if (now.username !== 'tester') fail(`signed in as ${now.username}`)
const stale = await (await browser.newContext()).request.get(`${base}/api/auth/me`, { headers: { cookie: `${old.name}=${old.value}` } })
if (stale.status() !== 401) fail(`the previous session still works (${stale.status()})`)
await second.close()

step('Disconnect asks first, then removes the connection')
await page.goto(`${base}/settings#oidc`)
await section(page).getByRole('button', { name: 'Disconnect' }).click()
await page.locator('form').filter({ hasText: `Disconnect ${NAME}?` }).getByRole('button', { name: 'Disconnect' }).click()
await section(page).getByText(`${NAME} · Not connected`).waitFor()

step('the provider is then refused again, with the message')
await logout(page)
await page.getByRole('link', { name: `Continue with ${NAME}` }).click()
await page.getByText(`This ${NAME} account is not connected to a Vasta account.`).waitFor()
if ((await me(page)).status !== 401) fail('someone got a session')

step('a link round trip finished by someone else links nothing')
await passwordLogin(page, `${base}/settings#oidc`)
await section(page).getByText(`${NAME} · Not connected`).waitFor()
const started = await page.evaluate(() => fetch('/api/auth/oidc/link', { method: 'POST', headers: { 'x-requested-with': 'vasta', 'content-type': 'application/json' }, body: JSON.stringify({ password: 'test-password' }) }).then((r) => r.json()))
const bystander = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
await bystander.goto(started.url)
// The cookie is the browser's own: without it the return is a failed sign-in, and no session.
await bystander.getByText(`Signing in with ${NAME} did not work.`).waitFor({ timeout: 30000 })
if ((await me(bystander)).status !== 401) fail('the bystander got a session')
await bystander.close()
await page.reload()
await section(page).getByText(`${NAME} · Not connected`).waitFor()

step('a password changed while connected says single sign-on was disconnected, and Settings follows without a reload')
await section(page).getByRole('button', { name: `Connect ${NAME}` }).click()
await page.fill('#sso-password', 'test-password')
await section(page).getByRole('button', { name: `Continue to ${NAME}` }).click()
await section(page).getByText(`${NAME} · Connected as tester`, { exact: true }).waitFor({ timeout: 30000 })
await page.getByRole('button', { name: 'Change password…' }).click()
const dialog = page.getByRole('dialog', { name: 'Change password' })
await dialog.getByLabel('Current password', { exact: true }).fill('test-password')
await dialog.getByLabel('New password', { exact: true }).fill('another-password')
await dialog.getByLabel('Repeat the new password', { exact: true }).fill('another-password')
await dialog.getByRole('button', { name: 'Change password' }).click()
await dialog.getByText('Single sign-on was disconnected. You can connect it again in Settings.').waitFor()
await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
await section(page).getByText(`${NAME} · Not connected`).waitFor()
// The password goes back for the checks below (nothing is connected now, so no message).
const back = await page.evaluate(() => fetch('/api/auth/password', { method: 'PUT', headers: { 'x-requested-with': 'vasta', 'content-type': 'application/json' }, body: JSON.stringify({ current: 'another-password', password: 'test-password' }) }).then((r) => r.status))
if (back !== 204) fail(`changing the password back answered ${back}`)

step('phone width: labels are whole, in the login screen and in Settings')
await page.setViewportSize({ width: 320, height: 640 })
const connect = section(page).getByRole('button', { name: `Connect ${NAME}` })
await connect.waitFor()
if (await cut(connect)) fail('the Connect label is cut off on a phone')
await connect.scrollIntoViewIfNeeded()
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/oidc-settings-${engine}.png` })
await connect.click()
await page.fill('#sso-password', 'test-password')
const go = section(page).getByRole('button', { name: `Continue to ${NAME}` })
if (await cut(go)) fail('the Continue label is cut off on a phone')
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/oidc-password-${engine}.png` })
await go.click()
await section(page).getByText(`${NAME} · Connected as tester`, { exact: true }).waitFor({ timeout: 30000 })
const disconnect = section(page).getByRole('button', { name: 'Disconnect' })
if (await cut(disconnect)) fail('the Disconnect label is cut off on a phone')
await page.evaluate(() => fetch('/api/auth/oidc/link', { method: 'DELETE', headers: { 'x-requested-with': 'vasta' } }))
await logout(page)
const narrow = page.getByRole('link', { name: `Continue with ${NAME}` })
if (await cut(narrow)) fail('the login button label is cut off on a phone')
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/oidc-login-${engine}.png` })

step('at another address the section says where to connect, with a link')
const other = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
const elsewhere = base.replace('127.0.0.1', 'localhost')
try {
  await other.goto(elsewhere, { timeout: 5000 })
} catch {
  console.log('  (skipped: localhost does not reach the test env here)')
}
if (other.url().startsWith(elsewhere)) {
  await passwordLogin(other, `${elsewhere}/settings#oidc`)
  await section(other).getByText('To connect, open Vasta at').waitFor()
  if ((await section(other).getByRole('button', { name: `Connect ${NAME}` }).count()) !== 0) fail('Connect shows at another address')
  const href = await section(other).getByRole('link', { name: base }).getAttribute('href')
  if (href !== `${base}/settings#oidc`) fail(`the link goes to ${href}`)
}

console.log('ok')
await browser.close()
provider.close()
