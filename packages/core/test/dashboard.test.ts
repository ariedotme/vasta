import { describe, expect, it } from 'vitest'
import { Y, readContent, textFields, writeContent, writeFragment } from '@vasta/editor-schema/yjs'
import { contentOfText } from '../src/board.ts'
import {
  DASHBOARD_FIELD,
  FIRST_TAB,
  addTab,
  addTiles,
  dashboardContent,
  freeSpot,
  layoutTiles,
  moveTab,
  readDashboard,
  readingOrder,
  removeFromDashboard,
  tileTextField,
  updateDashboard,
} from '../src/dashboard.ts'

const paragraph = (text: string) => ({ type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

describe('layoutTiles', () => {
  it('lets tiles fall up until they meet one already placed', () => {
    const layout = layoutTiles([
      { id: 'a', x: 0, y: 0, w: 6, h: 10 },
      { id: 'b', x: 6, y: 0, w: 6, h: 4 },
      { id: 'c', x: 6, y: 30, w: 6, h: 4 },
      { id: 'd', x: 0, y: 40, w: 12, h: 4 },
    ])
    expect(layout.get('c')).toEqual({ x: 6, y: 4, w: 6, h: 4 })
    expect(layout.get('d')).toEqual({ x: 0, y: 10, w: 12, h: 4 })
  })

  it('takes measured heights, so a column moves like a masonry grid', () => {
    const tiles = [
      { id: 'a', x: 0, y: 0, w: 4, h: 10 },
      { id: 'b', x: 0, y: 10, w: 4, h: 10 },
    ]
    expect(layoutTiles(tiles, { heights: new Map([['a', 25]]) }).get('b')!.y).toBe(25)
  })

  it('puts the tile being dragged before others at the same place', () => {
    const tiles = [
      { id: 'a', x: 0, y: 0, w: 12, h: 5 },
      { id: 'b', x: 0, y: 0, w: 12, h: 5 },
    ]
    expect(layoutTiles(tiles, { first: 'b' }).get('b')!.y).toBe(0)
    expect(layoutTiles(tiles, { first: 'b' }).get('a')!.y).toBe(5)
  })

  it('keeps tiles inside the grid', () => {
    const layout = layoutTiles([{ id: 'a', x: 10, y: -3, w: 6, h: 0 }])
    expect(layout.get('a')).toEqual({ x: 6, y: 0, w: 6, h: 2 })
  })

  it('reads in rows, then columns, and finds the first free spot', () => {
    const layout = layoutTiles([
      { id: 'a', x: 6, y: 0, w: 6, h: 4 },
      { id: 'b', x: 0, y: 0, w: 6, h: 8 },
      { id: 'c', x: 6, y: 4, w: 6, h: 4 },
    ])
    expect(readingOrder(layout)).toEqual(['b', 'a', 'c'])
    expect(freeSpot(layout, 4, 4)).toEqual({ x: 0, y: 8 })
    expect(freeSpot(layoutTiles([{ id: 'a', x: 0, y: 0, w: 6, h: 4 }]), 6, 4)).toEqual({ x: 6, y: 0 })
  })
})

describe('dashboards in a Y.Doc', () => {
  it('has a first tab before any is made, and keeps it in place when another is added', () => {
    const doc = new Y.Doc()
    expect(readDashboard(doc).tabs.map((t) => t.id)).toEqual([FIRST_TAB])
    addTiles(doc, [{ kind: 'text', tab: FIRST_TAB, x: 0, y: 0, w: 4, h: 10 }])
    const second = addTab(doc, 'Work', undefined, 'Home')
    const { tabs } = readDashboard(doc)
    expect(tabs.map((t) => [t.id, t.title])).toEqual([[FIRST_TAB, 'Home'], [second, 'Work']])
    moveTab(doc, second, -1)
    expect(readDashboard(doc).tabs.map((t) => t.id)).toEqual([second, FIRST_TAB])
  })

  it('moves tiles of a tab that is gone to the first tab, and removes a tab with its tiles', () => {
    const doc = new Y.Doc()
    const tab = addTab(doc, 'Two')
    const [a, b] = addTiles(doc, [
      { kind: 'habits', tab: 'nowhere', x: 0, y: 0, w: 4, h: 10 },
      { kind: 'agenda', tab, x: 0, y: 0, w: 4, h: 10 },
      { kind: 'inbox', tab, x: 4, y: 0, w: 4, h: 10 },
    ])
    expect(readDashboard(doc).tiles.find((t) => t.id === a)!.tab).toBe(FIRST_TAB)
    removeFromDashboard(doc, [tab])
    expect(readDashboard(doc).tiles.map((t) => t.id)).toEqual([a])
    expect(b).toBeTruthy()
  })

  it('merges two devices moving different tiles', () => {
    const a = new Y.Doc()
    const [one, two] = addTiles(a, [
      { kind: 'object', objectId: 'o1', tab: FIRST_TAB, x: 0, y: 0, w: 4, h: 10 },
      { kind: 'object', objectId: 'o2', tab: FIRST_TAB, x: 4, y: 0, w: 4, h: 10 },
    ])
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    updateDashboard(a, { [one!]: { x: 8 } })
    updateDashboard(b, { [two!]: { w: 2, view: 'compact' } })
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
    for (const doc of [a, b]) {
      const tiles = readDashboard(doc).tiles
      expect(tiles.find((t) => t.id === one)!.x).toBe(8)
      expect(tiles.find((t) => t.id === two)).toMatchObject({ w: 2, view: 'compact' })
    }
  })

  it('drops a field of the wrong shape and skips kinds it does not know', () => {
    const doc = new Y.Doc()
    const [id] = addTiles(doc, [{ kind: 'object', objectId: 'o1', tab: FIRST_TAB, x: 0, y: 0, w: 4, h: 10, view: 'card' }])
    doc.getMap<Y.Map<unknown>>(DASHBOARD_FIELD).get(id!)!.set('view', 'hologram')
    const future = new Y.Map<unknown>()
    future.set('kind', 'weather')
    doc.getMap(DASHBOARD_FIELD).set('w1', future)
    expect(readDashboard(doc).tiles).toEqual([{ id, kind: 'object', objectId: 'o1', tab: FIRST_TAB, x: 0, y: 0, w: 4, h: 10 }])
  })
})

describe('dashboard content', () => {
  it('reads as tab headings, object embeds and the text of text tiles, in reading order', () => {
    const doc = new Y.Doc()
    const [text] = addTiles(doc, [
      { kind: 'text', tab: FIRST_TAB, x: 6, y: 0, w: 6, h: 10 },
      { kind: 'object', objectId: 'o1', tab: FIRST_TAB, x: 0, y: 0, w: 6, h: 10 },
      { kind: 'habits', tab: FIRST_TAB, x: 0, y: 10, w: 6, h: 10 },
    ])
    writeFragment(doc, tileTextField(text!), paragraph('Hello'))
    const second = addTab(doc, 'Later')
    addTiles(doc, [{ kind: 'object', objectId: 'o2', tab: second, x: 0, y: 0, w: 6, h: 10 }])
    const content = dashboardContent(doc)!.content
    expect(content.map((n) => n.type)).toEqual(['objectEmbed', 'paragraph', 'heading', 'objectEmbed'])
    expect(content[3]!.attrs!.objectId).toBe('o2')
  })

  it('is derived into content, while the tiles text stays out of the text fields', () => {
    const doc = new Y.Doc()
    const [id] = addTiles(doc, [{ kind: 'text', tab: FIRST_TAB, x: 0, y: 0, w: 6, h: 10 }])
    writeFragment(doc, tileTextField(id!), paragraph('Plans'))
    expect(textFields(doc)).toEqual([])
    expect(Object.keys(readContent(doc))).toEqual([])
    const content = contentOfText(doc)
    expect(content[DASHBOARD_FIELD]!.content[0]!.content![0]!.text).toBe('Plans')
    // Saving the object with its derived field writes no text field over the map.
    writeContent(doc, content as never)
    expect(readDashboard(doc).tiles).toHaveLength(1)
    // A removed tile's text is no longer in the content.
    removeFromDashboard(doc, [id!])
    expect(contentOfText(doc)[DASHBOARD_FIELD]).toBeUndefined()
  })
})
