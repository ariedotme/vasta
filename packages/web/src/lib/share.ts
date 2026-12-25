// Web Share Target helpers (Android PWA): reads the payload stashed by public/sw.js in Cache
// Storage and turns Android's title/text/url fields into clean capture text without duplicates.

export const SHARE_CACHE = 'vasta-share'

export interface SharedPayload {
  title: string
  text: string
  url: string
  files: File[]
}

interface StoredShareMeta {
  title?: string
  text?: string
  url?: string
  files?: { key: string; name: string; type: string }[]
}

/**
 * Combine `title`, `text` and `url` from a share payload into one capture string.
 * Android apps frequently place the URL (or both title and URL) inside `text`, so parts already
 * contained in another field are not repeated.
 */
export function composeShareText(input: { title?: string; text?: string; url?: string }): string {
  const title = (input.title ?? '').trim()
  const text = (input.text ?? '').trim()
  const url = (input.url ?? '').trim()
  const parts: string[] = []
  if (title && title !== url && (!text || !text.includes(title))) parts.push(title)
  if (text) parts.push(text)
  if (url && (!text || !text.includes(url))) parts.push(url)
  return parts.join('\n')
}

/** Read a GET fallback share from query parameters (`/share?title=…&text=…&url=…`). */
export function sharePayloadFromQuery(query: Record<string, unknown>): SharedPayload | null {
  const str = (key: string) => (typeof query[key] === 'string' ? query[key] : '')
  const title = str('title')
  const text = str('text')
  const url = str('url')
  if (!title.trim() && !text.trim() && !url.trim()) return null
  return { title, text, url, files: [] }
}

/** Load a share payload stashed by the service worker under `id`. */
export async function readSharedPayload(id: string): Promise<SharedPayload | null> {
  if (!id || typeof caches === 'undefined') return null
  const cache = await caches.open(SHARE_CACHE)
  const metaResponse = await cache.match(`/__share/${id}/meta`)
  if (!metaResponse) return null
  const meta = (await metaResponse.json().catch(() => null)) as StoredShareMeta | null
  if (!meta) return null
  const files: File[] = []
  for (const item of meta.files ?? []) {
    const response = await cache.match(item.key)
    if (!response) continue
    const blob = await response.blob()
    files.push(new File([blob], item.name || 'file', { type: item.type || blob.type || 'application/octet-stream' }))
  }
  return {
    title: typeof meta.title === 'string' ? meta.title : '',
    text: typeof meta.text === 'string' ? meta.text : '',
    url: typeof meta.url === 'string' ? meta.url : '',
    files,
  }
}

/** Delete a stashed share payload once saved or cancelled. */
export async function clearSharedPayload(id: string): Promise<void> {
  if (!id || typeof caches === 'undefined') return
  const cache = await caches.open(SHARE_CACHE)
  const prefix = `/__share/${id}/`
  const keys = await cache.keys()
  await Promise.all(keys.filter((request) => new URL(request.url).pathname.startsWith(prefix)).map((request) => cache.delete(request)))
}

/** Human-readable file size for the share preview list. */
export function formatShareSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
