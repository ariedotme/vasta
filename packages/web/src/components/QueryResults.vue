<script setup lang="ts">
// Live results of a query, laid out as the query says. Re-runs when the query changes and when
// objects change anywhere (debounced), so embedded queries stay current.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { BoardSettings, CalendarSettings, Id, ObjectSummary, QueryDef, TableSettings } from '@vasta/core'
import { pinMenu } from '../lib/actions.ts'
import { onChange } from '../lib/events.ts'
import { displayTitle } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { openContextMenu } from '../lib/overlays.ts'
import { runServerQuery } from '../lib/query.ts'
import { primeSummaries, typesById } from '../lib/state.ts'
import ObjectCollection from './ObjectCollection.vue'
import { copyObjectLink, openObject } from '../lib/open.ts'

/** `readonly`: property cells of a table do not edit (a whiteboard card, a page that cannot be edited). */
const props = defineProps<{ query: QueryDef; parentId?: Id; limit?: number; readonly?: boolean }>()
const emit = defineEmits<{ table: [table: TableSettings]; board: [board: BoardSettings]; calendar: [calendar: CalendarSettings | undefined] }>()

const results = ref<ObjectSummary[]>([])
const loading = ref(true)
const failed = ref(false)
const showAll = ref(false)
let seq = 0

async function load() {
  const mine = ++seq
  try {
    const list = await runServerQuery(props.query, props.parentId)
    if (mine !== seq) return
    primeSummaries(list)
    results.value = list
    failed.value = false
  } catch {
    if (mine === seq) failed.value = true
  } finally {
    if (mine === seq) loading.value = false
  }
}

watch(() => [JSON.stringify(props.query), props.parentId], () => void load(), { immediate: true })

let timer: ReturnType<typeof setTimeout> | undefined
const stop = onChange((event) => {
  // Typing in the page that embeds the query saves it constantly; that alone changes no results.
  if (event.kind !== 'object' || event.id === props.parentId) return
  clearTimeout(timer)
  timer = setTimeout(() => void load(), 400)
})
onBeforeUnmount(() => {
  stop()
  clearTimeout(timer)
})

// A calendar places every result on its day: a limit would leave some days out.
const limited = computed(() => !!props.limit && !showAll.value && props.query.layout !== 'calendar')
const shown = computed(() => (limited.value ? results.value.slice(0, props.limit) : results.value))

function moved(saved: ObjectSummary) {
  const index = results.value.findIndex((o) => o.id === saved.id)
  if (index >= 0) results.value[index] = { ...saved, preview: results.value[index]!.preview }
  void load()
}


function objectMenu(event: MouseEvent, object: ObjectSummary) {
  openContextMenu(event, [
    { kind: 'heading', label: displayTitle(object, typesById.value.get(object.typeId)) },
    { label: t('common.open'), icon: 'ph:arrow-square-out', run: () => openObject(object.id) },
    { label: t('nav.copyLink'), icon: 'ph:link', run: () => copyObjectLink(object.id) },
    pinMenu(object.id),
  ])
}

defineExpose({ count: computed(() => results.value.length) })
</script>

<template>
  <div>
    <p v-if="loading" class="py-3 text-sm text-ink-faint">{{ t('common.loading') }}</p>
    <p v-else-if="failed" class="py-3 text-sm text-red-600">{{ t('query.failed') }}</p>
    <p v-else-if="!results.length" class="py-3 text-sm text-ink-faint">{{ t('query.empty') }}</p>
    <template v-else>
      <ObjectCollection
        :objects="shown"
        :layout="query.layout ?? 'list'"
        :group-field="query.groupBy?.[0]?.field ?? ''"
        :type-ids="query.typeIds"
        :table="query.table"
        :list="query.list"
        :board="query.board"
        :cards="query.cards"
        :calendar="query.calendar"
        :manual="!query.sort?.length"
        :open-in="query.openIn"
        :readonly="readonly"
        @table="emit('table', $event)"
        @board="emit('board', $event)"
        @calendar="emit('calendar', $event)"
        @moved="moved({ ...$event, preview: '' })"
        @created="void load()"
        @menu="objectMenu"
      />
      <button v-if="limited && results.length > limit!" class="mt-2 text-xs text-ink-faint hover:text-ink" @click="showAll = true">
        {{ t('query.showAll', { count: results.length }) }}
      </button>
    </template>
  </div>
</template>
