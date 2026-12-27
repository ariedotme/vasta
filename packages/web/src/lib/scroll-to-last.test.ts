import { describe, expect, it, vi } from 'vitest'
import { scrollLastIntoView } from './scroll-to-last.ts'

/** Fake item with a spied scrollIntoView. */
function fakeItem() {
  return { scrollIntoView: vi.fn() }
}

describe('scrollLastIntoView', () => {
  it('scrolls the last item into view, once', () => {
    const last = fakeItem()
    scrollLastIntoView({ lastElementChild: last } as unknown as HTMLElement)
    expect(last.scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('uses a nearest, smooth scroll so it moves only as far as needed', () => {
    const last = fakeItem()
    scrollLastIntoView({ lastElementChild: last } as unknown as HTMLElement)
    expect(last.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
  })

  it('does nothing without a list or with an empty one', () => {
    expect(() => scrollLastIntoView(null)).not.toThrow()
    expect(() => scrollLastIntoView(undefined)).not.toThrow()
    expect(() => scrollLastIntoView({ lastElementChild: null } as unknown as HTMLElement)).not.toThrow()
  })
})
