import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, constants, type KeyObject } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NodeMediaStore } from '@vasta/core/media-node'
import { NodeStore } from '@vasta/core/node'
import { AccountService } from '../src/accounts.ts'
import { createApp } from '../src/app.ts'
import { CaptureService } from '../src/capture.ts'
import { ChangeFeed } from '../src/events.ts'
import { OidcService, cleanNext, oidcFromEnv } from '../src/oidc.ts'

const ISSUER = 'https://id.example.test'
const PUBLIC_URL = 'https://vasta.example.test'
const CLIENT_ID = 'vasta-client'
const CLIENT_SECRET = 'a-long-client-secret'
const PASSWORD = 'correct horse'
const APP = { 'x-requested-with': 'vasta', 'content-type': 'application/json' }

const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64url')

type Signing = 'rs256' | 'ps256' | 'es256' | 'es384' | 'badsignature' | 'none' | 'hs256' | 'unknown-kid' | 'rsa1024' | 'p384-as-es256'

interface Grant {
  sub: string
  /** Replaces the claims the provider would send, e.g. a wrong `iss`. */
  claims?: Record<string, unknown>
  /** Replaces parts of the token's header (an undefined value takes the part out). */
  header?: Record<string, unknown>
  signing?: Signing
  /** The provider's idea of the code challenge, to simulate a wrong verifier. */
  challenge?: string
}

/** Time the tests move by hand; the provider and the service both read it. */
const clock = () => ({ at: Math.floor(Date.now() / 1000) * 1000 })

/** The form-encoded way RFC 6749 §2.3.1 sends a client id or secret in a Basic header, read back. */
const formDecode = (value: string) => new URLSearchParams(`x=${value}`).get('x')

/** An identity provider behind an injected fetch: discovery, keys, and a token endpoint that checks what it is sent. */
function provider(options: { secret?: string; time?: { at: number } } = {}) {
  const secret = options.secret ?? CLIENT_SECRET
  const time = options.time ?? { at: Date.now() }
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const small = generateKeyPairSync('rsa', { modulusLength: 1024 })
  const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const ec384 = generateKeyPairSync('ec', { namedCurve: 'P-384' })
  const jwk = (key: KeyObject, kid: string, alg?: string) => ({ ...key.export({ format: 'jwk' }), kid, use: 'sig', ...(alg ? { alg } : {}) })
  /** What the provider publishes; tests change it. */
  const jwks = { keys: [jwk(rsa.publicKey, 'rsa-1'), jwk(ec.publicKey, 'ec-1', 'ES256'), jwk(ec384.publicKey, 'ec384-1', 'ES384')] as Record<string, unknown>[] }
  const document: Record<string, unknown> = { issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/api/oidc/token`, jwks_uri: `${ISSUER}/.well-known/jwks.json` }
  /** Answers that replace the provider's own, by path. */
  const overrides = new Map<string, () => Response | Promise<Response>>()
  const codes = new Map<string, { grant: Grant; nonce: string; challenge: string; redirectUri: string; url: URL }>()
  const calls: string[] = []
  let counter = 0

  const jwt = (header: Record<string, unknown>, claims: Record<string, unknown>, signature: (data: Buffer) => Buffer) => {
    const data = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`
    return `${data}.${b64(signature(Buffer.from(data)))}`
  }
  const issue = (signing: Signing, claims: Record<string, unknown>, header: Record<string, unknown> = {}) => {
    const make = (base: Record<string, unknown>, signature: (data: Buffer) => Buffer) => jwt({ ...base, ...header }, claims, signature)
    switch (signing) {
      case 'rs256':
        return make({ alg: 'RS256', kid: 'rsa-1' }, (d) => sign('sha256', d, rsa.privateKey))
      case 'ps256':
        return make({ alg: 'PS256', kid: 'rsa-1' }, (d) => sign('sha256', d, { key: rsa.privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }))
      case 'es256':
        return make({ alg: 'ES256', kid: 'ec-1' }, (d) => sign('sha256', d, { key: ec.privateKey, dsaEncoding: 'ieee-p1363' }))
      case 'es384':
        return make({ alg: 'ES384', kid: 'ec384-1' }, (d) => sign('sha384', d, { key: ec384.privateKey, dsaEncoding: 'ieee-p1363' }))
      case 'rsa1024':
        return make({ alg: 'RS256', kid: 'rsa-1' }, (d) => sign('sha256', d, small.privateKey))
      case 'p384-as-es256':
        return make({ alg: 'ES256', kid: 'ec-1' }, (d) => sign('sha256', d, { key: ec384.privateKey, dsaEncoding: 'ieee-p1363' }))
      case 'badsignature':
        return make({ alg: 'RS256', kid: 'rsa-1' }, (d) => sign('sha256', d, stranger.privateKey))
      case 'none':
        // A signature part that is not empty, so the token gets as far as the algorithm check.
        return make({ alg: 'none', kid: 'rsa-1' }, (d) => sign('sha256', d, rsa.privateKey))
      case 'hs256':
        return make({ alg: 'HS256', kid: 'rsa-1' }, (d) => createHmac('sha256', CLIENT_SECRET).update(d).digest())
      case 'unknown-kid':
        return make({ alg: 'RS256', kid: 'nobody' }, (d) => sign('sha256', d, rsa.privateKey))
    }
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    const override = overrides.get(url.pathname)
    if (override) return override()
    if (url.pathname === '/.well-known/openid-configuration') return json(document)
    if (url.pathname === '/.well-known/jwks.json') return json(jwks)
    if (url.pathname === '/api/oidc/token') {
      const headers = new Headers(init?.headers)
      const [id, ...rest] = Buffer.from((headers.get('authorization') ?? '').replace(/^Basic /, ''), 'base64').toString('utf8').split(':')
      if (formDecode(id ?? '') !== CLIENT_ID || formDecode(rest.join(':')) !== secret) return json({ error: 'invalid_client' }, 401)
      const form = new URLSearchParams(String(init?.body))
      const entry = codes.get(form.get('code') ?? '')
      codes.delete(form.get('code') ?? '')
      if (form.get('grant_type') !== 'authorization_code' || !entry || form.get('redirect_uri') !== entry.redirectUri) return json({ error: 'invalid_grant' }, 400)
      if (createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== entry.challenge) return json({ error: 'invalid_grant', error_description: 'PKCE' }, 400)
      const at = Math.floor(time.at / 1000)
      const claims = { iss: ISSUER, sub: entry.grant.sub, aud: CLIENT_ID, exp: at + 300, iat: at, nonce: entry.nonce, ...entry.grant.claims }
      return json({ access_token: 'unused', token_type: 'Bearer', id_token: issue(entry.grant.signing ?? 'rs256', claims, entry.grant.header) })
    }
    return json({ error: 'not found' }, 404)
  }) as typeof fetch

  return {
    fetch: fetchImpl,
    calls,
    jwks,
    document,
    overrides,
    time,
    /** Public JWKs of the provider's keys, to publish in other ways. */
    keys: { rsa: jwk(rsa.publicKey, 'rsa-1'), small: jwk(small.publicKey, 'rsa-1'), ec384: jwk(ec384.publicKey, 'ec-1') },
    /** The person approves at the provider: the code it hands back for an authorization request. */
    approve(authorizationUrl: string, grant: Grant) {
      const url = new URL(authorizationUrl)
      const code = `code-${++counter}`
      codes.set(code, { grant, nonce: url.searchParams.get('nonce')!, challenge: grant.challenge ?? url.searchParams.get('code_challenge')!, redirectUri: url.searchParams.get('redirect_uri')!, url })
      return { code, state: url.searchParams.get('state')! }
    },
  }
}

interface SetupOptions {
  oidc?: boolean
  idp?: ReturnType<typeof provider>
  issuer?: string
  publicUrl?: string
  secret?: string
  /** Hand-moved time, for the service and the provider. */
  time?: { at: number }
}

function setup(options: SetupOptions = {}) {
  const store = new NodeStore(':memory:')
  const media = new NodeMediaStore(mkdtempSync(path.join(tmpdir(), 'vasta-oidc-')))
  const feed = new ChangeFeed()
  const capture = new CaptureService({ store, media, feed, timeZone: 'UTC' })
  const accounts = new AccountService({ store, capture })
  const idp = options.idp ?? provider({ ...(options.secret ? { secret: options.secret } : {}), ...(options.time ? { time: options.time } : {}) })
  const settings = {
    issuer: options.issuer ?? ISSUER,
    clientId: CLIENT_ID,
    clientSecret: options.secret ?? CLIENT_SECRET,
    publicUrl: options.publicUrl ?? PUBLIC_URL,
    name: 'Pocket ID',
    cookieKey: randomBytes(32),
    fetch: idp.fetch,
    ...(options.time ? { now: () => options.time!.at } : {}),
  }
  const oidc = new OidcService(settings)
  const app = createApp({ store, media, feed, capture, accounts, ...(options.oidc === false ? {} : { oidc }) })
  /** Another server process built with the same settings, on the same data. */
  const another = () => createApp({ store, media, feed, capture, accounts, oidc: new OidcService(settings) })
  return { store, accounts, app, idp, oidc, settings, another }
}

/** A browser at the public address: keeps cookies between requests, never follows redirects. */
function browser(app: ReturnType<typeof setup>['app'], host = 'vasta.example.test', proto: string | null = 'https') {
  const jar = new Map<string, string>()
  const request = async (url: string, init: RequestInit = {}) => {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const response = await app.request(url, {
      ...init,
      headers: { host, ...(proto ? { 'x-forwarded-proto': proto } : {}), ...(init.headers as Record<string, string> | undefined), ...(cookie ? { cookie } : {}) },
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const [name, ...value] = pair!.split('=')
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(line)) jar.delete(name!)
      else jar.set(name!, value.join('='))
    }
    return response
  }
  return { request, jar }
}

