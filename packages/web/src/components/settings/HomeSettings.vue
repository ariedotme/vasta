<script setup lang="ts">
// Home: the page this space opens with (the sidebar's first row, ⌘`, the start page). Off until a
// page is chosen; kept on the account, per space, so every device has it.
import { computed, ref } from 'vue'
import type { ObjectSummary } from '@vasta/core'
import { api } from '../../lib/api.ts'
import { displayTitle } from '../../lib/format.ts'
import { homeId, setHome } from '../../lib/home.ts'
import { t } from '../../lib/i18n.ts'
import { keysOf } from '../../lib/shortcuts.ts'
import { lastError, primeFromObject, primeSummaries, summaryOf, systemType, typesById, workspace } from '../../lib/state.ts'
import AppIcon from '../AppIcon.vue'
import ObjectLink from '../ObjectLink.vue'
import ObjectPicker from '../ObjectPicker.vue'
import PopoverMenu from '../PopoverMenu.vue'
import SettingsSection from './SettingsSection.vue'
import { primary, secondary } from './styles.ts'

const summary = computed(() => (homeId.value ? summaryOf(homeId.value) : undefined))
const type = computed(() => typesById.value.get(summary.value?.typeId ?? ''))
const chooser = ref<HTMLElement | null>(null)
const choosing = ref(false)
const making = ref(false)

async function choose(object: ObjectSummary) {
  choosing.value = false
  primeSummaries([object])
  await setHome(object.id)
}

/** A new dashboard named Home, made this space's Home. */
async function newDashboard() {
  const dashboard = systemType('dashboard')
  if (!dashboard || making.value) return
  making.value = true
  try {
    const object = await api.createObject({ typeId: dashboard.id, title: t('common.home') })
    primeFromObject(object)
    await setHome(object.id)
  } catch (error) {
    lastError.value = (error as Error).message
  } finally {
    making.value = false
  }
}
</script>

<template>
  <SettingsSection id="home" :title="t('settings.section.home')">
    <p class="text-sm text-ink-soft">{{ t('home.settingsHint', { space: workspace.space?.name ?? '', keys: keysOf('home') }) }}</p>
    <div class="mt-4 flex flex-wrap items-center gap-2">
      <template v-if="homeId">
        <ObjectLink :id="homeId" class="flex min-w-0 items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-hover">
          <AppIcon :icon="summary?.icon ?? type?.icon" fallback="ph:house" class="shrink-0 text-ink-soft" />
          <span class="truncate font-medium">{{ summary ? displayTitle(summary, type) : t('common.loading') }}</span>
        </ObjectLink>
        <button ref="chooser" :class="secondary" @click="choosing = !choosing">{{ t('home.change') }}</button>
        <button :class="secondary" @click="setHome(null)">{{ t('home.turnOff') }}</button>
      </template>
      <template v-else>
        <button v-if="systemType('dashboard')" :class="primary" :disabled="making" @click="newDashboard"><AppIcon fallback="ph:squares-four" class="-mt-0.5 mr-1 inline" />{{ t('home.newDashboard') }}</button>
        <button ref="chooser" :class="secondary" @click="choosing = !choosing">{{ t('home.choose') }}</button>
      </template>
    </div>
    <PopoverMenu v-model:open="choosing" :anchor="chooser" placement="bottom-start" width="20rem">
      <ObjectPicker no-create @pick="choose" />
    </PopoverMenu>
  </SettingsSection>
</template>
