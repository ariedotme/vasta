<script setup lang="ts">
// Android PWA Web Share Target landing page (/share): receives links, text and files stashed by
// public/sw.js (or GET query params), lets the user review or pick a space, and captures them
// into today's note (or a typed object via "/Type …").
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { findUrls } from '@vasta/core'
import type { CaptureAnswer } from '@vasta/core/client'
import { captureSpace, captureText, openCapture, todayRoute } from '../lib/actions.ts'
import { api } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { clearSharedPayload, composeShareText, formatShareSize, readSharedPayload, sharePayloadFromQuery } from '../lib/share.ts'
import { loadWorkspace, notice, workspace } from '../lib/state.ts'
import AppIcon from '../components/AppIcon.vue'

interface AttachedFile {
  file: File
  preview?: string
}

const route = useRoute()
const router = useRouter()

const shareId = computed(() => (typeof route.query.id === 'string' ? route.query.id : ''))
const loading = ref(true)
const empty = ref(false)
const saving = ref(false)
const error = ref('')
const text = ref('')
const files = ref<AttachedFile[]>([])
const spaceId = ref(captureSpace()?.id ?? workspace.space?.id ?? '')

const selectedSpace = computed(() => workspace.spaces.find((s) => s.id === spaceId.value) ?? captureSpace())
const canSave = computed(() => !saving.value && !!selectedSpace.value && (!!text.value.trim() || files.value.length > 0))

function revokePreviews(list: AttachedFile[]) {
  for (const item of list) if (item.preview) URL.revokeObjectURL(item.preview)
}

function removeFile(index: number) {
  const [removed] = files.value.splice(index, 1)
  if (removed?.preview) URL.revokeObjectURL(removed.preview)
}

let loadToken = 0
async function loadShare() {
  const token = ++loadToken
  loading.value = true
  empty.value = false
  error.value = ''
  text.value = ''
  revokePreviews(files.value)
  files.value = []
  try {
    const payload = (shareId.value ? await readSharedPayload(shareId.value) : null) ?? sharePayloadFromQuery(route.query)
    if (token !== loadToken) return
    if (!payload || (!composeShareText(payload) && !payload.files.length)) {
      empty.value = true
      return
    }
    text.value = composeShareText(payload)
    files.value = payload.files.map((file) => ({
      file,
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
    }))
  } catch (failure) {
    if (token !== loadToken) return
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (token === loadToken) loading.value = false
  }
}

watch(() => route.fullPath, () => void loadShare(), { immediate: true })

onBeforeUnmount(() => revokePreviews(files.value))

async function cancel() {
  if (shareId.value) await clearSharedPayload(shareId.value).catch(() => {})
  await router.replace('/')
}

async function save() {
  const space = selectedSpace.value
  if (!canSave.value || !space) return
  saving.value = true
  error.value = ''
  try {
    const trimmed = text.value.trim()
    let lastAnswer: CaptureAnswer | undefined
    let madeId: string | undefined
    let foodSummary: string | undefined

    if (files.value.length) {
      // Plain text accompanies the first file as its caption; a typed line or a URL goes through text capture too.
      const separateText = trimmed && (trimmed.startsWith('/') || findUrls(trimmed).length > 0)
      const caption = !separateText && trimmed ? trimmed : undefined
      for (let i = 0; i < files.value.length; i++) {
        lastAnswer = await api.captureFile(space.id, files.value[i]!.file, 'share', i === 0 ? caption : undefined)
      }
      if (separateText) {
        const result = await captureText(trimmed, 'share', undefined, space)
        lastAnswer = result.answer
        madeId = result.made
        foodSummary = result.food?.summary
      }
    } else {
      const result = await captureText(trimmed, 'share', undefined, space)
      lastAnswer = result.answer
      madeId = result.made
      foodSummary = result.food?.summary
    }

    if (shareId.value) await clearSharedPayload(shareId.value).catch(() => {})

    if (foodSummary) {
      notice.value = { message: foodSummary.replace(/\n/g, ' ') }
    } else {
      const destination = lastAnswer?.dailyNoteId ? t('capture.todayNoteIn', { space: space.name }) : space.name
      const summary = lastAnswer?.summary || t('capture.savedDefault')
      notice.value = {
        message: lastAnswer?.unreadable?.length
          ? t('capture.savedInUnread', { summary, destination, errors: lastAnswer.unreadable.join('; ') })
          : t('capture.savedIn', { summary, destination }),
      }
    }

    if (madeId && lastAnswer) {
      await openCapture(space, lastAnswer, madeId)
    } else {
      if (workspace.space?.id !== space.id) await loadWorkspace(space.id)
      await router.replace(todayRoute())
    }
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    saving.value = false
  }
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault()
    void save()
  }
}
</script>