/** Starts a sign-in and returns what the provider would be shown. */
async function begin(b: ReturnType<typeof browser>, next = '/page') {
  const start = await b.request(`/api/auth/oidc/login?next=${encodeURIComponent(next)}`)
  expect(start.status).toBe(302)
  return start.headers.get('location')!
}

/** The whole round trip; the callback's response. */
async function signIn(world: ReturnType<typeof setup>, b: ReturnType<typeof browser>, grant: Grant, next = '/page') {
  const { code, state } = world.idp.approve(await begin(b, next), grant)
  return b.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)
}

async function withUser(options: SetupOptions = {}) {
  const world = setup(options)
  const alice = await world.accounts.createUser({ username: 'alice', password: PASSWORD })
  world.accounts.linkOidc(alice.id, ISSUER, 'subject-alice')
  return { ...world, alice }
}

// The server logs why it refused someone; keep that out of the test output.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('signing in with an identity provider', () => {
  it('signs a linked person in and sends them where they were going', async () => {
    const { app, idp, alice } = await withUser()
    const b = browser(app)
    const location = await begin(b, '/page?x=1')
    const authorize = new URL(location)
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${ISSUER}/authorize`)
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      response_type: 'code',
      response_mode: 'query',
      scope: 'openid profile',
      client_id: CLIENT_ID,
      redirect_uri: `${PUBLIC_URL}/api/auth/oidc/callback`,
      code_challenge_method: 'S256',
    })
    expect(b.jar.has('__Host-vasta_oidc')).toBe(true)

    const { code, state } = idp.approve(location, { sub: 'subject-alice' })
    const callback = await b.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toBe('/page?x=1')
    expect(b.jar.has('__Host-vasta_oidc')).toBe(false)
    expect(b.jar.has('vasta_session')).toBe(true)
    const me = await b.request('/api/auth/me')
    expect(me.status).toBe(200)
    expect(((await me.json()) as { id: string }).id).toBe(alice.id)
  })

  it('keeps the browser-binding cookie out of reach of scripts and other sites', async () => {
    const { app } = await withUser()
    const start = await app.request('/api/auth/oidc/login', { headers: { host: 'vasta.example.test', 'x-forwarded-proto': 'https' } })
    const cookie = start.headers.getSetCookie().find((line) => line.startsWith('__Host-vasta_oidc='))!
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect(cookie).toMatch(/Secure/i)
    expect(cookie).toMatch(/Path=\/(;|$)/i)
    expect(cookie).toMatch(/Max-Age=600/i)
  })

  it('refuses a person nobody linked, even when their name matches an account: no session, no new account', async () => {
    const world = await withUser()
    const before = world.store.listUsers().length
    const b = browser(world.app)
    const callback = await signIn(world, b, { sub: 'stranger', claims: { preferred_username: 'alice', name: 'Alice', email: 'alice@example.test' } })
    expect(callback.headers.get('location')).toBe('/?signin=not-linked')
    expect(b.jar.has('vasta_session')).toBe(false)
    expect(b.jar.has('__Host-vasta_oidc')).toBe(false)
    expect(world.store.listUsers().length).toBe(before)
    expect(world.store.db.prepare('SELECT count(*) AS n FROM oidc_users').get()).toEqual({ n: 1 })
    expect((await b.request('/api/auth/me')).status).toBe(401)
  })

  it('does not take the same subject at another provider for the linked one', async () => {
    const world = await withUser()
    expect(world.accounts.userForOidc('https://other.example.test', 'subject-alice')).toBeUndefined()
  })

  describe('state and browser binding', () => {
    it('fails without a state or code, with an unknown state, and for a reused state', async () => {
      const world = await withUser()
      const b = browser(world.app)
      await begin(b)
      for (const query of ['', '?state=abc', '?code=abc', '?state=nope&code=abc', '?error=access_denied&state=x']) {
        const response = await b.request(`/api/auth/oidc/callback${query}`)
        expect(response.headers.get('location')).toBe('/?signin=failed')
      }
      // A real sign-in, replayed: the server keeps nothing of it, but the provider's code works once.
      const c = browser(world.app)
      const location = await begin(c)
      const cookie = c.jar.get('__Host-vasta_oidc')!
      const { code, state } = world.idp.approve(location, { sub: 'subject-alice' })
      expect((await c.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)).headers.get('location')).toBe('/page')
      const replay = browser(world.app)
      replay.jar.set('__Host-vasta_oidc', cookie)
      const response = await replay.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)
      expect(response.headers.get('location')).toBe('/?signin=failed')
      expect(replay.jar.has('vasta_session')).toBe(false)
    })

    it('fails when the browser has no cookie or the cookie of another round trip, which others cannot spoil for the right browser', async () => {
      const world = await withUser()
      const b = browser(world.app)
      const location = await begin(b)
      const cookie = b.jar.get('__Host-vasta_oidc')!
      const { code, state } = world.idp.approve(location, { sub: 'subject-alice' })
      const bare = browser(world.app)
      expect((await bare.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)).headers.get('location')).toBe('/?signin=failed')

      // Someone else's round trip started in their own browser: its cookie does not fit this state.
      const elsewhere = browser(world.app)
      await begin(elsewhere)
      const wrong = browser(world.app)
      wrong.jar.set('__Host-vasta_oidc', elsewhere.jar.get('__Host-vasta_oidc')!)
      expect((await wrong.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)).headers.get('location')).toBe('/?signin=failed')
      expect(wrong.jar.has('vasta_session')).toBe(false)
      // Neither attempt reached the provider, so the right browser can still finish.
      const right = browser(world.app)
      right.jar.set('__Host-vasta_oidc', cookie)
      expect((await right.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)).headers.get('location')).toBe('/page')
    })

    it('fails when the provider names another issuer in the answer', async () => {
      const world = await withUser()
      const b = browser(world.app)
      const { code, state } = world.idp.approve(await begin(b), { sub: 'subject-alice' })
      const response = await b.request(`/api/auth/oidc/callback?state=${state}&code=${code}&iss=${encodeURIComponent('https://evil.example.test')}`)
      expect(response.headers.get('location')).toBe('/?signin=failed')
    })

    it('drops sign-ins that took too long', async () => {
      const idp = provider()
      let at = Date.now()
      const oidc = new OidcService({ issuer: ISSUER, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, publicUrl: PUBLIC_URL, fetch: idp.fetch, now: () => at })
      const { url, cookie } = await oidc.start('/')
      const { code, state } = idp.approve(url, { sub: 's' })
      at += 11 * 60_000
      await expect(oidc.finish({ state, code, cookie })).rejects.toThrow(/too long/)
    })
  })

  describe('the code exchange', () => {
    it('sends the PKCE verifier, and fails when the provider rejects it', async () => {
      const world = await withUser()
      const b = browser(world.app)
      const ok = await signIn(world, b, { sub: 'subject-alice' })
      expect(ok.headers.get('location')).toBe('/page')
      const c = browser(world.app)
      const bad = await signIn(world, c, { sub: 'subject-alice', challenge: createHash('sha256').update('another verifier').digest('base64url') })
      expect(bad.headers.get('location')).toBe('/?signin=failed')
      expect(c.jar.has('vasta_session')).toBe(false)
    })

    it('fails when the client secret is wrong', async () => {
      const idp = provider()
      const oidc = new OidcService({ issuer: ISSUER, clientId: CLIENT_ID, clientSecret: 'wrong', publicUrl: PUBLIC_URL, fetch: idp.fetch })
      const { url, cookie } = await oidc.start('/')
      const { code, state } = idp.approve(url, { sub: 's' })
      await expect(oidc.finish({ state, code, cookie })).rejects.toThrow(/401/)
    })

    it('fails when the provider names a different issuer in its discovery document', async () => {
      const world = setup({ issuer: 'https://id.other.test' })
      const start = await browser(world.app).request('/api/auth/oidc/login')
      expect(start.headers.get('location')).toBe('/?signin=failed')
    })
  })

  describe('the ID token', () => {
    const failing: [string, Grant][] = [
      ['a signature by another key', { sub: 'subject-alice', signing: 'badsignature' }],
      ['another issuer', { sub: 'subject-alice', claims: { iss: 'https://evil.example.test' } }],
      ['another audience', { sub: 'subject-alice', claims: { aud: 'someone-else' } }],
      ['several audiences without azp', { sub: 'subject-alice', claims: { aud: [CLIENT_ID, 'someone-else'] } }],
      ['one audience with another azp', { sub: 'subject-alice', claims: { azp: 'someone-else' } }],
      ['several audiences with another azp', { sub: 'subject-alice', claims: { aud: [CLIENT_ID, 'someone-else'], azp: 'someone-else' } }],
      ['an expiry in the past', { sub: 'subject-alice', claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }],
      ['a date in the future', { sub: 'subject-alice', claims: { iat: Math.floor(Date.now() / 1000) + 3600 } }],
      ['another nonce', { sub: 'subject-alice', claims: { nonce: 'not-the-one' } }],
      ['no nonce', { sub: 'subject-alice', claims: { nonce: undefined } }],
      ['algorithm none', { sub: 'subject-alice', signing: 'none' }],
      ['HS256 signed with the client secret', { sub: 'subject-alice', signing: 'hs256' }],
      ['a key id the provider does not publish', { sub: 'subject-alice', signing: 'unknown-kid' }],
      ['an empty subject', { sub: '' }],
    ]
    it.each(failing)('is refused with %s', async (_name, grant) => {
      const world = await withUser()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const b = browser(world.app)
      const callback = await signIn(world, b, grant)
      expect(callback.headers.get('location')).toBe('/?signin=failed')
      expect(b.jar.has('vasta_session')).toBe(false)
      // The log says why, and never shows the token or the secret.
      expect(String(warn.mock.calls.at(-1)?.[0])).toMatch(/^OpenID Connect sign-in failed: /)
      expect(JSON.stringify(warn.mock.calls)).not.toContain(CLIENT_SECRET)
      warn.mockRestore()
    })

    it('accepts ES256, PS256, and several audiences with the right azp', async () => {
      const world = await withUser()
      for (const grant of [
        { sub: 'subject-alice', signing: 'es256' },
        { sub: 'subject-alice', signing: 'ps256' },
        { sub: 'subject-alice', claims: { aud: ['someone-else', CLIENT_ID], azp: CLIENT_ID } },
      ] satisfies Grant[]) {
        const b = browser(world.app)
        expect((await signIn(world, b, grant)).headers.get('location')).toBe('/page')
        expect((await b.request('/api/auth/me')).status).toBe(200)
      }
    })
  })

  describe('where the person goes next', () => {
    it.each(['//evil.example', 'https://evil.example', '/\\evil.example', '/ok\\path', 'page', '/line\nbreak', ''])('ignores %j', async (next) => {
      const world = await withUser()
      const callback = await signIn(world, browser(world.app), { sub: 'subject-alice' }, next)
      expect(callback.headers.get('location')).toBe('/')
    })

    it('keeps a path on this server', () => {
      expect(cleanNext('/space/abc?x=1#top')).toBe('/space/abc?x=1#top')
      expect(cleanNext(undefined)).toBe('/')
    })
  })

  describe('the address the sign-in starts from', () => {
    it('sends a visit through another address to the public one once', async () => {
      const { app } = await withUser()
      const elsewhere = browser(app, '10.0.1.32:5174')
      const hop = await elsewhere.request('/api/auth/oidc/login?next=%2Fpage')
      expect(hop.status).toBe(302)
      expect(hop.headers.get('location')).toBe(`${PUBLIC_URL}/api/auth/oidc/login?next=%2Fpage&at=1`)
      expect(elsewhere.jar.has('__Host-vasta_oidc')).toBe(false)
      const arrived = await elsewhere.request('/api/auth/oidc/login?next=%2Fpage&at=1')
      expect(arrived.headers.get('location')).toMatch(new RegExp(`^${ISSUER}/authorize\\?`))
      expect(elsewhere.jar.has('__Host-vasta_oidc')).toBe(true)
    })

    it('goes straight on at the public address, and honours the forwarded host', async () => {
      const { app } = await withUser()
      const direct = await app.request('/api/auth/oidc/login', { headers: { host: '127.0.0.1:5174', 'x-forwarded-host': 'vasta.example.test', 'x-forwarded-proto': 'https' } })
      expect(direct.headers.get('location')).toMatch(new RegExp(`^${ISSUER}/authorize\\?`))
      const plain = await app.request('/api/auth/oidc/login', { headers: { host: 'vasta.example.test' } })
      expect(plain.headers.get('location')).toContain('at=1')
    })
  })

  describe('without the feature', () => {
    it('says it is off and has no other routes', async () => {
      const { app } = setup({ oidc: false })
      const b = browser(app)
      const status = await b.request('/api/auth/oidc/status')
      expect(status.status).toBe(200)
      expect(await status.json()).toEqual({ enabled: false })
      expect((await b.request('/api/auth/oidc/login')).status).toBe(404)
      expect((await b.request('/api/auth/oidc/callback?state=a&code=b')).status).toBe(404)
      expect((await b.request('/api/auth/oidc/link', { method: 'POST', headers: APP })).status).toBe(404)
      expect((await b.request('/api/auth/oidc/link', { method: 'DELETE', headers: APP })).status).toBe(404)
    })
  })

  describe('everything else works as before', () => {
    it('still logs in with a password', async () => {
      const { app } = await withUser()
      const b = browser(app)
      const login = await b.request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username: 'alice', password: PASSWORD }) })
      expect(login.status).toBe(200)
      expect((await b.request('/api/auth/me')).status).toBe(200)
      expect((await b.request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username: 'alice', password: 'wrong' }) })).status).toBe(401)
    })

    it('still accepts a bearer token on app routes and the MCP endpoint', async () => {
      const { app, accounts, alice } = await withUser()
      const { secret } = accounts.createToken(alice.id, 'script', 'api')
      const bearer = { authorization: `Bearer ${secret}` }
      expect((await app.request('/api/auth/sessions', { headers: bearer })).status).toBe(200)
      expect((await app.request('/api/auth/sessions')).status).toBe(401)
      expect((await app.request('/mcp', { headers: { ...bearer, accept: 'text/event-stream' } })).status).toBe(405)
      expect((await app.request('/mcp', { method: 'POST', body: '{}' })).status).toBe(401)
    })

    it('logs out a session started through the provider', async () => {
      const world = await withUser()
      const b = browser(world.app)
      await signIn(world, b, { sub: 'subject-alice' })
      expect((await b.request('/api/auth/me')).status).toBe(200)
      expect((await b.request('/api/auth/logout', { method: 'POST', headers: APP })).status).toBe(204)
      expect((await b.request('/api/auth/me')).status).toBe(401)
    })
  })
})

describe('the round trip’s cookie', () => {
  const COOKIE = '__Host-vasta_oidc'
  const CALLBACK = '/api/auth/oidc/callback'
  const tokenCalls = (w: { idp: ReturnType<typeof provider> }) => w.idp.calls.filter((call) => call === 'POST /api/oidc/token').length

  /** A sign-in under way: the browser, what the provider hands back, and the cookie. */
  async function started(w: Awaited<ReturnType<typeof withUser>>) {
    const b = browser(w.app)
    const { code, state } = w.idp.approve(await begin(b), { sub: 'subject-alice' })
    return { b, code, state, cookie: b.jar.get(COOKIE)! }
  }
  /** A browser that arrives with a given cookie and returns from the provider. */
  const returnWith = (app: ReturnType<typeof setup>['app'], cookie: string | undefined, step: { code: string; state: string }) => {
    const b = browser(app)
    if (cookie !== undefined) b.jar.set(COOKIE, cookie)
    return b.request(`${CALLBACK}?state=${step.state}&code=${step.code}`).then((response) => ({ response, b }))
  }
  const warned = () => String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])

  it('holds the round trip sealed: nothing in it can be read, and the server keeps nothing', async () => {
    const w = await withUser()
    const { cookie, state } = await started(w)
    const bytes = Buffer.from(cookie, 'base64url')
    expect(bytes.length).toBeGreaterThan(12 + 16 + state.length * 3)
    expect(bytes.toString('latin1')).not.toContain(state)
    expect(cookie).toMatch(/^[\w-]+$/)
    // Sealed afresh each time.
    expect((await started(w)).cookie).not.toBe(cookie)
  })

  it('is cleared when the sign-in succeeds and whenever it fails', async () => {
    const w = await withUser()
    const ok = await started(w)
    expect((await returnWith(w.app, ok.cookie, ok)).b.jar.has(COOKIE)).toBe(false)
    const failed = await started(w)
    const { response, b } = await returnWith(w.app, `${failed.cookie}x`, failed)
    expect(response.headers.get('location')).toBe('/?signin=failed')
    expect(b.jar.has(COOKIE)).toBe(false)
    expect(response.headers.getSetCookie().some((line) => line.startsWith(`${COOKIE}=;`) && /Secure/i.test(line))).toBe(true)
    // Also when the provider turned the person down.
    const denied = browser(w.app)
    await begin(denied)
    expect((await denied.request(`${CALLBACK}?error=access_denied`)).headers.get('location')).toBe('/?signin=failed')
    expect(denied.jar.has(COOKIE)).toBe(false)
  })

  it('fails the sign-in when it has been tampered with, cut short, or is not one, without asking the provider', async () => {
    const w = await withUser()
    const step = await started(w)
    const flipped = Buffer.from(step.cookie, 'base64url')
    flipped[20] = flipped[20]! ^ 1
    const tag = Buffer.from(step.cookie, 'base64url')
    tag[tag.length - 1] = tag[tag.length - 1]! ^ 1
    for (const cookie of [flipped.toString('base64url'), tag.toString('base64url'), step.cookie.slice(0, -2), step.cookie.slice(0, 30), step.cookie.slice(0, 10), 'x', 'not base64 at all!', '', `${step.cookie}${step.cookie}`]) {
      const { response, b } = await returnWith(w.app, cookie, step)
      expect(response.headers.get('location')).toBe('/?signin=failed')
      expect(b.jar.has('vasta_session')).toBe(false)
    }
    expect(tokenCalls(w)).toBe(0)
    // None of that used the round trip up.
    expect((await returnWith(w.app, step.cookie, step)).response.headers.get('location')).toBe('/page')
  })

  it('fails the sign-in when there is no cookie', async () => {
    const w = await withUser()
    const step = await started(w)
    const { response } = await returnWith(w.app, undefined, step)
    expect(response.headers.get('location')).toBe('/?signin=failed')
    expect(warned()).toMatch(/no sign-in under way/)
    expect(tokenCalls(w)).toBe(0)
  })

  it('fails the sign-in when it was sealed with another key', async () => {
    const w = await withUser()
    const foreign = new OidcService({ ...w.settings, cookieKey: randomBytes(32) })
    const { url, cookie } = await foreign.start('/page')
    const step = w.idp.approve(url, { sub: 'subject-alice' })
    const { response } = await returnWith(w.app, cookie, step)
    expect(response.headers.get('location')).toBe('/?signin=failed')
    expect(warned()).toMatch(/cookie cannot be read/)
    expect(tokenCalls(w)).toBe(0)
  })

  it('fails the sign-in when its state is not the one the provider returned', async () => {
    const w = await withUser()
    const mine = await started(w)
    const other = await started(w)
    const { response } = await returnWith(w.app, mine.cookie, other)
    expect(response.headers.get('location')).toBe('/?signin=failed')
    expect(warned()).toMatch(/not the one that started it/)
    expect(tokenCalls(w)).toBe(0)
  })

  it('fails the sign-in once its ten minutes are over', async () => {
    const time = clock()
    const w = await withUser({ time })
    const step = await started(w)
    time.at += 9 * 60_000
    expect((await returnWith(w.app, step.cookie, step)).response.headers.get('location')).toBe('/page')
    const late = await started(w)
    time.at += 10 * 60_000 + 1000
    expect((await returnWith(w.app, late.cookie, late)).response.headers.get('location')).toBe('/?signin=failed')
    expect(warned()).toMatch(/too long/)
  })

  it('lets a round trip started by one server instance finish on another built with the same settings', async () => {
    const w = await withUser()
    const step = await started(w)
    const second = w.another()
    const { response, b } = await returnWith(second, step.cookie, step)
    expect(response.headers.get('location')).toBe('/page')
    expect(((await (await b.request('/api/auth/me')).json()) as { username: string }).username).toBe('alice')
    // A connect round trip too.
    const bob = await w.accounts.createUser({ username: 'bob', password: PASSWORD })
    const mine = browser(w.app)
    await mine.request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username: 'bob', password: PASSWORD }) })
    const link = (await (await mine.request('/api/auth/oidc/link', { method: 'POST', headers: APP, body: JSON.stringify({ password: PASSWORD }) })).json()) as { url: string }
    const back = w.idp.approve(link.url, { sub: 'subject-bob' })
    const there = browser(second)
    for (const [name, value] of mine.jar) there.jar.set(name, value)
    expect((await there.request(`${CALLBACK}?state=${back.state}&code=${back.code}`)).headers.get('location')).toBe('/settings?oidc=connected#oidc')
    expect(w.accounts.userForOidc(ISSUER, 'subject-bob')?.id).toBe(bob.id)
  })

  it('does not take a very long address to go on to: it travels in the cookie', async () => {
    const w = setup()
    const { url, cookie } = await w.oidc.start(`/${'a'.repeat(2000)}`)
    const { code, state } = w.idp.approve(url, { sub: 'subject-alice' })
    expect((await w.oidc.finish({ state, code, cookie })).next).toBe('/')
    expect(cookie.length).toBeLessThan(2000)
    expect(cleanNext(`/${'a'.repeat(999)}`)).toBe(`/${'a'.repeat(999)}`)
  })
})

describe('signing in over a session', () => {
  it('ends the session that was there, and leaves the person’s other sessions alone', async () => {
    const w = await withUser()
    const bob = await w.accounts.createUser({ username: 'bob', password: PASSWORD })
    const login = (b: ReturnType<typeof browser>) => b.request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username: 'bob', password: PASSWORD }) })
    const b = browser(w.app)
    await login(b)
    const old = b.jar.get('vasta_session')!
    const phone = browser(w.app)
    await login(phone)

    expect((await signIn(w, b, { sub: 'subject-alice' })).headers.get('location')).toBe('/page')
    expect(b.jar.get('vasta_session')).not.toBe(old)
    expect(((await (await b.request('/api/auth/me')).json()) as { username: string }).username).toBe('alice')
    const stale = browser(w.app)
    stale.jar.set('vasta_session', old)
    expect((await stale.request('/api/auth/me')).status).toBe(401)
    expect(w.accounts.listSessions(bob.id).length).toBe(1)
    expect((await phone.request('/api/auth/me')).status).toBe(200)
  })

  it('does nothing of the kind when it fails', async () => {
    const w = await withUser()
    const b = browser(w.app)
    await b.request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username: 'alice', password: PASSWORD }) })
    const old = b.jar.get('vasta_session')
    expect((await signIn(w, b, { sub: 'nobody' })).headers.get('location')).toBe('/?signin=not-linked')
    expect(b.jar.get('vasta_session')).toBe(old)
    expect((await b.request('/api/auth/me')).status).toBe(200)
  })
})

describe('the provider’s signing keys', () => {
  const keyFetches = (w: Awaited<ReturnType<typeof withUser>>) => w.idp.calls.filter((call) => call === 'GET /.well-known/jwks.json').length
  const signedIn = async (w: Awaited<ReturnType<typeof withUser>>, grant: Grant = { sub: 'subject-alice' }) => (await signIn(w, browser(w.app), grant)).headers.get('location') === '/page'
  const HOUR = 3_600_000

  it('are fetched once, and again for an unknown key id at most once a minute', async () => {
    const time = clock()
    const w = await withUser({ time })
    expect(await signedIn(w)).toBe(true)
    expect(await signedIn(w)).toBe(true)
    expect(keyFetches(w)).toBe(1)
    expect(await signedIn(w, { sub: 'subject-alice', signing: 'unknown-kid' })).toBe(false)
    expect(keyFetches(w)).toBe(1)
    time.at += 61_000
    expect(await signedIn(w, { sub: 'subject-alice', signing: 'unknown-kid' })).toBe(false)
    expect(keyFetches(w)).toBe(2)
    expect(await signedIn(w, { sub: 'subject-alice', signing: 'unknown-kid' })).toBe(false)
    expect(keyFetches(w)).toBe(2)
  })

  it('are fetched again once they are six hours old, so a retired key goes', async () => {
    const time = clock()
    const w = await withUser({ time })
    expect(await signedIn(w)).toBe(true)
    time.at += 5 * HOUR + 59 * 60_000
    expect(await signedIn(w)).toBe(true)
    expect(keyFetches(w)).toBe(1)
    time.at += 2 * 60_000
    // The provider rotated: the old key is no longer published.
    w.idp.jwks.keys = w.idp.jwks.keys.filter((key) => key.kid !== 'rsa-1')
    expect(await signedIn(w)).toBe(false)
    expect(keyFetches(w)).toBe(2)
    expect(await signedIn(w, { sub: 'subject-alice', signing: 'es256' })).toBe(true)
  })

  it('keep being used for a day when the provider cannot be asked, and then no longer', async () => {
    const time = clock()
    const w = await withUser({ time })
    expect(await signedIn(w)).toBe(true)
    w.idp.overrides.set('/.well-known/jwks.json', () => new Response('down', { status: 503 }))
    time.at += 7 * HOUR
    expect(await signedIn(w)).toBe(true)
    expect(keyFetches(w)).toBe(2)
    // The provider is not bothered again for a minute.
    time.at += 30_000
    expect(await signedIn(w)).toBe(true)
    expect(keyFetches(w)).toBe(2)
    time.at += 18 * HOUR
    expect(await signedIn(w)).toBe(false)
    expect(String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])).toMatch(/answered 503/)
    time.at += 30_000
    expect(await signedIn(w)).toBe(false)
    expect(String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])).toMatch(/too old/)
    // Back up, it signs people in again.
    w.idp.overrides.clear()
    time.at += 61_000
    expect(await signedIn(w)).toBe(true)
  })
})

describe('what the provider answers', () => {
  const warned = () => String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])
  const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } })

  it.each(['/.well-known/jwks.json', '/api/oidc/token'])('is refused when %s sends more than 512 KiB', async (path) => {
    const w = await withUser()
    w.idp.overrides.set(path, () => json({ filler: 'x'.repeat(512 * 1024) }))
    const b = browser(w.app)
    expect((await signIn(w, b, { sub: 'subject-alice' })).headers.get('location')).toBe('/?signin=failed')
    expect(b.jar.has('vasta_session')).toBe(false)
    expect(warned()).toMatch(/sent more than 512 KiB/)
  })

  it('is refused when the discovery document sends more than 512 KiB', async () => {
    const w = await withUser()
    w.idp.overrides.set('/.well-known/openid-configuration', () => json({ ...w.idp.document, filler: 'x'.repeat(512 * 1024) }))
    expect((await browser(w.app).request('/api/auth/oidc/login')).headers.get('location')).toBe('/?signin=failed')
    expect(warned()).toMatch(/sent more than 512 KiB/)
  })

  it('is refused by the length it declares, without reading it', async () => {
    const w = setup()
    w.idp.overrides.set('/.well-known/openid-configuration', () => new Response('{}', { headers: { 'content-length': String(512 * 1024 + 1) } }))
    await expect(w.oidc.start('/')).rejects.toThrow(/more than 512 KiB/)
  })

  it('is read no further than the limit when it has no length to go by', async () => {
    const w = setup()
    let pulled = 0
    w.idp.overrides.set('/.well-known/openid-configuration', () => new Response(new ReadableStream({ pull: (controller) => (pulled++, controller.enqueue(new Uint8Array(64 * 1024).fill(32))) })))
    await expect(w.oidc.start('/')).rejects.toThrow(/more than 512 KiB/)
    expect(pulled).toBeLessThan(12)
  })

  it('may be a good deal smaller than the limit', async () => {
    const w = setup()
    w.idp.jwks.keys.push({ kty: 'oct', kid: 'padding', k: 'x'.repeat(100 * 1024) })
    await expect(w.oidc.start('/')).resolves.toBeDefined()
  })
})

describe('the addresses of the provider', () => {
  const discoveries = (w: ReturnType<typeof setup>) => w.idp.calls.filter((call) => call === 'GET /.well-known/openid-configuration').length

  it('are asked for once when several sign-ins start together', async () => {
    const w = setup()
    await Promise.all([w.oidc.start('/'), w.oidc.start('/'), w.oidc.start('/'), w.oidc.start('/')])
    expect(discoveries(w)).toBe(1)
    await w.oidc.start('/')
    expect(discoveries(w)).toBe(1)
  })

  it('stay the last known when the provider is down, and it is asked again after a minute', async () => {
    const time = clock()
    const w = setup({ time })
    await w.oidc.start('/')
    w.idp.overrides.set('/.well-known/openid-configuration', () => new Response('down', { status: 503 }))
    time.at += 2 * 3_600_000
    const { url } = await w.oidc.start('/')
    expect(url).toMatch(new RegExp(`^${ISSUER}/authorize\\?`))
    expect(discoveries(w)).toBe(2)
    expect(String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])).toMatch(/using the last one/)
    await w.oidc.start('/')
    expect(discoveries(w)).toBe(2)
    time.at += 61_000
    await w.oidc.start('/')
    expect(discoveries(w)).toBe(3)
    w.idp.overrides.clear()
    time.at += 61_000
    await w.oidc.start('/')
    expect(discoveries(w)).toBe(4)
    time.at += 61_000
    await w.oidc.start('/')
    expect(discoveries(w)).toBe(4)
  })

  it('are not known without a document, and a provider that is down is asked again next time', async () => {
    const w = setup()
    w.idp.overrides.set('/.well-known/openid-configuration', () => new Response('down', { status: 503 }))
    await expect(w.oidc.start('/')).rejects.toThrow(/503/)
    await expect(w.oidc.start('/')).rejects.toThrow(/503/)
    expect(discoveries(w)).toBe(2)
    w.idp.overrides.clear()
    await expect(w.oidc.start('/')).resolves.toBeDefined()
  })

  it.each(['authorization_endpoint', 'token_endpoint', 'jwks_uri'])('must be https when the issuer is: %s', async (key) => {
    const w = setup()
    w.idp.document[key] = `http://id.example.test/${key}`
    await expect(w.oidc.start('/')).rejects.toThrow(/is not https/)
    w.idp.document[key] = 'not an address'
    await expect(setup({ idp: w.idp }).oidc.start('/')).rejects.toThrow(/is not an address/)
  })

  it('may be http when the issuer is, for development', async () => {
    const idp = provider()
    Object.assign(idp.document, { issuer: 'http://id.dev.test', authorization_endpoint: 'http://id.dev.test/authorize', token_endpoint: 'http://id.dev.test/api/oidc/token', jwks_uri: 'http://id.dev.test/.well-known/jwks.json' })
    const w = setup({ idp, issuer: 'http://id.dev.test' })
    expect((await w.oidc.start('/')).url).toMatch(/^http:\/\/id\.dev\.test\/authorize\?/)
  })
})

