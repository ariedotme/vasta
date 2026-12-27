// App-wide state: the open space, its types, and a cache of object summaries shared by
// mentions, embeds, relations and tags so a renamed object updates everywhere.
import { computed, reactive, ref, watch, type Ref } from 'vue'
import type { Id, ObjectRecord, ObjectSummary, ObjectType, Space, SystemTypeKey } from '@vasta/core'
import { docToPlainText } from '@vasta/core'
import { api } from './api.ts'
import { t } from './i18n.ts'

export const workspace = reactive({
  space: null as Space | null,
  /** Every space the user is a member of. */
  spaces: [] as Space[],
  types: [] as ObjectType[],
  counts: {} as Record<Id, number>,
  /** Entries in the space's trash (deleted types, and objects deleted on their own). */
  trash: 0,
  ready: false,
  error: '' as string,
})

export const typesById = computed(() => new Map(workspace.types.map((t) => [t.id, t])))

export const systemType = (key: SystemTypeKey) => workspace.types.find((t) => t.system === key)

const SPACE_KEY = 'vasta.space'

function rememberSpace(id: Id) {
  try {
    localStorage.setItem(SPACE_KEY, id)
  } catch {}
}

export async function loadWorkspace(spaceId?: Id) {
  try {
    const spaces = await api.spaces()
    let stored: string | null = null
    try {
      stored = localStorage.getItem(SPACE_KEY)
    } catch {}
    const id = spaceId ?? (spaces.some((s) => s.id === stored) ? stored : spaces[0]?.id)
    if (!id) {
      workspace.error = t('errors.noSpaceFound')
      return
    }
    const bundle = await api.space(id)
    // The other side of relations is per space: another space's lists would only be fetched again.
    if (workspace.space && workspace.space.id !== id) forgetReferrers()
    workspace.spaces = spaces
    workspace.space = bundle.space
    workspace.types = bundle.types
    workspace.counts = bundle.counts
    workspace.trash = bundle.trash
    workspace.ready = true
    rememberSpace(id)
  } catch (error) {
    workspace.error = t('errors.cannotReachServer', { message: (error as Error).message })
  }
}

/** Forget everything loaded for the previous user (after logging out). */
export function resetWorkspace() {
  Object.assign(workspace, { space: null, spaces: [], types: [], counts: {}, trash: 0, ready: false, error: '' })
  summaries.clear()
  pending.clear()
  forgetReferrers()
}

export async function refreshCounts() {
  if (!workspace.space) return
  const bundle = await api.space(workspace.space.id)
  workspace.counts = bundle.counts
  workspace.trash = bundle.trash
}

/** Reload the list of spaces and the open one (renamed, its sidebar changed, joined or left elsewhere). */
export async function refreshSpaces() {
  try {
    const spaces = await api.spaces()
    workspace.spaces = spaces
    const current = spaces.find((s) => s.id === workspace.space?.id)
    if (current) workspace.space = current
    else if (workspace.space) await loadWorkspace()
  } catch {}
}

/**
 * Types edited here and not saved yet (a view's settings wait a moment before they are saved): a
 * reload of the stored copy meanwhile must not undo the edit. The editor clears its entry when the
 * save answers.
 */
export const unsavedTypes = new Map<Id, ObjectType>()

/** Put a changed type in the open space's list; one moved to the trash leaves it, one of another space (a live change) is not its. */
export function replaceType(type: ObjectType) {
  if (type.spaceId !== workspace.space?.id) return
  const unsaved = unsavedTypes.get(type.id)
  if (unsaved && unsaved !== type) return
  const index = workspace.types.findIndex((t) => t.id === type.id)
  if (type.deletedAt) {
    if (index >= 0) workspace.types.splice(index, 1)
  } else if (index >= 0) workspace.types[index] = type
  else workspace.types.push(type)
}

// ---------------------------------------------------------------------------
// Object summaries

const summaries = reactive(new Map<Id, ObjectSummary>())
const pending = new Set<Id>()
/** Ids of the pending batch asked for with `refresh`: only those may be dropped when not sent. */
const refreshing = new Set<Id>()
let flushTimer: ReturnType<typeof setTimeout> | undefined

export function primeSummaries(list: ObjectSummary[]) {
  for (const summary of list) summaries.set(summary.id, summary)
}

/** Keep the cache in step after an object is saved from its page. */
export function primeFromObject(object: ObjectRecord) {
  const { content, ...rest } = object
  const preview = Object.values(content).map(docToPlainText).join('\n').slice(0, 280)
  summaries.set(object.id, { ...rest, preview })
}

export function forgetSummary(id: Id) {
  summaries.delete(id)
}

/**
 * Request summaries for ids not in the cache; batched into one request per tick. `refresh`: fetch
 * them even when cached, keeping the cached one until the new one comes (an object changed
 * elsewhere), so what shows it is not torn down and rebuilt in between.
 */
export function requestSummaries(ids: Id[], refresh = false) {
  for (const id of ids) {
    if (refresh) refreshing.add(id)
    if (refresh || !summaries.has(id)) pending.add(id)
  }
  if (!pending.size || flushTimer) return
  flushTimer = setTimeout(async () => {
    flushTimer = undefined
    const batch = [...pending]
    const refreshed = [...refreshing]
    pending.clear()
    refreshing.clear()
    try {
      const fresh = await api.summaries(batch)
      primeSummaries(fresh)
      // Refreshed but not sent (deleted, or no longer shared): drop the cached one. Others were not
      // cached when asked for, so one cached since was primed meanwhile and stays.
      const sent = new Set(fresh.map((summary) => summary.id))
      for (const id of refreshed) if (!sent.has(id)) summaries.delete(id)
    } catch {}
  }, 10)
}

