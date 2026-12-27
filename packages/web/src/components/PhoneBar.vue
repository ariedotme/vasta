<script setup lang="ts">
// The bar along the bottom of a phone: Today, Tasks, Inbox, Calendar and Search (lib/phone-places.ts),
// with the round New button above it on the right: on a type's page it makes a new object of that
// type, as the page's own "+" does; elsewhere it asks which type, as the sidebar's New does. The
// drawer (z-30) and dialogs and sheets (z-40, z-50) cover both. On a whiteboard's page the button is
// away: the board's zoom and undo buttons are in that corner. On the share page and a reminder's too:
// what came in is answered there, by buttons on the same side. App.vue decides when both are `shown`
// (not while the on-screen keyboard is up) and sets --phone-bar-space, which everything that must
// clear the bar reads. The sheet that asks for a type stays without them: its filter takes the
// focus, which brings the keyboard up.
import { computed, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import type { ObjectType } from '@vasta/core'
import { createObject, isTodayRoute } from '../lib/actions.ts'
import { t, typeName, typePluralName } from '../lib/i18n.ts'
import { activePlace, BAR_HEIGHT, NEW_BUTTON_ROOM, phonePlaces, type PhonePlace } from '../lib/phone-places.ts'
import { systemType, typesById, ui } from '../lib/state.ts'
import { createNew } from '../lib/templates.ts'
import AppIcon from './AppIcon.vue'
import PopoverMenu from './PopoverMenu.vue'
import TypePicker from './TypePicker.vue'

defineProps<{ shown: boolean }>()
const route = useRoute()
const router = useRouter()

const places = computed(() => phonePlaces({ taskTypeId: systemType('task')?.id }))
const current = computed(() => activePlace(places.value, route.path, isTodayRoute(route)))
const LABELS = { today: 'common.today', inbox: 'nav.inboxShort', calendar: 'common.calendar', search: 'common.search' } as const
const label = (place: PhonePlace) => (place.id === 'tasks' ? typePluralName(systemType('task')) : t(LABELS[place.id]))

/**
 * The place showing, tapped again, goes back to its start (the calendar to today) or to its top;
 * neither adds a step for Back. A page scrolls in <main>, or in its own box (`data-page-scroll`: Today).
 */
function again(event: MouseEvent, place: PhonePlace) {
  event.preventDefault()
  if (place.id === 'calendar' && route.fullPath !== place.to) void router.replace(place.to!)
  else for (const box of document.querySelectorAll('main, main [data-page-scroll]')) box.scrollTo({ top: 0, behavior: 'smooth' })
}

/** The type whose page is open: New makes one of it. */
const pageType = computed<ObjectType | undefined>(() => (route.path.startsWith('/t/') ? typesById.value.get(route.params.id as string) : undefined))
const newButton = ref<HTMLElement | null>(null)
const newOpen = ref(false)
const newShown = computed(() => !ui.whiteboardPage && route.path !== '/share' && !route.path.startsWith('/remind/'))
const plus = () => (pageType.value ? void createNew(pageType.value) : (newOpen.value = !newOpen.value))
async function pickType(type: ObjectType) {
  newOpen.value = false
  await createObject(type.id)
}
</script>

<template>
  <button
    v-if="shown && newShown"
    ref="newButton"
    class="fixed right-4 z-20 grid h-[52px] w-[52px] place-items-center rounded-full bg-ink text-surface shadow-lg active:opacity-80"
    :style="{ bottom: `calc(env(safe-area-inset-bottom) + ${BAR_HEIGHT} + (${NEW_BUTTON_ROOM} - 52px) / 2)` }"
    :aria-label="pageType ? t('nav.newOfType', { type: typeName(pageType) }) : t('common.new')"
    data-phone-new
    @click="plus"
  >
    <AppIcon fallback="ph:plus" :size="24" />
  </button>
  <PopoverMenu v-model:open="newOpen" :anchor="newButton">
    <TypePicker @pick="pickType" />
  </PopoverMenu>
  <nav
    v-if="shown"
    class="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    :aria-label="t('nav.places')"
    data-phone-bar
  >
    <template v-for="place in places" :key="place.id">
      <RouterLink v-if="place.to" v-slot="{ href, navigate }" :to="place.to" custom>
        <a
          :href="href"
          class="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-xs"
          :class="current === place.id ? 'text-accent' : 'text-ink-soft'"
          :style="{ height: BAR_HEIGHT }"
          :aria-current="current === place.id ? 'page' : undefined"
          :data-place="place.id"
          @click="current === place.id ? again($event, place) : navigate($event)"
        >
          <AppIcon :fallback="place.fallback" :size="22" /><span class="w-full truncate text-center">{{ label(place) }}</span>
        </a>
      </RouterLink>
      <button v-else class="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-xs text-ink-soft" :style="{ height: BAR_HEIGHT }" :data-place="place.id" @click="ui.paletteOpen = true">
        <AppIcon :fallback="place.fallback" :size="22" /><span class="w-full truncate text-center">{{ label(place) }}</span>
      </button>
    </template>
  </nav>
</template>