describe('the cookie and the public address', () => {
  const loginAt = (app: ReturnType<typeof setup>['app'], headers: Record<string, string>) => app.request('/api/auth/oidc/login?at=1', { headers: { host: 'vasta.example.test', ...headers } })
  const cookieOf = (response: Response) => response.headers.getSetCookie().filter((line) => /vasta_oidc=/.test(line))

  it.each([
    ['no forwarded protocol', {}],
    ['a forwarded http', { 'x-forwarded-proto': 'http' }],
    ['a forwarded https', { 'x-forwarded-proto': 'https' }],
    ['a list of them', { 'x-forwarded-proto': 'http, https' }],
  ])('is __Host- prefixed and Secure under an https address, with %s', async (_name, headers) => {
    const { app } = await withUser()
    const lines = cookieOf(await loginAt(app, headers))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^__Host-vasta_oidc=/)
    expect(lines[0]).toMatch(/; Secure/i)
    expect(lines[0]).toMatch(/Path=\/(;|$)/i)
  })

  it('is cleared with the same name and flags when the person comes back with no forwarded protocol', async () => {
    const w = await withUser()
    const first = browser(w.app)
    const { code, state } = w.idp.approve(await begin(first), { sub: 'subject-alice' })
    const back = browser(w.app, 'vasta.example.test', null)
    back.jar.set('__Host-vasta_oidc', first.jar.get('__Host-vasta_oidc')!)
    const cleared = cookieOf(await back.request(`/api/auth/oidc/callback?state=${state}&code=${code}`))
    expect(cleared).toHaveLength(1)
    expect(cleared[0]).toMatch(/^__Host-vasta_oidc=;/)
    expect(cleared[0]).toMatch(/; Secure/i)
  })

  it('is the plain cookie, not Secure, under a plain-http address, whatever the request says', async () => {
    const w = setup({ publicUrl: 'http://vasta.example.test' })
    const alice = await w.accounts.createUser({ username: 'alice', password: PASSWORD })
    w.accounts.linkOidc(alice.id, ISSUER, 'subject-alice')
    const lines = cookieOf(await loginAt(w.app, { 'x-forwarded-proto': 'https' }))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^vasta_oidc=/)
    expect(lines[0]).not.toMatch(/Secure/i)
    // And a whole sign-in works that way.
    const b = browser(w.app, 'vasta.example.test', 'http')
    const location = await begin(b)
    expect(b.jar.has('vasta_oidc')).toBe(true)
    const { code, state } = w.idp.approve(location, { sub: 'subject-alice' })
    expect((await b.request(`/api/auth/oidc/callback?state=${state}&code=${code}`)).headers.get('location')).toBe('/page')
    expect(b.jar.has('vasta_oidc')).toBe(false)
    expect(b.jar.has('vasta_session')).toBe(true)
  })
})

