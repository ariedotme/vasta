import { afterEach, describe, expect, it } from 'vitest'
import { clearSharedPayload, composeShareText, formatShareSize, readSharedPayload, SHARE_CACHE, sharePayloadFromQuery } from './share.ts'

function fakeCaches() {
  const buckets = new Map<string, Map<string, Response>>()
  const toKey = (input: RequestInfo | URL) => new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'https://vasta.test').pathname
  return {
    open: async (name: string) => {
      let bucket = buckets.get(name)
      if (!bucket) buckets.set(name, (bucket = new Map()))
      return {
        put: async (key: RequestInfo | URL, value: Response) => {
          bucket.set(toKey(key), value)
        },
        match: async (key: RequestInfo | URL) => bucket.get(toKey(key))?.clone(),
        keys: async () => [...bucket.keys()].map((path) => new Request(`https://vasta.test${path}`)),
        delete: async (key: RequestInfo | URL) => bucket.delete(toKey(key)),
      }
    },
  } as unknown as CacheStorage
}

afterEach(() => {
  delete (globalThis as { caches?: CacheStorage }).caches
})

describe('composeShareText', () => {
  it('combines title, text and url without duplicating parts Android puts inside text', () => {
    expect(composeShareText({ title: 'Vasta', url: 'https://vasta.example' })).toBe('Vasta\nhttps://vasta.example')
    expect(composeShareText({ text: 'https://vasta.example' })).toBe('https://vasta.example')
    expect(composeShareText({ text: 'Check https://vasta.example', url: 'https://vasta.example' })).toBe('Check https://vasta.example')
    expect(composeShareText({ title: 'Article', text: 'Article — https://vasta.example', url: 'https://vasta.example' })).toBe('Article — https://vasta.example')
    expect(composeShareText({ title: 'https://vasta.example', url: 'https://vasta.example' })).toBe('https://vasta.example')
    expect(composeShareText({ title: '  ', text: '  ', url: '' })).toBe('')
  })
})

describe('sharePayloadFromQuery', () => {
  it('reads string query params and returns null when empty', () => {
    expect(sharePayloadFromQuery({})).toBeNull()
    expect(sharePayloadFromQuery({ title: '  ', url: '' })).toBeNull()
    expect(sharePayloadFromQuery({ title: 'Note', text: 'Body', url: 'https://example.com' })).toEqual({
      title: 'Note',
      text: 'Body',
      url: 'https://example.com',
      files: [],
    })
  })
})

describe('readSharedPayload and clearSharedPayload', () => {
  it('reconstructs stashed text and files from Cache Storage and clears them', async () => {
    const storage = fakeCaches()
    ;(globalThis as { caches?: CacheStorage }).caches = storage
    const cache = await storage.open(SHARE_CACHE)
    const bytes = new Uint8Array([1, 2, 3, 4])
    await cache.put('/__share/abc/file/0', new Response(bytes, { headers: { 'content-type': 'image/png' } }))
    await cache.put(
      '/__share/abc/meta',
      new Response(JSON.stringify({ title: 'Photo', text: 'Receipt', url: '', files: [{ key: '/__share/abc/file/0', name: 'receipt.png', type: 'image/png' }] }), {
        headers: { 'content-type': 'application/json' },
      })
    )

    const payload = await readSharedPayload('abc')
    expect(payload?.title).toBe('Photo')
    expect(payload?.text).toBe('Receipt')
    expect(payload?.files).toHaveLength(1)
    expect(payload?.files[0]?.name).toBe('receipt.png')
    expect(payload?.files[0]?.type).toBe('image/png')
    expect(new Uint8Array(await payload!.files[0]!.arrayBuffer())).toEqual(bytes)

    await clearSharedPayload('abc')
    expect(await readSharedPayload('abc')).toBeNull()
  })
})

describe('formatShareSize', () => {
  it('formats bytes, kilobytes and megabytes', () => {
    expect(formatShareSize(512)).toBe('512 B')
    expect(formatShareSize(2048)).toBe('2.0 KB')
    expect(formatShareSize(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})
