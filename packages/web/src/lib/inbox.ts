// The word for inbox items marked as dealt with ("Reviewed" unless the user picked another in
// Settings › Inbox), and whether those items fade in the inbox and the daily notes (off by default);
// and the inbox itself, for the Inbox page and the dashboard tile.
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { dayKey } from './actions.ts'
import { api, type InboxItem } from './api.ts'
import { onChange } from './events.ts'
import { t } from './i18n.ts'
import { openObject } from './open.ts'
import { session } from './session.ts'
import { lastError, notice, primeSummaries, systemType, workspace } from './state.ts'

export const DEFAULT_REVIEWED_LABEL = 'Reviewed'

export const reviewed = computed(() => {
  const word = session.user?.inbox?.reviewedLabel || t('settings.inbox.defaultReviewed')
  // "Reviewed" → "Mark reviewed"; an acronym stays as typed.
  const lower = word === word.toUpperCase() ? word : word.charAt(0).toLowerCase() + word.slice(1)
  return { word, lower, fade: !!session.user?.inbox?.fadeReviewed }
})

/**
 * The inbox of the open space over the last `days` days, kept current while it is shown: new
 * captures (and items marked in a daily note) come in as their daily notes change.
 */
export function useInbox(days: Ref<number>) {
  const items = ref<InboxItem[]>([])
  const loading = ref(true)

  async function load() {
    if (!workspace.space) return
    try {
      const result = await api.inbox(workspace.space.id, dayKey(), days.value)
      primeSummaries(result.objects)
      items.value = result.items
    } catch (error) {
      lastError.value = (error as Error).message
    } finally {
      loading.value = false
    }
  }
  onMounted(load)

  let reloadTimer: ReturnType<typeof setTimeout> | undefined
  const stop = onChange((event) => {
    if (event.kind !== 'object' || event.typeId !== systemType('daily-note')?.id) return
    clearTimeout(reloadTimer)
    reloadTimer = setTimeout(load, 300)
  })
  onBeforeUnmount(() => {
    stop()
    clearTimeout(reloadTimer)
  })

  /** Marks an item reviewed (or not), with an undo when it is marked. */
  async function setDone(item: InboxItem, done: boolean, undoable = true) {
    item.done = done
    try {
      await api.setCaptureDone(item.noteId, item.id, done)
      if (done && undoable) notice.value = { message: t('inbox.marked', { word: reviewed.value.lower }), action: { label: t('common.undo'), run: () => setDone(item, false, false) } }
    } catch (error) {
      item.done = !done
      lastError.value = (error as Error).message
    }
  }

  return { items, loading, load, setDone }
}

/** Opens the daily note an item was captured into, at the item. */
export const openInNote = (item: InboxItem) => openObject(item.noteId, { query: { capture: item.id } })
