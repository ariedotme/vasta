<script setup lang="ts">
// A dashboard tile with what is on today: the calendar's day as a list (all-day entries first, then
// by time). Objects open on a click; tasks check off in place.
import { computed, provide } from 'vue'
import type { CalendarEntry } from '@vasta/core'
import { ENTRY_DRAGGING } from '../../lib/calendar-drag.ts'
import { formatClock } from '../../lib/calendar.ts'
import { t } from '../../lib/i18n.ts'
import { openObject } from '../../lib/open.ts'
import CalendarEntryItem from '../calendar/CalendarEntryItem.vue'
import { useToday } from './useToday.ts'

const { entries, sources, loaded } = useToday()

// A tile is no place to drag entries to another day or time.
provide(ENTRY_DRAGGING, { movable: () => false, resizable: () => false, drop: () => {} })

const scheduled = computed(() => [...entries.value].sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start)))
const details = (entry: CalendarEntry) => entry.objectId && void openObject(entry.objectId)
</script>

<template>
  <div class="px-3 pb-3">
    <p v-if="loaded && !scheduled.length" class="py-1 text-sm text-ink-faint">{{ t('calendar.day.nothingScheduled') }}</p>
    <div v-else class="space-y-1">
      <div v-for="entry in scheduled" :key="entry.key" class="flex items-stretch gap-2">
        <span class="w-12 shrink-0 pt-1 text-right text-xs tabular-nums text-ink-faint">{{ entry.allDay ? t('dateEditor.allDay') : formatClock(entry.start) }}</span>
        <div class="min-w-0 flex-1 text-sm">
          <CalendarEntryItem :entry="entry" variant="block" :source="sources.get(entry.sourceId ?? '')" @details="details" />
        </div>
      </div>
    </div>
  </div>
</template>
