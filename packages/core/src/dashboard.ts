// Dashboards: an object whose page is a grid of tiles in tabs. The tabs and tiles live in its Y.Doc,
// in the map DASHBOARD_FIELD, one entry per id, each a Y.Map of its fields (as a whiteboard's
// elements do), so two devices that move different tiles, or change different fields of one, both
// keep their change. A text tile's rich text is a fragment of its own (DASHBOARD_TEXT_PREFIX + id),
// edited by the usual editor.
//
// The grid has GRID_COLUMNS columns and rows of GRID_ROW pixels. A tile has a place (x, y in
// columns and rows) and a size (w, h); the layout lets tiles fall up until they meet another (as
// in a bento grid with gravity), so there are no holes, and a tile that fits its height to what it
// holds (`auto`) makes the column below it move like a masonry grid's. The stored places only
// order the tiles: layoutTiles turns them into the places shown.
//
// The object's `content[DASHBOARD_FIELD]` is derived (dashboardContent): the tabs as headings,
// object tiles as embeds and text tiles as their text, so search, backlinks and agents read a
// dashboard as they read a page.
import { DASHBOARD_FIELD, DASHBOARD_TEXT_PREFIX, Y, readFragment, type JsonDoc } from '@vasta/editor-schema/yjs'
import { newId } from './ids.ts'
import type { ColorName, Doc, DocNode, Id } from './model.ts'
import { rankBetween } from './rank.ts'

export { DASHBOARD_FIELD, DASHBOARD_TEXT_PREFIX }

/** Columns of the grid when it is wide enough; narrower, tiles stack in one column. */
export const GRID_COLUMNS = 12
/** Height of a row of the grid, in pixels (tiles are a whole number of rows tall). */
export const GRID_ROW = 10
/** The tab tiles belong to when the dashboard has no tab of its own yet. */
export const FIRST_TAB = 'main'

export interface DashboardTab {
  id: Id
  kind: 'tab'
  /** Order of the tabs (rank.ts). */
  rank: string
  title?: string
  /** An Iconify name (ph:…) shown before the title. */
  icon?: string
}

/** How an object tile shows its object (as a whiteboard card does). */
export const TILE_VIEWS = ['card', 'compact', 'embed', 'properties'] as const
export type TileView = (typeof TILE_VIEWS)[number]

/**
 * What a tile holds: an object of the space, text of its own, or one of the app's own panels
 * (today's daily note, today's habits, what is on today, the inbox).
 */
export const TILE_KINDS = ['object', 'text', 'daily', 'habits', 'agenda', 'inbox'] as const
export type TileKind = (typeof TILE_KINDS)[number]

interface TileBase {
  id: Id
  /** The tab it is in; a tile whose tab is gone shows in the first tab. */
  tab: Id
  /** Column (0-based) and row of its place, and its width (columns) and height (rows). */
  x: number
  y: number
  w: number
  h: number
  /** Its height follows what it holds (measured where it is shown) instead of `h`. */
  auto?: boolean
  /** A tint for its background. */
  color?: ColorName
  /** No frame or background (a heading over the grid). */
  bare?: boolean
}

export interface ObjectTile extends TileBase {
  kind: 'object'
  objectId: Id
  view?: TileView
  /** The properties (ids) a "properties" tile lists, in order. */
  fields?: string[]
}
export interface TextTile extends TileBase {
  kind: 'text'
}
export interface PanelTile extends TileBase {
  kind: 'daily' | 'habits' | 'agenda' | 'inbox'
}
export type DashboardTile = ObjectTile | TextTile | PanelTile

type Distribute<T> = T extends unknown ? Omit<T, 'id'> & { id?: Id } : never
/** A tile to add: its id is made when missing. */
export type NewTile = Distribute<DashboardTile>

type UnionKeys<T> = T extends unknown ? keyof T : never
type FieldOf<K extends PropertyKey> = DashboardTile extends infer E ? (E extends Record<K, infer V> ? V : E extends Partial<Record<K, infer V>> ? V : never) : never
/** What may change in a tile (its kind and id never do); undefined removes an optional field. */
export type TilePatch = { [K in Exclude<UnionKeys<DashboardTile>, 'id' | 'kind'>]?: FieldOf<K> | undefined }
export type TabPatch = Partial<Pick<DashboardTab, 'rank' | 'title' | 'icon'>>

