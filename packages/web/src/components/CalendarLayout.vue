<script setup lang="ts">
// The calendar layout of a type's view or a query: its objects on the days of one date (a date
// property, their own date, or when they were created or changed), by month or by week. Dates
// move by dragging and resize by their end, as on the Calendar page; a click on an empty day
// makes a new object with that date; objects without the date wait in a side list, from which
// they drag onto a day. Only the days shown are read (the calendar route), not every object.
import { computed, nextTick, onBeforeUnmount, provide, ref, watch } from 'vue'
import type { CalendarEntry, CalendarSettings, DateValue, Id, ObjectRecord, ObjectSummary } from '@vasta/core'
import { dayKey } from '../lib/actions.ts'
import { api } from '../lib/api.ts'
import { changeEntryTimes, clearEntryDate, instantAt, movedTimes, setObjectSchedule, stepAnchor, viewerTimeZone, viewTitle, visibleDays, type CalendarView } from '../lib/calendar.ts'
import { ENTRY_DRAGGING, drag, pressScheduleItem, type DropTarget, type ScheduleDragItem } from '../lib/calendar-drag.ts'
import { durationMinutesOf, scheduledDateForDrop } from '../lib/calendar-tasks.ts'
import { calendarField, datePropertiesOf, entriesByDay, entriesOfView, hasOwnDate, isStampField, quickCreateTypes, stampEntries, undatedObjects, type CalendarRange } from '../lib/calendar-view.ts'
import { chip } from '../lib/colors.ts'
import { onChange } from '../lib/events.ts'
import { displayTitle } from '../lib/format.ts'
import { propName, t } from '../lib/i18n.ts'
import { typesOf } from '../lib/query.ts'
import { lastError, primeFromObject, primeSummaries, typesById, workspace } from '../lib/state.ts'
import { objectColor } from '../lib/tags.ts'
import { isPhone } from '../lib/viewport.ts'
import AppIcon from './AppIcon.vue'
import MonthGrid from './calendar/MonthGrid.vue'
import ObjectLink from './ObjectLink.vue'
import OccurrenceDetails from './calendar/OccurrenceDetails.vue'
import PopoverMenu from './PopoverMenu.vue'
import QuickCreate from './calendar/QuickCreate.vue'
import TimeGrid from './calendar/TimeGrid.vue'
import TypeIcon from './TypeIcon.vue'

const props = defineProps<{
  /** The objects the view shows, filtered as it says. */
  objects: ObjectSummary[]
  /** Types the objects come from (empty = any). */
  typeIds: Id[]
  calendar?: CalendarSettings | undefined
  /** Nothing changes from here (a whiteboard card, a page that cannot be edited). */
  readonly?: boolean
}>()
const emit = defineEmits<{
  calendar: [calendar: CalendarSettings | undefined]
  moved: [object: ObjectRecord]
  created: [object: ObjectRecord]
}>()

const root = ref<HTMLElement | null>(null)
const types = computed(() => typesOf(props.typeIds).length ? typesOf(props.typeIds) : [...new Set(props.objects.map((o) => o.typeId))].map((id) => typesById.value.get(id)).filter((type) => !!type))

// Which date, and which days ----------------------------------------------------------
const field = computed(() => calendarField(props.calendar, types.value, props.objects))
const dateProps = computed(() => datePropertiesOf(types.value))
const fieldChoices = computed(() => [
  ...dateProps.value.map((def) => ({ field: def.id, label: propName(def) })),
  ...(hasOwnDate(types.value, props.objects) || field.value === 'date' ? [{ field: 'date', label: t('views.calendar.ownDate') }] : []),
  { field: 'createdAt', label: t('views.created') },
  { field: 'updatedAt', label: t('views.lastEdited') },
])
const editable = computed(() => !props.readonly && !isStampField(field.value))

function save(patch: Partial<CalendarSettings>) {
  if (props.readonly) return
  const next: CalendarSettings = { ...props.calendar, ...patch }
  for (const key of Object.keys(next) as (keyof CalendarSettings)[]) if (next[key] === undefined) delete next[key]
  emit('calendar', Object.keys(next).length ? next : undefined)
}

// Local range override: clicking a day in month view inspects its week without mutating the saved
// view, and readonly views can toggle month/week locally without emitting calendar updates.
const localRange = ref<CalendarRange | null>(null)
watch(() => props.calendar?.range, () => (localRange.value = null))
const range = computed<CalendarRange>(() => localRange.value ?? props.calendar?.range ?? 'month')
function setRange(option: CalendarRange) {
  localRange.value = props.readonly ? option : null
  save({ range: option === 'month' ? undefined : option })
}
// A week of hour columns is too narrow on a phone: it shows three days.
const view = computed<CalendarView>(() => (range.value === 'month' ? 'month' : isPhone.value ? 'three-days' : 'week'))
const anchor = ref(dayKey())
const days = computed(() => visibleDays(view.value, anchor.value))
const title = computed(() => viewTitle(view.value, days.value, anchor.value))
const step = (delta: number) => (anchor.value = stepAnchor(view.value, anchor.value, delta))

