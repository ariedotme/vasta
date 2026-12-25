import { describe, expect, it } from 'vitest'
import type { CalendarEntry, ObjectSummary, ObjectType } from '@vasta/core'
import { calendarField, datePropertiesOf, entriesByDay, entriesOfView, quickCreateTargetField, quickCreateTypes, stampEntries, undatedObjects } from './calendar-view.ts'

const ts = '2026-01-01T00:00:00.000Z'

function type(id: string, properties: ObjectType['properties'], system?: ObjectType['system']): ObjectType {
  return { id, spaceId: 'space', name: id, pluralName: id, properties, views: [], createdAt: ts, updatedAt: ts, ...(system ? { system } : {}) } as ObjectType
}

function object(id: string, extra: Partial<ObjectSummary> = {}): ObjectSummary {
  return { id, typeId: 'task', spaceId: 'space', title: id, props: {}, tagIds: [], collectionIds: [], preview: '', createdAt: ts, updatedAt: ts, ...extra } as ObjectSummary
}

const due = { id: 'due', name: 'Due', kind: 'date' } as ObjectType['properties'][number]
const published = { id: 'published', name: 'Publication date', kind: 'date' } as ObjectType['properties'][number]
const status = { id: 'status', name: 'Status', kind: 'select', options: [] } as unknown as ObjectType['properties'][number]

const entry = (objectId: string, field: string, startDay: string, endDay = startDay, kind: CalendarEntry['kind'] = 'property'): CalendarEntry => ({
  key: `${objectId}:${field}:${startDay}`,
  kind,
  objectId,
  field,
  start: `${startDay}T00:00:00.000Z`,
  allDay: true,
  startDay,
  endDay,
})

describe('calendarField', () => {
  it('keeps the date the view saved', () => {
    expect(calendarField({ field: 'published' }, [type('task', [due])], [])).toBe('published')
  })

  it('takes the first date property of the types', () => {
    expect(calendarField(undefined, [type('task', [status, due]), type('post', [published])], [])).toBe('due')
  })

  it("falls back to the objects' own date, then to when they were created", () => {
    expect(calendarField(undefined, [type('note', [], 'daily-note')], [])).toBe('date')
    expect(calendarField(undefined, [type('page', [status])], [object('a', { date: { start: ts, resolution: 'day' } })])).toBe('date')
    expect(calendarField(undefined, [type('page', [status])], [object('a')])).toBe('createdAt')
  })
})

describe('datePropertiesOf', () => {
  it('lists each date property once, in order', () => {
    expect(datePropertiesOf([type('task', [status, due]), type('other', [due, published])]).map((p) => p.id)).toEqual(['due', 'published'])
  })
})

describe('undatedObjects', () => {
  const dated = object('dated', { props: { due: { kind: 'date', value: { start: ts, resolution: 'day' } } } })
  const undated = object('undated')

  it('lists the objects without a value for the field', () => {
    expect(undatedObjects([dated, undated], 'due').map((o) => o.id)).toEqual(['undated'])
    expect(undatedObjects([dated, undated], 'date').map((o) => o.id)).toEqual(['dated', 'undated'])
  })

  it('has nothing for created and updated, which every object has', () => {
    expect(undatedObjects([dated, undated], 'createdAt')).toEqual([])
  })
})

describe('entriesOfView', () => {
  it("keeps the shown objects' entries on the chosen field", () => {
    const entries = [entry('a', 'due', '2026-03-02'), entry('a', 'start', '2026-03-03'), entry('b', 'due', '2026-03-04'), { ...entry('x', 'due', '2026-03-05', '2026-03-05', 'external'), objectId: undefined }]
    expect(entriesOfView(entries, [object('a')], 'due').map((e) => e.key)).toEqual(['a:due:2026-03-02'])
  })
})

describe('stampEntries', () => {
  it('places objects on the local day they were created, within the days shown', () => {
    const inside = new Date(2026, 2, 10, 15, 30).toISOString()
    const outside = new Date(2026, 4, 1, 9).toISOString()
    const entries = stampEntries([object('a', { createdAt: inside }), object('b', { createdAt: outside })], 'createdAt', '2026-03-01', '2026-03-31')
    expect(entries).toEqual([{ key: `a:createdAt:${inside}`, kind: 'object', objectId: 'a', field: 'createdAt', start: inside, allDay: false, startDay: '2026-03-10', endDay: '2026-03-10' }])
  })
})

describe('entriesByDay', () => {
  it('lists an entry on each day it covers, within the days shown', () => {
    const long = entry('a', 'due', '2026-02-27', '2026-03-03')
    const map = entriesByDay([long], '2026-03-01', '2026-03-02')
    expect([...map.keys()]).toEqual(['2026-03-01', '2026-03-02'])
  })
})

describe('quickCreateTypes', () => {
  const task = type('task', [due], 'task')
  const page = type('page', [], 'page')
  const dateObj = type('date', [], 'date')
  const event = type('event', [published])
  const tag = type('tag', [], 'tag')
  const habit = type('habit', [], 'habit')
  const daily = type('daily', [], 'daily-note')
  const all = [task, page, dateObj, event, tag, habit, daily]

  it('excludes non-calendar system types when field is date and typeIds is empty', () => {
    expect(quickCreateTypes(all, [], 'date').map((t) => t.id)).toEqual(['task', 'page', 'date', 'event'])
    expect(quickCreateTypes(all, undefined, 'date').map((t) => t.id)).toEqual(['task', 'page', 'date', 'event'])
  })

  it('respects explicit typeIds for field date while still excluding daily notes', () => {
    expect(quickCreateTypes(all, ['event', 'habit', 'daily'], 'date').map((t) => t.id)).toEqual(['event', 'habit'])
  })

  it('filters by date property when a property field is chosen and rejects stamp fields', () => {
    expect(quickCreateTypes(all, [], 'due').map((t) => t.id)).toEqual(['task'])
    expect(quickCreateTypes(all, [], 'published').map((t) => t.id)).toEqual(['event'])
    expect(quickCreateTypes(all, [], 'createdAt')).toEqual([])
    expect(quickCreateTargetField(task, 'updatedAt', true)).toBeUndefined()
  })
})
