<script setup lang="ts">
// A dashboard: tabs, each a grid of tiles (core dashboard.ts). The tiles live in the dashboard's
// Y.Doc; this component reads them on every change and writes through the dashboard functions, so
// edits from other devices merge in while it is open. The grid has 12 columns when there is room
// and stacks the tiles in one column when not (a phone, the side pane). Tiles fall up until they
// meet another; one that fits its height to what it holds is measured here and sized in rows.
// Drag a tile by its handle (top middle) and resize it by its corner; ⌘Z undoes this device's
// changes to the grid (text tiles undo in their own editor).
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import {
  DASHBOARD_FIELD,
  GRID_COLUMNS,
  GRID_ROW,
  TILE_VIEWS,
  addTab,
  addTiles,
  freeSpot,
  layoutHeight,
  layoutTiles,
  moveTab,
  readDashboard,
  readingOrder,
  removeFromDashboard,
  renameTab,
  tileTextField,
  updateDashboard,
  type Box,
  type DashboardTab,
  type DashboardTile,
  type Id,
  type NewTile,
  type ObjectSummary,
  type TilePatch,
  type TileView,
} from '@vasta/core'
import { Y, readFragment, writeFragment } from '@vasta/editor-schema/yjs'
import { api } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import { openObject } from '../../lib/open.ts'
import { confirmDialog, openMenuAt, promptDialog, type MenuItem } from '../../lib/overlays.ts'
import { lastError, primeFromObject, primeSummaries, systemType, typesById, useSummaries } from '../../lib/state.ts'
import AppIcon from '../AppIcon.vue'
import ObjectPicker from '../ObjectPicker.vue'
import PopoverMenu from '../PopoverMenu.vue'
import DashboardTileView from './DashboardTile.vue'

const props = defineProps<{ doc: Y.Doc; dashboardId: Id; readonly?: boolean; /** Fill the space given and scroll inside it (its own page). */ fill?: boolean }>()

/** This page's writes, for undo. */
const LOCAL = Symbol('dashboard')
/** Space between tiles, in pixels (half of it on each side of a tile). */
const GAP = 12
/** Narrower than this, tiles stack in one column. */
const STACK_BELOW = 640
const VIEW_LABELS: Record<TileView, Parameters<typeof t>[0]> = { card: 'whiteboard.view.card', compact: 'whiteboard.view.compact', embed: 'whiteboard.view.embed', properties: 'whiteboard.view.properties' }

// Tabs and tiles ---------------------------------------------------------------------

const data = shallowRef(readDashboard(props.doc))
let frame = 0
const refresh = () => {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => (data.value = readDashboard(props.doc)))
}
/** This page's own writes show at once. */
const now = () => {
  cancelAnimationFrame(frame)
  data.value = readDashboard(props.doc)
}
const map = props.doc.getMap(DASHBOARD_FIELD)
map.observeDeep(refresh)
const undo = new Y.UndoManager(map, { trackedOrigins: new Set([LOCAL]), captureTimeout: 300 })
onBeforeUnmount(() => {
  map.unobserveDeep(refresh)
  cancelAnimationFrame(frame)
  undo.destroy()
})

const add = (tiles: NewTile[]) => {
  const ids = addTiles(props.doc, tiles, LOCAL)
  now()
  return ids
}
const update = (patches: Record<Id, TilePatch | Partial<DashboardTab>>) => (updateDashboard(props.doc, patches, LOCAL), now())
const remove = (ids: Id[]) => (removeFromDashboard(props.doc, ids, LOCAL), now())

const TAB_KEY = `vasta.dashboard-tab.${props.dashboardId}`
const activeTabId = ref(read(TAB_KEY) ?? '')
watch(activeTabId, (id) => write(TAB_KEY, id))
function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {}
}
const tabs = computed(() => data.value.tabs)
const tab = computed(() => tabs.value.find((t) => t.id === activeTabId.value) ?? tabs.value[0]!)
const tiles = computed(() => data.value.tiles.filter((tile) => tile.tab === tab.value.id))
const tabLabel = (item: DashboardTab) => item.title?.trim() || (tabs.value.length === 1 || item.id === tabs.value[0]!.id ? t('dashboard.firstTab') : t('dashboard.untitledTab'))

