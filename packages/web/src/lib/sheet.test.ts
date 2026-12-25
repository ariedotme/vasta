import { describe, expect, it } from 'vitest'
import { closesOnRelease, sheetMaxHeight, tracker } from './sheet.ts'

describe('closesOnRelease', () => {
  it('closes after a long pull, whatever the speed', () => {
    expect(closesOnRelease(120, 0, 800)).toBe(true)
  })

  it('closes after a pull of 30% of a short sheet', () => {
    expect(closesOnRelease(60, 0, 200)).toBe(true)
    expect(closesOnRelease(59, 0, 200)).toBe(false)
  })

  it('springs back after a short, slow pull', () => {
    expect(closesOnRelease(40, 0.1, 500)).toBe(false)
    expect(closesOnRelease(0, 0, 500)).toBe(false)
  })

  it('closes on a short flick down', () => {
    expect(closesOnRelease(30, 0.6, 500)).toBe(true)
  })

  it('does not close on a flick that barely moved, or one upward', () => {
    expect(closesOnRelease(4, 0.9, 500)).toBe(false)
    expect(closesOnRelease(30, -0.9, 500)).toBe(false)
  })
})

describe('tracker', () => {
  it('reads the speed of the last moves', () => {
    const speed = tracker()
    speed.add(100, 0)
    speed.add(150, 50)
    expect(speed.velocity(60)).toBe(1)
  })

  it('reads 0 when the finger paused before lifting', () => {
    const speed = tracker()
    speed.add(100, 0)
    speed.add(150, 50)
    expect(speed.velocity(400)).toBe(0)
  })

  it('ignores moves older than the window and starts over on reset', () => {
    const speed = tracker()
    speed.add(0, 0)
    speed.add(500, 10)
    speed.add(510, 200)
    speed.add(520, 210)
    expect(speed.velocity(215)).toBe(1)
    speed.reset()
    expect(speed.velocity(215)).toBe(0)
  })
})

describe('sheetMaxHeight', () => {
  it('leaves what the keyboard covers out', () => {
    expect(sheetMaxHeight(0)).toBe('min(80dvh, calc(100dvh - 0px - 1rem))')
    expect(sheetMaxHeight(300)).toBe('min(80dvh, calc(100dvh - 300px - 1rem))')
  })
})