// Entries ------------------------------------------------------------------------------
const spaceId = computed(() => props.objects[0]?.spaceId ?? typesById.value.get(props.objects[0]?.typeId ?? '')?.spaceId ?? types.value[0]?.spaceId ?? '')
const loaded = ref<CalendarEntry[]>([])
const loading = ref(false)
let request = 0

async function load() {
  if (isStampField(field.value) || !spaceId.value) {
    loaded.value = []
    return
  }
  const id = ++request
  const shown = days.value
  loading.value = true
  try {
    const data = await api.calendar(spaceId.value, shown[0]!, shown.at(-1)!, viewerTimeZone())
    if (id !== request) return
    primeSummaries(data.objects)
    loaded.value = data.entries
  } catch (error) {
    lastError.value = (error as Error).message
  } finally {
    if (id === request) loading.value = false
  }
}
watch(() => `${spaceId.value}:${field.value}:${days.value[0]}:${days.value.at(-1)}`, () => void load(), { immediate: true })

// Dates changed anywhere (here, another page, another device) show without a reload.
let timer: ReturnType<typeof setTimeout> | undefined
const stop = onChange((event) => {
  if (event.kind !== 'object') return
  clearTimeout(timer)
  timer = setTimeout(() => void load(), 300)
})
onBeforeUnmount(() => {
  stop()
  clearTimeout(timer)
})

const entries = computed(() => {
  const first = days.value[0]!
  const last = days.value.at(-1)!
  const f = field.value
  return isStampField(f) ? stampEntries(props.objects, f, first, last) : entriesOfView(loaded.value, props.objects, f)
})
const byDay = computed(() => entriesByDay(entries.value, days.value[0]!, days.value.at(-1)!))
const none = new Map()

// Moving and resizing, as on the Calendar page ---------------------------------------------
const movable = (entry: CalendarEntry) => editable.value && (entry.kind === 'property' || entry.kind === 'object')
const resizable = (entry: CalendarEntry) => movable(entry) && !entry.allDay && entry.startDay === entry.endDay

async function drop(entry: CalendarEntry, mode: 'move' | 'resize', target: DropTarget) {
  let saved: ObjectRecord | undefined
  try {
    if (target.unschedule) {
      saved = await clearEntryDate(entry)
      if (!saved) return
    } else {
      const times = mode === 'resize' ? { start: entry.start, end: instantAt(entry.startDay, target.minutes ?? 0) } : movedTimes(entry, target)
      if (times.start === entry.start && (times.end ?? '') === (entry.end ?? '') && !('resolution' in times && times.resolution)) return
      saved = await changeEntryTimes(entry, times)
      if (!saved) return
    }
  } catch (error) {
    lastError.value = (error as Error).message
  }
  if (saved) emit('moved', saved)
  await load()
}
provide(ENTRY_DRAGGING, { movable, resizable, drop: (entry, mode, target) => void drop(entry, mode, target) })

// Without the date: a side list to drag from -------------------------------------------------
const undated = computed(() => (editable.value ? undatedObjects(props.objects, field.value) : []))
const UNDATED_KEY = 'vasta.calendarView.undated'
const undatedOpen = ref(true)
try {
  undatedOpen.value = localStorage.getItem(UNDATED_KEY) !== '0'
} catch {}
function toggleUndated() {
  undatedOpen.value = !undatedOpen.value
  try {
    localStorage.setItem(UNDATED_KEY, undatedOpen.value ? '1' : '0')
  } catch {}
}
const showUndated = computed(() => undatedOpen.value && undated.value.length > 0 && !isPhone.value)
const draggingEntry = computed(() => drag.active && drag.mode === 'move' && !!drag.entry && editable.value)
const showUnscheduleBar = computed(() => draggingEntry.value && !showUndated.value)

function scheduleItem(object: ObjectSummary): ScheduleDragItem {
  const type = typesById.value.get(object.typeId)
  return {
    objectId: object.id,
    field: field.value,
    title: displayTitle(object, type),
    color: objectColor(object, type),
    icon: object.icon ?? type?.icon,
    fallbackIcon: 'ph:cube',
    durationMinutes: durationMinutesOf(undefined),
  }
}

