<script setup lang="ts">
// A dashboard tile with the inbox: what was captured in the last two weeks and is not reviewed yet,
// newest first, the first few of them. An item is marked reviewed (or the user's word for it) in place, and opens in its
// daily note on a click.
import { computed, ref } from 'vue'
import { addDays } from '@vasta/core'
import { dayKey } from '../../lib/actions.ts'
import type { InboxItem } from '../../lib/api.ts'
import { channelIconName, formatCaptureTime, formatChannel, formatLongDay } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { openInNote, reviewed, useInbox } from '../../lib/inbox.ts'
import { openContextMenu } from '../../lib/overlays.ts'
import AppIcon from '../AppIcon.vue'
import DocPreview from '../DocPreview.ts'

const days = ref(14)
const LIMIT = 8
const { items, loading, setDone } = useInbox(days)

/** Items still to review, and the ones marked here (until the tile is shown again), so a mark can be undone in place. */
const marked = ref(new Set<string>())
const shown = computed(() => items.value.filter((i) => !i.done || marked.value.has(i.id)))
const open = computed(() => items.value.filter((i) => !i.done).length)
const listed = computed(() => shown.value.slice(0, LIMIT))

const today = dayKey()
const dayLabel = (day: string) => (day === today ? t('common.today') : day === addDays(today, -1) ? t('common.yesterday') : formatLongDay(`${day}T00:00:00.000Z`))

function toggle(item: InboxItem) {
  marked.value.add(item.id)
  void setDone(item, !item.done)
}

function itemMenu(event: MouseEvent, item: InboxItem) {
  openContextMenu(event, [
    { label: t('inbox.openSource'), icon: 'ph:arrow-square-out', run: () => openInNote(item) },
    item.done
      ? { label: t('inbox.markNotReviewed', { word: reviewed.value.lower }), icon: 'ph:circle', run: () => toggle(item) }
      : { label: t('inbox.markReviewed', { word: reviewed.value.lower }), icon: 'ph:check-circle', run: () => toggle(item) },
  ])
}
</script>

<template>
  <div class="px-3 pb-3">
    <p v-if="loading" class="py-1 text-sm text-ink-faint">{{ t('common.loading') }}</p>
    <p v-else-if="!shown.length" class="flex items-center gap-1.5 py-1 text-sm text-ink-faint">
      <AppIcon :fallback="items.length ? 'ph:check-circle' : 'ph:tray'" :size="15" />
      {{ items.length ? t('inbox.allReviewed', { word: reviewed.lower }) : t('inbox.empty', { days }) }}
    </p>
    <ul v-else class="space-y-1">
      <li
        v-for="item in listed"
        :key="item.id"
        class="group/item flex gap-1.5 rounded-lg px-1 py-1 hover:bg-hover"
        :class="item.done ? 'opacity-55' : ''"
        @contextmenu="itemMenu($event, item)"
      >
        <button
          class="grid h-6 w-6 shrink-0 place-items-center rounded-full text-ink-faint hover:text-ink"
          :title="item.done ? t('inbox.markNotReviewed', { word: reviewed.lower }) : t('inbox.markReviewed', { word: reviewed.lower })"
          :aria-pressed="item.done"
          @click="toggle(item)"
        >
          <AppIcon :fallback="item.done ? 'ph:check-circle-fill' : 'ph:circle'" :size="17" :class="item.done ? 'text-green-600' : ''" />
        </button>
        <button class="min-w-0 flex-1 text-left" :title="t('inbox.openSource')" @click="openInNote(item)">
          <span class="flex items-center gap-1 text-xs text-ink-faint">
            <AppIcon :fallback="channelIconName(item.channel)" :size="12" class="text-ink-soft" />
            <span class="truncate">{{ dayLabel(item.day) }} · <span class="tabular-nums">{{ formatCaptureTime(item.at) }}</span> · {{ formatChannel(item.channel) }}</span>
          </span>
          <DocPreview class="tile-inbox-preview text-sm" :content="item.content" />
        </button>
      </li>
    </ul>
    <RouterLink v-if="!loading && items.length" to="/inbox" class="mt-1.5 flex items-center gap-1 px-1 text-xs text-ink-faint hover:text-ink">
      {{ open ? t('dashboard.inboxOpen', { count: open }) : t('common.inbox') }}
      <AppIcon fallback="ph:arrow-right" :size="12" />
    </RouterLink>
  </div>
</template>

<style scoped>
/* A few lines of each item: the inbox page shows the rest. */
.tile-inbox-preview {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