const objectIds = computed(() => [...new Set(data.value.tiles.flatMap((tile) => (tile.kind === 'object' ? [tile.objectId] : [])))])
const summaries = useSummaries(objectIds)
const summaryById = computed(() => new Map(summaries.value.map((s) => [s.id, s])))

// Grid -------------------------------------------------------------------------------

const scroller = ref<HTMLElement | null>(null)
const grid = ref<HTMLElement | null>(null)
const width = ref(0)
let gridObserver: ResizeObserver | undefined
onMounted(() => {
  gridObserver = new ResizeObserver(() => (width.value = grid.value?.clientWidth ?? 0))
  if (grid.value) gridObserver.observe(grid.value)
  width.value = grid.value?.clientWidth ?? 0
  // Tiles move smoothly once they are in place, not from nowhere as the page opens.
  setTimeout(() => (settled.value = true), 300)
})
onBeforeUnmount(() => gridObserver?.disconnect())
const settled = ref(false)
const stacked = computed(() => width.value > 0 && width.value < STACK_BELOW)
const columns = computed(() => (stacked.value ? 1 : GRID_COLUMNS))
const columnWidth = computed(() => width.value / columns.value)

/** Heights (pixels) of tiles that fit what they hold, as measured here. */
const measured = reactive(new Map<Id, number>())
const rowsFor = (px: number) => Math.max(2, Math.ceil((px + GAP) / GRID_ROW))
const isAuto = (tile: DashboardTile) => !!tile.auto
function measuredRows(except?: Id) {
  const heights = new Map<Id, number>()
  for (const tile of tiles.value) {
    const px = measured.get(tile.id)
    if (tile.auto && px !== undefined && tile.id !== except) heights.set(tile.id, rowsFor(px))
  }
  return heights
}

interface Drag {
  id: Id
  mode: 'move' | 'resize'
  /** The grid place it would take (columns and rows). */
  x: number
  y: number
  w: number
  h: number
  /** Where the pointer took it, from the grid's corner, and its size there (pixels). */
  left: number
  top: number
  /** The pointer's offset from the tile's corner (move), or the start of a resize. */
  grabX: number
  grabY: number
  startW: number
  startH: number
  /** A resize changed the height (the tile stops fitting what it holds). */
  sized: boolean
  moved: boolean
}
const drag = ref<Drag | null>(null)

/** The tiles' places in the 12-column grid (with the one being dragged where it would go). */
const wideLayout = computed(() => {
  const d = drag.value
  const list = tiles.value.map((tile) => (d && d.id === tile.id ? { id: tile.id, x: d.x, y: d.y, w: d.w, h: d.h } : tile))
  return layoutTiles(list, { heights: measuredRows(d?.mode === 'resize' ? d.id : undefined), first: d?.id })
})
/** Where tiles show: the wide layout, or one column in its reading order. */
const layout = computed<Map<Id, Box>>(() => {
  if (!stacked.value) return wideLayout.value
  const heights = measuredRows()
  const stack = new Map<Id, Box>()
  let y = 0
  const byId = new Map(tiles.value.map((tile) => [tile.id, tile]))
  for (const id of readingOrder(wideLayout.value)) {
    const h = heights.get(id) ?? Math.max(2, byId.get(id)!.h)
    stack.set(id, { x: 0, y, w: 1, h })
    y += h
  }
  return stack
})
const gridHeight = computed(() => layoutHeight(layout.value) * GRID_ROW)

