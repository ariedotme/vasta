<script setup lang="ts">
// A set of objects shown in one of the view layouts (list, table, wall, grid, gallery, board, calendar),
// optionally grouped. Used by type pages, query pages and queries embedded in documents.
import { computed, nextTick, provide, ref, watch, type Directive } from 'vue'
import type { BoardSettings, CalendarSettings, CardLayout, CardSettings, Id, ListSettings, ObjectRecord, ObjectSummary, PropertyDef, PropertyValue, SelectOption, TableSettings, ViewLayout, ViewOpenIn } from '@vasta/core'
import { addSelectOption, setProperty } from '../lib/actions.ts'
import { resolveCard } from '../lib/cards.ts'
import { chip } from '../lib/colors.ts'
import { columnWidth, listFields, MIN_COLUMN_WIDTH, rowFields, tableColumns, tableSettings, type Column } from '../lib/columns.ts'
import { displayTitle, formatDate, formatRelative } from '../lib/format.ts'
import { formatLocale, t, typeName } from '../lib/i18n.ts'
import { groupObjects, NO_VALUE, typesOf, type Group } from '../lib/query.ts'
import { lastError, summaryOf, typesById } from '../lib/state.ts'
import { objectColor } from '../lib/tags.ts'
import AppIcon from './AppIcon.vue'
import BoardView from './BoardView.vue'
import CalendarLayout from './CalendarLayout.vue'
import TypeIcon from './TypeIcon.vue'
import ObjectCard from './ObjectCard.vue'
import ObjectChip from './ObjectChip.vue'
import PersonChip from './PersonChip.vue'
import PropertyDisplay from './PropertyDisplay.vue'
import PropertyValueEditor from './PropertyValueEditor.vue'
import ObjectLink from './ObjectLink.vue'
import { VIEW_OPENS } from '../lib/open.ts'

const props = defineProps<{
  objects: ObjectSummary[]
  layout: ViewLayout
  /** Field to group by; '' for no grouping. */
  groupField: string
  /** Types the objects come from (empty = any); decides table columns and group labels. */
  typeIds: Id[]
  /** Columns of the table layout, as saved on the view or query. */
  table?: TableSettings
  /** Fields after the title in the list layout. */
  list?: ListSettings
  /** The board layout's settings, and whether its cards keep their manual order (no sort chosen). */
  board?: BoardSettings
  /** Per-layout card settings for grid, wall and gallery. */
  cards?: Partial<Record<CardLayout, CardSettings>>
  /** The calendar layout's settings. */
  calendar?: CalendarSettings | undefined
  manual?: boolean
  /** Where a click on an object opens it, as saved on the view or query; unset: as its type says. */
  openIn?: ViewOpenIn
  /** Shown where nothing should change (a whiteboard card, a page that cannot be edited): property cells do not edit. */
  readonly?: boolean
}>()
const emit = defineEmits<{
  menu: [event: MouseEvent, object: ObjectSummary]
  moved: [object: ObjectRecord]
  created: [object: ObjectRecord]
  table: [table: TableSettings]
  board: [board: BoardSettings]
  calendar: [calendar: CalendarSettings | undefined]
  manual: []
}>()

const types = computed(() => typesOf(props.typeIds))
const typeOf = (object: ObjectSummary) => typesById.value.get(object.typeId)
// Where links inside open, for every link, card and relation chip (lib/open.ts, VIEW_OPENS): the
// view's choice, else the type's of the object linked, else its page.
provide(VIEW_OPENS, (id) => props.openIn ?? typesById.value.get(summaryOf(id)?.typeId ?? '')?.openIn)
const groups = computed<Group[]>(() => groupObjects(props.objects, props.groupField, types.value))
const fields = computed(() => listFields(props.list, props.typeIds))
const fieldsOf = (object: ObjectSummary) => rowFields(object, typeOf(object), fields.value)

