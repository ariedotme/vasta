// The app's keyboard shortcuts, in one place: the handler installed by App.vue, the list the
// shortcuts dialog (⌘/) shows, and the hints in the sidebar and ⌘K. ⌘` (Home, when the space has
// one), ⌘1–3 (the sidebar's rows below it, in order) and ⌘D (today, "day") work while typing too; "G then a letter" (as in Linear or GitHub)
// only outside text fields, and also in a browser tab, where ⌘1–3 switch tabs; so does Esc for the
// side pane. ⌘K lives in CommandPalette, the desktop app's ⌘[ ⌘] ⌘, in platform.ts.
import { router } from '../router.ts'
import type { MessageKey } from '../locales/en.ts'
import { openToday } from './actions.ts'
import { openHome } from './home.ts'
import { closePane, paneObjectId } from './open.ts'
import { systemType, ui, workspace } from './state.ts'

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
/** ⌘ on macOS, Ctrl elsewhere. */
export const mod = isMac ? '⌘' : 'Ctrl+'

export interface Shortcut {
  id: string
  label: MessageKey
  /** As shown: [`${mod}1`], or ['G', 'T'] for a sequence. */
  keys: string[]
  /** Another way to press it, shown after "or". */
  alt?: string[]
}

export const GO: Record<'home' | 'today' | 'inbox' | 'calendar' | 'tasks', { path?: string; run: () => unknown }> = {
  home: { run: () => openHome() },
  today: { run: () => openToday() },
  inbox: { path: '/inbox', run: () => router.push('/inbox') },
  calendar: { path: '/calendar', run: () => router.push('/calendar') },
  tasks: { run: () => systemType('task') && router.push(`/t/${systemType('task')!.id}`) },
}

export const SHORTCUTS: { group: MessageKey; items: Shortcut[] }[] = [
  {
    group: 'shortcuts.group.goto',
    items: [
      { id: 'home', label: 'common.home', keys: [`${mod}\``], alt: ['G', 'H'] },
      { id: 'calendar', label: 'common.calendar', keys: [`${mod}1`], alt: ['G', 'C'] },
      { id: 'inbox', label: 'common.inbox', keys: [`${mod}2`], alt: ['G', 'I'] },
      { id: 'tasks', label: 'common.tasks', keys: [`${mod}3`], alt: ['G', 'K'] },
      { id: 'today', label: 'shortcuts.today', keys: [`${mod}D`], alt: ['G', 'T'] },
      { id: 'settings', label: 'common.settings', keys: [`${mod},`], alt: ['G', 'S'] },
      { id: 'back', label: 'common.back', keys: [`${mod}[`] },
      { id: 'forward', label: 'common.forward', keys: [`${mod}]`] },
    ],
  },
  {
    group: 'shortcuts.group.app',
    items: [
      { id: 'search', label: 'shortcuts.search', keys: [`${mod}K`] },
      { id: 'sidebar', label: 'palette.toggleSidebar', keys: [`${mod}\\`] },
      { id: 'pane', label: 'shortcuts.pane', keys: ['Esc'] },
      { id: 'shortcuts', label: 'nav.keyboardShortcuts', keys: [`${mod}/`] },
    ],
  },
  {
    group: 'shortcuts.group.note',
    items: [
      { id: 'blocks', label: 'shortcuts.blocks', keys: ['/'] },
      { id: 'mention', label: 'shortcuts.mention', keys: ['@'] },
      { id: 'select', label: 'shortcuts.select', keys: ['Esc'] },
      { id: 'indent', label: 'shortcuts.indent', keys: ['Tab'] },
      { id: 'outdent', label: 'shortcuts.outdent', keys: ['⇧Tab'] },
      { id: 'bold', label: 'shortcuts.bold', keys: [`${mod}B`, `${mod}I`, `${mod}U`] },
    ],
  },
]

/** The keys of a shortcut by id, for hints next to what it opens. */
export const keysOf = (id: string) => SHORTCUTS.flatMap((g) => g.items).find((s) => s.id === id)?.keys.join(' ') ?? ''

const typing = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]')

/** A dialog, menu or the palette is open: plain-letter sequences stay out of its way. */
const overlayOpen = () => ui.paletteOpen || ui.captureOpen || ui.passwordOpen || !!document.querySelector('[role=dialog], [role=menu], [data-overlay]')

let pendingG = 0

function onKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || !workspace.ready) return
  const command = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (command && !event.altKey && !event.shiftKey) {
    // ⌘` by the key's place (above Tab), or by what it types on layouts that put ` elsewhere.
    const code = event.key === '`' ? 'Backquote' : event.code
    const run = ({ Backquote: GO.home.run, Digit1: GO.calendar.run, Digit2: GO.inbox.run, Digit3: GO.tasks.run, KeyD: GO.today.run, Backslash: toggleSidebar, Slash: () => (ui.shortcutsOpen = !ui.shortcutsOpen) } as Record<string, () => unknown>)[code]
    if (!run) return
    event.preventDefault()
    void run()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || overlayOpen()) return
  // Esc while typing stays with the editor (it selects blocks there).
  if (event.key === 'Escape' && paneObjectId.value) {
    event.preventDefault()
    void closePane()
    return
  }
  const key = event.key.toLowerCase()
  if (key === 'g' && !event.shiftKey) {
    pendingG = Date.now()
    return
  }
  if (Date.now() - pendingG > 1200) return
  pendingG = 0
  const run = ({ h: GO.home.run, t: GO.today.run, i: GO.inbox.run, c: GO.calendar.run, k: GO.tasks.run, s: () => router.push('/settings') } as Record<string, () => unknown>)[key]
  if (!run) return
  event.preventDefault()
  void run()
}

export function toggleSidebar() {
  ui.sidebarCollapsed = !ui.sidebarCollapsed
}

export function installShortcuts() {
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
