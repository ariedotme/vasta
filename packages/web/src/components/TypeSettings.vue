<script setup lang="ts">
import { newId } from '@vasta/core'
// Edit a type: identity (name, icon, color, description) and its property definitions.
// Changes are made on a draft and saved together.
import { computed, reactive, ref } from 'vue'
import type { ColorName, FormulaPropertyDef, Icon, ObjectType, PropertyDef, SelectOption } from '@vasta/core'
import { FORMULA_BUILTIN_FIELDS, FORMULA_FUNCTIONS, checkFormula, formulaFromNames, formulaKind, formulaToNames, formulasUsing, reverseFields, statusProperty } from '@vasta/core'
import { api } from '../lib/api.ts'
import { clone } from '../lib/clone.ts'
import { chip, colorNames, iconTextClasses, swatchClasses } from '../lib/colors.ts'
import { t, tc, typeName, typePluralName } from '../lib/i18n.ts'
import { PROPERTY_KINDS, kindIcon, kindLabel, newPropertyDef } from '../lib/properties.ts'
import { confirmDialog } from '../lib/overlays.ts'
import { replaceType, workspace } from '../lib/state.ts'
import AppIcon from './AppIcon.vue'
import ColorPicker from './ColorPicker.vue'
import IconPicker from './IconPicker.vue'
import ModalDialog from './ModalDialog.vue'
import PopoverMenu from './PopoverMenu.vue'
import TypeTemplates from './TypeTemplates.vue'
import { useRouter } from 'vue-router'

const props = defineProps<{ type: ObjectType }>()
const emit = defineEmits<{ close: [] }>()

const draft = ref<ObjectType>(clone(props.type))
const original = JSON.stringify(props.type)
const dirty = computed(() => JSON.stringify(draft.value) !== original)
const saving = ref(false)
const error = ref('')
const expanded = ref<string | null>(null)

const iconAnchor = ref<HTMLElement | null>(null)
const iconOpen = ref(false)
function setIcon(icon: Icon | undefined) {
  if (icon) draft.value.icon = icon
  else delete draft.value.icon
  iconOpen.value = false
}

function setColor(color: ColorName) {
  draft.value.color = color
}

// Properties ---------------------------------------------------------------

function setOpenIn(pane: boolean) {
  if (pane) draft.value.openIn = 'pane'
  else delete draft.value.openIn
}

// Rules (core agents.ts): a cover or a tag every object of the type must have (properties are
// required in their own settings). Agents and scripts are refused without it; the app only warns.
function setRules(change: (rules: NonNullable<ObjectType['rules']>) => void) {
  const rules = { ...draft.value.rules }
  change(rules)
  if (!rules.cover) delete rules.cover
  if (!rules.tags) delete rules.tags
  if (Object.keys(rules).length) draft.value.rules = rules
  else delete draft.value.rules
}

const richTextCount = computed(() => draft.value.properties.filter((p) => p.kind === 'rich-text').length)

function move(index: number, delta: number) {
  const list = draft.value.properties
  const target = index + delta
  if (target < 0 || target >= list.length) return
  ;[list[index], list[target]] = [list[target]!, list[index]!]
}

async function remove(def: PropertyDef) {
  if (def.kind === 'rich-text' && richTextCount.value <= 1) return
  // Formulas of this type, and of other types that read it through a relation or its other side
  // (`{Tasks}` on a project reads the Task's Project relation), named with their type.
  const users = formulasUsing(def, draft.value, allTypes.value).map(({ type, formula }) => (type.id === draft.value.id ? `“${formula.name}”` : `“${type.name} › ${formula.name}”`))
  const ok = await confirmDialog({
    title: t('typeSettings.deletePropTitle', { name: def.name }),
    message: users.length
      ? tc(users.length, 'typeSettings.deletePropFormulas.one', 'typeSettings.deletePropFormulas.other', { names: users.join(', ') })
      : t('typeSettings.deletePropMessage'),
    confirmLabel: t('typeSettings.deletePropConfirm'),
    danger: true,
  })
  if (!ok) return
  draft.value.properties = draft.value.properties.filter((p) => p.id !== def.id)
}