async function setDate(objectId: Id, value: DateValue): Promise<ObjectRecord> {
  if (field.value !== 'date') return setObjectSchedule(objectId, field.value, value)
  const object = await api.object(objectId)
  const saved = await api.saveObject({ ...object, date: value })
  primeFromObject(saved)
  return saved
}

function pressUndated(event: PointerEvent, object: ObjectSummary) {
  pressScheduleItem(event, scheduleItem(object), (item, target) => {
    void setDate(item.objectId, scheduledDateForDrop(undefined, target))
      .then((saved) => emit('moved', saved))
      .catch((error) => (lastError.value = (error as Error).message))
      .then(load)
  })
}

// Creating on a day, and a repeating date's occurrence -------------------------------------------
type Popover = { kind: 'create'; day: string; minutes?: number; anchor: HTMLElement } | { kind: 'details'; entry: CalendarEntry; anchor: HTMLElement }
const popover = ref<Popover | null>(null)
const pending = ref<{ day: string; minutes?: number } | null>(null)
const popoverOpen = computed({
  get: () => !!popover.value,
  set: (open) => {
    if (!open) {
      popover.value = null
      pending.value = null
    }
  },
})
const canCreate = computed(() => editable.value && quickCreateTypes(workspace.types, props.typeIds, field.value).length > 0)

function createInMonth(day: string, element: HTMLElement) {
  if (canCreate.value) popover.value = { kind: 'create', day, anchor: element }
}
async function createAtTime(day: string, minutes: number | undefined) {
  if (!canCreate.value) return
  pending.value = { day, ...(minutes !== undefined ? { minutes } : {}) }
  await nextTick()
  const element = root.value?.querySelector<HTMLElement>('.vasta-pending-slot')
  if (element) popover.value = { kind: 'create', day, ...(minutes !== undefined ? { minutes } : {}), anchor: element }
}
const showDetails = (entry: CalendarEntry, element: HTMLElement) => (popover.value = { kind: 'details', entry, anchor: element })
async function onCreated(created?: ObjectRecord) {
  popoverOpen.value = false
  if (created) emit('created', created)
  await load()
}
async function onDetailsDone(saved?: ObjectRecord) {
  popoverOpen.value = false
  if (saved) emit('moved', saved)
  await load()
}

function openDay(day: string) {
  anchor.value = day
  if (range.value === 'month') localRange.value = 'week'
}

const control = 'rounded-md bg-hover px-1.5 py-1 text-sm outline-none'
</script>

