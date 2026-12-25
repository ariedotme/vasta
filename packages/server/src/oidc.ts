// Sign-in through an identity provider (OpenID Connect, authorization code flow with PKCE), for
// people who connected their own account to it in Settings; see docs/accounts.md. This module only
// proves who the provider says someone is: which account that is (if any) is decided by the caller,
// from the connections people made, never from names or email addresses.
import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, timingSafeEqual, verify, constants, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** Why a sign-in failed. The message is for the server's log; it never holds anything from a token. */
export class OidcError extends Error {
  /** Whether the round trip that failed was one connecting an account (known once its state was found). */
  connecting = false
}

export interface OidcOptions {
  /** The provider's address, exactly as it names itself (its `issuer`), e.g. https://id.example.com */
  issuer: string
  clientId: string
  clientSecret: string
  /** This server's public address (OIDC_PUBLIC_URL, else VASTA_WEB_URL); the return address is always `<publicUrl>/api/auth/oidc/callback`. */
  publicUrl: string
  /** The provider's name on screen (OIDC_DISPLAY_NAME). */
  name?: string
  /**
   * The 32-byte key that seals round trips' cookies. The server keeps one with its data (main.ts), so
   * round trips survive restarts and work across servers on the same data; without it, a random one
   * for this process. Never made from the client secret: a sealed cookie would let anyone test guesses of it.
   */
  cookieKey?: Buffer
  /** For tests; defaults to the global fetch. */
  fetch?: typeof fetch
  /** Epoch milliseconds; for tests. */
  now?: () => number
}

/** How long someone has to sign in at the provider. */
const LOGIN_MINUTES = 10
const REQUEST_TIMEOUT_MS = 10_000
/** The most the provider may send in one answer. */
const MAX_RESPONSE_BYTES = 512 * 1024
const DISCOVERY_TTL_MS = 3_600_000
/** After a failed refresh the last discovery document and keys are used, and the provider is asked again after this long. */
const RETRY_MS = 60_000
/** A provider's signing keys are fetched again after this long, and for an unknown key id at most once a minute. */
const KEYS_TTL_MS = 6 * 3_600_000
/** Keys older than this are no longer trusted when the provider cannot be asked for new ones. */
const KEYS_MAX_AGE_MS = 24 * 3_600_000
/** Clock differences between this server and the provider that are let through. */
const LEEWAY_SECONDS = 60
/** RSA keys shorter than this are refused. */
const MIN_RSA_BITS = 2048
/** The longest address a person can be sent on to: it travels in the round trip's cookie. */
const MAX_NEXT_LENGTH = 1000
/** The longest name kept of the person at the provider (for display only). */
const MAX_LABEL_LENGTH = 100

/** The signing algorithms accepted: never `none`, never a shared secret (HS*). */
const ALGORITHMS = {
  RS256: { kty: 'RSA', hash: 'sha256' },
  PS256: { kty: 'RSA', hash: 'sha256' },
  ES256: { kty: 'EC', hash: 'sha256', crv: 'P-256' },
  ES384: { kty: 'EC', hash: 'sha384', crv: 'P-384' },
} as const
type Algorithm = keyof typeof ALGORITHMS

interface Discovery {
  authorization: string
  token: string
  jwks: string
  /** When it is fetched again (epoch milliseconds). */
  refreshAfter: number
}

/** Who started a round trip to connect their account, and from which session: only that one may finish it. */
export interface LinkOwner {
  userId: string
  sessionId: string
}

/** What a round trip needs to remember between its start and the provider's return: the content of its cookie. */
interface RoundTrip {
  state: string
  nonce: string
  verifier: string
  next: string
  /** Set when the round trip connects an account instead of signing in. */
  link?: LinkOwner
  expiresAt: number
}

type Jwk = Record<string, unknown> & { kid?: string }

const sha256 = (text: string) => createHash('sha256').update(text).digest()
const random = () => randomBytes(32).toString('base64url')
const same = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b))

/** Where to go after signing in: a path on this server, else the start page. */
export function cleanNext(next: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  return next && Buffer.byteLength(next) <= MAX_NEXT_LENGTH && next.startsWith('/') && !next.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(next) ? next : '/'
}