const newName = ref('')
const newKind = ref<PropertyDef['kind']>('text')
function addProperty() {
  const name = newName.value.trim()
  if (!name) return
  const def = newPropertyDef(name, newKind.value)
  draft.value.properties.push(def)
  expanded.value = def.kind === 'select' || def.kind === 'relation' || def.kind === 'formula' ? def.id : null
  newName.value = ''
}

function addOption(def: PropertyDef, label: string) {
  if (def.kind !== 'select' || !label.trim()) return
  const option: SelectOption = { id: newId(), label: label.trim(), color: colorNames[(def.options.length * 5) % colorNames.length] }
  def.options.push(option)
}

function moveOption(def: PropertyDef, index: number, delta: number) {
  if (def.kind !== 'select') return
  const target = index + delta
  if (target < 0 || target >= def.options.length) return
  ;[def.options[index], def.options[target]] = [def.options[target]!, def.options[index]!]
}

/** Relation properties shown in "Specific types" mode; the rest accept any type. */
const specific = reactive(new Set(draft.value.properties.filter((p) => p.kind === 'relation' && p.targetTypeIds.length).map((p) => p.id)))

function setAnyType(def: PropertyDef) {
  if (def.kind !== 'relation') return
  specific.delete(def.id)
  def.targetTypeIds = []
}

function setReverseName(def: PropertyDef, name: string) {
  if (def.kind !== 'relation') return
  if (name.trim()) def.reverseName = name
  else delete def.reverseName
}

function toggleTarget(def: PropertyDef, typeId: string) {
  if (def.kind !== 'relation') return
  def.targetTypeIds = def.targetTypeIds.includes(typeId) ? def.targetTypeIds.filter((t) => t !== typeId) : [...def.targetTypeIds, typeId]
}

const colorFor = ref<{ option: SelectOption; anchor: HTMLElement } | null>(null)
const colorOpen = computed({ get: () => !!colorFor.value, set: (v) => !v && (colorFor.value = null) })

// Formulas ------------------------------------------------------------------
// Edited with field names ({Price}), kept on the draft with ids so renames don't break them.

/** The space's types with this one as edited so far, to read names in formulas against. */
const allTypes = computed(() => [...workspace.types.filter((t) => t.id !== draft.value.id), draft.value])
const formulaTexts = reactive(new Map<string, string>())
const formulaText = (def: FormulaPropertyDef) => formulaTexts.get(def.id) ?? formulaToNames(def.expression, draft.value, allTypes.value)

function setFormula(def: FormulaPropertyDef, text: string) {
  formulaTexts.set(def.id, text)
  def.expression = formulaFromNames(text, draft.value, allTypes.value)
}

const formulaProblem = (def: FormulaPropertyDef) => (def.expression.trim() ? checkFormula(def.expression, draft.value, allTypes.value) : undefined)

const formulaGives = (def: FormulaPropertyDef) => {
  const kind = formulaKind(def, allTypes.value)
  return kind ? t(`typeSettings.formulaKind.${kind}`) : undefined
}

/**
 * Fields a formula can insert: the other properties, the other side of relations pointing here
 * (`{Tasks}`), then the built-in fields (Done only with a status).
 */
const formulaFields = (def: FormulaPropertyDef) => [
  ...draft.value.properties.filter((p) => p.id !== def.id && p.kind !== 'rich-text').map((p) => p.name),
  ...reverseFields(draft.value, allTypes.value).map((r) => r.name),
  ...Object.entries(FORMULA_BUILTIN_FIELDS).filter(([id]) => id !== 'done' || statusProperty(draft.value)).map(([, label]) => label),
]

// Only one property's settings are open at a time, so one textarea (a function ref: it sits in a v-for).
const formulaInput = ref<HTMLTextAreaElement | null>(null)
const setFormulaInput = (el: unknown) => (formulaInput.value = el as HTMLTextAreaElement | null)
function insertField(def: FormulaPropertyDef, name: string) {
  const text = formulaText(def)
  const input = formulaInput.value
  const at = input ? input.selectionStart : text.length
  const end = input ? input.selectionEnd : text.length
  const field = `{${name}}`
  setFormula(def, text.slice(0, at) + field + text.slice(end))
  requestAnimationFrame(() => {
    input?.focus()
    input?.setSelectionRange(at + field.length, at + field.length)
  })
}

const otherTypes = computed(() => [...workspace.types].sort((a, b) => a.name.localeCompare(b.name)))

