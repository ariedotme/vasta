<script lang="ts">
// The sheets open now, the last opened on top: Escape closes only that one.
const sheets: object[] = []
</script>

<script setup lang="ts">
// A phone's bottom sheet: a dimmed page and a rounded panel from the bottom with a grabber, clear of
// the home bar (safe area) and above the on-screen keyboard. Rows reach 44px and text boxes 16px
// (.vasta-sheet in style.css). It closes by a tap on the dimmed area (a tap, not the press: a
// long-press that opened it ends there), Escape, a pull on the grabber or Back (lib/back.ts); it
// emits `close` for all of those and the owner decides. Mount it only while open, and only on a
// phone: PopoverMenu and ContextMenuHost, the two that draw menus, decide that.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { closesOnBack } from '../lib/back.ts'
import { sheetMaxHeight } from '../lib/sheet.ts'
import { keyboardInset } from '../lib/viewport.ts'
import SheetGrabber from './SheetGrabber.vue'

defineOptions({ inheritAttrs: false })
withDefaults(defineProps<{ label: string; role?: 'dialog' | 'menu'; z?: string }>(), { role: 'dialog', z: 'z-50' })
const emit = defineEmits<{ close: [] }>()

const panel = ref<HTMLElement | null>(null)
defineExpose({ panel })

const self = {}
sheets.push(self)
closesOnBack(() => true, () => emit('close'))

function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || sheets.at(-1) !== self) return
  // Marked handled, so a dialog under the sheet stays.
  event.preventDefault()
  emit('close')
}

/** The dimmed area closes the sheet only when the press began on it too. */
let pressedBackdrop = false
function onBackdropClick() {
  if (pressedBackdrop) emit('close')
  pressedBackdrop = false
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  sheets.splice(sheets.indexOf(self), 1)
})
</script>

<template>
  <Teleport to="body">
    <div
      class="vasta-sheet-backdrop fixed inset-0 bg-black/30 dark:bg-black/45"
      :class="z"
      data-overlay
      data-sheet-backdrop
      aria-hidden="true"
      @pointerdown="pressedBackdrop = true"
      @pointercancel="pressedBackdrop = false"
      @click="onBackdropClick"
    />
    <div
      ref="panel"
      v-bind="$attrs"
      data-overlay
      :role="role"
      aria-modal="true"
      :aria-label="label"
      class="vasta-sheet fixed inset-x-0 overflow-y-auto overscroll-contain rounded-t-2xl border border-b-0 border-line bg-surface px-2 pt-2 shadow-[0_-6px_24px_rgb(0_0_0/0.14)] outline-none"
      :class="z"
      :style="{ bottom: `${keyboardInset}px`, maxHeight: sheetMaxHeight(keyboardInset), paddingBottom: keyboardInset ? '0.75rem' : 'max(0.75rem, env(safe-area-inset-bottom))' }"
    >
      <SheetGrabber @close="emit('close')" />
      <slot />
    </div>
  </Teleport>
</template>
