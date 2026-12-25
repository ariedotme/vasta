// The calendar layout of a view or query (CalendarLayout.vue): which date it places objects by,
// and the entries of the objects it shows. Dates of properties and objects' own dates come from
// the calendar route (repeats expanded, visible range only); created and updated are instants
// every object has, placed here.
import type { CalendarEntry, CalendarSettings, DateValue, Id, ObjectSummary, ObjectType, PropertyDef, SystemTypeKey } from '@vasta/core'
import { addDays } from '@vasta/core'

export type CalendarRange = NonNullable<CalendarSettings['range']>
export type DateProperty = Extract<PropertyDef, { kind: 'date' }>

/** Built-in instants every object has; they place objects but cannot be moved. */
export const STAMP_FIELDS = ['createdAt', 'updatedAt'] as const
export type StampField = (typeof STAMP_FIELDS)[number]
export const isStampField = (field: string): field is StampField => (STAMP_FIELDS as readonly string[]).includes(field)

/** Built-in types that make sense to create on a calendar day when a query does not filter by type (`field === 'date'`). */
const UNFILTERED_OWN_DATE_SYSTEMS = new Set<SystemTypeKey>(['date', 'page', 'task'])

/**
 * The date field QuickCreate writes for `type`: a date property id, or "date" for the object's
 * own date. Daily notes are created per day (ensureDailyNote), never through QuickCreate; when a
 * query has no type filter (`explicitTypeIds` is false) and uses `date`, non-calendar system types
 * like Tag or Habit are left out.
 */
export function quickCreateTargetField(type: ObjectType, field?: string, explicitTypeIds = false): string | undefined {
  if (type.deletedAt) return undefined
  if (field === 'date') {
    if (type.system === 'daily-note') return undefined
    if (!explicitTypeIds && type.system && !UNFILTERED_OWN_DATE_SYSTEMS.has(type.system)) return undefined
    return 'date'
  }
  if (field) {
    if (isStampField(field)) return undefined
    return datePropertiesOf([type]).find((p) => p.id === field)?.id
  }
  return datePropertiesOf([type])[0]?.id
}

/** Types QuickCreate can offer for a calendar (the Calendar page, a type's calendar view, or a query). */
export function quickCreateTypes(allTypes: ObjectType[], typeIds?: Id[], field?: string): ObjectType[] {
  const explicit = !!typeIds?.length
  return allTypes.filter((item) => (!explicit || typeIds!.includes(item.id)) && !!quickCreateTargetField(item, field, explicit))
}

/** The date properties of the types shown, once each, in the types' order. */
export function datePropertiesOf(types: ObjectType[]): DateProperty[] {
  const seen = new Set<string>()
  const list: DateProperty[] = []
  for (const type of types) {
    for (const def of type.properties) {
      if (def.kind !== 'date' || seen.has(def.id)) continue
      seen.add(def.id)
      list.push(def)
    }
  }
  return list
}

/** Types whose objects carry a date of their own (daily notes, date objects, events). */
const OWN_DATE_TYPES = new Set(['daily-note', 'date'])
export const hasOwnDate = (types: ObjectType[], objects: ObjectSummary[]) => types.some((type) => OWN_DATE_TYPES.has(type.system ?? '')) || objects.some((o) => !!o.date)

/** The date a view places its objects by: the one saved, else its types' first date property, else their own date, else when they were created. */
export function calendarField(settings: CalendarSettings | undefined, types: ObjectType[], objects: ObjectSummary[]): string {
  if (settings?.field) return settings.field
  const first = datePropertiesOf(types)[0]
  if (first) return first.id
  return hasOwnDate(types, objects) ? 'date' : 'createdAt'
}

/** An object's value of a date field ("date" or a date property), if it has one. */
export function dateValueOf(object: ObjectSummary, field: string): DateValue | undefined {
  if (field === 'date') return object.date
  const value = object.props[field]
  return value?.kind === 'date' ? value.value : undefined
}

/** The objects with no value for the field: the side list they can be dragged from onto a day. */
export function undatedObjects(objects: ObjectSummary[], field: string): ObjectSummary[] {
  if (isStampField(field)) return []
  return objects.filter((object) => !dateValueOf(object, field))
}

const localDay = (iso: string) => {
  const date = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Entries of when objects were created or last changed, in the viewer's zone, within the days shown. */
export function stampEntries(objects: ObjectSummary[], field: StampField, from: string, to: string): CalendarEntry[] {
  const entries: CalendarEntry[] = []
  for (const object of objects) {
    const start = object[field]
    if (!start) continue
    const day = localDay(start)
    if (day < from || day > to) continue
    entries.push({ key: `${object.id}:${field}:${start}`, kind: 'object', objectId: object.id, field, start, allDay: false, startDay: day, endDay: day })
  }
  return entries.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
}

/** Of a space's calendar entries, those of the objects shown, on the field chosen. */
export function entriesOfView(entries: CalendarEntry[], objects: ObjectSummary[], field: string): CalendarEntry[] {
  const shown = new Set(objects.map((o) => o.id))
  return entries.filter((entry) => entry.kind !== 'external' && entry.field === field && !!entry.objectId && shown.has(entry.objectId))
}

/** Entries by each day they cover, within the days shown. */
export function entriesByDay(entries: CalendarEntry[], first: string, last: string): Map<string, CalendarEntry[]> {
  const map = new Map<string, CalendarEntry[]>()
  for (const entry of entries) {
    for (let day = entry.startDay < first ? first : entry.startDay; day <= entry.endDay && day <= last; day = addDays(day, 1)) {
      const list = map.get(day) ?? []
      list.push(entry)
      map.set(day, list)
    }
  }
  return map
}