describe('the ID token’s checks', () => {
  const HOUR = 3600
  /** Signs `alice` in with a change to what the provider publishes; the location the browser is sent to. */
  async function attempt(grant: Grant, publish: (idp: ReturnType<typeof provider>) => void = () => {}, options: SetupOptions = {}) {
    const world = await withUser(options)
    publish(world.idp)
    return (await signIn(world, browser(world.app), grant)).headers.get('location')
  }
  const alice: Grant = { sub: 'subject-alice' }
  const replaceRsa = (key: Record<string, unknown>) => (idp: ReturnType<typeof provider>) => {
    idp.jwks.keys[0] = { ...idp.jwks.keys[0], ...key }
  }

  it.each<[string, Grant, (idp: ReturnType<typeof provider>) => void]>([
    ['a published key for another algorithm', alice, replaceRsa({ alg: 'PS256' })],
    ['a published key not meant for verifying', alice, replaceRsa({ key_ops: ['sign'] })],
    ['a published key that is meant for verifying and not verify', alice, replaceRsa({ key_ops: [] })],
    ['a published key meant for encryption', alice, replaceRsa({ use: 'enc' })],
    ['a 1024-bit RSA key', { sub: 'subject-alice', signing: 'rsa1024' }, (idp) => void (idp.jwks.keys[0] = idp.keys.small)],
    ['a key on the wrong curve', { sub: 'subject-alice', signing: 'p384-as-es256' }, (idp) => void (idp.jwks.keys = [idp.keys.ec384])],
    ['no key id and two keys that fit', { sub: 'subject-alice', header: { kid: undefined } }, (idp) => void idp.jwks.keys.push({ ...idp.keys.rsa, kid: 'rsa-2' })],
    ['no key id and no key that fits', { sub: 'subject-alice', header: { kid: undefined } }, (idp) => void (idp.jwks.keys = [idp.keys.ec384])],
    ['a critical header', { sub: 'subject-alice', header: { crit: ['exp'], exp: 1 } }, () => {}],
    ['an empty critical header', { sub: 'subject-alice', header: { crit: [] } }, () => {}],
  ])('is refused with %s', async (_name, grant, publish) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await attempt(grant, publish)).toBe('/?signin=failed')
  })

  it.each<[string, Grant, (idp: ReturnType<typeof provider>) => void]>([
    ['a published key for the same algorithm', alice, replaceRsa({ alg: 'RS256' })],
    ['a published key meant for verifying', alice, replaceRsa({ key_ops: ['verify'] })],
    ['no key id when one key fits', { sub: 'subject-alice', header: { kid: undefined } }, () => {}],
    ['ES384', { sub: 'subject-alice', signing: 'es384' }, () => {}],
    ['a 2048-bit RSA key', alice, () => {}],
  ])('is accepted with %s', async (_name, grant, publish) => {
    expect(await attempt(grant, publish)).toBe('/page')
  })

  describe('the clocks', () => {
    // A frozen clock on a whole second: the edges are exact.
    const edge = (claims: (now: number) => Record<string, unknown>) => {
      const time = clock()
      return attempt({ sub: 'subject-alice', claims: claims(time.at / 1000) }, () => {}, { time })
    }
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    it('let an ID token that expired 59 seconds ago through, and not one that expired 61 seconds ago', async () => {
      expect(await edge((now) => ({ exp: now - 59 }))).toBe('/page')
      expect(await edge((now) => ({ exp: now - 61 }))).toBe('/?signin=failed')
    })

    it('let one dated 59 seconds ahead through, and not one 61 seconds ahead', async () => {
      expect(await edge((now) => ({ iat: now + 59 }))).toBe('/page')
      expect(await edge((now) => ({ iat: now + 61 }))).toBe('/?signin=failed')
    })

    it('hold an ID token that is not valid yet back, by the same leeway', async () => {
      expect(await edge((now) => ({ nbf: now - HOUR }))).toBe('/page')
      expect(await edge((now) => ({ nbf: now + 59 }))).toBe('/page')
      expect(await edge((now) => ({ nbf: now + 61 }))).toBe('/?signin=failed')
      expect(await edge((now) => ({ nbf: now + HOUR }))).toBe('/?signin=failed')
      expect(await edge(() => ({ nbf: 'soon' }))).toBe('/?signin=failed')
    })
  })

  it('authenticates with a client secret that has a colon, a plus, a percent sign, a space and letters outside ASCII', async () => {
    const secret = 'p:a+s%s w0rd ü€ & = ?'
    const world = await withUser({ secret })
    expect((await signIn(world, browser(world.app), alice)).headers.get('location')).toBe('/page')
    // And one that is not the provider's is still refused.
    const wrong = new OidcService({ ...world.settings, clientSecret: 'p:a+s%s w0rd' })
    const { url, cookie } = await wrong.start('/')
    const { code, state } = world.idp.approve(url, alice)
    await expect(wrong.finish({ state, code, cookie })).rejects.toThrow(/401/)
  })
})