// A group shows its first STEP objects, and more as the page scrolls to its end: drawing a type's
// thousands of objects at once takes seconds. Sorting, grouping and filters still see them all.
const STEP = 200
const drawn = ref<Record<string, number>>({})
watch([() => props.typeIds.join(), () => props.groupField], () => (drawn.value = {}))
const shown = (group: Group) => group.items.slice(0, drawn.value[group.key] ?? STEP)
const drawMore = (group: Group) => (drawn.value = { ...drawn.value, [group.key]: (drawn.value[group.key] ?? STEP) + STEP })
/** Calls its value when the element comes near the viewport (it is keyed, so it asks again after each step). */
const vNear: Directive<HTMLElement & { near?: IntersectionObserver }, () => void> = {
  mounted(el, binding) {
    if (typeof IntersectionObserver === 'undefined') return
    el.near = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && binding.value(), { rootMargin: '600px' })
    el.near.observe(el)
  },
  unmounted: (el) => el.near?.disconnect(),
}

// Table columns; a column being resized shows its new width until the settings come back saved.
const resized = ref<Record<string, number>>({})
watch(() => props.table, () => (resized.value = {}))
const columns = computed(() => tableColumns(props.table, props.typeIds).filter((c) => !c.hidden))
const widthOf = (column: Column) => resized.value[column.field] ?? columnWidth(column)
const tableWidth = computed(() => columns.value.reduce((sum, c) => sum + widthOf(c), 0))

function startResize(event: PointerEvent, column: Column) {
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  const startX = event.clientX
  const startWidth = widthOf(column)
  const move = (e: PointerEvent) => (resized.value = { ...resized.value, [column.field]: Math.max(MIN_COLUMN_WIDTH, startWidth + e.clientX - startX) })
  const end = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', end)
    handle.removeEventListener('pointercancel', end)
    const width = resized.value[column.field]
    if (width === undefined || width === startWidth) return
    emit('table', tableSettings(tableColumns(props.table, props.typeIds).map((c) => (c.field === column.field ? { ...c, width } : c))))
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}
// Editing in the table: a click anywhere on a property's cell (or Enter on it) opens its editor
// there, one cell at a time; the related objects' chips and links in it do not navigate then. In a
// query embedded in a page, presses in a cell stay out of the page editor, which would select the
// embed and lose track of the document. A value shows as soon as it is picked (`edits`) and is saved like the object page
// saves it; only the latest edit of a cell clears it, so quick changes do not flicker back.
const EDITABLE = new Set<PropertyDef['kind']>(['text', 'url', 'number', 'checkbox', 'date', 'select', 'relation', 'person'])
const editable = (column: Column) => !props.readonly && !!column.def && EDITABLE.has(column.def.kind)
const cellKey = (object: ObjectSummary, column: Column) => `${object.id} ${column.field}`
const editing = ref('')
const edits = ref<Record<string, PropertyValue | null>>({})
const latest = new Map<string, number>()
let saves = 0
const container = ref<HTMLElement | null>(null)
const valueOf = (object: ObjectSummary, column: Column) => {
  const key = cellKey(object, column)
  return key in edits.value ? (edits.value[key] ?? undefined) : object.props[column.field]
}

function startEdit(object: ObjectSummary, column: Column) {
  if (!editable(column)) return
  // A checkbox has nothing to open: a click toggles it.
  if (column.def?.kind === 'checkbox') {
    const value = valueOf(object, column)
    void saveCell(object, column, { kind: 'checkbox', value: !(value?.kind === 'checkbox' && value.value) })
  } else editing.value = cellKey(object, column)
}

/** A click in a cell edits it, except on a link out (a URL's address), which opens as before. */
function cellClick(event: MouseEvent, object: ObjectSummary, column: Column) {
  if ((event.target as Element).closest('a[target="_blank"]')) return
  event.preventDefault()
  startEdit(object, column)
}

/** Editing ended; the focus goes back to the cell when nothing else took it (Enter, Escape). */
function endEdit(key: string) {
  if (editing.value !== key) return
  editing.value = ''
  void nextTick(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    container.value?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(key)}"]`)?.focus()
  })
}

