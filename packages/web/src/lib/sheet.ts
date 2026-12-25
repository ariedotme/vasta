// The numbers behind a phone's bottom sheet (BottomSheet, SheetGrabber): when a pull on its grabber
// closes it, and how tall it may be. As on iOS a pull is judged by where the finger lifted and how
// fast it was going, so a short flick down closes as surely as a long drag.

/** Pixels a finger moves down before a flick counts at all (a tap's jitter does not). */
const DECIDE = 10
/** Speed (px/ms, 400pt/s) from which a lift is a flick. */
export const FLICK = 0.4
/** A pull of this share of the sheet's height (at most CLOSE px) closes it. */
const SHARE = 0.3
const CLOSE = 120
/** Only the moves this many ms before the lift count toward its speed. */
const WINDOW = 100

/** A finger's recent vertical positions, for its speed when it lifts. */
export function tracker() {
  let samples: { y: number; t: number }[] = []
  return {
    reset() {
      samples = []
    },
    add(y: number, t = performance.now()) {
      samples.push({ y, t })
      while (samples.length > 2 && t - samples[0]!.t > WINDOW) samples.shift()
    },
    /** px/ms (+ down) when the finger lifts at `t`; 0 when it paused before lifting. */
    velocity(t = performance.now()) {
      const first = samples[0]
      const last = samples.at(-1)
      if (!first || !last || first === last || t - last.t > WINDOW) return 0
      return (last.y - first.y) / Math.max(last.t - first.t, 1)
    },
  }
}

/** Whether a finger let go after pulling the sheet `pulled` px down, at `velocity` px/ms, closes it. */
export function closesOnRelease(pulled: number, velocity: number, height: number) {
  return pulled >= Math.min(CLOSE, height * SHARE) || (velocity >= FLICK && pulled >= DECIDE)
}

/**
 * The tallest a sheet may be: 80% of the screen so the page shows above it, and never more than the
 * on-screen keyboard (`inset` px) leaves, so a search field in it stays in view. dvh follows the
 * browser's toolbars.
 */
export const sheetMaxHeight = (inset: number) => `min(80dvh, calc(100dvh - ${inset}px - 1rem))`