/** The cached summary, without fetching a missing one. */
export const cachedSummary = (id: Id): ObjectSummary | undefined => summaries.get(id)

export function summaryOf(id: Id): ObjectSummary | undefined {
  requestSummaries([id])
  return summaries.get(id)
}

// The other side of relations, for formulas that read it (`{Tasks}` on a project): per object and
// relation property, the objects pointing there. Asked for in batches like summaries; anything
// changing may change them, so a change refreshes the cached ones (refreshReferrers).
const referrerLists = reactive(new Map<string, ObjectSummary[]>())
const pendingReferrers = new Set<string>()
let referrersTimer: ReturnType<typeof setTimeout> | undefined
const referrerKey = (id: Id, relation: Id) => `${id} ${relation}`
// Bumped when the lists are forgotten, so an answer still on its way for the old ones is dropped.
let referrersGeneration = 0

/** Forget the cached lists and those waiting to be asked for (another space, or logged out). */
function forgetReferrers() {
  referrersGeneration++
  clearTimeout(referrersTimer)
  referrersTimer = undefined
  pendingReferrers.clear()
  referrerLists.clear()
}

function requestReferrers(keys: Iterable<string>) {
  for (const key of keys) pendingReferrers.add(key)
  if (!pendingReferrers.size || referrersTimer) return
  referrersTimer = setTimeout(async () => {
    referrersTimer = undefined
    const generation = referrersGeneration
    const batch = [...pendingReferrers]
    pendingReferrers.clear()
    const ids = new Set<Id>()
    const relations = new Set<Id>()
    for (const key of batch) {
      const [id, relation] = key.split(' ') as [Id, Id]
      ids.add(id)
      relations.add(relation)
    }
    try {
      const found = new Map<string, ObjectSummary[]>(batch.map((key) => [key, []]))
      for (let i = 0, all = [...ids]; i < all.length; i += 200) {
        const answer = await api.referrers(all.slice(i, i + 200), [...relations])
        if (generation !== referrersGeneration) return
        for (const r of answer) found.get(referrerKey(r.toId, r.via))?.push(r.object)
      }
      for (const [key, list] of found) referrerLists.set(key, list)
      primeSummaries([...found.values()].flat())
    } catch {}
  }, 10)
}

/** The objects whose relation `relation` points to `id`; empty until loaded, then kept in step. */
export function referrersOf(id: Id, relation: Id): ObjectSummary[] {
  const key = referrerKey(id, relation)
  const list = referrerLists.get(key)
  if (!list) requestReferrers([key])
  return list ?? []
}

/** Ask again for every cached list (an object changed: it may point somewhere new, or be done now). */
export function refreshReferrers() {
  requestReferrers(referrerLists.keys())
}

export function useSummaries(ids: Ref<Id[]>) {
  watch(ids, (value) => requestSummaries(value), { immediate: true })
  return computed(() => ids.value.map((id) => summaries.get(id)).filter((s): s is ObjectSummary => !!s))
}

// ---------------------------------------------------------------------------
// UI flags shared across components

const SIDEBAR_KEY = 'vasta.sidebar-collapsed'
const CAPTURE_ASKS_KEY = 'vasta.capture-asks'

function readFlag(key: string) {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

export const ui = reactive({
  paletteOpen: false,
  passwordOpen: false,
  /** The quick capture dialog (the desktop app's global shortcut). */
  captureOpen: false,
  /** The sidebar drawer on phones. */
  sidebarOpen: false,
  /** A whiteboard fills the page (ObjectPage sets it): its zoom buttons have the corner the phone's New button takes. */
  whiteboardPage: false,
  /** A whiteboard is in full screen (ObjectPage sets it): the phone's bar is away. */
  whiteboardFull: false,
  /** The sidebar put away on wider screens (⌘\), remembered on this device. */
  sidebarCollapsed: readFlag(SIDEBAR_KEY),
  /** The keyboard shortcuts dialog (⌘/). */
  shortcutsOpen: false,
  /** The new object type dialog (create your own or pick from the catalog). */
  newTypeOpen: false,
  /** Quick capture asks a template's questions before it saves (Settings › Capture), on this device. */
  captureAsks: readFlag(CAPTURE_ASKS_KEY),
  captureDaily: readFlag('vasta.capture-daily'),
  captureInbox: readFlag('vasta.capture-inbox'),
})

watch(
  () => ui.sidebarCollapsed,
  (collapsed) => {
    try {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0')
    } catch {}
  }
)

for (const [flag, key] of [['captureDaily', 'vasta.capture-daily'], ['captureInbox', 'vasta.capture-inbox']] as const) {
  watch(() => ui[flag], (on) => {
    try { localStorage.setItem(key, on ? '1' : '0') } catch {}
  })
}

watch(
  () => ui.captureAsks,
  (on) => {
    try {
      localStorage.setItem(CAPTURE_ASKS_KEY, on ? '1' : '0')
    } catch {}
  }
)

export const lastError = ref('')

/** A short message with an optional action, such as Undo after a delete (shown by AppToast). */
export interface Notice {
  message: string
  action?: { label: string; run: () => unknown }
}

export const notice = ref<Notice | null>(null)