describe('connecting an account in Settings', () => {
  const LINK = '/api/auth/oidc/link'
  const CALLBACK = '/api/auth/oidc/callback'
  const SETTINGS = '/settings?oidc='

  async function world(options: SetupOptions = {}) {
    const w = setup(options)
    const alice = await w.accounts.createUser({ username: 'alice', password: PASSWORD })
    const bob = await w.accounts.createUser({ username: 'bob', password: PASSWORD })
    return { ...w, alice, bob }
  }
  type World = Awaited<ReturnType<typeof world>>

  async function logIn(b: ReturnType<typeof browser>, username: string) {
    const response = await b.request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username, password: PASSWORD }) })
    expect(response.status).toBe(200)
  }
  it('asks for the account password: without it, or with a wrong one, nothing starts', async () => {
    const w = await world()
    const b = browser(w.app)
    await logIn(b, 'alice')
    const none = await b.request(LINK, { method: 'POST', headers: APP })
    expect(none.status).toBe(403)
    const wrong = await b.request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password: 'not-her-password' }) })
    expect(wrong.status).toBe(403)
    expect(await wrong.json()).toEqual({ error: 'the password is wrong' })
    expect(b.jar.has('__Host-vasta_oidc')).toBe(false)
    const status = (await (await b.request('/api/auth/oidc/status')).json()) as { linked: boolean }
    expect(status.linked).toBe(false)
  })

  /** The signed-in person asks to connect: what the provider would be shown. */
  async function startLink(b: ReturnType<typeof browser>) {
    const response = await b.request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password: PASSWORD }) })
    expect(response.status).toBe(200)
    return ((await response.json()) as { url: string }).url
  }
  const finish = (w: World, b: ReturnType<typeof browser>, url: string, grant: Grant) => {
    const { code, state } = w.idp.approve(url, grant)
    return b.request(`${CALLBACK}?state=${state}&code=${code}`)
  }
  const subjectOf = (w: World, subject: string) => w.accounts.userForOidc(ISSUER, subject)?.username
  const sessionCount = (w: World) => (w.store.db.prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n
  const status = async (b: ReturnType<typeof browser>) => (await (await b.request('/api/auth/oidc/status')).json()) as Record<string, unknown>

  describe('who may start it', () => {
    it('needs a browser session: nobody signed in is refused', async () => {
      const w = await world()
      const response = await browser(w.app).request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password: PASSWORD }) })
      expect(response.status).toBe(401)
      expect(w.idp.calls).toEqual([])
    })

    it('refuses a bearer token, even one for the whole API', async () => {
      const w = await world()
      const { secret } = w.accounts.createToken(w.alice.id, 'script', 'api')
      const response = await w.app.request(LINK, { method: 'POST', headers: { ...APP, authorization: `Bearer ${secret}` } })
      expect(response.status).toBe(401)
      const gone = await w.app.request(LINK, { method: 'DELETE', headers: { ...APP, authorization: `Bearer ${secret}` } })
      expect(gone.status).toBe(401)
    })

    it('needs the app header', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const response = await b.request(LINK, { method: 'POST' })
      expect(response.status).toBe(403)
      expect(b.jar.has('__Host-vasta_oidc')).toBe(false)
    })

    it('is refused for someone already connected', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      const b = browser(w.app)
      await logIn(b, 'alice')
      const response = await b.request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password: PASSWORD }) })
      expect(response.status).toBe(409)
      expect(b.jar.has('__Host-vasta_oidc')).toBe(false)
    })

    it('only works at the public address, where the provider sends people back', async () => {
      const w = await world()
      const b = browser(w.app, '10.0.1.32:5174')
      await logIn(b, 'alice')
      const response = await b.request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password: PASSWORD }) })
      expect(response.status).toBe(409)
      expect(((await response.json()) as { error: string }).error).toContain(PUBLIC_URL)
    })

    it('goes by the page’s origin when the browser sends one, so a proxy that hides the host does not get in the way', async () => {
      const w = await world()
      // Behind a proxy that passes neither the host nor the scheme on.
      const b = browser(w.app, '127.0.0.1:5174', null)
      await logIn(b, 'alice')
      const post = (origin: string) => b.request(LINK, { method: 'POST', headers: { ...APP, origin }, body: JSON.stringify({ password: PASSWORD }) })
      expect((await post('https://elsewhere.example.test')).status).toBe(409)
      expect((await post(PUBLIC_URL)).status).toBe(200)
    })
  })

  describe('connecting', () => {
    it('stores the verified subject for the signed-in person, then signing in with it works', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const session = b.jar.get('vasta_session')
      const sessions = sessionCount(w)
      const url = await startLink(b)
      const authorize = new URL(url)
      expect(`${authorize.origin}${authorize.pathname}`).toBe(`${ISSUER}/authorize`)
      expect(authorize.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/api/auth/oidc/callback`)
      expect(b.jar.has('__Host-vasta_oidc')).toBe(true)
      expect(subjectOf(w, 'subject-alice')).toBeUndefined()

      const callback = await finish(w, b, url, { sub: 'subject-alice' })
      expect(callback.status).toBe(302)
      expect(callback.headers.get('location')).toBe(`${SETTINGS}connected#oidc`)
      expect(subjectOf(w, 'subject-alice')).toBe('alice')
      // It started and changed no session.
      expect(sessionCount(w)).toBe(sessions)
      expect(b.jar.get('vasta_session')).toBe(session)
      expect(b.jar.has('__Host-vasta_oidc')).toBe(false)

      const other = browser(w.app)
      const signedIn = await signIn(w, other, { sub: 'subject-alice' })
      expect(signedIn.headers.get('location')).toBe('/page')
      expect(((await (await other.request('/api/auth/me')).json()) as { id: string }).id).toBe(w.alice.id)
    })

    it('takes nothing from the name the provider gives', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const callback = await finish(w, b, await startLink(b), { sub: 'whoever', claims: { preferred_username: 'bob', name: 'Bob', email: 'bob@example.test' } })
      expect(callback.headers.get('location')).toBe(`${SETTINGS}connected#oidc`)
      expect(subjectOf(w, 'whoever')).toBe('alice')
    })

    it('links nothing when the callback arrives with no session', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const url = await startLink(b)
      const stranger = browser(w.app)
      stranger.jar.set('__Host-vasta_oidc', b.jar.get('__Host-vasta_oidc')!)
      const callback = await finish(w, stranger, url, { sub: 'subject-alice' })
      expect(callback.headers.get('location')).toBe(`${SETTINGS}failed#oidc`)
      expect(subjectOf(w, 'subject-alice')).toBeUndefined()
      expect(stranger.jar.has('vasta_session')).toBe(false)
      expect(w.store.db.prepare('SELECT count(*) AS n FROM oidc_users').get()).toEqual({ n: 0 })
    })

    it('links nothing when it arrives with another user’s session, or another session of the same user', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const first = await startLink(b)
      const bobs = browser(w.app)
      await logIn(bobs, 'bob')
      bobs.jar.set('__Host-vasta_oidc', b.jar.get('__Host-vasta_oidc')!)
      expect((await finish(w, bobs, first, { sub: 'subject-alice' })).headers.get('location')).toBe(`${SETTINGS}failed#oidc`)

      const second = await startLink(b)
      const again = browser(w.app)
      await logIn(again, 'alice')
      again.jar.set('__Host-vasta_oidc', b.jar.get('__Host-vasta_oidc')!)
      expect((await finish(w, again, second, { sub: 'subject-alice' })).headers.get('location')).toBe(`${SETTINGS}failed#oidc`)

      expect(subjectOf(w, 'subject-alice')).toBeUndefined()
      expect(w.store.db.prepare('SELECT count(*) AS n FROM oidc_users').get()).toEqual({ n: 0 })
    })

    it('refuses a subject already connected to another user, and it stays with the first', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      const b = browser(w.app)
      await logIn(b, 'bob')
      const callback = await finish(w, b, await startLink(b), { sub: 'subject-alice' })
      expect(callback.headers.get('location')).toBe(`${SETTINGS}taken#oidc`)
      expect(subjectOf(w, 'subject-alice')).toBe('alice')
      expect(w.accounts.oidcConnected(w.bob.id, ISSUER)).toBe(false)
    })

    it('fails, linking nothing, when the provider says no or the token is bad', async () => {
      const w = await world()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const b = browser(w.app)
      await logIn(b, 'alice')
      const denied = new URL(await startLink(b)).searchParams.get('state')
      const answer = await b.request(`${CALLBACK}?error=access_denied&state=${denied}`)
      expect(answer.headers.get('location')).toBe(`${SETTINGS}failed#oidc`)
      expect((await finish(w, b, await startLink(b), { sub: 'subject-alice', signing: 'badsignature' })).headers.get('location')).toBe(`${SETTINGS}failed#oidc`)
      expect((await finish(w, b, await startLink(b), { sub: 'subject-alice', claims: { nonce: 'wrong' } })).headers.get('location')).toBe(`${SETTINGS}failed#oidc`)
      expect(subjectOf(w, 'subject-alice')).toBeUndefined()
      // And the person is still signed in and can try again.
      expect((await finish(w, b, await startLink(b), { sub: 'subject-alice' })).headers.get('location')).toBe(`${SETTINGS}connected#oidc`)
    })

    it('refuses a second person for an account connected in the meantime', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const url = await startLink(b)
      w.accounts.linkOidc(w.alice.id, ISSUER, 'another-subject')
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect((await finish(w, b, url, { sub: 'subject-alice' })).headers.get('location')).toBe(`${SETTINGS}failed#oidc`)
      expect(subjectOf(w, 'subject-alice')).toBeUndefined()
      expect(subjectOf(w, 'another-subject')).toBe('alice')
    })

    it('is a round trip of its own: a sign-in never links, even for someone signed in', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const callback = await signIn(w, b, { sub: 'subject-new' })
      expect(callback.headers.get('location')).toBe('/?signin=not-linked')
      expect(subjectOf(w, 'subject-new')).toBeUndefined()
      expect(w.store.db.prepare('SELECT count(*) AS n FROM oidc_users').get()).toEqual({ n: 0 })
    })
  })

  describe('who is connected', () => {
    const identityOf = async (b: ReturnType<typeof browser>) => (await status(b)).identity as { label: string; connectedAt: string } | null

    it('keeps the provider’s name for the person and shows it with the date, to that person only', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      expect(await identityOf(b)).toBeNull()
      await finish(w, b, await startLink(b), { sub: 'subject-alice', claims: { preferred_username: 'alice.a', name: 'Alice A', email: 'alice@example.test' } })
      const identity = (await identityOf(b))!
      expect(identity.label).toBe('alice.a')
      expect(Math.abs(Date.now() - Date.parse(identity.connectedAt))).toBeLessThan(60_000)
      expect(await status(b)).toMatchObject({ linked: true })
      // Nobody else sees it.
      expect(await identityOf(browser(w.app))).toBeNull()
      const bob = browser(w.app)
      await logIn(bob, 'bob')
      expect(await identityOf(bob)).toBeNull()
    })

    it.each([
      ['the name when there is no username', { name: 'Alice A', email: 'a@example.test' }, 'Alice A'],
      ['the email when there is neither', { email: 'a@example.test' }, 'a@example.test'],
      ['nothing when the provider says nothing', {}, ''],
      ['the next one when a claim is blank or not text', { preferred_username: '  ', name: 42, email: 'a@example.test' }, 'a@example.test'],
    ])('takes %s', async (_name, claims, label) => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      expect((await finish(w, b, await startLink(b), { sub: 'subject-alice', claims })).headers.get('location')).toBe(`${SETTINGS}connected#oidc`)
      expect((await identityOf(b))!.label).toBe(label)
      expect(await status(b)).toMatchObject({ linked: true })
    })

    it('removes control characters and keeps at most a hundred', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      await finish(w, b, await startLink(b), { sub: 'subject-alice', claims: { preferred_username: `\u0000Al\nice‮ ${'x'.repeat(200)}` } })
      const { label } = (await identityOf(b))!
      expect(label.startsWith('Alice x')).toBe(true)
      expect([...label].length).toBe(100)
      // eslint-disable-next-line no-control-regex
      expect(label).not.toMatch(/[\u0000-\u001f‮]/)
    })

    it('is never used to find or match an account: a subject with the name of another account, or its label, is refused', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'bob')
      await finish(w, b, await startLink(b), { sub: 'subject-bob', claims: { preferred_username: 'carol' } })
      expect((await identityOf(b))!.label).toBe('carol')
      const stranger = browser(w.app)
      // Same label as Bob's connection, then the name of Bob's account, then both.
      for (const claims of [{ preferred_username: 'carol' }, { preferred_username: 'bob' }, { preferred_username: 'bob', name: 'carol', email: 'bob@example.test' }]) {
        expect((await signIn(w, stranger, { sub: 'someone-else', claims })).headers.get('location')).toBe('/?signin=not-linked')
        expect(stranger.jar.has('vasta_session')).toBe(false)
      }
      expect(w.accounts.userForOidc(ISSUER, 'someone-else')).toBeUndefined()
    })

    it('shows a connection made before names were kept as connected, without a name', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      const b = browser(w.app)
      await logIn(b, 'alice')
      expect((await identityOf(b))!.label).toBe('')
      expect(await status(b)).toMatchObject({ linked: true })
    })
  })

  describe('a changed password', () => {
    const change = (b: ReturnType<typeof browser>, current = PASSWORD) => b.request('/api/auth/password', { method: 'PUT', headers: APP, body: JSON.stringify({ current, password: 'a new password' }) })
    const rows = (w: World) => (w.store.db.prepare('SELECT count(*) AS n FROM oidc_users').get() as { n: number }).n

    it('removes the connections when the person changes it, says so, and the provider sign-in is then refused', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice', 'alice')
      w.accounts.linkOidc(w.alice.id, 'https://other.example.test', 'elsewhere')
      w.accounts.linkOidc(w.bob.id, ISSUER, 'subject-bob')
      const b = browser(w.app)
      await logIn(b, 'alice')
      const changed = await change(b)
      expect(changed.status).toBe(200)
      expect(await changed.json()).toEqual({ oidcDisconnected: true })
      expect(await status(b)).toMatchObject({ linked: false, identity: null })
      // Every provider's connection of that person is gone, and nobody else's.
      expect(rows(w)).toBe(1)
      expect(subjectOf(w, 'subject-bob')).toBe('bob')
      const other = browser(w.app)
      expect((await signIn(w, other, { sub: 'subject-alice' })).headers.get('location')).toBe('/?signin=not-linked')
      expect(other.jar.has('vasta_session')).toBe(false)
      // They can connect again, with the new password.
      const again = await b.request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password: 'a new password' }) })
      expect(again.status).toBe(200)
    })

    it('answers as before when nothing was connected, and keeps the connection when the change is refused', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      const bob = browser(w.app)
      await logIn(bob, 'bob')
      expect((await change(bob)).status).toBe(204)
      const alice = browser(w.app)
      await logIn(alice, 'alice')
      expect((await change(alice, 'not-her-password')).status).toBe(400)
      expect(subjectOf(w, 'subject-alice')).toBe('alice')
    })

    it('removes them when the password is set another way, and tells the caller', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      expect(await w.accounts.setPassword(w.alice.id, 'another password')).toBe(true)
      expect(subjectOf(w, 'subject-alice')).toBeUndefined()
      expect(await w.accounts.setPassword(w.alice.id, 'one more password')).toBe(false)
      expect((await signIn(w, browser(w.app), { sub: 'subject-alice' })).headers.get('location')).toBe('/?signin=not-linked')
    })
  })

  describe('a fresh sign-in at the provider', () => {
    it('is asked for when connecting, and not when signing in', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const connect = new URL(await startLink(b))
      expect(connect.searchParams.get('prompt')).toBe('login')
      expect(connect.searchParams.get('max_age')).toBe('0')
      const signin = new URL(await begin(browser(w.app)))
      expect(signin.searchParams.has('prompt')).toBe(false)
      expect(signin.searchParams.has('max_age')).toBe(false)
    })

    it('is checked when the ID token says when the person signed in: no older than the round trip lasts, plus the leeway', async () => {
      const time = clock()
      const w = await world({ time })
      w.accounts.linkOidc(w.bob.id, ISSUER, 'subject-bob')
      const now = time.at / 1000
      const outcome = async (claims: Record<string, unknown>) => {
        const b = browser(w.app)
        await logIn(b, 'alice')
        const location = (await finish(w, b, await startLink(b), { sub: 'subject-alice', claims })).headers.get('location')
        w.accounts.unlinkOidc(w.alice.id)
        return location
      }
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(await outcome({ auth_time: now })).toBe(`${SETTINGS}connected#oidc`)
      expect(await outcome({ auth_time: now - 59 })).toBe(`${SETTINGS}connected#oidc`)
      expect(await outcome({})).toBe(`${SETTINGS}connected#oidc`)
      expect(await outcome({ auth_time: now - 61 })).toBe(`${SETTINGS}failed#oidc`)
      expect(await outcome({ auth_time: now - 86_400 })).toBe(`${SETTINGS}failed#oidc`)
      expect(await outcome({ auth_time: 'yesterday' })).toBe(`${SETTINGS}failed#oidc`)
      expect(String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])).toMatch(/connecting an account failed/)
      // A plain sign-in takes whatever session the provider has.
      const old = browser(w.app)
      expect((await signIn(w, old, { sub: 'subject-bob', claims: { auth_time: now - 86_400 } })).headers.get('location')).toBe('/page')
    })
  })

  describe('the password asked for', () => {
    it('counts wrong ones toward the login throttle, and a locked name is answered with 429, without starting', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      const ask = (password: string) => b.request(LINK, { method: 'POST', headers: APP, body: JSON.stringify({ password }) })
      for (let attempt = 0; attempt < 5; attempt++) expect((await ask('wrong')).status).toBe(403)
      const locked = await ask(PASSWORD)
      expect(locked.status).toBe(429)
      expect(((await locked.json()) as { error: string }).error).toMatch(/too many failed logins/)
      expect(b.jar.has('__Host-vasta_oidc')).toBe(false)
      // It is the same count the login form uses.
      const form = await browser(w.app).request('/api/auth/login', { method: 'POST', headers: APP, body: JSON.stringify({ username: 'alice', password: PASSWORD }) })
      expect(form.status).toBe(429)
    })
  })

  describe('disconnecting', () => {
    it('removes the link, and signing in with it is then refused', async () => {
      const w = await world()
      const b = browser(w.app)
      await logIn(b, 'alice')
      await finish(w, b, await startLink(b), { sub: 'subject-alice' })
      expect(await status(b)).toMatchObject({ linked: true })

      expect((await b.request(LINK, { method: 'DELETE' })).status).toBe(403)
      expect(subjectOf(w, 'subject-alice')).toBe('alice')
      expect((await b.request(LINK, { method: 'DELETE', headers: APP })).status).toBe(204)
      expect(subjectOf(w, 'subject-alice')).toBeUndefined()
      expect(await status(b)).toMatchObject({ linked: false })
      // Their password still works.
      expect((await b.request('/api/auth/me')).status).toBe(200)

      const other = browser(w.app)
      expect((await signIn(w, other, { sub: 'subject-alice' })).headers.get('location')).toBe('/?signin=not-linked')
      expect(other.jar.has('vasta_session')).toBe(false)
    })

    it('removes the person’s connections at every provider, not only the configured one', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      w.accounts.linkOidc(w.alice.id, 'https://old-provider.example.test', 'subject-old')
      w.accounts.linkOidc(w.bob.id, 'https://old-provider.example.test', 'subject-bob')
      const b = browser(w.app)
      await logIn(b, 'alice')
      expect((await b.request(LINK, { method: 'DELETE', headers: APP })).status).toBe(204)
      expect(w.store.db.prepare('SELECT subject FROM oidc_users').all()).toEqual([{ subject: 'subject-bob' }])
      // Connected only at a provider the server no longer uses: Settings has nothing to show, but a disconnect still clears it.
      expect((await b.request(LINK, { method: 'DELETE', headers: APP })).status).toBe(204)
      expect(await status(b)).toMatchObject({ linked: false, identity: null })
    })

    it('needs a session of its own, and only ever removes the caller’s link', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      expect((await browser(w.app).request(LINK, { method: 'DELETE', headers: APP })).status).toBe(401)
      const b = browser(w.app)
      await logIn(b, 'bob')
      expect((await b.request(LINK, { method: 'DELETE', headers: APP })).status).toBe(204)
      expect(subjectOf(w, 'subject-alice')).toBe('alice')
    })
  })

  describe('the status', () => {
    it('describes the provider to anyone, and says nothing is connected when nobody is signed in', async () => {
      const w = await world()
      const response = await browser(w.app).request('/api/auth/oidc/status')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        enabled: true,
        displayName: 'Pocket ID',
        loginUrl: `${PUBLIC_URL}/api/auth/oidc/login`,
        publicUrl: PUBLIC_URL,
        linked: false,
        identity: null,
      })
    })

    it('says whether the signed-in person is connected', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      const alice = browser(w.app)
      await logIn(alice, 'alice')
      expect(await status(alice)).toMatchObject({ enabled: true, linked: true })
      const bob = browser(w.app)
      await logIn(bob, 'bob')
      expect(await status(bob)).toMatchObject({ enabled: true, linked: false })
    })

    it('answers a bearer token for its own account too', async () => {
      const w = await world()
      w.accounts.linkOidc(w.alice.id, ISSUER, 'subject-alice')
      const { secret } = w.accounts.createToken(w.alice.id, 'script', 'api')
      const response = await w.app.request('/api/auth/oidc/status', { headers: { authorization: `Bearer ${secret}` } })
      expect(await response.json()).toMatchObject({ linked: true })
    })
  })
})