type Shape = 'number' | 'string' | 'optional-string' | 'optional-boolean' | 'optional-strings'
const PLACED: Record<string, Shape> = { tab: 'string', x: 'number', y: 'number', w: 'number', h: 'number', auto: 'optional-boolean', color: 'optional-string', bare: 'optional-boolean' }
const FIELDS: Record<TileKind | 'tab', Record<string, Shape>> = {
  tab: { rank: 'string', title: 'optional-string', icon: 'optional-string' },
  object: { ...PLACED, objectId: 'string', view: 'optional-string', fields: 'optional-strings' },
  text: PLACED,
  daily: PLACED,
  habits: PLACED,
  agenda: PLACED,
  inbox: PLACED,
}
const CHOICES: Record<string, readonly string[]> = { view: TILE_VIEWS }

const fits = (shape: Shape, value: unknown) => {
  if (shape === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (shape === 'string') return typeof value === 'string'
  if (shape === 'optional-string') return value === undefined || typeof value === 'string'
  if (shape === 'optional-boolean') return value === undefined || typeof value === 'boolean'
  return value === undefined || (Array.isArray(value) && value.every((v) => typeof v === 'string'))
}

const dashboardMap = (ydoc: Y.Doc) => ydoc.getMap<Y.Map<unknown>>(DASHBOARD_FIELD)

/** Whether a Y.Doc holds a dashboard (an empty one counts once something was ever added). */
export const hasDashboard = (ydoc: Y.Doc) => ydoc.share.has(DASHBOARD_FIELD)

/** The fragment a text tile's rich text lives in. */
export const tileTextField = (tileId: Id) => `${DASHBOARD_TEXT_PREFIX}${tileId}`

/** One entry from its Y.Map; undefined when a field is missing or has the wrong shape (a newer device's kind). */
function readEntry(id: Id, entry: unknown): DashboardTile | DashboardTab | undefined {
  if (!(entry instanceof Y.Map)) return undefined
  const kind = entry.get('kind') as TileKind | 'tab'
  const fields = FIELDS[kind]
  if (!fields) return undefined
  const read: Record<string, unknown> = { id, kind }
  for (const [name, shape] of Object.entries(fields)) {
    const value = entry.get(name)
    if (!fits(shape, value)) {
      if (shape.startsWith('optional-')) continue
      return undefined
    }
    if (value === undefined) continue
    if (CHOICES[name] && !CHOICES[name].includes(value as string)) continue
    read[name] = value
  }
  return read as unknown as DashboardTile | DashboardTab
}

export interface Dashboard {
  /** In order; never empty (a dashboard without tabs of its own has FIRST_TAB, untitled). */
  tabs: DashboardTab[]
  /** Each in a tab of `tabs` (one whose tab is gone is moved to the first). */
  tiles: DashboardTile[]
}

const byRank = (a: DashboardTab, b: DashboardTab) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1)

/** The tabs and tiles of a dashboard. */
export function readDashboard(ydoc: Y.Doc): Dashboard {
  const tabs: DashboardTab[] = []
  const tiles: DashboardTile[] = []
  if (hasDashboard(ydoc)) {
    for (const [id, entry] of dashboardMap(ydoc)) {
      const read = readEntry(id, entry)
      if (!read) continue
      if (read.kind === 'tab') tabs.push(read)
      else tiles.push(read)
    }
  }
  tabs.sort(byRank)
  if (!tabs.length) tabs.push({ id: FIRST_TAB, kind: 'tab', rank: '' })
  const known = new Set(tabs.map((tab) => tab.id))
  for (const tile of tiles) if (!known.has(tile.tab)) tile.tab = tabs[0]!.id
  return { tabs, tiles }
}