async function saveCell(object: ObjectSummary, column: Column, value: PropertyValue | undefined) {
  const key = cellKey(object, column)
  const save = ++saves
  latest.set(key, save)
  edits.value = { ...edits.value, [key]: value ?? null }
  try {
    const saved = await setProperty(object.id, column.field, value)
    if (latest.get(key) === save) emit('moved', saved)
  } catch (error) {
    lastError.value = (error as Error).message
  } finally {
    if (latest.get(key) === save) {
      latest.delete(key)
      const { [key]: _done, ...rest } = edits.value
      edits.value = rest
    }
  }
}

function addOption(object: ObjectSummary, column: Column, option: SelectOption) {
  const type = typeOf(object)
  if (type) void addSelectOption(type, column.field, option).catch((error) => (lastError.value = (error as Error).message))
}

const cardVariant = computed<CardLayout>(() => (props.layout === 'wall' || props.layout === 'embed' ? 'wall' : props.layout === 'gallery' ? 'gallery' : 'grid'))
const activeCard = computed(() => props.cards?.[cardVariant.value])
const cardSize = computed(() => resolveCard(cardVariant.value, activeCard.value).size)
const wallGridClass = computed(() =>
  cardSize.value === 'sm'
    ? 'columns-1 gap-3 @md:columns-2 @2xl:columns-3 @5xl:columns-4 @7xl:columns-5'
    : cardSize.value === 'lg'
      ? 'columns-1 gap-3 @2xl:columns-2 @6xl:columns-3'
      : 'columns-1 gap-3 @lg:columns-2 @4xl:columns-3 @7xl:columns-4'
)
const cardGridClass = computed(() => {
  if (cardVariant.value === 'gallery') {
    return cardSize.value === 'sm'
      ? 'grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]'
      : cardSize.value === 'lg'
        ? 'grid-cols-[repeat(auto-fill,minmax(19rem,1fr))]'
        : 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]'
  }
  return cardSize.value === 'sm'
    ? 'grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]'
    : cardSize.value === 'lg'
      ? 'grid-cols-[repeat(auto-fill,minmax(21rem,1fr))]'
      : 'grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]'
})

</script>

