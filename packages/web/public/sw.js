// Vasta service worker: makes the app installable and keeps what was already seen readable offline.
//   pages      network first, falling back to the cached app shell (index.html)
//   /assets/   cache first (file names carry a content hash)
//   /media/    cache first (keys are content hashes)
//   /api/ GET  network first, falling back to the last answer seen (read-only offline)
//   /desktop/  never (the desktop app's downloads and update manifest)
// Changes (POST/PUT/DELETE), logins, the live event stream and sync (the local replica, which
// keeps its own copy and must never take an old answer for a new one) always go to the network.
// The app deletes the API and media caches when the user logs out (lib/session.ts).
// Reminders sent by Web Push (server/src/push.ts) are shown here, with the app closed too; a tap
// opens the reminder's page in an open window of the app, or a new one, and the buttons of an
// insistent reminder answer it.
const SHELL = 'vasta-shell'
const ASSETS = 'vasta-assets'
const MEDIA = 'vasta-media'
const API = 'vasta-api'
const SHARE = 'vasta-share'
// A build has some 85 assets (the app fetches them all for offline use), so this keeps a few builds.
const MAX_ASSETS = 300

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(['/', '/manifest.webmanifest', '/icon.svg', '/favicon.svg'])).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

async function networkFirst(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName)
  try {
    // Pages past the browser's HTTP cache: an old index.html names assets a new version lacks.
    const response = await fetch(request, fallbackUrl ? { cache: 'no-cache' } : undefined)
    // The shell must stay the app: a page opened from /media/ or a download is not one.
    const keep = !fallbackUrl || response.headers.get('content-type')?.startsWith('text/html')
    if (response.ok && keep) await cache.put(fallbackUrl ?? request, response.clone())
    return response
  } catch (error) {
    const cached = await cache.match(fallbackUrl ?? request)
    if (!cached) throw error
    if (cacheName !== API) return cached
    // Tell the app this answer is an offline copy (lib/network.ts shows the offline banner).
    const headers = new Headers(cached.headers)
    headers.set('x-vasta-offline', '1')
    return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers })
  }
}

async function cacheFirst(request, cacheName, limit) {
  const cache = await caches.open(cacheName)
  const cached = await cache.match(request)
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok) {
    await cache.put(request, response.clone())
    if (limit) {
      // Old builds' assets pile up; keys come back in insertion order. The ones the cached app
      // shell loads stay: without them it opens blank offline.
      const keys = await cache.keys()
      let extra = keys.length - limit
      if (extra > 0) {
        const shell = await (await caches.open(SHELL)).match('/')
        const html = shell ? await shell.text() : ''
        for (const key of keys) {
          if (extra <= 0) break
          if (html.includes(new URL(key.url).pathname)) continue
          await cache.delete(key)
          extra--
        }
      }
    }
  }
  return response
}

/**
 * Receive a Web Share Target POST (/share) from Android, stash its fields and files in Cache
 * Storage under a one-time id, and redirect (303) to /share?id=… so the app reads and saves it
 * (and a reload or login screen never replays the POST).
 */
async function receiveShare(request) {
  try {
    const form = await request.formData()
    const field = (name) => {
      const value = form.get(name)
      return typeof value === 'string' ? value : ''
    }
    const title = field('title')
    const text = field('text')
    const url = field('url')
    const files = form.getAll('files').filter((item) => item instanceof File && item.size > 0)
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const cache = await caches.open(SHARE)
    const saved = []
    for (let index = 0; index < files.length; index++) {
      const file = files[index]
      const key = `/__share/${id}/file/${index}`
      await cache.put(key, new Response(file, { headers: { 'content-type': file.type || 'application/octet-stream' } }))
      saved.push({ key, name: file.name || `file-${index + 1}`, type: file.type || '' })
    }
    await cache.put(
      `/__share/${id}/meta`,
      new Response(JSON.stringify({ title, text, url, files: saved }), { headers: { 'content-type': 'application/json' } })
    )
    return Response.redirect(`/share?id=${encodeURIComponent(id)}`, 303)
  } catch {
    return Response.redirect('/share', 303)
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share') {
    return event.respondWith(receiveShare(request))
  }
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/desktop/')) return
  if (request.mode === 'navigate') return event.respondWith(networkFirst(request, SHELL, '/'))
  if (url.pathname.startsWith('/assets/')) return event.respondWith(cacheFirst(request, ASSETS, MAX_ASSETS))
  if (url.pathname.startsWith('/media/')) return event.respondWith(cacheFirst(request, MEDIA))
  if (url.pathname === '/api/events' || url.pathname.startsWith('/api/auth/login') || url.pathname.startsWith('/api/auth/oidc/') || url.pathname.startsWith('/api/sync/')) return
  // A space's export (a ZIP of everything) goes straight to the network, never into the cache.
  if (/^\/api\/spaces\/[^/]+\/export$/.test(url.pathname)) return
  if (url.pathname.startsWith('/api/')) return event.respondWith(networkFirst(request, API))
})

self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch {
    message = { title: 'Vasta', body: event.data ? event.data.text() : '' }
  }
  // Insistent reminders (server/src/insistent.ts) carry buttons that answer them (Android, and
  // Chrome and Firefox on computers; iOS shows none) and stay until answered, alerting again each
  // time they replace themselves.
  const actions = Array.isArray(message.actions) ? message.actions : []
  event.waitUntil(
    self.registration.showNotification(message.title || 'Vasta', {
      body: message.body || '',
      icon: '/icon-192.png',
      ...(message.tag ? { tag: message.tag } : {}),
      ...(message.insistent ? { requireInteraction: true } : {}),
      ...(message.tag && actions.length ? { renotify: true } : {}),
      ...(actions.length ? { actions: actions.map((a) => ({ action: a.action, title: a.title })) } : {}),
      data: { url: message.url || '/', actions },
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  // A button that answers (a signed link of this server): answered without opening the app.
  const button = event.action && (event.notification.data?.actions || []).find((a) => a.action === event.action)
  if (button && button.method === 'POST') {
    const answer = new URL(button.url, self.location.origin)
    if (answer.origin === self.location.origin) event.waitUntil(fetch(answer.href, { method: 'POST' }).catch(() => {}))
    return
  }
  // Only pages of this app: an event of a subscribed calendar may carry its own link.
  const target = new URL((button && button.url) || event.notification.data?.url || '/', self.location.origin)
  const url = target.origin === self.location.origin ? target.href : self.location.origin + '/'
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin)
      if (open) {
        await open.focus()
        return open.navigate(url).catch(() => self.clients.openWindow(url))
      }
      return self.clients.openWindow(url)
    })()
  )
})