/** Add tiles, in the order given; returns their ids. */
export function addTiles(ydoc: Y.Doc, tiles: NewTile[], origin?: unknown): Id[] {
  const ids: Id[] = []
  ydoc.transact(() => {
    const map = dashboardMap(ydoc)
    for (const { id = newId(), ...fields } of tiles) {
      const entry = new Y.Map<unknown>()
      for (const [name, value] of Object.entries(fields)) if (value !== undefined) entry.set(name, value)
      map.set(id, entry)
      ids.push(id)
    }
  }, origin)
  return ids
}

/** Change fields of tiles or tabs, writing only the ones that differ. */
export function updateDashboard(ydoc: Y.Doc, patches: Record<Id, TilePatch | TabPatch>, origin?: unknown) {
  ydoc.transact(() => {
    const map = dashboardMap(ydoc)
    for (const [id, patch] of Object.entries(patches)) {
      const entry = map.get(id)
      if (!(entry instanceof Y.Map)) continue
      for (const [name, value] of Object.entries(patch)) {
        if (name === 'id' || name === 'kind') continue
        if (value === undefined) entry.delete(name)
        else if (JSON.stringify(entry.get(name)) !== JSON.stringify(value)) entry.set(name, value)
      }
    }
  }, origin)
}

/**
 * Delete tiles (a text tile's text stays in its fragment, out of `content`, so undoing brings it
 * back) or tabs, with the tiles in them.
 */
export function removeFromDashboard(ydoc: Y.Doc, ids: Id[], origin?: unknown) {
  const gone = new Set(ids)
  ydoc.transact(() => {
    const map = dashboardMap(ydoc)
    for (const [id, entry] of map) {
      const tab = entry instanceof Y.Map ? entry.get('tab') : undefined
      if (gone.has(id) || (typeof tab === 'string' && gone.has(tab))) map.delete(id)
    }
  }, origin)
}

/**
 * Add a tab after the others; returns its id. The first time, the tab tiles were in until then
 * (FIRST_TAB) is written too, so it keeps its place before the new one.
 */
export function addTab(ydoc: Y.Doc, title: string | undefined, origin?: unknown, firstTitle?: string): Id {
  const id = newId()
  ydoc.transact(() => {
    const map = dashboardMap(ydoc)
    const { tabs } = readDashboard(ydoc)
    if (!map.has(tabs[0]!.id)) {
      const first = new Y.Map<unknown>()
      first.set('kind', 'tab')
      first.set('rank', (tabs[0]!.rank = rankBetween()))
      if (firstTitle) first.set('title', firstTitle)
      map.set(tabs[0]!.id, first)
    }
    const entry = new Y.Map<unknown>()
    entry.set('kind', 'tab')
    entry.set('rank', rankBetween(tabs.at(-1)!.rank))
    if (title) entry.set('title', title)
    map.set(id, entry)
  }, origin)
  return id
}

/** Name a tab (the first one is written then if it was not yet). */
export function renameTab(ydoc: Y.Doc, tabId: Id, title: string | undefined, origin?: unknown) {
  ydoc.transact(() => {
    const map = dashboardMap(ydoc)
    let entry = map.get(tabId)
    if (!(entry instanceof Y.Map)) {
      if (tabId !== FIRST_TAB) return
      entry = new Y.Map<unknown>()
      entry.set('kind', 'tab')
      entry.set('rank', rankBetween())
      map.set(tabId, entry)
    }
    if (title) entry.set('title', title)
    else entry.delete('title')
  }, origin)
}

/** Move a tab one place to the left (-1) or right (1). The tabs are few: each gets a new rank. */
export function moveTab(ydoc: Y.Doc, tabId: Id, by: -1 | 1, origin?: unknown) {
  const { tabs } = readDashboard(ydoc)
  const index = tabs.findIndex((tab) => tab.id === tabId)
  const to = index + by
  if (index < 0 || to < 0 || to >= tabs.length) return
  const order = tabs.filter((tab) => tab.id !== tabId)
  order.splice(to, 0, tabs[index]!)
  let rank: string | undefined
  updateDashboard(ydoc, Object.fromEntries(order.map((tab) => [tab.id, { rank: (rank = rankBetween(rank)) }])), origin)
}