/** The provider's name for a person, made safe to show: no control or direction-changing characters, short. */
function cleanLabel(value: unknown): string {
  if (typeof value !== 'string') return ''
  return [...value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').trim()].slice(0, MAX_LABEL_LENGTH).join('').trim()
}

export class OidcService {
  readonly name: string
  readonly publicUrl: string
  readonly issuer: string
  private readonly clientId: string
  private readonly clientSecret: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly cookieKey: Buffer
  private discovery: Discovery | undefined
  private discoveryRequest: Promise<Discovery> | undefined
  private keys: { list: Jwk[]; fetchedAt: number } | undefined
  private keysTriedAt = 0
  private keysRequest: Promise<Jwk[]> | undefined

  constructor(options: OidcOptions) {
    this.issuer = options.issuer
    this.clientId = options.clientId
    this.clientSecret = options.clientSecret
    this.publicUrl = options.publicUrl.replace(/\/+$/, '')
    this.name = options.name || 'OpenID Connect'
    this.fetchImpl = options.fetch ?? fetch
    this.now = options.now ?? Date.now
    this.cookieKey = options.cookieKey?.length === 32 ? options.cookieKey : randomBytes(32)
  }

  /** Where the provider sends people back to. */
  get redirectUri(): string {
    return `${this.publicUrl}/api/auth/oidc/callback`
  }

  /** The address that starts a sign-in, for the login screen's button. */
  get loginUrl(): string {
    return `${this.publicUrl}/api/auth/oidc/login`
  }

  /**
   * Whether the round trip's cookie is Secure, and so its name `__Host-` prefixed. The public
   * address says so, not the request: headers behind a proxy can be missing or wrong, and the
   * provider only ever sends people back to this address.
   */
  get secure(): boolean {
    return this.publicUrl.startsWith('https:')
  }

  /** The name of the round trip's cookie. The `__Host-` prefix (Secure, path /) keeps another site under the same domain from planting one. */
  get cookieName(): string {
    return this.secure ? '__Host-vasta_oidc' : 'vasta_oidc'
  }

  /**
   * Begin a sign-in, or with `link` a round trip that connects that person's account: where to send
   * the browser, and the cookie value that goes with it. The cookie holds everything the round trip
   * needs, sealed, so only this browser can finish it. Nothing is kept here: it works across
   * restarts and with several server instances sharing the cookie key.
   */
  async start(next: string, link?: LinkOwner): Promise<{ url: string; cookie: string }> {
    const { authorization } = await this.discover()
    const round: RoundTrip = { state: random(), nonce: random(), verifier: random(), next: cleanNext(next), ...(link ? { link } : {}), expiresAt: this.now() + LOGIN_MINUTES * 60_000 }
    const url = new URL(authorization)
    for (const [key, value] of Object.entries({
      response_type: 'code',
      response_mode: 'query',
      scope: 'openid profile',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      state: round.state,
      nonce: round.nonce,
      code_challenge: createHash('sha256').update(round.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      // Connecting must prove the person is there now, not take a provider session that was left open in the browser.
      ...(link ? { prompt: 'login', max_age: '0' } : {}),
    })) url.searchParams.set(key, value)
    return { url: url.toString(), cookie: this.seal(round) }
  }

  /**
   * Finish a round trip from what the provider sent back and the cookie of the browser it came
   * from: who the provider says it is, where the person was going, and (for a connect) who started it.
   * An authorization code works once at the provider, which is what keeps a replayed return from signing in again.
   */
  async finish(input: { state: string; code: string; iss?: string | undefined; cookie?: string | undefined }): Promise<{ issuer: string; subject: string; label: string; next: string; link?: LinkOwner }> {
    const round = this.unseal(input.cookie)
    try {
      if (!same(round.state, input.state)) throw new OidcError('the browser that finished the sign-in is not the one that started it')
      if (round.expiresAt <= this.now()) throw new OidcError('the sign-in took too long')
      if (input.iss !== undefined && input.iss !== this.issuer) throw new OidcError('the provider answered for another issuer')
      const idToken = await this.exchange(input.code, round.verifier)
      const { subject, label } = await this.verifyIdToken(idToken, round.nonce, round.link ? round.expiresAt - LOGIN_MINUTES * 60_000 : undefined)
      return { issuer: this.issuer, subject, label, next: round.next, ...(round.link ? { link: round.link } : {}) }
    } catch (error) {
      if (error instanceof OidcError) error.connecting = !!round.link
      throw error
    }
  }

  /** Whether the cookie holds a round trip that connects an account, for this state: the provider turned it down (it sent an error instead of a code). */
  connecting(cookie: string | undefined, state: string | undefined): boolean {
    try {
      const round = this.unseal(cookie)
      return !!round.link && same(round.state, state ?? '')
    } catch {
      return false
    }
  }

  // The round trip's cookie ---------------------------------------------------------

  /** AES-256-GCM with the cookie key: base64url(iv | ciphertext | tag). */
  private seal(round: RoundTrip): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.cookieKey, iv)
    const sealed = Buffer.concat([cipher.update(JSON.stringify(round), 'utf8'), cipher.final()])
    return Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString('base64url')
  }

  private unseal(cookie: string | undefined): RoundTrip {
    if (!cookie) throw new OidcError('the browser has no sign-in under way')
    const bytes = Buffer.from(cookie, 'base64url')
    let round: Partial<RoundTrip> | undefined
    try {
      if (bytes.length > 12 + 16) {
        const decipher = createDecipheriv('aes-256-gcm', this.cookieKey, bytes.subarray(0, 12))
        decipher.setAuthTag(bytes.subarray(-16))
        round = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8')) as Partial<RoundTrip>
      }
    } catch {
      // falls through
    }
    if (!round || [round.state, round.nonce, round.verifier, round.next].some((value) => typeof value !== 'string') || typeof round.expiresAt !== 'number') throw new OidcError('the sign-in cookie cannot be read')
    return round as RoundTrip
  }

  // The provider -----------------------------------------------------------------

  /** GET or POST to the provider; JSON back. Plain fetch: the provider is the operator's choice, often on a private address. */
  private async request(url: string, init: RequestInit = {}): Promise<unknown> {
    const host = new URL(url).host
    let response: Response
    try {
      response = await this.fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch {
      throw new OidcError(`could not reach ${host}`)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new OidcError(`${host} answered ${response.status}`)
    }
    const tooBig = new OidcError(`${host} sent more than ${MAX_RESPONSE_BYTES / 1024} KiB`)
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
      await response.body?.cancel().catch(() => {})
      throw tooBig
    }
    // Read it piece by piece: a stream may say nothing about its length, or lie.
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      const reader = response.body?.getReader()
      for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
        size += part.value.length
        if (size > MAX_RESPONSE_BYTES) {
          await reader!.cancel().catch(() => {})
          throw tooBig
        }
        chunks.push(part.value)
      }
    } catch (error) {
      if (error === tooBig) throw error
      throw new OidcError(`${host} did not finish its answer`)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new OidcError(`${host} did not answer with JSON`)
    }
  }

  /**
   * The provider's addresses, from its discovery document (kept for an hour). Callers at the same
   * time share one request. When the provider cannot be reached for a refresh, the last document
   * stays in use and it is asked again after a minute.
   */
  private async discover(): Promise<Discovery> {
    if (this.discovery && this.now() < this.discovery.refreshAfter) return this.discovery
    this.discoveryRequest ??= this.fetchDiscovery()
      .then((discovery) => (this.discovery = discovery))
      .catch((error: unknown) => {
        if (!this.discovery) throw error
        console.warn(`OpenID Connect: could not refresh the provider’s discovery document, using the last one (${error instanceof Error ? error.message : 'failed'})`)
        return (this.discovery = { ...this.discovery, refreshAfter: this.now() + RETRY_MS })
      })
      .finally(() => {
        this.discoveryRequest = undefined
      })
    return this.discoveryRequest
  }

  private async fetchDiscovery(): Promise<Discovery> {
    const document = (await this.request(`${this.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`)) as Record<string, unknown> | null
    if (!document || typeof document !== 'object' || document.issuer !== this.issuer) throw new OidcError('the provider names a different issuer than the one configured')
    // Providers on plain http are for development; the configured issuer decides.
    const allowHttp = this.issuer.startsWith('http:')
    const endpoint = (key: string) => {
      const value = document[key]
      if (typeof value !== 'string') throw new OidcError(`the provider's discovery document has no ${key}`)
      let url: URL
      try {
        url = new URL(value)
      } catch {
        throw new OidcError(`the provider's ${key} is not an address`)
      }
      if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) throw new OidcError(`the provider's ${key} is not https`)
      return value
    }
    return { authorization: endpoint('authorization_endpoint'), token: endpoint('token_endpoint'), jwks: endpoint('jwks_uri'), refreshAfter: this.now() + DISCOVERY_TTL_MS }
  }

  /** The ID token for an authorization code. */
  private async exchange(code: string, verifier: string): Promise<string> {
    const { token } = await this.discover()
    // Percent-encoded, as RFC 6749 §2.3.1 asks, so a secret with a colon, a plus or a space arrives whole.
    const credentials = Buffer.from(`${encodeURIComponent(this.clientId)}:${encodeURIComponent(this.clientSecret)}`).toString('base64')
    const answer = (await this.request(token, {
      method: 'POST',
      headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, code_verifier: verifier }).toString(),
    })) as { id_token?: unknown } | null
    if (!answer || typeof answer.id_token !== 'string' || !answer.id_token) throw new OidcError('the provider sent no ID token')
    return answer.id_token
  }

  /**
   * The provider's signing keys. They are fetched again after six hours, and for a key id not in
   * them (`unknown`), but never more than once a minute. A failed refresh keeps the old keys for a
   * day; after that the provider's silence ends sign-in rather than trusting keys it may have retired.
   */
  private async signingKeys(unknown = false): Promise<Jwk[]> {
    const at = this.now()
    const known = this.keys
    const due = !known || (at - this.keysTriedAt >= RETRY_MS && (unknown || at - known.fetchedAt >= KEYS_TTL_MS))
    if (!due) {
      if (at - known!.fetchedAt >= KEYS_MAX_AGE_MS) throw new OidcError('the provider’s signing keys are too old and it did not answer for new ones')
      return known!.list
    }
    this.keysRequest ??= this.fetchKeys().finally(() => {
      this.keysRequest = undefined
    })
    try {
      return await this.keysRequest
    } catch (error) {
      if (known && at - known.fetchedAt < KEYS_MAX_AGE_MS) return known.list
      throw error
    }
  }

  private async fetchKeys(): Promise<Jwk[]> {
    this.keysTriedAt = this.now()
    const body = await this.request((await this.discover()).jwks)
    const list = (body as { keys?: unknown } | null)?.keys
    if (!Array.isArray(list)) throw new OidcError('the provider has no signing keys')
    this.keys = { list: list.filter((key): key is Jwk => !!key && typeof key === 'object'), fetchedAt: this.now() }
    return this.keys.list
  }

  private async findKey(kid: string | undefined, alg: Algorithm): Promise<KeyObject> {
    const matches = (list: Jwk[]) => {
      const spec = ALGORITHMS[alg]
      const usable = list.filter(
        (key) =>
          key.kty === spec.kty &&
          (key.use === undefined || key.use === 'sig') &&
          (key.alg === undefined || key.alg === alg) &&
          (key.key_ops === undefined || (Array.isArray(key.key_ops) && key.key_ops.includes('verify'))) &&
          (!('crv' in spec) || key.crv === spec.crv)
      )
      return kid === undefined ? (usable.length === 1 ? usable[0] : undefined) : usable.find((key) => key.kid === kid)
    }
    const key = matches(await this.signingKeys()) ?? matches(await this.signingKeys(true))
    if (!key) throw new OidcError('the ID token is signed with a key the provider does not publish')
    let publicKey: KeyObject
    try {
      publicKey = createPublicKey({ key: key as never, format: 'jwk' })
    } catch {
      throw new OidcError('the provider published a signing key that cannot be read')
    }
    if (publicKey.asymmetricKeyType === 'rsa' && (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS) throw new OidcError('the provider published an RSA signing key that is too short')
    return publicKey
  }

  /** The `sub` of an ID token whose signature and claims all check out, and the provider's name for the person. */
  private async verifyIdToken(idToken: string, nonce: string, connectStartedAt?: number): Promise<{ subject: string; label: string }> {
    const parts = idToken.split('.')
    if (parts.length !== 3 || parts.some((part) => !part || !/^[\w-]+$/.test(part))) throw new OidcError('the ID token is not a signed token')
    const json = (part: string): Record<string, unknown> => {
      try {
        const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
        if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
      } catch {
        // falls through
      }
      throw new OidcError('the ID token is not readable')
    }
    const header = json(parts[0]!)
    const claims = json(parts[1]!)
    const alg = header.alg
    if (typeof alg !== 'string' || !Object.hasOwn(ALGORITHMS, alg)) throw new OidcError('the ID token uses a signing algorithm that is not accepted')
    // Extensions this code does not know must be refused, as RFC 7515 §4.1.11 says.
    if ('crit' in header) throw new OidcError('the ID token has critical header parameters that are not supported')
    const key = await this.findKey(typeof header.kid === 'string' ? header.kid : undefined, alg as Algorithm)
    const data = Buffer.from(`${parts[0]}.${parts[1]}`)
    const signature = Buffer.from(parts[2]!, 'base64url')
    const { hash } = ALGORITHMS[alg as Algorithm]
    const options =
      alg === 'PS256' ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 } : alg === 'RS256' ? { key } : { key, dsaEncoding: 'ieee-p1363' as const }
    let signed = false
    try {
      signed = verify(hash, data, options, signature)
    } catch {
      // a malformed signature is a bad one
    }
    if (!signed) throw new OidcError('the ID token’s signature is wrong')

    if (claims.iss !== this.issuer) throw new OidcError('the ID token comes from another issuer')
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if (!audiences.includes(this.clientId)) throw new OidcError('the ID token is for another client')
    if ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== this.clientId) throw new OidcError('the ID token was issued to another client')
    const at = this.now() / 1000
    if (typeof claims.exp !== 'number' || claims.exp + LEEWAY_SECONDS <= at) throw new OidcError('the ID token has expired')
    if (typeof claims.iat !== 'number' || claims.iat - LEEWAY_SECONDS > at) throw new OidcError('the ID token is dated in the future')
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf - LEEWAY_SECONDS > at)) throw new OidcError('the ID token is not valid yet')
    // Connecting (`connectStartedAt`: when that round trip began): not every provider sends auth_time; one
    // that does must show the person signed in after it began, not a session that was already there.
    if (connectStartedAt !== undefined && claims.auth_time !== undefined && (typeof claims.auth_time !== 'number' || claims.auth_time + LEEWAY_SECONDS < connectStartedAt / 1000)) throw new OidcError('the person did not sign in at the provider just now')
    if (typeof claims.nonce !== 'string' || !same(claims.nonce, nonce)) throw new OidcError('the ID token answers a different sign-in (nonce)')
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new OidcError('the ID token has no usable subject')
    // For display only (Settings shows who is connected): it never finds or matches an account.
    const label = [claims.preferred_username, claims.name, claims.email].map(cleanLabel).find(Boolean) ?? ''
    return { subject: claims.sub, label }
  }
}

