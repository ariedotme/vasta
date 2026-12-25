// Screen size and input kind, as reactive flags. "Phone" is below Tailwind's `md` breakpoint,
// where the sidebar becomes a drawer; "touch" is a device without hover (phones, tablets).
import { computed, ref } from 'vue'

function mediaFlag(query: string) {
  const flag = ref(false)
  if (typeof window === 'undefined' || !window.matchMedia) return flag
  const list = window.matchMedia(query)
  flag.value = list.matches
  list.addEventListener('change', (event) => (flag.value = event.matches))
  return flag
}

export const isPhone = mediaFlag('(max-width: 767px)')
export const isTouch = mediaFlag('(hover: none)')
/**
 * A phone in the hand: narrow and without hover. A narrow window on a desktop (the app's can be
 * 420px wide) is `isPhone` alone: it has a mouse, so it keeps what a mouse uses (the pop-up menus).
 */
export const isTouchPhone = computed(() => isPhone.value && isTouch.value)

/**
 * How far the on-screen keyboard (or anything else shrinking the visual viewport from below) covers
 * the page, in px; 0 when it is down. A bottom sheet sits above it. Pinch or focus zoom (scale other
 * than 1) also shrinks the visual viewport but is not a keyboard: it reads 0.
 */
export const keyboardInset = ref(0)
if (typeof window !== 'undefined' && window.visualViewport) {
  const viewport = window.visualViewport
  const update = () => (keyboardInset.value = viewport.scale !== 1 ? 0 : Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)))
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
}

/** The page runs as an installed Home Screen app (no browser bar), not in a browser tab. */
export function isInstalledApp() {
  if (typeof window === 'undefined') return false
  return window.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as { standalone?: boolean }).standalone === true
}

/**
 * Whether a touch starting at `x` may open the sidebar drawer: only at the screen's left edge, and
 * only in the installed app. In a browser tab that swipe is the browser's own Back (iPhone Safari),
 * which would also open the drawer under it.
 */
export function startsDrawerSwipe(x: number, installed: boolean) {
  return installed && x < 24
}
