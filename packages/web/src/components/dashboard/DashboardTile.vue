<script setup lang="ts">
// One tile of a dashboard: what it holds (an object in one of its views, text of its own, or one of
// the app's panels) in a frame, with a handle to drag it by and a menu (on its top edge, shown on
// hover) and a corner to resize it by. A tile that fits its height to what it holds reports that height
// (`measure`); the grid turns it into rows.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { tileTextField, type DashboardTile, type Id, type ObjectSummary, type ObjectType } from '@vasta/core'
import type { Y } from '@vasta/editor-schema/yjs'
import { blockBackgroundClasses, iconTextClasses } from '../../lib/colors.ts'
import { displayTitle } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { imageOf } from '../../lib/media.ts'
import { openObject } from '../../lib/open.ts'
import { dayKey } from '../../lib/actions.ts'
import DocEditor from '../../editor/DocEditor.vue'
import ObjectPage from '../../views/ObjectPage.vue'
import AppIcon from '../AppIcon.vue'
import HabitChecklist from '../HabitChecklist.vue'
import ObjectCard from '../ObjectCard.vue'
import ObjectLink from '../ObjectLink.vue'
import QueryEmbed from '../QueryEmbed.vue'
import BoardCardProperties from '../whiteboard/BoardCardProperties.vue'
import BoardEmbed from '../whiteboard/BoardEmbed.vue'
import TileAgenda from './TileAgenda.vue'
import TileDaily from './TileDaily.vue'
import TileInbox from './TileInbox.vue'

const props = defineProps<{
  tile: DashboardTile
  doc: Y.Doc
  dashboardId: Id
  summary?: ObjectSummary | undefined
  type?: ObjectType | undefined
  /** Its height follows what it holds (the grid sizes it from `measure`). */
  auto: boolean
  readonly?: boolean
  /** It can be dragged and resized (not when the grid stacks tiles in one column). */
  movable: boolean
  /** Being dragged or resized: its chrome stays shown. */
  active?: boolean
}>()
const emit = defineEmits<{ grip: [event: PointerEvent]; resize: [event: PointerEvent]; menu: [anchor: HTMLElement]; measure: [height: number] }>()

const system = computed(() => props.type?.system)
const objectView = computed(() => (props.tile.kind === 'object' ? (props.tile.view ?? 'card') : undefined))
const image = computed(() => (props.summary ? imageOf(props.summary) : undefined))
/** An object's contents in a tile: a query's results, a picture, a board, or the editable text. */
const contents = computed(() => {
  if (objectView.value !== 'embed' || !props.summary) return undefined
  if (system.value === 'query') return 'query'
  if (image.value) return 'image'
  if (system.value === 'whiteboard') return 'board'
  if (system.value === 'dashboard') return undefined
  return 'text'
})
/** Tiles that draw their own frame and title (cards, one line, a query). */
const ownFrame = computed(() => props.tile.kind === 'object' && (objectView.value !== 'embed' || contents.value === 'query' || !contents.value))
const framed = computed(() => !props.tile.bare && !ownFrame.value)
const header = computed(() => {
  if (props.tile.kind === 'agenda') return { icon: 'ph:clock', title: t('dashboard.tile.agenda') }
  if (props.tile.kind === 'daily') return { icon: 'ph:calendar-check', title: t('dashboard.tile.daily') }
  if (props.tile.kind === 'inbox') return { icon: 'ph:tray', title: t('common.inbox') }
  if (props.tile.kind === 'object' && (contents.value === 'text' || contents.value === 'board') && props.summary) return { icon: undefined, title: displayTitle(props.summary, props.type) }
  return undefined
})

// Height of what it holds, for tiles that fit it.
const frame = ref<HTMLElement | null>(null)
let observer: ResizeObserver | undefined
watch(
  [frame, () => props.auto],
  ([el, auto]) => {
    observer?.disconnect()
    if (!el || !auto) return
    observer = new ResizeObserver(() => emit('measure', el.offsetHeight))
    observer.observe(el)
  },
  { immediate: true }
)
onBeforeUnmount(() => observer?.disconnect())

const menuButton = ref<HTMLElement | null>(null)
const today = dayKey()
</script>