describe('connected accounts', () => {
  it('belong to one account only, and a person has one per provider', async () => {
    const { accounts, store } = setup()
    const alice = await accounts.createUser({ username: 'alice', password: PASSWORD })
    const bob = await accounts.createUser({ username: 'bob', password: PASSWORD })
    expect(accounts.linkOidc(alice.id, ISSUER, 'subject-1')).toBe('linked')
    expect(accounts.linkOidc(alice.id, ISSUER, 'subject-1')).toBe('linked')
    expect(store.db.prepare('SELECT count(*) AS n FROM oidc_users').get()).toEqual({ n: 1 })
    expect(accounts.linkOidc(bob.id, ISSUER, 'subject-1')).toBe('taken')
    expect(accounts.userForOidc(ISSUER, 'subject-1')?.id).toBe(alice.id)
    // Never matched by name: the same subject at another provider is somebody else.
    expect(accounts.userForOidc('https://other.example.test', 'subject-1')).toBeUndefined()
    // Alice cannot connect as a second person at this provider, but can at another one.
    expect(accounts.linkOidc(alice.id, ISSUER, 'subject-2')).toBe('connected-already')
    expect(accounts.linkOidc(alice.id, 'https://other.example.test', 'subject-2')).toBe('linked')
    expect(accounts.linkOidc(bob.id, ISSUER, 'subject-3')).toBe('linked')
    expect(accounts.unlinkOidc(alice.id)).toBe(true)
    expect(accounts.unlinkOidc(alice.id)).toBe(false)
    expect(accounts.userForOidc(ISSUER, 'subject-1')).toBeUndefined()
    expect(accounts.userForOidc(ISSUER, 'subject-3')?.id).toBe(bob.id)
  })

  it('go away with their account', async () => {
    const { accounts, store } = setup()
    const alice = await accounts.createUser({ username: 'alice', password: PASSWORD })
    accounts.linkOidc(alice.id, ISSUER, 'subject-1')
    store.deleteUser(alice.id)
    expect(accounts.userForOidc(ISSUER, 'subject-1')).toBeUndefined()
    expect(store.db.prepare('SELECT count(*) AS n FROM oidc_users').get()).toEqual({ n: 0 })
  })
})

