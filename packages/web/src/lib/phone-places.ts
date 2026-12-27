// The places in the bottom bar of a phone (PhoneBar). A fixed list for now; it is kept as ids so a
// later change can let people choose and order them without touching the bar.
import type { Id } from '@vasta/core'

export type PhonePlaceId = 'today' | 'tasks' | 'inbox' | 'calendar' | 'search'

export const defaultPhonePlaces: readonly PhonePlaceId[] = ['today', 'tasks', 'inbox', 'calendar', 'search']

export interface PhonePlace {
  id: PhonePlaceId
  fallback: string
  /** Where it goes; none: it opens something (Search). */
  to?: string
}

/** What a place's address depends on: the space's Task type, when it has one. */
export interface PhonePlaceContext {
  taskTypeId?: Id | undefined
}

/** The bar's places in order. A place the space does not have (Tasks without a Task type) is left out. */
export function phonePlaces(context: PhonePlaceContext, ids: readonly PhonePlaceId[] = defaultPhonePlaces): PhonePlace[] {
  const all: Record<PhonePlaceId, PhonePlace | undefined> = {
    today: { id: 'today', fallback: 'ph:calendar-check', to: '/day/today' },
    tasks: context.taskTypeId ? { id: 'tasks', fallback: 'ph:check-circle', to: `/t/${context.taskTypeId}` } : undefined,
    inbox: { id: 'inbox', fallback: 'ph:tray', to: '/inbox' },
    calendar: { id: 'calendar', fallback: 'ph:calendar-dots', to: '/calendar' },
    search: { id: 'search', fallback: 'ph:magnifying-glass' },
  }
  return ids.flatMap((id) => all[id] ?? [])
}

/**
 * The place the page at `path` belongs to; none for Search. Today is the calendar's day view of
 * today (`today`: the route is that), so with Today in the bar the calendar is every other view.
 */
export function activePlace(places: readonly PhonePlace[], path: string, today = false): PhonePlaceId | undefined {
  if (today && places.some((place) => place.id === 'today')) return 'today'
  const match = (place: PhonePlace) => (place.id === 'calendar' ? path === '/calendar' || path.startsWith('/day/') : place.id !== 'today' && place.to === path)
  return places.find(match)?.id
}

/** Below this on-screen keyboard height (px) the bar stays; above it the keyboard is up. */
const KEYBOARD_UP = 80

/** The bar and its New button are shown on a phone while the on-screen keyboard is down. */
export const phoneBarShown = (phone: boolean, keyboardInset: number) => phone && keyboardInset <= KEYBOARD_UP

/** The bar's own height, without the safe area under it. */
export const BAR_HEIGHT = '3.5rem'
/** The New button: its size and the gap around it, above the bar. */
export const NEW_BUTTON_ROOM = '4.25rem'

/**
 * `--phone-bar-space`: how much of the screen's bottom the bar covers (the safe area alone when it
 * is not shown). <main> pads by it, so a page that fills the screen (the calendar) ends at the bar
 * and one that scrolls ends above it; pages keep their own room at the end, which clears the New button.
 */
export const phoneBarSpace = (shown: boolean) => `calc(env(safe-area-inset-bottom) + ${shown ? BAR_HEIGHT : '0px'})`

/** `--phone-float-space`: the same with the New button, for what floats above both (the toasts). */
export const phoneFloatSpace = (shown: boolean) => `calc(env(safe-area-inset-bottom) + ${shown ? `${BAR_HEIGHT} + ${NEW_BUTTON_ROOM}` : '0px'})`