function boxStyle(box: Box) {
  return { left: `${box.x * columnWidth.value}px`, top: `${box.y * GRID_ROW}px`, width: `${box.w * columnWidth.value}px`, height: `${box.h * GRID_ROW}px` }
}
function tileStyle(tile: DashboardTile) {
  const d = drag.value
  if (d?.id === tile.id && d.mode === 'move') {
    const box = layout.value.get(tile.id)!
    return { left: `${d.left}px`, top: `${d.top}px`, width: `${box.w * columnWidth.value}px`, height: `${box.h * GRID_ROW}px` }
  }
  const box = layout.value.get(tile.id)
  return box ? boxStyle(box) : { display: 'none' }
}

// Dragging and resizing ------------------------------------------------------------

const gridPoint = (event: PointerEvent) => {
  const rect = grid.value!.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function startMove(tile: DashboardTile, event: PointerEvent) {
  if (props.readonly || stacked.value || event.button !== 0) return
  const box = layout.value.get(tile.id)
  if (!box) return
  const p = gridPoint(event)
  const left = box.x * columnWidth.value
  const top = box.y * GRID_ROW
  drag.value = { id: tile.id, mode: 'move', ...box, left, top, grabX: p.x - left, grabY: p.y - top, startW: 0, startH: 0, sized: false, moved: false }
  listen()
}

function startResize(tile: DashboardTile, event: PointerEvent) {
  if (props.readonly || stacked.value || event.button !== 0) return
  const box = layout.value.get(tile.id)
  if (!box) return
  const p = gridPoint(event)
  drag.value = { id: tile.id, mode: 'resize', ...box, left: 0, top: 0, grabX: p.x, grabY: p.y, startW: box.w, startH: box.h, sized: false, moved: false }
  listen()
}

function listen() {
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
}
function unlisten() {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
  window.removeEventListener('pointercancel', onCancel)
}
onBeforeUnmount(unlisten)

function onMove(event: PointerEvent) {
  const d = drag.value
  if (!d) return
  const p = gridPoint(event)
  d.moved = true
  if (d.mode === 'move') {
    d.left = p.x - d.grabX
    d.top = p.y - d.grabY
    d.x = Math.min(GRID_COLUMNS - d.w, Math.max(0, Math.round(d.left / columnWidth.value)))
    d.y = Math.max(0, Math.round(d.top / GRID_ROW))
  } else {
    d.w = Math.min(GRID_COLUMNS - d.x, Math.max(1, d.startW + Math.round((p.x - d.grabX) / columnWidth.value)))
    const h = Math.max(2, d.startH + Math.round((p.y - d.grabY) / GRID_ROW))
    if (h !== d.startH) d.sized = true
    if (d.sized) d.h = h
  }
  edgeScroll(event)
}

/** Near the top or bottom of the page, it scrolls while a tile is dragged. */
function edgeScroll(event: PointerEvent) {
  const el = props.fill ? scroller.value : grid.value?.closest('main')
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (event.clientY > rect.bottom - 48) el.scrollBy(0, 14)
  else if (event.clientY < rect.top + 48) el.scrollBy(0, -14)
}

function onUp() {
  const d = drag.value
  unlisten()
  if (!d) return
  if (d.moved) {
    const placed = wideLayout.value
    const patches: Record<Id, TilePatch> = {}
    for (const tile of tiles.value) {
      const box = placed.get(tile.id)
      if (!box) continue
      const patch: TilePatch = {}
      if (box.x !== tile.x) patch.x = box.x
      if (box.y !== tile.y) patch.y = box.y
      if (tile.id === d.id && d.mode === 'resize') {
        if (box.w !== tile.w) patch.w = box.w
        if (d.sized) Object.assign(patch, { h: box.h, auto: undefined })
      }
      if (Object.keys(patch).length) patches[tile.id] = patch
    }
    update(patches)
  }
  drag.value = null
}
function onCancel() {
  unlisten()
  drag.value = null
}

// Adding ----------------------------------------------------------------------------

/** Defaults of each kind: columns, rows, and whether it fits what it holds. */
const SIZES = {
  text: { w: 4, h: 12, auto: true },
  card: { w: 3, h: 24 },
  compact: { w: 3, h: 6 },
  properties: { w: 4, h: 18 },
  embed: { w: 6, h: 36 },
  query: { w: 6, h: 40 },
  daily: { w: 6, h: 40, auto: true },
  habits: { w: 4, h: 20, auto: true },
  agenda: { w: 4, h: 20, auto: true },
  inbox: { w: 4, h: 20, auto: true },
} as const

type Unplaced = NewTile extends infer T ? (T extends unknown ? Omit<T, 'x' | 'y' | 'tab'> : never) : never

/** A new tile in the first free spot of the tab (or where it was dropped). */
function place(tile: Unplaced, at?: { x: number; y: number }): Id {
  const spot = at ?? freeSpot(layoutTiles(tiles.value, { heights: measuredRows() }), tile.w, tile.h)
  return add([{ ...tile, ...spot, tab: tab.value.id } as NewTile])[0]!
}

function objectTile(object: Pick<ObjectSummary, 'id' | 'typeId' | 'media'>, at?: { x: number; y: number }) {
  const system = typesById.value.get(object.typeId)?.system
  const view: TileView = system === 'query' || (system === 'image' && object.media) ? 'embed' : 'card'
  const size = system === 'query' ? SIZES.query : view === 'embed' ? SIZES.embed : SIZES.card
  place({ kind: 'object', objectId: object.id, view, ...size }, at)
}

const addButton = ref<HTMLElement | null>(null)
const pickerOpen = ref(false)
async function focusText(id: Id) {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  grid.value?.querySelector<HTMLElement>(`[data-tile="${id}"] .ProseMirror`)?.focus()
}

function addMenu() {
  const rect = addButton.value!.getBoundingClientRect()
  const items: MenuItem[] = [
    { label: t('dashboard.add.text'), icon: 'ph:text-aa', run: () => void focusText(place({ kind: 'text', ...SIZES.text })) },
    { label: t('dashboard.add.object'), icon: 'ph:cube', run: () => void nextTick(() => (pickerOpen.value = true)) },
    { label: t('dashboard.add.query'), icon: 'ph:funnel', run: newQuery },
    { kind: 'separator' },
    { label: t('dashboard.tile.daily'), icon: 'ph:calendar-check', run: () => place({ kind: 'daily', ...SIZES.daily }) },
    { label: t('dashboard.tile.agenda'), icon: 'ph:clock', run: () => place({ kind: 'agenda', ...SIZES.agenda }) },
    { label: t('common.inbox'), icon: 'ph:tray', run: () => place({ kind: 'inbox', ...SIZES.inbox }) },
    ...(systemType('habit') ? [{ label: t('builtin.type.habit.other'), icon: 'ph:target', run: () => place({ kind: 'habits', ...SIZES.habits }) }] : []),
  ]
  openMenuAt(rect.right - 224, rect.bottom + 4, items)
}

function picked(object: ObjectSummary) {
  pickerOpen.value = false
  primeSummaries([object])
  objectTile(object)
}
async function createdPage(title: string) {
  pickerOpen.value = false
  const type = systemType('page')
  if (!type) return
  try {
    const object = await api.createObject({ typeId: type.id, title })
    place({ kind: 'object', objectId: object.id, view: 'embed', ...SIZES.embed })
  } catch (error) {
    lastError.value = (error as Error).message
  }
}
async function newQuery() {
  const type = systemType('query')
  if (!type) return
  const title = await promptDialog({ title: t('dashboard.add.query'), placeholder: t('dashboard.queryPlaceholder'), confirmLabel: t('common.create'), optional: true })
  if (title === null) return
  try {
    const object = await api.createObject({ typeId: type.id, title: title.trim() })
    primeFromObject(object)
    place({ kind: 'object', objectId: object.id, view: 'embed', ...SIZES.query })
  } catch (error) {
    lastError.value = (error as Error).message
  }
}

// A link to an object dropped on the grid (from the sidebar, a list, another page).
function linkedObject(text: string): Id | null {
  const first = text.trim().split('\n')[0]!
  if (!/^(https?:\/\/\S+|\/o\/\S+)$/.test(first)) return null
  try {
    const url = new URL(first, location.href)
    const match = /^\/o\/([^/]+)$/.exec(url.pathname)
    if (match && url.origin === location.origin) return decodeURIComponent(match[1]!)
  } catch {}
  return null
}
function onDragOver(event: DragEvent) {
  // A file from Finder also lists text/uri-list; it is not a link, so take neither it nor its cursor.
  if (props.readonly || !event.dataTransfer?.types.includes('text/uri-list') || event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
}
async function onDrop(event: DragEvent) {
  const transfer = event.dataTransfer
  const id = transfer && (linkedObject(transfer.getData('text/uri-list')) ?? linkedObject(transfer.getData('text/plain')))
  if (!id || id === props.dashboardId || props.readonly) return
  event.preventDefault()
  const object = await api.object(id).catch(() => undefined)
  if (!object) return
  primeFromObject(object)
  const rect = grid.value!.getBoundingClientRect()
  const at = stacked.value ? undefined : { x: Math.min(GRID_COLUMNS - SIZES.card.w, Math.max(0, Math.floor((event.clientX - rect.left) / columnWidth.value))), y: Math.max(0, Math.floor((event.clientY - rect.top) / GRID_ROW)) }
  objectTile(object, at)
}

// A tile's menu ------------------------------------------------------------------------

function tileMenu(tile: DashboardTile, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect()
  const box = layout.value.get(tile.id)
  const items: MenuItem[] = []
  if (tile.kind === 'object') {
    items.push({
      kind: 'submenu',
      label: t('dashboard.view'),
      icon: 'ph:eye',
      items: TILE_VIEWS.map((view) => ({ label: t(VIEW_LABELS[view]), checked: (tile.view ?? 'card') === view, run: () => setView(tile, view) })),
    })
    items.push({ label: t('common.open'), icon: 'ph:arrow-up-right', run: () => void openObject(tile.objectId) })
  }
  items.push({
    label: t('dashboard.fitHeight'),
    icon: 'ph:arrows-vertical',
    checked: !!tile.auto,
    // Turned off, it keeps the height it has now.
    run: () => update({ [tile.id]: tile.auto ? { auto: undefined, h: box?.h ?? tile.h } : { auto: true } }),
  })
  items.push({ label: t('dashboard.noFrame'), icon: 'ph:selection', checked: !!tile.bare, run: () => update({ [tile.id]: { bare: tile.bare ? undefined : true } }) })
  items.push({ kind: 'colors', label: t('dashboard.color'), sample: 'background', current: tile.color ?? null, pick: (color) => update({ [tile.id]: { color: color ?? undefined } }) })
  items.push({ kind: 'separator' })
  items.push({ label: t('dashboard.duplicate'), icon: 'ph:copy', run: () => duplicate(tile) })
  const others = tabs.value.filter((item) => item.id !== tab.value.id)
  if (others.length) items.push({ kind: 'submenu', label: t('dashboard.moveToTab'), icon: 'ph:arrow-square-right', items: others.map((item) => ({ label: tabLabel(item), run: () => moveToTab(tile, item.id) })) })
  items.push({ label: t('dashboard.removeTile'), icon: 'ph:trash', danger: true, run: () => remove([tile.id]) })
  openMenuAt(rect.right - 224, rect.bottom + 4, items)
}

/** Another view, at its usual size (a query's results want more room than its card). */
function setView(tile: DashboardTile & { kind: 'object' }, view: TileView) {
  const system = typesById.value.get(summaryById.value.get(tile.objectId)?.typeId ?? '')?.system
  const size = view === 'embed' && system === 'query' ? SIZES.query : SIZES[view]
  update({ [tile.id]: { view: view === 'card' ? undefined : view, w: size.w, h: size.h, auto: undefined } })
}

function duplicate(tile: DashboardTile) {
  const { id: _id, ...copy } = tile
  const box = layout.value.get(tile.id)
  const [id] = add([{ ...copy, y: (box?.y ?? tile.y) + (box?.h ?? tile.h) } as NewTile])
  if (tile.kind === 'text') writeFragment(props.doc, tileTextField(id!), readFragment(props.doc, tileTextField(tile.id)))
}

function moveToTab(tile: DashboardTile, tabId: Id) {
  const inTab = data.value.tiles.filter((other) => other.tab === tabId)
  const bottom = layoutHeight(layoutTiles(inTab))
  update({ [tile.id]: { tab: tabId, y: bottom } })
}

// Tabs ----------------------------------------------------------------------------------

async function newTab() {
  const title = await promptDialog({ title: t('dashboard.newTab'), placeholder: t('dashboard.tabPlaceholder'), confirmLabel: t('common.create'), optional: true })
  if (title === null) return
  activeTabId.value = addTab(props.doc, title.trim() || undefined, LOCAL)
  now()
}

async function renameTabFlow(item: DashboardTab) {
  if (props.readonly) return
  const title = await promptDialog({ title: t('dashboard.renameTab'), value: item.title ?? '', placeholder: tabLabel(item), confirmLabel: t('common.save'), optional: true })
  if (title === null) return
  renameTab(props.doc, item.id, title.trim() || undefined, LOCAL)
  now()
}

async function deleteTab(item: DashboardTab) {
  const count = data.value.tiles.filter((tile) => tile.tab === item.id).length
  if (count && !(await confirmDialog({ title: t('dashboard.deleteTabTitle', { tab: tabLabel(item) }), message: t('dashboard.deleteTabMessage', { count }), confirmLabel: t('common.delete'), danger: true }))) return
  remove([item.id])
}

function tabMenu(item: DashboardTab, event: MouseEvent) {
  if (props.readonly) return
  event.preventDefault()
  const index = tabs.value.indexOf(item)
  openMenuAt(event.clientX, event.clientY, [
    { label: t('dashboard.renameTab'), icon: 'ph:pencil-simple', run: () => renameTabFlow(item) },
    { label: t('dashboard.moveLeft'), icon: 'ph:arrow-left', disabled: index <= 0, run: () => (moveTab(props.doc, item.id, -1, LOCAL), now()) },
    { label: t('dashboard.moveRight'), icon: 'ph:arrow-right', disabled: index >= tabs.value.length - 1, run: () => (moveTab(props.doc, item.id, 1, LOCAL), now()) },
    { kind: 'separator' },
    { label: t('dashboard.deleteTab'), icon: 'ph:trash', danger: true, disabled: tabs.value.length < 2, run: () => deleteTab(item) },
  ])
}

// Undo ----------------------------------------------------------------------------------

const typing = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]')
function onKey(event: KeyboardEvent) {
  if (props.readonly || event.defaultPrevented || typing(event.target) || document.querySelector('[role=dialog], [role=menu]')) return
  const command = event.metaKey || event.ctrlKey
  if (!command || event.altKey || event.key.toLowerCase() !== 'z' && event.key.toLowerCase() !== 'y') return
  event.preventDefault()
  if (event.key.toLowerCase() === 'y' || event.shiftKey) undo.redo()
  else undo.undo()
  now()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="dashboard flex flex-col" :class="fill ? 'h-full' : ''" @dragover="onDragOver" @drop="onDrop">
    <!-- Tabs, and what to add -->
    <div class="flex h-11 shrink-0 items-center gap-1 px-3 md:px-5" :class="fill ? 'border-b border-line' : ''">
      <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist">
        <button
          v-for="item in tabs"
          :key="item.id"
          role="tab"
          :aria-selected="item.id === tab.id"
          class="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm max-md:py-1.5"
          :class="item.id === tab.id ? 'bg-hover font-medium text-ink' : 'text-ink-soft hover:bg-hover hover:text-ink'"
          @click="activeTabId = item.id"
          @dblclick="renameTabFlow(item)"
          @contextmenu="tabMenu(item, $event)"
        >
          <AppIcon v-if="item.icon" :fallback="item.icon" :size="14" />{{ tabLabel(item) }}
        </button>
        <button v-if="!readonly" class="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-ink-faint hover:bg-hover hover:text-ink" :title="t('dashboard.newTab')" :aria-label="t('dashboard.newTab')" @click="newTab">
          <AppIcon fallback="ph:plus" :size="14" />
        </button>
      </div>
      <button v-if="!readonly" ref="addButton" class="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm text-ink-soft ring-1 ring-line hover:bg-hover hover:text-ink" @click="addMenu">
        <AppIcon fallback="ph:plus" :size="15" /><span class="max-sm:hidden">{{ t('dashboard.addTile') }}</span>
      </button>
    </div>
    <PopoverMenu v-model:open="pickerOpen" :anchor="addButton" placement="bottom-end" width="20rem">
      <div @keydown.stop>
        <ObjectPicker :exclude="[dashboardId]" :create-label="t('whiteboard.newPage')" @pick="picked" @create="createdPage" />
      </div>
    </PopoverMenu>

    <div ref="scroller" class="min-h-0 flex-1" :class="fill ? 'overflow-y-auto' : ''">
      <div class="mx-auto max-w-[1600px] px-1.5 pb-24 pt-1.5 md:px-3.5">
        <div ref="grid" class="relative" :style="{ height: `${gridHeight}px` }">
          <!-- Where the tile being dragged would go -->
          <div v-if="drag?.mode === 'move' && layout.get(drag.id)" class="pointer-events-none absolute p-1.5 transition-all duration-150" :style="boxStyle(layout.get(drag.id)!)">
            <div class="h-full rounded-xl border-2 border-dashed border-accent/40 bg-accent/5" />
          </div>
          <div
            v-for="tile in tiles"
            :key="tile.id"
            class="absolute p-1.5"
            :class="drag?.id === tile.id ? 'z-20' : settled ? 'transition-[left,top,width,height] duration-150' : ''"
            :style="tileStyle(tile)"
          >
            <DashboardTileView
              :tile="tile"
              :doc="doc"
              :dashboard-id="dashboardId"
              :summary="tile.kind === 'object' ? summaryById.get(tile.objectId) : undefined"
              :type="tile.kind === 'object' ? typesById.get(summaryById.get(tile.objectId)?.typeId ?? '') : undefined"
              :auto="isAuto(tile)"
              :readonly="readonly"
              :movable="!stacked"
              :active="drag?.id === tile.id"
              :class="drag?.id === tile.id && drag.mode === 'move' ? 'opacity-90 shadow-2xl' : ''"
              @grip="startMove(tile, $event)"
              @resize="startResize(tile, $event)"
              @menu="tileMenu(tile, $event)"
              @measure="measured.set(tile.id, $event)"
            />
          </div>
        </div>

        <!-- An empty tab -->
        <div v-if="!tiles.length" class="mx-auto max-w-md px-6 py-16 text-center">
          <AppIcon fallback="ph:squares-four" :size="32" class="mx-auto text-ink-faint" />
          <p class="mt-3 text-sm text-ink-soft">{{ readonly ? t('dashboard.emptyReadonly') : t('dashboard.empty') }}</p>
          <div v-if="!readonly" class="mt-4 flex flex-wrap justify-center gap-2 text-sm">
            <button class="flex items-center gap-1.5 rounded-lg px-3 py-1.5 ring-1 ring-line hover:bg-hover" @click="focusText(place({ kind: 'text', ...SIZES.text }))"><AppIcon fallback="ph:text-aa" /> {{ t('dashboard.add.text') }}</button>
            <button class="flex items-center gap-1.5 rounded-lg px-3 py-1.5 ring-1 ring-line hover:bg-hover" @click="pickerOpen = true"><AppIcon fallback="ph:cube" /> {{ t('dashboard.add.object') }}</button>
            <button class="flex items-center gap-1.5 rounded-lg px-3 py-1.5 ring-1 ring-line hover:bg-hover" @click="newQuery"><AppIcon fallback="ph:funnel" /> {{ t('dashboard.add.query') }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
