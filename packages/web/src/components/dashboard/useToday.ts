// What is on today in the open space (the calendar's day: entries and the daily note), for the
// dashboard's Agenda and Today's note tiles. Loaded when a tile opens and again when something
// changes in the space (debounced), or the day turns.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { CalendarEntry, CalendarSource, Id } from '@vasta/core'
import { dayKey } from '../../lib/actions.ts'
import { api } from '../../lib/api.ts'
import { viewerTimeZone } from '../../lib/calendar.ts'
import { onChange } from '../../lib/events.ts'
import { primeSummaries, workspace } from '../../lib/state.ts'

export function useToday() {
  const day = ref(dayKey())
  const entries = ref<CalendarEntry[]>([])
  const sources = ref(new Map<Id, CalendarSource>())
  const noteId = ref<Id | undefined>()
  const loaded = ref(false)
  let seq = 0

  async function load() {
    const space = workspace.space
    if (!space) return
    const id = ++seq
    day.value = dayKey()
    try {
      const data = await api.calendar(space.id, day.value, day.value, viewerTimeZone())
      if (id !== seq) return
      primeSummaries(data.objects)
      entries.value = data.entries.filter((e) => e.kind !== 'daily-note')
      noteId.value = data.entries.find((e) => e.kind === 'daily-note' && e.startDay === day.value)?.objectId
    } catch {
      // Offline without a replica: keep what was shown.
    } finally {
      if (id === seq) loaded.value = true
    }
  }

  async function loadSources() {
    if (!workspace.space) return
    const list = await api.calendarSources(workspace.space.id).catch(() => [] as CalendarSource[])
    sources.value = new Map(list.map((s) => [s.id, s]))
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const later = () => {
    clearTimeout(timer)
    timer = setTimeout(load, 800)
  }
  const stop = onChange((event) => {
    if (event.kind === 'object' || event.kind === 'calendar') later()
  })
  // The day turns while the page stays open.
  const clock = setInterval(() => day.value !== dayKey() && void load(), 60_000)

  onMounted(() => {
    void load()
    void loadSources()
  })
  onBeforeUnmount(() => {
    stop()
    clearTimeout(timer)
    clearInterval(clock)
  })

  return { day, entries, sources, noteId, loaded, load }
}