<template>
  <div ref="root" class="flex flex-col" data-calendar-layout>
    <header class="mb-2 flex flex-wrap items-center gap-2">
      <h2 class="mr-1 text-base font-semibold first-letter:uppercase">{{ title }}</h2>
      <div class="flex items-center gap-0.5">
        <button class="rounded-md p-1.5 text-ink-soft hover:bg-hover hover:text-ink" :title="t('calendar.prev')" @click="step(-1)">
          <AppIcon fallback="ph:caret-left" />
        </button>
        <button class="rounded-md border border-line px-2.5 py-0.5 text-sm hover:bg-hover" @click="anchor = dayKey()">{{ t('common.today') }}</button>
        <button class="rounded-md p-1.5 text-ink-soft hover:bg-hover hover:text-ink" :title="t('calendar.next')" @click="step(1)">
          <AppIcon fallback="ph:caret-right" />
        </button>
      </div>
      <AppIcon v-if="loading" fallback="ph:circle-notch" class="animate-spin text-ink-faint" />
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <label class="flex items-center gap-1.5 text-sm text-ink-soft">
          <AppIcon fallback="ph:calendar-blank" :size="14" />
          <span class="sr-only">{{ t('views.calendar.dateField') }}</span>
          <select :value="field" :class="control" :title="t('views.calendar.dateField')" :disabled="readonly" data-calendar-field @change="save({ field: ($event.target as HTMLSelectElement).value })">
            <option v-for="choice in fieldChoices" :key="choice.field" :value="choice.field">{{ choice.label }}</option>
          </select>
        </label>
        <div class="flex rounded-lg bg-hover p-0.5 text-sm">
          <button
            v-for="option in (['month', 'week'] as const)"
            :key="option"
            class="rounded-md px-2.5 py-0.5"
            :class="range === option ? 'bg-surface font-medium shadow-sm' : 'text-ink-soft hover:text-ink'"
            @click="setRange(option)"
          >
            {{ t(option === 'month' ? 'calendar.view.month' : 'calendar.view.week') }}
          </button>
        </div>
        <button
          v-if="undated.length && !isPhone"
          class="flex items-center gap-1 rounded-md px-2 py-1 text-sm hover:bg-hover"
          :class="undatedOpen ? 'bg-hover text-ink' : 'text-ink-soft'"
          :title="undatedOpen ? t('views.calendar.hideUndated') : t('views.calendar.showUndated')"
          @click="toggleUndated"
        >
          <AppIcon fallback="ph:tray" :size="14" /> {{ t('views.calendar.undated') }}
          <span class="rounded bg-surface px-1 text-xs tabular-nums text-ink-soft ring-1 ring-line">{{ undated.length }}</span>
        </button>
      </div>
    </header>

    <div class="relative flex h-[max(32rem,calc(100dvh-17rem))] min-h-0 overflow-hidden rounded-xl border border-line">
      <div class="min-w-0 flex-1">
        <MonthGrid
          v-if="view === 'month'"
          :days="days"
          :anchor="anchor"
          :entries-by-day="byDay"
          :daily-notes="none"
          :sources="none"
          @open-day="openDay"
          @open-note="() => {}"
          @create="createInMonth"
          @details="showDetails"
        />
        <TimeGrid
          v-else
          :key="view"
          :days="days"
          :entries-by-day="byDay"
          :daily-notes="none"
          :sources="none"
          :pending="pending"
          @open-day="(day) => (anchor = day)"
          @open-note="() => {}"
          @create="createAtTime"
          @details="showDetails"
        />
      </div>
      <aside
        v-if="showUndated"
        class="flex w-60 shrink-0 flex-col border-l border-line transition-colors"
        :class="draggingEntry && drag.target?.unschedule ? 'bg-accent/5 ring-2 ring-inset ring-accent/50' : ''"
        data-unschedule-drop
        data-calendar-undated
      >
        <div class="border-b border-line px-3 py-2">
          <div class="text-xs font-medium uppercase tracking-wide text-ink-faint">{{ t('views.calendar.undated') }}</div>
          <p class="mt-0.5 text-xs text-ink-faint">{{ t('views.calendar.undatedHint') }}</p>
        </div>
        <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
          <ObjectLink
            v-for="object in undated"
            :key="object.id"
            :id="object.id"
            draggable="false"
            class="flex cursor-grab items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-hover"
            :class="drag.active && drag.scheduleItem?.objectId === object.id ? 'opacity-40' : ''"
            @pointerdown="pressUndated($event, object)"
          >
            <TypeIcon :icon="object.icon ?? typesById.get(object.typeId)?.icon" fallback="ph:file-text" :color="objectColor(object, typesById.get(object.typeId))" />
            <span class="min-w-0 flex-1 truncate">{{ displayTitle(object, typesById.get(object.typeId)) }}</span>
          </ObjectLink>
        </div>
      </aside>
      <div
        v-if="showUnscheduleBar"
        data-unschedule-drop
        data-calendar-unschedule
        class="absolute inset-x-3 bottom-3 z-20 flex items-center justify-center gap-1.5 rounded-xl border border-dashed px-3 py-2.5 text-xs shadow-lg shadow-black/10 backdrop-blur-sm transition-colors"
        :class="drag.target?.unschedule ? 'border-accent bg-accent/15 font-medium text-accent' : 'border-line-strong bg-surface/95 text-ink-soft'"
      >
        <AppIcon fallback="ph:calendar-x" :size="14" />
        <span>{{ t('views.calendar.dropToClear') }}</span>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="drag.active && drag.scheduleItem && root"
        class="pointer-events-none fixed left-0 top-0 z-50 flex max-w-56 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium shadow-lg shadow-black/15"
        :class="chip(drag.scheduleItem.color)"
        :style="{ transform: `translate(${drag.x - 16}px, ${drag.y - 16}px) rotate(-1.5deg)` }"
      >
        <AppIcon :icon="drag.scheduleItem.icon" :fallback="drag.scheduleItem.fallbackIcon ?? 'ph:cube'" :size="13" class="shrink-0" />
        <span class="truncate">{{ drag.scheduleItem.title }}</span>
      </div>
    </Teleport>

    <PopoverMenu v-model:open="popoverOpen" :anchor="popover?.anchor" :placement="view === 'month' ? 'bottom-start' : 'right-start'" width="19rem">
      <QuickCreate v-if="popover?.kind === 'create'" :key="`${popover.day}:${popover.minutes}`" :day="popover.day" :minutes="popover.minutes" :type-ids="props.typeIds" :field="field" @done="onCreated" />
      <OccurrenceDetails v-else-if="popover?.kind === 'details'" :key="popover.entry.key" :entry="popover.entry" @done="onDetailsDone" />
    </PopoverMenu>
  </div>
</template>