async function save() {
  if (!draft.value.name.trim()) {
    error.value = t('typeSettings.nameRequired')
    return
  }
  saving.value = true
  error.value = ''
  try {
    draft.value.name = draft.value.name.trim()
    draft.value.pluralName = draft.value.pluralName.trim() || draft.value.name
    for (const def of draft.value.properties) def.name = def.name.trim() || t('common.untitled')
    replaceType(await api.saveType(draft.value))
    emit('close')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    saving.value = false
  }
}

async function close() {
  if (dirty.value && !(await confirmDialog({ title: t('typeSettings.discardTitle'), confirmLabel: t('typeSettings.discardConfirm'), danger: true }))) return
  emit('close')
}

const router = useRouter()
/** Leave the settings for a template's page (or for a new one, `path` empty). */
async function leave(path: string) {
  if (dirty.value && !(await confirmDialog({ title: t('typeSettings.discardTitle'), confirmLabel: t('typeSettings.discardConfirm'), danger: true }))) return
  emit('close')
  if (path) await router.push(path)
}
</script>

<template>
  <ModalDialog :title="t('typeSettings.title', { type: typeName(type) })" width="44rem" @close="close">
    <!-- Identity -->
    <section class="flex gap-4">
      <button
        ref="iconAnchor"
        class="grid h-16 w-16 shrink-0 place-items-center rounded-2xl ring-1 ring-line hover:bg-hover"
        :class="chip(draft.color)"
        :title="t('object.changeIcon')"
        @click="iconOpen = !iconOpen"
      >
        <AppIcon :icon="draft.icon" fallback="ph:cube" :size="32" />
      </button>
      <PopoverMenu v-model:open="iconOpen" :anchor="iconAnchor" width="auto">
        <div class="p-2"><IconPicker :icon="draft.icon" @pick="setIcon" /></div>
      </PopoverMenu>
      <div class="grid flex-1 grid-cols-2 gap-3">
        <label class="text-xs text-ink-faint">
          {{ t('typeSettings.name') }}
          <input v-model="draft.name" class="mt-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink outline-none focus:border-line-strong" />
        </label>
        <label class="text-xs text-ink-faint">
          {{ t('typeSettings.pluralName') }}
          <input v-model="draft.pluralName" class="mt-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink outline-none focus:border-line-strong" />
        </label>
        <label class="col-span-2 text-xs text-ink-faint">
          {{ t('typeSettings.description') }}
          <textarea
            v-model="draft.description"
            rows="2"
            class="mt-1 w-full resize-none rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink outline-none focus:border-line-strong"
            :placeholder="t('typeSettings.descriptionPlaceholder')"
          />
          <span class="mt-0.5 block">{{ t('typeSettings.descriptionHint', { plural: (draft.pluralName ? typePluralName(draft) : t('object.objectsFallback')).toLowerCase() }) }}</span>
        </label>
      </div>
    </section>
    <section class="mt-4">
      <div class="mb-1.5 text-xs text-ink-faint">{{ t('object.color') }}</div>
      <ColorPicker :color="draft.color" @pick="setColor" />
    </section>
    <section class="mt-4">
      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" class="accent-[var(--color-accent)]" :checked="draft.openIn === 'pane'" @change="setOpenIn(($event.target as HTMLInputElement).checked)" />
        {{ t('typeSettings.openInPane') }}
      </label>
      <p class="mt-0.5 pl-6 text-xs text-ink-faint">{{ t('typeSettings.openInPaneHint', { type: (draft.name ? typeName(draft) : t('object.objectFallback')).toLowerCase() }) }}</p>
    </section>

    <section class="mt-4">
      <div class="mb-1 text-xs text-ink-faint">{{ t('typeSettings.rules') }}</div>
      <p class="mb-2 text-xs text-ink-faint">{{ t('typeSettings.rulesHint', { type: (draft.name ? typeName(draft) : t('object.objectFallback')).toLowerCase() }) }}</p>
      <div class="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
        <label class="flex items-center gap-2">
          <input type="checkbox" class="accent-[var(--color-accent)]" :checked="!!draft.rules?.cover" @change="setRules((r) => (r.cover = ($event.target as HTMLInputElement).checked))" />
          {{ t('typeSettings.ruleCover') }}
        </label>
        <label class="flex items-center gap-2">
          <input type="checkbox" class="accent-[var(--color-accent)]" :checked="!!draft.rules?.tags" @change="setRules((r) => (r.tags = ($event.target as HTMLInputElement).checked))" />
          {{ t('typeSettings.ruleTags') }}
        </label>
      </div>
    </section>

    <TypeTemplates :type="type" @leave="leave" />

    <!-- Properties -->
    <section class="mt-6">
      <div class="mb-2 flex items-baseline gap-2">
        <h3 class="text-sm font-semibold">{{ t('typeSettings.properties') }}</h3>
        <span class="text-xs text-ink-faint">{{ t('typeSettings.propertiesHint') }}</span>
      </div>
      <div class="divide-y divide-line rounded-xl border border-line">
        <div v-for="(def, index) in draft.properties" :key="def.id">
          <div class="flex items-center gap-2 px-2 py-1.5">
            <div class="flex flex-col">
              <button class="text-ink-faint hover:text-ink disabled:opacity-30" :disabled="index === 0" :title="t('nav.moveUp')" @click="move(index, -1)">
                <AppIcon fallback="ph:caret-up" :size="12" />
              </button>
              <button class="text-ink-faint hover:text-ink disabled:opacity-30" :disabled="index === draft.properties.length - 1" :title="t('nav.moveDown')" @click="move(index, 1)">
                <AppIcon fallback="ph:caret-down" :size="12" />
              </button>
            </div>
            <AppIcon :fallback="kindIcon(def.kind)" class="text-ink-faint" :title="kindLabel(def.kind)" />
            <input v-model="def.name" class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-1 text-sm outline-none hover:bg-hover focus:bg-hover" />
            <span class="text-xs text-ink-faint">{{ kindLabel(def.kind) }}</span>
            <button
              class="rounded-md p-1 text-ink-faint hover:bg-hover hover:text-ink"
              :class="expanded === def.id ? 'bg-hover text-ink' : ''"
              :title="t('typeSettings.options')"
              @click="expanded = expanded === def.id ? null : def.id"
            >
              <AppIcon fallback="ph:sliders-horizontal" />
            </button>
            <button
              class="rounded-md p-1 text-ink-faint hover:bg-hover hover:text-red-600 disabled:opacity-30 disabled:hover:text-ink-faint"
              :disabled="def.kind === 'rich-text' && richTextCount <= 1"
              :title="def.kind === 'rich-text' && richTextCount <= 1 ? t('typeSettings.keepOneTextBlock') : t('typeSettings.deletePropConfirm')"
              @click="remove(def)"
            >
              <AppIcon fallback="ph:trash" />
            </button>
          </div>

          <!-- Per-kind settings -->
          <div v-if="expanded === def.id" class="space-y-3 bg-raised px-4 py-3 text-sm">
            <label class="flex items-center gap-2">
              <input v-model="def.hideWhenEmpty" type="checkbox" class="accent-[var(--color-accent)]" />
              {{ t('typeSettings.hideWhenEmpty') }}
            </label>
            <label v-if="def.kind !== 'formula'" class="flex items-center gap-2">
              <input :checked="!!def.required" type="checkbox" class="accent-[var(--color-accent)]" @change="($event.target as HTMLInputElement).checked ? (def.required = true) : delete def.required" />
              {{ t('typeSettings.required') }}
              <span class="text-xs text-ink-faint">{{ t('typeSettings.requiredHint', { plural: (draft.pluralName ? typePluralName(draft) : t('object.objectsFallback')).toLowerCase() }) }}</span>
            </label>
            <label v-if="def.kind === 'date'" class="flex items-center gap-2">
              <input v-model="def.withTime" type="checkbox" class="accent-[var(--color-accent)]" />
              {{ t('typeSettings.includeTime') }}
            </label>

            <template v-if="def.kind === 'select'">
              <label class="flex items-center gap-2">
                <input v-model="def.multiple" type="checkbox" class="accent-[var(--color-accent)]" />
                {{ t('typeSettings.allowSeveralOptions') }}
              </label>
              <div class="space-y-1">
                <div v-for="(option, i) in def.options" :key="option.id" class="flex items-center gap-2">
                  <div class="flex flex-col">
                    <button class="text-ink-faint hover:text-ink disabled:opacity-30" :disabled="i === 0" @click="moveOption(def, i, -1)"><AppIcon fallback="ph:caret-up" :size="11" /></button>
                    <button class="text-ink-faint hover:text-ink disabled:opacity-30" :disabled="i === def.options.length - 1" @click="moveOption(def, i, 1)"><AppIcon fallback="ph:caret-down" :size="11" /></button>
                  </div>
                  <button
                    class="h-5 w-5 shrink-0 rounded-full"
                    :class="swatchClasses[option.color ?? 'gray']"
                    :title="t('object.color')"
                    @click="colorFor = { option, anchor: $event.currentTarget as HTMLElement }"
                  />
                  <input v-model="option.label" class="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 outline-none focus:border-line-strong" />
                  <select v-model="option.status" class="rounded-md border border-line bg-surface px-1.5 py-1 text-xs text-ink-soft" :title="t('typeSettings.statusMeaningTitle')">
                    <option :value="undefined">{{ t('typeSettings.noStatus') }}</option>
                    <option value="todo">{{ t('builtin.opt.status.todo') }}</option>
                    <option value="doing">{{ t('builtin.opt.status.doing') }}</option>
                    <option value="done">{{ t('builtin.opt.status.done') }}</option>
                  </select>
                  <button class="text-ink-faint hover:text-red-600" :title="t('typeSettings.deleteOption')" @click="def.options.splice(i, 1)">
                    <AppIcon fallback="ph:x" :size="14" />
                  </button>
                </div>
                <input
                  class="mt-1 w-full rounded-md border border-dashed border-line bg-transparent px-2 py-1 outline-none placeholder:text-ink-faint focus:border-line-strong"
                  :placeholder="t('typeSettings.addOptionPlaceholder')"
                  @keydown.enter.prevent="addOption(def, ($event.target as HTMLInputElement).value), (($event.target as HTMLInputElement).value = '')"
                />
              </div>
            </template>

            <label v-if="def.kind === 'person'" class="flex items-center gap-2">
              <input v-model="def.multiple" type="checkbox" class="accent-[var(--color-accent)]" />
              {{ t('typeSettings.allowSeveralPeople') }}
            </label>

            <template v-if="def.kind === 'formula'">
              <div>
                <textarea
                  :ref="setFormulaInput"
                  :value="formulaText(def)"
                  rows="2"
                  spellcheck="false"
                  class="w-full resize-y rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs outline-none focus:border-line-strong"
                  placeholder="{Price} * {Quantity}"
                  @input="setFormula(def, ($event.target as HTMLTextAreaElement).value)"
                />
                <p v-if="formulaProblem(def)" class="mt-1 text-xs text-red-600">{{ formulaProblem(def) }}</p>
                <p v-else-if="def.expression.trim() && formulaGives(def)" class="mt-1 text-xs text-ink-faint">{{ t('typeSettings.formulaGives', { kind: formulaGives(def)! }) }}</p>
                <p v-else-if="!def.expression.trim()" class="mt-1 text-xs text-ink-faint">
                  {{ t('typeSettings.formulaHelpBefore') }} <code>{Author.Country}</code>. {{ t('typeSettings.formulaHelpMiddle') }} <code>+ - * / %</code>,
                  <code>= != &lt; &gt;</code>, <code>and or not</code>.
                </p>
              </div>
              <div>
                <div class="mb-1 text-xs text-ink-faint">{{ t('typeSettings.insertField') }}</div>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="name in formulaFields(def)"
                    :key="name"
                    class="rounded-md border border-line bg-surface px-1.5 py-0.5 text-xs hover:bg-hover"
                    @mousedown.prevent
                    @click="insertField(def, name)"
                  >
                    {{ name }}
                  </button>
                </div>
              </div>
              <details class="text-xs">
                <summary class="cursor-pointer text-ink-faint hover:text-ink">{{ t('typeSettings.functions') }}</summary>
                <dl class="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  <template v-for="fn in FORMULA_FUNCTIONS" :key="fn.name">
                    <dt class="font-mono">{{ fn.usage }}</dt>
                    <dd class="text-ink-soft">{{ fn.description }}</dd>
                  </template>
                </dl>
                <p class="mt-1.5 text-ink-faint">{{ t('typeSettings.formulaDatesBefore') }} <code>{Due} - today()</code> {{ t('typeSettings.formulaDatesMiddle') }} <code>{Start} + 7</code> {{ t('typeSettings.formulaDatesAfter') }}</p>
              </details>
            </template>

            <template v-if="def.kind === 'relation'">
              <label class="flex items-center gap-2">
                <input v-model="def.multiple" type="checkbox" class="accent-[var(--color-accent)]" />
                {{ t('typeSettings.allowSeveralObjects') }}
              </label>
              <label class="block">
                <span class="mb-1.5 block text-xs text-ink-faint">{{ t('typeSettings.reverseName') }}</span>
                <input
                  :value="def.reverseName ?? ''"
                  class="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm outline-none placeholder:text-ink-faint focus:border-line-strong"
                  :placeholder="draft.pluralName || draft.name"
                  @input="setReverseName(def, ($event.target as HTMLInputElement).value)"
                />
                <span class="mt-1 block text-xs text-ink-faint">{{ t('typeSettings.reverseNameHint') }}</span>
              </label>
              <div>
                <div class="mb-1.5 text-xs text-ink-faint">{{ t('typeSettings.canLinkTo') }}</div>
                <div class="mb-2 inline-flex rounded-lg bg-hover p-0.5 text-sm">
                  <button
                    class="rounded-md px-3 py-1"
                    :class="!specific.has(def.id) ? 'bg-surface font-medium shadow-sm' : 'text-ink-soft'"
                    @click="setAnyType(def)"
                  >
                    {{ t('typeSettings.anyType') }}
                  </button>
                  <button
                    class="rounded-md px-3 py-1"
                    :class="specific.has(def.id) ? 'bg-surface font-medium shadow-sm' : 'text-ink-soft'"
                    @click="specific.add(def.id)"
                  >
                    {{ t('typeSettings.specificTypes') }}
                  </button>
                </div>
                <p v-if="specific.has(def.id) && def.targetTypeIds.length === 0" class="mb-1.5 text-xs text-amber-600">
                  {{ t('typeSettings.pickAtLeastOne') }}
                </p>
                <div v-if="specific.has(def.id)" class="grid grid-cols-2 gap-x-3 gap-y-0.5">
                  <label v-for="targetType in otherTypes" :key="targetType.id" class="flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-hover">
                    <input type="checkbox" class="accent-[var(--color-accent)]" :checked="def.targetTypeIds.includes(targetType.id)" @change="toggleTarget(def, targetType.id)" />
                    <AppIcon :icon="targetType.icon" fallback="ph:cube" :size="14" :class="targetType.color ? iconTextClasses[targetType.color] : 'text-ink-soft'" />
                    <span class="truncate">{{ typeName(targetType) }}</span>
                  </label>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>

      <form class="mt-2 flex gap-2" @submit.prevent="addProperty">
        <input
          v-model="newName"
          class="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm outline-none placeholder:text-ink-faint focus:border-line-strong"
          :placeholder="t('typeSettings.newPropertyPlaceholder')"
        />
        <select v-model="newKind" class="rounded-lg border border-line bg-surface px-2 text-sm">
          <option v-for="k in PROPERTY_KINDS" :key="k.kind" :value="k.kind">{{ k.label }}</option>
        </select>
        <button class="rounded-lg border border-line px-3 text-sm hover:bg-hover disabled:opacity-40" :disabled="!newName.trim()">{{ t('common.add') }}</button>
      </form>
    </section>

    <PopoverMenu v-model:open="colorOpen" :anchor="colorFor?.anchor" width="auto">
      <div class="p-2">
        <ColorPicker :color="colorFor?.option.color" @pick="(c) => { if (colorFor) colorFor.option.color = c; colorFor = null }" />
      </div>
    </PopoverMenu>

    <template #footer>
      <span v-if="error" class="text-sm text-red-600">{{ error }}</span>
      <span v-else-if="dirty" class="text-xs text-ink-faint">{{ t('typeSettings.unsavedChanges') }}</span>
      <button class="ml-auto rounded-lg px-3 py-1.5 text-sm hover:bg-hover" @click="close">{{ t('common.cancel') }}</button>
      <button class="rounded-lg bg-ink px-3 py-1.5 text-sm font-medium text-surface disabled:opacity-40" :disabled="!dirty || saving" @click="save">
        {{ saving ? t('object.saving') : t('common.save') }}
      </button>
    </template>
  </ModalDialog>
</template>