<template>
  <div class="mx-auto max-w-xl px-4 py-8 sm:px-6">
    <div class="mb-5 flex items-center gap-2.5">
      <AppIcon fallback="ph:share-network" class="text-xl text-ink-soft" />
      <h1 class="text-lg font-semibold text-ink">{{ t('share.title') }}</h1>
    </div>

    <p v-if="loading" class="text-sm text-ink-soft">{{ t('common.loading') }}</p>

    <div v-else-if="empty" class="space-y-4 rounded-xl border border-line bg-raised p-5">
      <p class="text-sm text-ink-soft">{{ t('share.empty') }}</p>
      <button class="rounded-lg border border-line px-3 py-1.5 text-sm text-ink hover:bg-hover" @click="router.replace('/')">
        {{ t('common.home') }}
      </button>
    </div>

    <form v-else class="space-y-4" @submit.prevent="save">
      <div v-if="workspace.spaces.length > 1" class="flex items-center gap-2">
        <label for="share-space" class="text-xs text-ink-soft">{{ t('share.space') }}</label>
        <select
          id="share-space"
          v-model="spaceId"
          class="rounded-lg border border-line bg-raised px-2.5 py-1 text-sm text-ink outline-none focus:border-line-strong"
        >
          <option v-for="item in workspace.spaces" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </div>

      <textarea
        v-model="text"
        rows="5"
        :placeholder="files.length ? t('share.captionPlaceholder') : t('capture.placeholder')"
        class="w-full resize-y rounded-xl border border-line bg-raised px-3.5 py-2.5 text-sm text-ink outline-none focus:border-line-strong"
        data-testid="share-text"
        @keydown="onKey"
      />

      <ul v-if="files.length" class="space-y-2" data-testid="share-files">
        <li
          v-for="(item, index) in files"
          :key="`${item.file.name}-${index}`"
          class="flex items-center gap-3 rounded-xl border border-line bg-raised px-3 py-2 text-sm"
        >
          <img v-if="item.preview" :src="item.preview" :alt="item.file.name" class="h-10 w-10 shrink-0 rounded-lg object-cover" />
          <AppIcon v-else fallback="ph:file" class="h-5 w-5 shrink-0 text-ink-soft" />
          <div class="min-w-0 flex-1">
            <p class="truncate font-medium text-ink">{{ item.file.name }}</p>
            <p class="text-xs text-ink-faint">{{ formatShareSize(item.file.size) }}</p>
          </div>
          <button
            type="button"
            class="rounded-lg p-1 text-ink-faint hover:bg-hover hover:text-ink"
            :aria-label="t('share.removeFile')"
            @click="removeFile(index)"
          >
            <AppIcon fallback="ph:x" class="text-base" />
          </button>
        </li>
      </ul>

      <p v-if="selectedSpace" class="text-xs text-ink-faint">
        {{ t('share.hint', { space: selectedSpace.name }) }}
      </p>

      <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error }}</p>

      <div class="flex items-center justify-end gap-2">
        <button
          type="button"
          class="rounded-lg border border-line px-3.5 py-2 text-sm text-ink-soft hover:bg-hover"
          :disabled="saving"
          @click="cancel"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          type="submit"
          class="rounded-lg bg-ink px-4 py-2 text-sm font-medium text-surface disabled:opacity-50"
          :disabled="!canSave"
          data-testid="share-submit"
        >
          {{ saving ? t('share.saving') : t('capture.button') }}
        </button>
      </div>
    </form>
  </div>
</template>
