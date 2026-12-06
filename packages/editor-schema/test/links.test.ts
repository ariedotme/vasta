import { describe, expect, it } from 'vitest'
import { LINK_SCHEMES, isAllowedLink, linkScheme } from '../src/links.ts'

describe('link types', () => {
  it('is the agreed list, lowercase', () => {
    expect([...LINK_SCHEMES]).toEqual(['http', 'https', 'ftp', 'ftps', 'mailto', 'tel', 'callto', 'sms', 'cid', 'xmpp', 'message'])
    for (const scheme of ['javascript', 'data', 'vbscript', 'file']) expect(LINK_SCHEMES).not.toContain(scheme)
  })

  it('reads the scheme as a browser does', () => {
    expect(linkScheme('https://example.com')).toBe('https')
    expect(linkScheme('Message://%3Cabc@mail.example.com%3E')).toBe('message')
    expect(linkScheme('  JavaScript:alert(1)')).toBe('javascript')
    expect(linkScheme('\u0001javascript:alert(1)')).toBe('javascript')
    expect(linkScheme('java\tscript:alert(1)')).toBe('javascript')
    expect(linkScheme('Re:meeting')).toBe('re')
    for (const href of ['', '/path', '#top', 'example.com', 'example.com/a:b', '?q=a:b']) expect(linkScheme(href)).toBeUndefined()
  })

  it('allows a link whose scheme is on the list, and nothing else', () => {
    for (const href of ['https://example.com', 'HTTP://example.com', 'mailto:a@example.com', 'tel:+15551234', 'message://%3Cabc@mail.example.com%3E', 'message:%3Cabc@mail.example.com%3E', ' message://x']) expect(isAllowedLink(href), href).toBe(true)
    for (const href of ['javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'messages://x', 'xmessage://x', 'Re:meeting', '/path', '#top', 'example.com', '']) expect(isAllowedLink(href), href).toBe(false)
  })
})
