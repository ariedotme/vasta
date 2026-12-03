<script setup lang="ts">
// A dashboard tile with today's daily note, edited in place; before there is one, a button that
// starts it (from the Daily note type's default template, as the calendar's day does).
import { ref } from 'vue'
import { api } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import { lastError, primeFromObject, refreshCounts, workspace } from '../../lib/state.ts'
import ObjectPage from '../../views/ObjectPage.vue'
import AppIcon from '../AppIcon.vue'
import { useToday } from './useToday.ts'

const { day, noteId, loaded } = useToday()
const starting = ref(false)

async function start() {
  if (!workspace.space || starting.value) return
  starting.value = true
  try {
    const note = await api.dailyNote(workspace.space.id, day.value)
    primeFromObject(note)
    noteId.value = note.id
    void refreshCounts()
  } catch (error) {
    lastError.value = (error as Error).message
  } finally {
    starting.value = false
  }
}
</script>

<template>
  <div class="px-3 pb-3">
    <ObjectPage v-if="noteId" :id="noteId" :key="noteId" variant="tile" />
    <button v-else-if="loaded" class="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-soft ring-1 ring-line hover:bg-hover hover:text-ink" :disabled="starting" @click="start">
      <AppIcon fallback="ph:plus" /> {{ starting ? t('calendar.day.starting') : t('calendar.day.startNote') }}
    </button>
  </div>
</template>