describe('the settings', () => {
  const full = { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc', OIDC_PUBLIC_URL: `${PUBLIC_URL}/` }

  it('turns on with everything set, reading the secret from its file', () => {
    const read = vi.fn(() => `${CLIENT_SECRET}\n`)
    const oidc = oidcFromEnv({ ...full, OIDC_DISPLAY_NAME: 'Pocket ID' }, { read })
    expect(oidc?.name).toBe('Pocket ID')
    expect(oidc?.redirectUri).toBe(`${PUBLIC_URL}/api/auth/oidc/callback`)
    expect(read).toHaveBeenCalledWith('/run/secrets/oidc')
    expect(oidcFromEnv({ ...full, OIDC_CLIENT_SECRET_FILE: undefined, OIDC_CLIENT_SECRET: CLIENT_SECRET })?.name).toBe('OpenID Connect')
  })

  it('takes the public address from VASTA_WEB_URL when OIDC_PUBLIC_URL is not set, and OIDC_PUBLIC_URL wins when both are', () => {
    const { OIDC_PUBLIC_URL: _own, ...without } = full
    const read = () => CLIENT_SECRET
    expect(oidcFromEnv({ ...without, VASTA_WEB_URL: 'https://web.example.test/' }, { read })?.redirectUri).toBe('https://web.example.test/api/auth/oidc/callback')
    expect(oidcFromEnv({ ...full, VASTA_WEB_URL: 'https://web.example.test' }, { read })?.redirectUri).toBe(`${PUBLIC_URL}/api/auth/oidc/callback`)
  })

  it('is not asked for by VASTA_WEB_URL alone, and warns once, naming the setting used, when it is not an address', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(oidcFromEnv({ VASTA_WEB_URL: 'https://web.example.test' })).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    const { OIDC_PUBLIC_URL: _own, ...without } = full
    expect(oidcFromEnv(without, { read: () => CLIENT_SECRET })).toBeUndefined()
    expect(String(warn.mock.calls.at(-1)?.[0])).toMatch(/OIDC_PUBLIC_URL \(or VASTA_WEB_URL\) is not set/)
    expect(oidcFromEnv({ ...without, VASTA_WEB_URL: 'web.example.test' }, { read: () => CLIENT_SECRET })).toBeUndefined()
    expect(String(warn.mock.calls.at(-1)?.[0])).toMatch(/VASTA_WEB_URL is not an http\(s\) address/)
    expect(oidcFromEnv({ ...full, OIDC_PUBLIC_URL: 'nope' }, { read: () => CLIENT_SECRET })).toBeUndefined()
    expect(String(warn.mock.calls.at(-1)?.[0])).toMatch(/OIDC_PUBLIC_URL is not an http\(s\) address/)
    expect(warn).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })

  it('stays off without a word when nothing is set', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(oidcFromEnv({})).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('stays off with one warning when partly set or unreadable, never showing the secret', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(oidcFromEnv({ OIDC_ISSUER: ISSUER, OIDC_CLIENT_SECRET: CLIENT_SECRET })).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toMatch(/OIDC_CLIENT_ID, OIDC_PUBLIC_URL/)
    expect(String(warn.mock.calls[0]![0])).not.toContain(CLIENT_SECRET)
    expect(oidcFromEnv(full, { read: () => { throw new Error('ENOENT') } })).toBeUndefined()
    expect(oidcFromEnv(full, { read: () => ' \n' })).toBeUndefined()
    expect(oidcFromEnv({ ...full, OIDC_ISSUER: 'not an address' }, { read: () => CLIENT_SECRET })).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(4)
    warn.mockRestore()
  })
})
