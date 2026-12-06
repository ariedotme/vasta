import { describe, expect, it } from 'vitest'
import { showsAsLink } from './links.ts'

describe('URL properties as links', () => {
  it.each(['https://example.com', 'HTTP://example.com', 'mailto:a@example.com', 'tel:+15551234', 'message://%3Cabc123@mail.example.com%3E', 'example.com', '/relative', '#top'])('%s is a link', (value) => {
    expect(showsAsLink(value)).toBe(true)
  })
  it.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'Re:meeting', 'messages://x'])('%s is text', (value) => {
    expect(showsAsLink(value)).toBe(false)
  })
})