<template>
  <!-- Board -->
  <BoardView
    v-if="layout === 'kanban'"
    :objects="objects"
    :group-field="groupField"
    :type-ids="typeIds"
    :board="board"
    :manual="manual ?? true"
    @menu="(event, object) => emit('menu', event, object)"
    @moved="emit('moved', $event)"
    @created="emit('created', $event)"
    @board="emit('board', $event)"
    @manual="emit('manual')"
  />

  <CalendarLayout
    v-else-if="layout === 'calendar'"
    :objects="objects"
    :type-ids="typeIds"
    :calendar="calendar"
    :readonly="readonly"
    @calendar="emit('calendar', $event)"
    @moved="emit('moved', $event)"
    @created="emit('created', $event)"
  />

  <!-- Container queries: the same view sits in a full page or in a narrow document column. -->
  <div v-else ref="container" class="@container">
    <section v-for="group in groups" :key="group.key" class="mt-4 first:mt-0">
      <header v-if="groupField" class="mb-3 flex items-center gap-2 text-sm">
        <span v-if="group.objectId"><ObjectChip :id="group.objectId" :tag="groupField === 'tags'" /></span>
        <PersonChip v-else-if="group.personId" :id="group.personId" />
        <span v-else class="rounded-md px-2 py-0.5 font-medium" :class="group.key === NO_VALUE ? 'text-ink-faint' : chip(group.color as never)">{{ group.label }}</span>
        <span class="text-xs text-ink-faint">{{ group.items.length }}</span>
      </header>

      <!-- List -->
      <div v-if="layout === 'list'" class="divide-y divide-line/70">
        <template v-for="object in shown(group)" :key="object.id">
          <div v-if="list?.fields" data-list-row class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 hover:bg-hover @lg:flex-nowrap" @contextmenu="emit('menu', $event, object)">
            <ObjectLink :id="object.id" class="flex min-w-0 flex-1 basis-full items-center gap-3 @lg:basis-0">
              <TypeIcon :icon="object.icon ?? typeOf(object)?.icon" fallback="ph:file-text" :color="objectColor(object, typeOf(object))" />
              <span class="min-w-0 flex-1 font-medium" :class="list.wrap ? 'break-words' : 'truncate'">{{ displayTitle(object, typeOf(object)) }}</span>
            </ObjectLink>
            <div v-if="fieldsOf(object).length" class="flex w-full min-w-0 items-center gap-3 overflow-hidden pl-9 @lg:w-auto @lg:max-w-[60%] @lg:pl-0" @click.stop @mousedown.stop>
              <span v-for="field in fieldsOf(object)" :key="field.field" :data-row-field="field.field" class="inline-flex min-w-0 items-center gap-1 overflow-hidden text-xs text-ink-soft [&_span]:min-w-0 [&_span]:truncate" :title="field.label">
                <AppIcon :fallback="field.icon" :size="12" class="shrink-0 text-ink-faint" />
                <span v-if="field.field === 'tags' || field.field === 'collections'" class="flex gap-1 overflow-hidden">
                  <ObjectChip v-for="id in field.field === 'tags' ? object.tagIds : object.collectionIds" :key="id" :id="id" :tag="field.field === 'tags'" />
                </span>
                <span v-else-if="field.field === 'type'" class="truncate">{{ typeOf(object) ? typeName(typeOf(object)!) : '' }}</span>
                <span v-else-if="field.field === 'createdAt' || field.field === 'updatedAt'" class="truncate">{{ formatRelative(object[field.field]) }}</span>
                <span v-else-if="field.field === 'createdVia' || field.field === 'updatedVia'" class="truncate">{{ object[field.field] }}</span>
                <span v-else-if="field.field === 'date'" class="truncate">{{ object.date ? formatDate(object.date) : '' }}</span>
                <span v-else-if="field.field === 'host'" class="truncate">{{ object.media?.host?.replace(/^www\./, '') }}</span>
                <PropertyDisplay v-else-if="field.def" :def="field.def" :value="object.props[field.field]" :object="object" :wrap="false" />
              </span>
            </div>
          </div>
          <ObjectLink v-else :id="object.id" data-list-row class="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-hover" @contextmenu="emit('menu', $event, object)">
            <TypeIcon :icon="object.icon ?? typeOf(object)?.icon" fallback="ph:file-text" :color="objectColor(object, typeOf(object))" />
            <span class="min-w-0 flex-1 font-medium" :class="list?.wrap ? 'break-words' : 'truncate'">{{ displayTitle(object, typeOf(object)) }}</span>
            <span class="hidden gap-1 md:flex" @click.prevent>
              <ObjectChip v-for="id in object.tagIds.slice(0, 3)" :key="id" :id="id" tag />
            </span>
            <span class="w-24 shrink-0 text-right text-xs text-ink-faint">{{ formatRelative(object.updatedAt) }}</span>
          </ObjectLink>
        </template>
      </div>

      <!-- Table: fixed column widths; the last, empty column takes the space left. -->
      <div v-else-if="layout === 'table'" class="overflow-x-auto rounded-xl border border-line">
        <table class="table-fixed text-sm" :style="{ width: `max(100%, ${tableWidth}px)` }">
          <colgroup>
            <col v-for="column in columns" :key="column.field" :style="{ width: `${widthOf(column)}px` }" />
            <col />
          </colgroup>
          <thead class="bg-raised text-left text-xs text-ink-faint">
            <tr>
              <th v-for="column in columns" :key="column.field" class="relative px-3 py-2 font-medium" :data-column="column.field">
                <span class="block truncate">{{ column.field === 'title' ? t('object.titleLabel') : column.label }}</span>
                <span
                  class="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none hover:bg-accent/30"
                  :title="t('views.dragToResize')"
                  @pointerdown.prevent="startResize($event, column)"
                />
              </th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="object in shown(group)" :key="object.id" class="border-t border-line hover:bg-hover/60" @contextmenu="emit('menu', $event, object)">
              <td
                v-for="column in columns"
                :key="column.field"
                class="overflow-hidden px-3 py-2 align-top"
                :class="column.wrap ? 'break-words' : 'whitespace-nowrap text-ellipsis'"
              >
                <ObjectLink v-if="column.field === 'title'" :id="object.id" class="font-medium hover:underline">
                  <AppIcon :icon="object.icon ?? typeOf(object)?.icon" fallback="ph:file-text" class="mr-2 inline-block align-[-2px] text-ink-soft" />{{ displayTitle(object, typeOf(object)) }}
                </ObjectLink>
                <span v-else-if="column.field === 'tags' || column.field === 'collections'" class="flex gap-1" :class="column.wrap ? 'flex-wrap' : 'overflow-hidden'">
                  <ObjectChip v-for="id in column.field === 'tags' ? object.tagIds : object.collectionIds" :key="id" :id="id" :tag="column.field === 'tags'" />
                </span>
                <span v-else-if="column.field === 'type'" class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs" :class="chip(typeOf(object)?.color)">
                  <AppIcon :icon="typeOf(object)?.icon" fallback="ph:cube" :size="12" />{{ typeOf(object) ? typeName(typeOf(object)!) : '' }}
                </span>
                <span v-else-if="column.field === 'createdAt' || column.field === 'updatedAt'" class="text-xs text-ink-faint">{{ formatRelative(object[column.field]) }}</span>
                <span v-else-if="column.field === 'date'">{{ object.date ? formatDate(object.date) : '' }}</span>
                <span v-else-if="column.field === 'host'">{{ object.media?.host?.replace(/^www\./, '') }}</span>
                <PropertyValueEditor
                  v-else-if="column.def && editing === cellKey(object, column)"
                  :def="column.def"
                  :value="valueOf(object, column)"
                  autofocus
                  class="-mx-2 -my-1.5"
                  @update="saveCell(object, column, $event)"
                  @add-option="addOption(object, column, $event)"
                  @close="endEdit(cellKey(object, column))"
                  @mousedown.stop
                />
                <div
                  v-else-if="column.def && editable(column)"
                  role="button"
                  tabindex="0"
                  class="-mx-1.5 -my-0.5 min-h-6 cursor-pointer rounded-md px-1.5 py-0.5 outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-1 focus-visible:ring-accent/50"
                  :class="column.wrap ? '' : 'overflow-hidden'"
                  :aria-label="t('views.editCellAria', { label: column.label })"
                  :data-edit="column.field"
                  :data-cell="cellKey(object, column)"
                  @mousedown.stop
                  @click.capture="cellClick($event, object, column)"
                  @keydown.enter.self.prevent="startEdit(object, column)"
                  @keydown.space.self.prevent="startEdit(object, column)"
                >
                  <PropertyDisplay :def="column.def" :value="valueOf(object, column)" :object="object" :wrap="column.wrap" />
                </div>
                <PropertyDisplay v-else-if="column.def" :def="column.def" :value="object.props[column.field]" :object="object" :wrap="column.wrap" />
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Wall: masonry columns -->
      <div v-else-if="cardVariant === 'wall'" :class="wallGridClass">
        <ObjectCard v-for="object in shown(group)" :key="object.id" :object="object" :type="typeOf(object)" variant="wall" :card="activeCard" @contextmenu="emit('menu', $event, object)" />
      </div>

      <!-- Grid and gallery -->
      <div v-else class="grid gap-3" :class="cardGridClass">
        <ObjectCard v-for="object in shown(group)" :key="object.id" :object="object" :type="typeOf(object)" :variant="cardVariant" :card="activeCard" @contextmenu="emit('menu', $event, object)" />
      </div>

      <button
        v-if="group.items.length > shown(group).length"
        :key="shown(group).length"
        v-near="() => drawMore(group)"
        class="mt-2 w-full rounded-lg py-2 text-center text-xs text-ink-faint hover:bg-hover hover:text-ink"
        @click="drawMore(group)"
      >
        {{ t('views.showMoreCount', { shown: shown(group).length.toLocaleString(formatLocale), total: group.items.length.toLocaleString(formatLocale) }) }}
      </button>
    </section>
  </div>
</template>