/**
 * The service the settings describe, or undefined when OpenID Connect is off. Partly set or
 * unreadable settings log one warning (never the secret) and leave it off: a wrong setting must not
 * stop the server, or lock people out of password login.
 */
export function oidcFromEnv(env: Record<string, string | undefined>, options: { fetch?: typeof fetch; read?: (file: string) => string; cookieKey?: () => Buffer } = {}): OidcService | undefined {
  const text = (key: string) => env[key]?.trim() || undefined
  const issuer = text('OIDC_ISSUER')
  const clientId = text('OIDC_CLIENT_ID')
  // This server's public address: its own setting, else the one that already names it for links (VASTA_WEB_URL).
  const ownPublicUrl = text('OIDC_PUBLIC_URL')
  const publicUrl = ownPublicUrl ?? text('VASTA_WEB_URL')
  const secretFile = text('OIDC_CLIENT_SECRET_FILE')
  let secret = text('OIDC_CLIENT_SECRET')
  // VASTA_WEB_URL alone says nothing: the feature is asked for by an OIDC_* setting.
  if (!issuer && !clientId && !ownPublicUrl && !secretFile && !secret) return undefined
  const off = (why: string) => {
    console.warn(`OpenID Connect sign-in is off: ${why}`)
    return undefined
  }
  if (secretFile) {
    try {
      secret = (options.read ?? ((file: string) => readFileSync(file, 'utf8')))(secretFile).trim() || undefined
    } catch {
      return off('OIDC_CLIENT_SECRET_FILE cannot be read')
    }
  }
  const missing = [
    ['OIDC_ISSUER', issuer],
    ['OIDC_CLIENT_ID', clientId],
    ['OIDC_CLIENT_SECRET_FILE (or OIDC_CLIENT_SECRET)', secret],
    ['OIDC_PUBLIC_URL (or VASTA_WEB_URL)', publicUrl],
  ].filter(([, value]) => !value).map(([key]) => key)
  if (missing.length) return off(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set or empty`)
  const isAddress = (value: string) => /^https?:\/\/[^\s/]+/.test(value) && URL.canParse(value)
  if (!isAddress(issuer!)) return off('OIDC_ISSUER is not an http(s) address')
  if (!isAddress(publicUrl!)) return off(`${ownPublicUrl ? 'OIDC_PUBLIC_URL' : 'VASTA_WEB_URL'} is not an http(s) address`)
  return new OidcService({ issuer: issuer!, clientId: clientId!, clientSecret: secret!, publicUrl: publicUrl!, name: text('OIDC_DISPLAY_NAME')?.slice(0, 60) ?? 'OpenID Connect', ...(options.cookieKey ? { cookieKey: options.cookieKey() } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) })
}