// Layout ---------------------------------------------------------------------------

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** A tile's size kept inside the grid (at least one column and two rows). */
export function clampBox<T extends Box>(box: T, columns = GRID_COLUMNS): T {
  const w = Math.min(columns, Math.max(1, Math.round(box.w)))
  return { ...box, w, x: Math.min(columns - w, Math.max(0, Math.round(box.x))), y: Math.max(0, Math.round(box.y)), h: Math.max(2, Math.round(box.h)) }
}

/**
 * Where tiles show: in order of their stored row, then column (then `first`, the tile being
 * dragged, before others at the same place, then id), each falls up from the top of its columns
 * until it meets one already placed. `heights` overrides stored heights (tiles that fit what they
 * hold, as measured here).
 */
export function layoutTiles(tiles: (Box & { id: Id })[], options: { columns?: number; heights?: Map<Id, number>; first?: Id } = {}): Map<Id, Box> {
  const columns = options.columns ?? GRID_COLUMNS
  const boxes = tiles.map((tile) => ({ id: tile.id, ...clampBox({ x: tile.x, y: tile.y, w: tile.w, h: options.heights?.get(tile.id) ?? tile.h }, columns) }))
  boxes.sort((a, b) => a.y - b.y || a.x - b.x || Number(b.id === options.first) - Number(a.id === options.first) || (a.id < b.id ? -1 : 1))
  const placed = new Map<Id, Box>()
  const bottoms = new Array<number>(columns).fill(0)
  for (const { id, ...box } of boxes) {
    let y = 0
    for (let c = box.x; c < box.x + box.w; c++) y = Math.max(y, bottoms[c]!)
    placed.set(id, { ...box, y })
    for (let c = box.x; c < box.x + box.w; c++) bottoms[c] = y + box.h
  }
  return placed
}

/** Rows the laid-out tiles take. */
export const layoutHeight = (layout: Map<Id, Box>) => Math.max(0, ...[...layout.values()].map((box) => box.y + box.h))

/** Tiles in reading order (as laid out: by row, then column): the order they stack in on a phone. */
export function readingOrder(layout: Map<Id, Box>): Id[] {
  return [...layout].sort(([a, boxA], [b, boxB]) => boxA.y - boxB.y || boxA.x - boxB.x || (a < b ? -1 : 1)).map(([id]) => id)
}

/** The first place, row by row from the top, where a tile of this size touches none laid out. */
export function freeSpot(layout: Map<Id, Box>, w: number, h: number, columns = GRID_COLUMNS): { x: number; y: number } {
  w = Math.min(columns, Math.max(1, w))
  const boxes = [...layout.values()]
  const bottom = layoutHeight(layout)
  for (let y = 0; y <= bottom; y++) {
    for (let x = 0; x + w <= columns; x++) if (!boxes.some((box) => overlaps(box, { x, y, w, h }))) return { x, y }
  }
  return { x: 0, y: bottom }
}

// Content --------------------------------------------------------------------------

/**
 * The dashboard as blocks: each tab's title (when it has one) as a heading followed by its tiles in reading order, object tiles as embeds and text tiles as their text.
 */
export function dashboardContent(ydoc: Y.Doc, read: (name: string) => JsonDoc | undefined = (name) => readFragment(ydoc, name)): Doc | undefined {
  const { tabs, tiles } = readDashboard(ydoc)
  const content: DocNode[] = []
  for (const tab of tabs) {
    const inTab = tiles.filter((tile) => tile.tab === tab.id)
    if (!inTab.length) continue
    const title = tab.title?.trim()
    if (title) content.push({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: title }] })
    const byId = new Map(inTab.map((tile) => [tile.id, tile]))
    for (const id of readingOrder(layoutTiles(inTab))) {
      const tile = byId.get(id)!
      if (tile.kind === 'object') content.push({ type: 'objectEmbed', attrs: { objectId: tile.objectId, display: 'card', blockId: null } })
      else if (tile.kind === 'text') content.push(...((read(tileTextField(tile.id))?.content ?? []) as DocNode[]))
    }
  }
  return content.length ? { type: 'doc', content } : undefined
}