<template>
  <div class="group/tile relative h-full" :data-tile="tile.id">
    <div
      ref="frame"
      class="relative flex flex-col"
      :class="[
        auto ? 'h-auto' : 'h-full',
        framed ? ['overflow-hidden rounded-xl border shadow-sm', tile.color ? [blockBackgroundClasses[tile.color], 'border-transparent'] : 'border-line bg-surface'] : '',
        !framed && tile.color && !ownFrame ? ['rounded-xl', blockBackgroundClasses[tile.color]] : '',
      ]"
    >
      <!-- Title of panels and of objects shown whole -->
      <div v-if="header" class="flex shrink-0 items-center gap-1.5 px-3 pb-1.5 pt-2.5 text-sm font-semibold text-ink-soft">
        <AppIcon v-if="header.icon" :fallback="header.icon" :size="15" />
        <AppIcon v-else :icon="summary?.icon ?? type?.icon" fallback="ph:file-text" :size="15" :class="type?.color ? iconTextClasses[type.color] : ''" />
        <ObjectLink v-if="tile.kind === 'object'" :id="tile.objectId" class="truncate text-ink hover:underline">{{ header.title }}</ObjectLink>
        <span v-else class="truncate">{{ header.title }}</span>
      </div>

      <div class="min-h-0" :class="auto ? '' : 'flex-1 overflow-y-auto overscroll-contain'">
        <!-- Text of its own -->
        <div v-if="tile.kind === 'text'" class="px-4 py-3 dashboard-text" :class="tile.bare ? 'px-1' : ''">
          <DocEditor :doc="undefined" :text="{ doc, field: tileTextField(tile.id) }" :object-id="dashboardId" :placeholder="t('dashboard.textPlaceholder')" />
        </div>

        <HabitChecklist v-else-if="tile.kind === 'habits'" :day="today" variant="column" class="p-3" />
        <TileAgenda v-else-if="tile.kind === 'agenda'" />
        <TileDaily v-else-if="tile.kind === 'daily'" />
        <TileInbox v-else-if="tile.kind === 'inbox'" />

        <template v-else-if="tile.kind === 'object'">
          <div v-if="!summary" class="grid h-full min-h-16 place-items-center rounded-xl border border-dashed border-line-strong text-sm text-ink-faint">{{ t('dashboard.missingObject') }}</div>
          <ObjectLink v-else-if="objectView === 'compact'" :id="tile.objectId" class="flex h-full min-h-10 items-center gap-2 overflow-hidden rounded-xl border border-line bg-surface px-3 shadow-sm hover:border-line-strong">
            <AppIcon :icon="summary.icon ?? type?.icon" fallback="ph:file-text" :class="type?.color ? iconTextClasses[type.color] : 'text-ink-soft'" />
            <span class="truncate font-medium">{{ displayTitle(summary, type) }}</span>
          </ObjectLink>
          <button v-else-if="objectView === 'properties'" class="block h-full w-full text-left" @click="openObject(tile.objectId)">
            <BoardCardProperties :object="summary" :type="type" :fields="tile.kind === 'object' ? tile.fields : undefined" :class="auto ? '' : 'h-full'" />
          </button>
          <QueryEmbed v-else-if="contents === 'query'" :object-id="tile.objectId" :parent-id="dashboardId" :readonly="readonly" class="dashboard-query" :class="auto ? '' : 'min-h-full'" />
          <img v-else-if="contents === 'image'" :src="image" alt="" class="block w-full cursor-pointer object-cover" :class="auto ? 'h-auto' : 'h-full'" @click="openObject(tile.objectId)" />
          <div v-else-if="contents === 'board'" class="px-2 pb-2"><BoardEmbed :board-id="tile.objectId" :frame-id="null" :editable="false" /></div>
          <div v-else-if="contents === 'text'" class="px-4 pb-3"><ObjectPage :id="tile.objectId" :key="tile.objectId" variant="tile" /></div>
          <button v-else class="block h-full w-full text-left" @click="openObject(tile.objectId)">
            <ObjectCard :object="summary" :type="type" variant="grid" :class="auto ? '' : 'h-full'" />
          </button>
        </template>
      </div>
    </div>

    <!-- Handle, menu and resize corner -->
    <template v-if="!readonly">
      <button
        v-if="movable"
        class="absolute left-1/2 top-0 z-10 flex h-4 w-10 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full border border-line bg-surface text-ink-faint shadow-sm transition-opacity hover:text-ink active:cursor-grabbing"
        :class="active ? 'opacity-100' : 'opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-70'"
        :title="t('dashboard.dragTile')"
        :aria-label="t('dashboard.dragTile')"
        @pointerdown.prevent="emit('grip', $event)"
      >
        <AppIcon fallback="ph:dots-six" :size="14" />
      </button>
      <button
        ref="menuButton"
        class="absolute right-4 top-0 z-10 flex h-5 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-surface text-ink-soft shadow-sm transition-opacity hover:bg-hover hover:text-ink"
        :class="active ? 'opacity-100' : 'opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-70'"
        :title="t('dashboard.tileMenu')"
        :aria-label="t('dashboard.tileMenu')"
        @click="emit('menu', menuButton!)"
      >
        <AppIcon fallback="ph:dots-three" :size="15" />
      </button>
      <div
        v-if="movable"
        class="absolute bottom-0 right-0 z-10 h-4 w-4 cursor-nwse-resize touch-none transition-opacity"
        :class="active ? 'opacity-100' : 'opacity-0 group-hover/tile:opacity-100 [@media(hover:none)]:opacity-70'"
        :title="t('dashboard.resizeTile')"
        @pointerdown.prevent="emit('resize', $event)"
      >
        <svg viewBox="0 0 16 16" class="h-4 w-4 text-ink-faint"><path d="M14 6v8H6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* Text tiles: the editor's own page padding is the tile's. */
.dashboard-text :deep(.ProseMirror) {
  min-height: 1.5rem;
}
</style>
