<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ARTICLE_PROPERTY_ID, HABIT_REMIND_PROPERTY_ID, afterSave, typeRuleProblems, canonicalJson, formulaFromNames, formulaToNames, habitRemindAt, type ColorName, type DateValue, type Doc, type Icon, type ObjectRecord, type ObjectSummary, type PropertyDef, type PropertyValue, type QueryDef, type SelectOption } from '@vasta/core'
import AppIcon from '../components/AppIcon.vue'
import BacklinksPanel from '../components/BacklinksPanel.vue'
import ObjectActivity from '../components/ObjectActivity.vue'
import ObjectComments from '../components/ObjectComments.vue'
import SprintPanel from '../components/SprintPanel.vue'
import DateValueEditor from '../components/DateValueEditor.vue'
import IconPicker from '../components/IconPicker.vue'
import MediaView from '../components/MediaView.vue'
import ObjectChip from '../components/ObjectChip.vue'
import ObjectPicker from '../components/ObjectPicker.vue'
import ColorPicker from '../components/ColorPicker.vue'
import TagPanel from '../components/TagPanel.vue'
import HabitChecklist from '../components/HabitChecklist.vue'
import HabitStats from '../components/HabitStats.vue'
import FoodDay from '../components/nutrition/FoodDay.vue'
import FoodPanel from '../components/nutrition/FoodPanel.vue'
import { isNutrientKey, nutrientColor } from '../lib/nutrition.ts'
import { habitColor } from '../lib/habits.ts'
import PopoverMenu from '../components/PopoverMenu.vue'
import PropertyDisplay from '../components/PropertyDisplay.vue'
import PropertyValueEditor from '../components/PropertyValueEditor.vue'
import QueryEditor from '../components/QueryEditor.vue'
import QueryResults from '../components/QueryResults.vue'
import ReverseRelations from '../components/ReverseRelations.vue'
import WeblinkPanel from '../components/WeblinkPanel.vue'
import WhiteboardCanvas from '../components/whiteboard/WhiteboardCanvas.vue'
import DashboardGrid from '../components/dashboard/DashboardGrid.vue'
import { homeId, setHome } from '../lib/home.ts'
import DocEditor from '../editor/DocEditor.vue'
import { addSelectOption, dayKey, deleteForeverFlow, deleteObjectFlow, isInSidebar, openDay, pinItems, restoreObjectFlow, tagFromPath } from '../lib/actions.ts'
import { api, authApi, mediaUrl, serverApi, type InsistentRule } from '../lib/api.ts'
import { openReminderEditor } from '../lib/insistent.ts'
import { onChange } from '../lib/events.ts'
import { offline } from '../lib/network.ts'
import { openText, useReplica, type TextSession } from '../lib/replica.ts'
import { openRemoteText } from '../lib/remote-text.ts'
import { PAGE_OBJECT_ID } from '../lib/page.ts'
import { closePane, copyObjectLink } from '../lib/open.ts'
import { clone } from '../lib/clone.ts'
import { chip, swatchClasses } from '../lib/colors.ts'
import { colorSource, objectIconClass, tagAncestors, tagColor } from '../lib/tags.ts'
import { displayTitle, formatDate, formatRelative } from '../lib/format.ts'
import { propName, t, tc, typeName, typePluralName } from '../lib/i18n.ts'
import { PROPERTY_KINDS, formulaValue, kindIcon, newPropertyDef } from '../lib/properties.ts'
import { lastError, loadWorkspace, primeFromObject, replaceType, systemType, typesById, workspace } from '../lib/state.ts'
import { personName, sharedSpace } from '../lib/people.ts'
import { openMenuAt, promptDialog, type MenuItem } from '../lib/overlays.ts'
import { clearOtherDefaults, deleteTemplate, loadTemplates, previewTemplate, rememberTemplate, saveAsTemplate, templateFill, templatesOf } from '../lib/templates.ts'
import DocPreview from '../components/DocPreview.ts'
import ModalDialog from '../components/ModalDialog.vue'
import { writeContent, type JsonDoc } from '@vasta/editor-schema/yjs'
import { closesOnBack } from '../lib/back.ts'
import { pageWidthClass } from '../lib/page-width.ts'
import { isPhone } from '../lib/viewport.ts'

/**
 * `variant`: 'page' (its own page), 'pane' (the side pane next to another page: no comments or
 * activity, which stay on the page), 'embedded' (only the text and what links here, inside
 * another page: the calendar's day) or 'tile' (only the text: a dashboard's tile). What the page's address says comes in as props (router.ts):
 * `isNew` (just made: the title gets the cursor), `capture` (an item captured into the text to
 * reveal), `cursor` ("<block>:<offset>", from a template) and `block` (a linked block to scroll to).
 */
const props = defineProps<{
  id: string
  variant?: 'page' | 'pane' | 'embedded' | 'tile'
  isNew?: boolean
  capture?: string | undefined
  cursor?: string | undefined
  block?: string | undefined
  backlinksTitle?: string
}>()
const emit = defineEmits<{ columns: [has: boolean] }>()
const router = useRouter()
const embedded = computed(() => props.variant === 'embedded' || props.variant === 'tile')
const inPane = computed(() => props.variant === 'pane')
/** Somewhere else to go once this object is gone (deleted for good): the pane just closes. */
const leave = (to: string) => (inPane.value ? closePane() : router.push(to))
provide(PAGE_OBJECT_ID, props.id)

const object = ref<ObjectRecord | null>(null)
const missing = ref(false)
const status = ref<'saved' | 'saving' | 'unsaved'>('saved')
const titleInput = ref<HTMLTextAreaElement | null>(null)

const type = computed(() => typesById.value.get(object.value?.typeId ?? ''))
const tagType = computed(() => systemType('tag'))
/** Rich-text fields; one marked "hide when empty" (a weblink's readable text) shows once it has content. */
const richFields = computed(() =>
  (type.value?.properties ?? []).filter((p) => p.kind === 'rich-text' && (!p.hideWhenEmpty || object.value?.content[p.id]?.content.length))
)
const valueFields = computed(() => (type.value?.properties ?? []).filter((p) => p.kind !== 'rich-text'))
const hasValue = (def: PropertyDef) => (def.kind === 'formula' ? !!object.value && formulaValue(object.value, def).kind !== 'empty' : !!object.value?.props[def.id])
/** Fields shown only once they have a value: marked so, or a person field in a space nobody else is in. */
const quiet = (def: PropertyDef) => def.hideWhenEmpty || (def.kind === 'person' && !sharedSpace.value)
const required = (def: PropertyDef) => !!def.required && def.kind !== 'formula'
const visibleFields = computed(() => valueFields.value.filter((p) => !quiet(p) || hasValue(p) || required(p) || showAllFields.value))
/** What the type's rules ask for that the object lacks: a warning here, a refusal for agents and scripts. */
const ruleProblems = computed(() => (object.value && !info.value ? typeRuleProblems(type.value, object.value) : []))
/** Who made it and who changed it last (in a shared space), and the agent it was written through. */
const authorship = computed(() => {
  const o = object.value
  if (!o) return { by: '', title: '' }
  const shared = sharedSpace.value
  const via = (agent: string | undefined) => (agent ? t('object.via', { agent }) : '')
  const by = `${shared && o.updatedBy ? t('object.by', { name: personName(o.updatedBy) }) : ''}${via(o.updatedVia)}`
  const created = t('object.created', {
    when: formatRelative(o.createdAt),
    by: shared && o.createdBy ? t('object.by', { name: personName(o.createdBy) }) : '',
    via: via(o.createdVia),
  })
  return { by, title: shared || o.createdVia || o.updatedVia ? created : '' }
})
/** Marked as agent context: what agents read first (Settings › Agents). */
const agentContext = computed(() => !!object.value && (workspace.spaces.find((s) => s.id === object.value!.spaceId)?.agents?.context ?? []).includes(object.value.id))
// Insistent reminders about this object (lib/insistent.ts): "Remind me…" opens the one it has, or a new one.
const reminderRule = ref<InsistentRule | null>(null)
async function loadReminder() {
  try {
    reminderRule.value = (await authApi.reminderRules(props.id))[0] ?? null
  } catch {
    reminderRule.value = null
  }
}
onMounted(loadReminder)
function remindMe() {
  menuOpen.value = false
  openReminderEditor({ objectId: props.id, ...(reminderRule.value ? { rule: reminderRule.value } : {}), saved: (rule) => (reminderRule.value = rule) })
}

async function toggleAgentContext() {
  const o = object.value
  if (!o) return
  menuOpen.value = false
  try {
    const saved = await api.setAgentContext(o.spaceId, o.id, !agentContext.value)
    const index = workspace.spaces.findIndex((s) => s.id === saved.id)
    if (index >= 0) workspace.spaces[index] = saved
    if (workspace.space?.id === saved.id) workspace.space = saved
  } catch (failure) {
    lastError.value = (failure as Error).message
  }
}
const showAllFields = ref(false)
const hiddenCount = computed(() => valueFields.value.length - visibleFields.value.length)
/** Dashboards built with columns need room; everything else reads better at text width. */
const hasColumns = computed(() => Object.values(object.value?.content ?? {}).some((doc) => doc.content.some((node) => node.type === 'columns')))
watch(hasColumns, (has) => { if (embedded.value) emit('columns', has) }, { immediate: true })

let timer: ReturnType<typeof setTimeout> | undefined

/**
 * With the local replica, the rich text is edited in the object's Y.Doc (merged live with other
 * devices), and a save writes only the fields changed since `base`, the copy last loaded or saved.
 */
const text = shallowRef<TextSession | null>(null)
let base: ObjectRecord | undefined
const textFields = computed(() => Object.fromEntries(richFields.value.map((p) => [p.id, text.value ? { doc: text.value.doc, field: p.id } : undefined])))
/** A whiteboard's document: the text session, or one over the sync routes without the replica. */
const isWhiteboard = computed(() => type.value?.system === 'whiteboard')
/** A dashboard's tabs and tiles live in its document too (DashboardGrid), opened the same way. */
const isDashboard = computed(() => type.value?.system === 'dashboard')
const board = shallowRef<TextSession | null>(null)
const boardFailed = ref(false)
const boardFull = ref(false)
closesOnBack(() => boardFull.value, () => (boardFull.value = false))
/**
 * The board takes the rest of the window below the title and properties, so it opens whole with
 * no scrolling (on an iPad above all); what follows it (comments, backlinks) is below.
 */
const boardSection = ref<HTMLElement | null>(null)
const boardHeight = ref<number | null>(null)
function measureBoard() {
  const el = boardSection.value
  const main = el?.closest('main')
  if (!el || !main) return
  const top = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop
  const padding = parseFloat(getComputedStyle(main).paddingBottom) || 0
  boardHeight.value = Math.max(320, Math.floor(main.clientHeight - padding - top - 12))
}
let boardObserver: ResizeObserver | undefined
watch(boardSection, (el) => {
  boardObserver?.disconnect()
  const main = el?.closest('main')
  if (!el || !main) return
  boardObserver = new ResizeObserver(() => measureBoard())
  boardObserver.observe(main)
  void nextTick(measureBoard)
})
// Tags or properties added above the board move it down.
watch(
  () => [object.value?.tagIds.length, Object.keys(object.value?.props ?? {}).length, object.value?.title],
  () => void nextTick(measureBoard)
)
/**
 * On its own page a board fills it: a thin bar with the title above it, and the rest of the object
 * (tags, properties, comments, backlinks) in a Details panel beside it, closed unless opened. In
 * the side pane and as a template it stays below the title as before.
 */
const boardLayout = computed(() => (isWhiteboard.value || isDashboard.value) && !embedded.value && !inPane.value && !info.value)
const DETAILS_KEY = 'vasta.board-details'
const detailsOpen = ref(readFlag(DETAILS_KEY))
watch(detailsOpen, (open) => writeFlag(DETAILS_KEY, open))
closesOnBack(() => isPhone.value && boardLayout.value && detailsOpen.value, () => (detailsOpen.value = false))
function readFlag(key: string) {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}
function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? '1' : '0')
  } catch {}
}
/** Ids of the places the board and its details go in that layout (two pages can be open: the page and the pane). */
const boardSlot = computed(() => `board-slot-${props.id}`)
const detailsSlot = computed(() => `board-details-${props.id}`)
/** Full screen, with the keys going to the board (Esc, the tools). */
function toggleBoardFull() {
  boardFull.value = !boardFull.value
  void nextTick(() => document.querySelector<HTMLElement>('.whiteboard')?.focus({ preventScroll: true }))
}
/** Editors wait for the text session when the replica runs. */
const editorsReady = ref(false)

async function save() {
  clearTimeout(timer)
  if (!object.value || status.value !== 'unsaved') return
  status.value = 'saving'
  try {
    const sent = clone(object.value)
    // Without a text session the editors edit JSON (this tab had no replica when the page opened).
    const saved = await (text.value ? api : serverApi).saveObject(object.value, base)
    base = clone(saved)
    primeFromObject(saved)
    if (saved.template) rememberTemplate(saved)
    // The saved copy has what changed elsewhere meanwhile (fields, items captured into the text);
    // show it, keeping what was typed during the save.
    if (object.value) assignChanged(object.value, afterSave(object.value, sent, saved))
    if (status.value !== 'saving') return // edited while saving: the next save sends that
    status.value = 'saved'
  } catch {
    status.value = 'unsaved'
  }
}

// A save that failed for lack of a network goes again once the server is back.
watch(offline, (value) => {
  if (!value && status.value === 'unsaved') void save()
})

/** Set the keys of `target` that differ in `next` (and drop those `next` lacks), leaving the rest untouched. */
function assignChanged(target: ObjectRecord, next: ObjectRecord) {
  const into = target as unknown as Record<string, unknown>
  const from = next as unknown as Record<string, unknown>
  for (const key of new Set([...Object.keys(into), ...Object.keys(from)])) {
    if (canonicalJson(into[key] ?? null) === canonicalJson(from[key] ?? null)) continue
    if (key in from) into[key] = from[key]
    else delete into[key]
  }
}

/** Another channel changed this object (e.g. a Telegram capture): reload it unless there are unsaved edits. */
async function reloadIfIdle(updatedAt: string) {
  // Not `<=`: a change merged from elsewhere may leave updatedAt as it was (an older offline edit).
  if (!object.value || status.value !== 'saved' || updatedAt < object.value.updatedAt) return
  const fresh = await api.object(props.id).catch(() => undefined)
  if (!fresh || status.value !== 'saved' || !object.value) return // the user started typing; their save merges captures
  base = clone(fresh)
  primeFromObject(fresh)
  // In place, so only what changed is shown again (with a text session the editors have the text already).
  assignChanged(object.value, fresh)
}

const stopListening = onChange((event) => {
  if (event.kind === 'object' && event.id === props.id) void reloadIfIdle(event.updatedAt)
})

function changed() {
  status.value = 'unsaved'
  clearTimeout(timer)
  timer = setTimeout(save, 500)
}

function autosize() {
  const el = titleInput.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

onMounted(async () => {
  try {
    object.value = await api.object(props.id)
    base = clone(object.value)
    primeFromObject(object.value)
  } catch {
    missing.value = true
    return
  }
  // An object of another space (a link to it) opens that space: its type, so its text and
  // properties, is among that space's types.
  if (!inPane.value && !embedded.value && workspace.space?.id !== object.value.spaceId) await loadWorkspace(object.value.spaceId)
  if (useReplica()) text.value = await openText(props.id).catch(() => null)
  if ((isWhiteboard.value || isDashboard.value) && !embedded.value) {
    board.value = text.value ?? (await openRemoteText(props.id).catch(() => null))
    boardFailed.value = !board.value
  }
  editorsReady.value = true
  await nextTick()
  autosize()
  if (props.capture) revealCapture(props.capture)
  // Made from a template that says where the cursor goes.
  const at = props.cursor ? /^(.+):(\d+)$/.exec(props.cursor) : null
  if (at) {
    cursorTarget.value = { blockId: at[1]!, offset: Number(at[2]) }
    return
  }
  if (!object.value.template) void loadTemplates()
  // A new weblink starts with its address field (WeblinkPanel focuses it).
  if (props.isNew && !(isWeblink.value && !object.value.media?.url)) titleInput.value?.focus()
})
onBeforeUnmount(() => {
  stopListening()
  void save()
  text.value?.release()
  if (board.value !== text.value) board.value?.release()
  boardObserver?.disconnect()
})

// Cover ---------------------------------------------------------------------
// An uploaded picture becomes an image object of the space (like images in notes), and the cover
// points at its file; a URL is used as it is.
const coverInput = ref<HTMLInputElement | null>(null)
const coverUploading = ref(false)

function setCover(url: string | undefined) {
  if (!object.value) return
  if (url) object.value.coverUrl = url
  else delete object.value.coverUrl
  changed()
}

async function uploadCover(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !object.value) return
  coverUploading.value = true
  try {
    const image = await api.uploadFile(object.value.spaceId, file)
    if (image.media?.file) setCover(mediaUrl(image.media.file.key))
  } catch (error) {
    lastError.value = (error as Error).message
  } finally {
    coverUploading.value = false
  }
}

async function coverFromUrl() {
  const url = await promptDialog({
    title: t('object.coverFromUrl'),
    placeholder: 'https://…/picture.jpg',
    value: object.value?.coverUrl?.startsWith('http') ? object.value.coverUrl : '',
    confirmLabel: t('common.use'),
  })
  if (url === null) return
  if (!/^https?:\/\/\S+$/i.test(url.trim())) {
    lastError.value = t('object.coverUrlInvalid')
    return
  }
  setCover(url.trim())
}

function coverMenu(x: number, y: number) {
  menuOpen.value = false
  openMenuAt(x, y, [
    { label: t('object.coverUpload'), icon: 'ph:upload-simple', run: () => coverInput.value?.click() },
    { label: t('object.coverUseUrl'), icon: 'ph:link-simple', run: coverFromUrl },
    ...(object.value?.coverUrl ? [{ kind: 'separator' } as MenuItem, { label: t('object.coverRemove'), icon: 'ph:trash', danger: true, run: () => setCover(undefined) }] : []),
  ])
}

function coverMenuFrom(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  coverMenu(rect.left, rect.bottom + 4)
}

/** Scroll to a captured item ("Open in the daily note" from the inbox) and flash it. */
function revealCapture(id: string, tries = 20) {
  const element = article.value?.querySelector<HTMLElement>(`[data-capture-id="${CSS.escape(id)}"]`)
  if (!element) {
    // The editor renders its content a moment after the page.
    if (tries > 0) setTimeout(() => revealCapture(id, tries - 1), 100)
    return
  }
  element.scrollIntoView({ block: 'center', behavior: 'smooth' })
  element.classList.add('vasta-flash')
  setTimeout(() => element.classList.remove('vasta-flash'), 1600)
}

function setContent(field: string, doc: Doc) {
  if (!object.value) return
  object.value.content[field] = doc
  // Text edited in the Y.Doc is already in the replica; the copy here only feeds the page's layout.
  if (!text.value) changed()
}

// Weblinks ------------------------------------------------------------------
const isWeblink = computed(() => type.value?.system === 'weblink')

/** Save pending edits, run a change on the server (new address, readable text…) and show the result. */
async function applyServerChange(run: () => Promise<ObjectRecord>) {
  clearTimeout(timer)
  if (status.value === 'unsaved') await save()
  const fresh = await run()
  primeFromObject(fresh)
  if (!object.value) return
  if (status.value === 'saved') {
    base = clone(fresh)
    object.value = fresh
    await nextTick()
    autosize()
    return
  }
  // Typed while the server worked: keep the edits, take what the server owns.
  if (fresh.media) object.value.media = fresh.media
  const article = fresh.content[ARTICLE_PROPERTY_ID]
  if (article) object.value.content[ARTICLE_PROPERTY_ID] = article
}

// Query objects -------------------------------------------------------------
const isQuery = computed(() => type.value?.system === 'query')
const queryOpen = ref(true)
function setQuery(query: QueryDef) {
  if (!object.value) return
  object.value.query = query
  changed()
}

/**
 * The object's own date (what the calendar shows for date objects and others that have one). A
 * daily note's day is what makes it that day's note, so it is not edited here. The row stays once
 * shown, so clearing the date does not make it vanish.
 */
const ownDateSeen = ref(false)
const showOwnDate = computed(() => {
  const system = type.value?.system
  if (!object.value || system === 'daily-note') return false
  return system === 'date' || !!object.value.date || ownDateSeen.value
})
watch(showOwnDate, (value) => value && (ownDateSeen.value = true))

function setOwnDate(value: DateValue | undefined) {
  if (!object.value) return
  if (value) object.value.date = value
  else delete object.value.date
  changed()
}

/** A habit's reminder time from the time field ("" clears it). */
const setRemindAt = (def: PropertyDef, time: string) => setProp(def, time ? { kind: 'text', value: time } : undefined)

/** Food and recipe pages edit their portions and ingredients, props without a definition. */
const isFoodOrRecipe = computed(() => type.value?.system === 'food' || type.value?.system === 'recipe')
function setRawProp(key: string, value: PropertyValue | undefined) {
  if (!object.value) return
  if (value) object.value.props[key] = value
  else delete object.value.props[key]
  changed()
}

function setProp(def: PropertyDef, value: PropertyValue | undefined) {
  if (!object.value) return
  if (value) object.value.props[def.id] = value
  else delete object.value.props[def.id]
  changed()
}

async function addOption(def: PropertyDef, option: SelectOption) {
  if (type.value) await addSelectOption(type.value, def.id, option)
}

// Tags ---------------------------------------------------------------------
const tagAnchor = ref<HTMLElement | null>(null)
const tagOpen = ref(false)

function addTag(tag: ObjectSummary) {
  if (!object.value || object.value.tagIds.includes(tag.id)) return
  object.value.tagIds.push(tag.id)
  tagOpen.value = false
  changed()
}

/** "recipe/breakfast" finds or makes recipe, then breakfast under it (lib/tags.ts). */
async function createTag(title: string) {
  try {
    const tag = await tagFromPath(title)
    if (tag) addTag({ preview: '', ...tag })
  } catch (error) {
    lastError.value = (error as Error).message
  }
}

// A tag's or a habit's own color, and a tag's parent tag ------------------
const isTagObject = computed(() => type.value?.system === 'tag')
const isHabit = computed(() => type.value?.system === 'habit')
/** The color shown in the Color row: a tag's own or inherited one, a habit's own or the default. */
const shownColor = computed(() => (isHabit.value ? habitColor(object.value ?? undefined) : tagColor(object.value ?? undefined)))
const colorAnchor = ref<HTMLElement | null>(null)
const colorOpen = ref(false)
const parentAnchor = ref<HTMLElement | null>(null)
const parentOpen = ref(false)

function setColor(color: ColorName | undefined) {
  if (!object.value) return
  if (color) object.value.color = color
  else delete object.value.color
  colorOpen.value = false
  changed()
}

function setParent(parent: Pick<ObjectSummary, 'id' | 'parentId'> | undefined) {
  if (!object.value) return
  parentOpen.value = false
  if (parent && (parent.id === object.value.id || tagAncestors(parent).some((t) => t.id === object.value!.id))) {
    lastError.value = t('object.tagParentLoop')
    return
  }
  if (parent) object.value.parentId = parent.id
  else delete object.value.parentId
  changed()
}

async function createParent(title: string) {
  try {
    setParent(await tagFromPath(title))
  } catch (error) {
    lastError.value = (error as Error).message
  }
}

function removeTag(id: string) {
  if (!object.value) return
  object.value.tagIds = object.value.tagIds.filter((t) => t !== id)
  changed()
}

async function editAlias(index?: number) {
  const current = object.value
  if (!current || current.deletedAt) return
  const previous = index === undefined ? undefined : current.aliases[index]
  const alias = await promptDialog({
    title: index === undefined ? t('object.addAlias') : t('common.renameAction'),
    value: previous,
    confirmLabel: index === undefined ? t('common.add') : t('common.save'),
  })
  // The page can close or a sync can replace the name while the prompt is open.
  if (!alias || !article.value || current !== object.value || current.deletedAt || current.aliases.includes(alias)) return
  if (index === undefined) current.aliases.push(alias)
  else if (current.aliases[index] === previous) current.aliases[index] = alias
  else return
  changed()
}

function removeAlias(index: number) {
  if (!object.value || object.value.deletedAt) return
  object.value.aliases.splice(index, 1)
  changed()
}

// Icon ---------------------------------------------------------------------
const iconAnchor = ref<HTMLElement | null>(null)
const iconOpen = ref(false)

function setIcon(icon: Icon | undefined) {
  if (!object.value) return
  if (icon) object.value.icon = icon
  else delete object.value.icon
  iconOpen.value = false
  changed()
}

// Properties ---------------------------------------------------------------
const addAnchor = ref<HTMLElement | null>(null)
const addOpen = ref(false)
const newProperty = ref({ name: '', kind: 'text' as PropertyDef['kind'], formula: '' })
const KINDS = PROPERTY_KINDS

async function addProperty() {
  if (!type.value || !newProperty.value.name.trim()) return
  const next = clone(type.value)
  const def = newPropertyDef(newProperty.value.name.trim(), newProperty.value.kind)
  if (def.kind === 'formula') def.expression = formulaFromNames(newProperty.value.formula, next, workspace.types)
  next.properties.push(def)
  replaceType(await api.saveType(next))
  newProperty.value = { name: '', kind: 'text', formula: '' }
  addOpen.value = false
}

// Menu ---------------------------------------------------------------------
const menuAnchor = ref<HTMLElement | null>(null)
const menuOpen = ref(false)

/** The sections to pin the object in, beside the More menu's row. */
function pinFrom(event: MouseEvent) {
  if (!object.value) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menuOpen.value = false
  openMenuAt(rect.left, rect.top, pinItems(object.value.id))
}

async function remove() {
  if (!object.value) return
  const id = object.value.id
  clearTimeout(timer)
  if (status.value === 'unsaved') await save()
  menuOpen.value = false
  await deleteObjectFlow(id)
}

// An object opened from the trash (or a link to one) says so and can come back or go for good.
async function restore() {
  if (!object.value) return
  const { object: restored } = await restoreObjectFlow(object.value.id)
  base = clone(restored)
  object.value = restored
  menuOpen.value = false
}

async function deleteForever() {
  if (!object.value) return
  menuOpen.value = false
  if (await deleteForeverFlow(object.value.id, displayTitle(object.value, type.value))) await leave('/trash')
}

const article = ref<HTMLElement | null>(null)
const focusBody = () => article.value?.querySelector<HTMLElement>('.vasta-doc')?.focus()

// Daily notes: step to the previous or next day (created on first open, like Today).
const day = computed(() => (type.value?.system === 'daily-note' ? object.value?.date?.start.slice(0, 10) : undefined))
const isToday = computed(() => day.value === dayKey())
function stepDay(delta: number) {
  if (!day.value) return
  const date = new Date(`${day.value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + delta)
  void openDay(date.toISOString().slice(0, 10))
}

const titlePlaceholder = computed(() => {
  if (!object.value) return ''
  if (object.value.template?.kind === 'template') {
    return t('object.templateTitlePlaceholder', { plural: (type.value ? typePluralName(type.value) : t('object.objectsFallback')).toLowerCase() })
  }
  return displayTitle({ ...object.value, title: '' }, type.value)
})

// Templates and snippets (lib/templates.ts) --------------------------------
// A template opens here like any object, with a banner, its placeholders as chips and the
// properties a value cannot fill ("Due in a week") as placeholders of their own.
const info = computed(() => object.value?.template)
/** Where the cursor goes once the text is there (an object made from a template that says so). */
const cursorTarget = ref<{ blockId: string; offset: number } | undefined>()
const previewOpen = ref(false)
const preview = computed(() => (previewOpen.value && object.value && type.value ? previewTemplate(object.value, type.value) : undefined))
const previewProps = computed(() => (preview.value && type.value ? type.value.properties.filter((p) => p.kind !== 'rich-text' && preview.value!.props[p.id]) : []))

/** Kinds whose value can come from a placeholder of its own (text holds `{{…}}` itself). */
const FILLABLE = ['date', 'person', 'select', 'number', 'checkbox']
const fills = computed(() => (info.value?.kind === 'template' ? (info.value.fills ?? {}) : {}))
/** A placeholder as written, `{{date:+7d}}` (the template cannot spell braces itself). */
const braced = (value: string) => `{{${value}}}`
const fillable = (def: PropertyDef) => info.value?.kind === 'template' && FILLABLE.includes(def.kind)

async function setFill(def: PropertyDef) {
  if (!object.value || object.value.template?.kind !== 'template') return
  const hints: Record<string, string> = { date: 'date:+7d, date:next monday', person: 'me', select: 'choose:Priority|High|Low, or ask:…', number: 'ask:How many?', checkbox: 'formula:weekday(date) = 1' }
  const value = await promptDialog({
    title: t('object.fillFromPlaceholderTitle', { prop: propName(def) }),
    message: t('object.fillFromPlaceholderMessage', { hint: hints[def.kind] ?? 'ask:…' }),
    value: fills.value[def.id] ?? '',
    confirmLabel: t('common.save'),
  })
  if (value === null || object.value.template?.kind !== 'template') return
  object.value.template = { ...object.value.template, fills: { ...object.value.template.fills, [def.id]: value } }
  changed()
}

function clearFill(def: PropertyDef) {
  if (object.value?.template?.kind !== 'template') return
  const { [def.id]: _gone, ...rest } = object.value.template.fills ?? {}
  const { fills: _fills, ...template } = object.value.template
  object.value.template = Object.keys(rest).length ? { ...template, fills: rest } : template
  changed()
}

async function renameTemplate() {
  if (!object.value?.template) return
  const name = await promptDialog({ title: t('common.renameAction'), value: object.value.template.name, confirmLabel: t('common.renameAction') })
  if (!name || !object.value?.template) return
  object.value.template = { ...object.value.template, name }
  if (object.value.template.kind === 'snippet') object.value.title = name
  changed()
}

async function toggleDefault() {
  if (object.value?.template?.kind !== 'template') return
  const { default: isDefault, ...rest } = object.value.template
  if (!isDefault) await clearOtherDefaults(object.value)
  if (object.value?.template?.kind !== 'template') return
  object.value.template = isDefault ? rest : { ...rest, default: true }
  changed()
}

async function removeTemplate() {
  if (!object.value?.template) return
  const kind = object.value.template.kind
  const typeId = object.value.typeId
  clearTimeout(timer)
  if (await deleteTemplate(object.value)) await leave(kind === 'snippet' ? '/settings#snippets' : `/t/${typeId}?settings=1`)
}

async function saveTemplateFrom() {
  menuOpen.value = false
  if (!object.value || !type.value) return
  if (status.value === 'unsaved') await save()
  await saveAsTemplate(object.value, type.value)
}

/** Offered on an object of a type with templates while its text is empty. */
const offeredTemplates = computed(() => (type.value && !info.value && !embedded.value && !object.value?.deletedAt ? templatesOf(type.value.id) : []))
const bodyEmpty = computed(() => Object.values(object.value?.content ?? {}).every((doc) => doc.content.every((n) => n.type === 'paragraph' && !n.content?.length)))

async function startFrom(template: ObjectRecord) {
  if (!object.value || !type.value) return
  const made = await templateFill(object.value, type.value, template)
  if (!made || !object.value) return
  object.value.title = made.title
  object.value.props = { ...made.props, ...object.value.props }
  object.value.tagIds = [...new Set([...object.value.tagIds, ...template.tagIds])]
  if (template.icon && !object.value.icon) object.value.icon = template.icon
  const fields = Object.keys(made.content)
  // With a text session the editors edit the object's Y.Doc: the text goes there.
  if (text.value) writeContent(text.value.doc, made.content as unknown as Record<string, JsonDoc>, undefined, fields)
  for (const field of fields) object.value.content[field] = made.content[field]!
  changed()
  autosize()
  if (made.cursor) cursorTarget.value = { blockId: made.cursor.blockId, offset: made.cursor.offset }
}
</script>

<template>
  <div v-if="missing" class="grid h-full place-items-center text-sm text-ink-soft">{{ t('object.missing') }}</div>

  <article v-else-if="object" ref="article" :class="boardLayout ? 'flex h-full flex-col' : embedded ? '' : inPane ? 'pb-16' : 'pb-32'">
    <div v-if="object.deletedAt && !embedded" class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
      <AppIcon fallback="ph:trash" class="shrink-0" />
      <span class="min-w-0 flex-1 max-sm:min-w-[80%]">{{ t('object.inTrashSince', { date: formatDate({ start: object.deletedAt, resolution: 'time' }) }) }}</span>
      <button class="rounded-lg bg-surface px-2.5 py-1 font-medium text-ink shadow-sm ring-1 ring-line hover:bg-hover max-md:py-2" @click="restore">{{ t('common.restore') }}</button>
      <button class="rounded-lg px-2.5 py-1 font-medium hover:bg-red-100 dark:hover:bg-red-900/40 max-md:py-2" @click="deleteForever">{{ t('trash.deleteForever') }}</button>
    </div>
    <div v-if="info && !embedded" class="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-violet-200 bg-violet-50 px-4 py-2 text-sm text-violet-900 dark:border-violet-900/60 dark:bg-violet-950/40 dark:text-violet-200" data-template-banner>
      <AppIcon :fallback="info.kind === 'snippet' ? 'ph:brackets-curly' : 'ph:copy-simple'" class="shrink-0" />
      <span class="min-w-0 flex-1 max-sm:min-w-[70%]">
        <template v-if="info.kind === 'template'">{{ t('object.templateBannerLabel') }} <button class="font-semibold hover:underline" :title="t('common.renameAction')" @click="renameTemplate">{{ info.name }}</button> {{ t('object.templateBannerOf', { type: type ? typeName(type) : '' }) }}<template v-if="info.default">{{ t('object.templateDefaultBadge') }}</template></template>
        <template v-else>{{ t('object.snippetBannerLabel') }} <button class="font-semibold hover:underline" :title="t('common.renameAction')" @click="renameTemplate">{{ info.name }}</button><template v-if="info.trigger"> · /{{ info.trigger }}</template></template>
        <span class="text-violet-700/80 dark:text-violet-300/70 max-md:hidden" v-text="t('object.templatePlaceholderHint')" />
      </span>
      <button v-if="info.kind === 'template'" class="rounded-lg px-2.5 py-1 font-medium hover:bg-violet-100 dark:hover:bg-violet-900/40 max-md:py-2" @click="toggleDefault">{{ info.default ? t('object.notDefault') : t('object.makeDefault') }}</button>
      <button class="rounded-lg bg-surface px-2.5 py-1 font-medium text-ink shadow-sm ring-1 ring-line hover:bg-hover max-md:py-2" @click="previewOpen = true">{{ t('object.preview') }}</button>
      <RouterLink :to="info.kind === 'snippet' ? '/settings#snippets' : `/t/${object.typeId}?settings=1`" class="rounded-lg px-2.5 py-1 font-medium hover:bg-violet-100 dark:hover:bg-violet-900/40 max-md:py-2">{{ info.kind === 'snippet' ? t('object.allSnippets') : t('object.allTemplates') }}</RouterLink>
    </div>
    <ModalDialog v-if="previewOpen && preview" :title="t('object.previewTitle', { name: info?.name ?? '' })" @close="previewOpen = false">
      <div class="space-y-4 p-5">
        <h1 v-if="info?.kind === 'template'" class="text-2xl font-bold">{{ preview.title || titlePlaceholder }}</h1>
        <dl v-if="previewProps.length" class="space-y-1 text-sm">
          <div v-for="def in previewProps" :key="def.id" class="flex gap-3">
            <dt class="w-32 shrink-0 text-ink-soft">{{ propName(def) }}</dt>
            <dd class="min-w-0 flex-1"><PropertyDisplay :def="def" :value="preview.props[def.id]" :object="{ ...object, props: preview.props }" wrap /></dd>
          </div>
        </dl>
        <DocPreview v-for="(doc, field) in preview.content" :key="field" :content="doc.content" />
        <p class="text-xs text-ink-faint">{{ t('object.previewHint') }}</p>
      </div>
    </ModalDialog>
    <!-- A board on its own page: a thin bar, the board, and the details beside it -->
    <template v-if="boardLayout">
      <div class="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3 md:px-4">
        <RouterLink :to="`/t/${object.typeId}`" class="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium hover:brightness-95" :class="chip(type?.color)">
          <AppIcon :icon="type?.icon" fallback="ph:cube" :size="13" /><span class="max-sm:hidden">{{ type ? typeName(type) : '' }}</span>
        </RouterLink>
        <input
          v-model="object.title"
          class="min-w-0 flex-1 truncate rounded-md bg-transparent px-1.5 py-1 text-base font-semibold outline-none placeholder:text-ink-faint/60 hover:bg-hover focus:bg-hover"
          :placeholder="titlePlaceholder"
          :aria-label="t('object.titleLabel')"
          @input="changed()"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        />
        <span class="shrink-0 text-xs text-ink-faint" :class="status === 'unsaved' && offline ? 'text-amber-600' : status === 'saved' ? 'max-md:hidden' : ''" :title="authorship.title || undefined">{{
          status === 'saved' ? t('object.edited', { when: formatRelative(object.updatedAt), by: '' }) : status === 'saving' ? t('object.saving') : offline ? t('object.notSavedOffline') : t('object.unsaved')
        }}</span>
        <button
          v-if="isDashboard && !object.deletedAt"
          class="grid h-8 w-8 shrink-0 place-items-center rounded-lg ring-1 ring-line hover:bg-hover"
          :class="homeId === object.id ? 'bg-hover text-accent' : 'text-ink-soft'"
          :aria-pressed="homeId === object.id"
          :title="homeId === object.id ? t('home.isHome') : t('home.useAsHome')"
          @click="setHome(homeId === object.id ? null : object.id)"
        >
          <AppIcon :fallback="homeId === object.id ? 'ph:house-fill' : 'ph:house'" :size="16" />
        </button>
        <button
          class="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm ring-1 ring-line hover:bg-hover"
          :class="detailsOpen ? 'bg-hover text-ink' : 'text-ink-soft'"
          :aria-pressed="detailsOpen"
          :title="t('object.detailsTitle')"
          @click="detailsOpen = !detailsOpen"
        >
          <AppIcon fallback="ph:sidebar-simple" :size="16" class="-scale-x-100" /><span class="max-sm:hidden">{{ t('object.details') }}</span>
        </button>
      </div>
      <div class="relative flex min-h-0 flex-1">
        <div :id="boardSlot" class="relative min-w-0 flex-1" />
        <aside
          v-show="detailsOpen"
          class="w-[24rem] shrink-0 overflow-y-auto border-l border-line bg-surface pb-16 max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-30 max-md:w-full max-md:max-w-[26rem] max-md:shadow-2xl"
        >
          <div class="flex items-center justify-between px-5 pt-3 md:hidden">
            <span class="text-sm font-semibold">{{ t('object.details') }}</span>
            <button class="grid h-9 w-9 place-items-center rounded-lg text-ink-soft hover:bg-hover" :aria-label="t('object.closeDetails')" @click="detailsOpen = false"><AppIcon fallback="ph:x" :size="16" /></button>
          </div>
          <div :id="detailsSlot" />
        </aside>
      </div>
    </template>

    <div v-if="object.coverUrl && !embedded && !boardLayout" class="group/cover relative w-full overflow-hidden bg-hover" :class="inPane ? 'h-32' : 'h-56 max-md:h-40'">
      <img :src="object.coverUrl" alt="" class="h-full w-full object-cover" />
      <button
        class="absolute right-3 top-3 flex items-center gap-1.5 rounded-lg bg-surface/90 px-2.5 py-1 text-xs font-medium text-ink shadow-sm ring-1 ring-line backdrop-blur transition-opacity hover:bg-surface md:opacity-0 md:group-hover/cover:opacity-100 md:focus-visible:opacity-100 [@media(hover:none)]:opacity-100 max-md:py-1.5"
        @click="coverMenuFrom"
      >
        <AppIcon fallback="ph:image" :size="14" /> {{ coverUploading ? t('object.coverUploading') : t('object.coverChange') }}
      </button>
    </div>
    <input ref="coverInput" type="file" accept="image/*" class="hidden" @change="uploadCover" />

    <Teleport defer :to="`#${detailsSlot}`" :disabled="!boardLayout">
    <div class="relative" :class="boardLayout ? 'px-5 pt-4' : embedded ? '' : inPane ? ['px-6', object.coverUrl ? (object.icon ? '-mt-10' : 'pt-4') : 'pt-5'] : ['mx-auto px-6 md:px-10', object.coverUrl ? (object.icon ? '-mt-10' : 'pt-6') : isWhiteboard ? 'pt-4 md:pt-6' : 'pt-8 md:pt-14', isWhiteboard ? 'max-w-6xl' : pageWidthClass(hasColumns)]">
      <template v-if="!embedded">
      <button
        v-if="object.icon"
        ref="iconAnchor"
        class="mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-surface text-4xl shadow-sm ring-1 ring-line hover:bg-raised"
        :title="t('object.changeIcon')"
        @click="iconOpen = !iconOpen"
      >
        <AppIcon :icon="object.icon" :size="40" :class="object.icon.kind === 'icon' ? objectIconClass(object, type, '') : ''" />
      </button>
      <PopoverMenu v-model:open="iconOpen" :anchor="iconAnchor" width="auto">
        <div class="p-2">
          <IconPicker :icon="object.icon" allow-remove @pick="setIcon" />
          <!-- The icon's color: the object's own, else its type's. Tags and habits set theirs in the Color row. -->
          <div v-if="!isTagObject && !isHabit" class="mt-2 border-t border-line pt-2" data-icon-color>
            <div class="mb-1.5 flex items-center justify-between text-xs text-ink-soft">
              <span>{{ t('object.iconColor') }}</span>
              <button class="rounded-md px-1.5 py-0.5 hover:bg-hover" :class="object.color ? '' : 'font-medium text-ink'" @click="setColor(undefined)">{{ t('object.typeColor') }}</button>
            </div>
            <ColorPicker :color="object.color" @pick="setColor" />
          </div>
        </div>
      </PopoverMenu>

      <div class="group/header flex min-h-7 flex-wrap items-center gap-1.5">
        <RouterLink v-if="!boardLayout" :to="`/t/${object.typeId}`" class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium hover:brightness-95" :class="chip(type?.color)">
          <AppIcon :icon="type?.icon" fallback="ph:cube" :size="13" />{{ type ? typeName(type) : '' }}
        </RouterLink>
        <div v-if="day" class="flex items-center gap-0.5 text-ink-faint">
          <button class="rounded-md p-1 hover:bg-hover hover:text-ink" :title="t('object.previousDay')" @click="stepDay(-1)"><AppIcon fallback="ph:caret-left" :size="14" /></button>
          <button v-if="!isToday" class="rounded-md px-1.5 py-0.5 text-xs hover:bg-hover hover:text-ink" @click="openDay(dayKey())">{{ t('common.today') }}</button>
          <button class="rounded-md p-1 hover:bg-hover hover:text-ink" :title="t('object.nextDay')" @click="stepDay(1)"><AppIcon fallback="ph:caret-right" :size="14" /></button>
        </div>
        <!-- Icon and cover: on hover, so an object without them shows nothing there (always on touch). -->
        <div v-if="!object.deletedAt" class="flex items-center gap-0.5 text-xs text-ink-faint opacity-0 transition-opacity group-hover/header:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          <button v-if="!object.icon" ref="iconAnchor" class="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-hover hover:text-ink" @click="iconOpen = !iconOpen">
            <AppIcon fallback="ph:smiley" :size="14" /> <span class="max-sm:hidden">{{ t('object.icon') }}</span>
          </button>
          <button v-if="!object.coverUrl" class="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-hover hover:text-ink" @click="coverMenuFrom">
            <AppIcon fallback="ph:image" :size="14" /> <span class="max-sm:hidden">{{ coverUploading ? t('object.coverUploading') : t('object.cover') }}</span>
          </button>
        </div>
        <div class="ml-auto flex items-center gap-1 text-xs text-ink-faint">
          <span v-if="!boardLayout" :class="status === 'unsaved' && offline ? 'text-amber-600' : status === 'saved' ? 'max-sm:hidden' : ''" :title="authorship.title || undefined">{{ status === 'saved' ? t('object.edited', { when: formatRelative(object.updatedAt), by: authorship.by }) : status === 'saving' ? t('object.saving') : offline ? t('object.notSavedOffline') : t('object.unsaved') }}</span>
          <button ref="menuAnchor" class="grid h-7 w-7 place-items-center rounded-md text-ink-soft ring-1 ring-line hover:bg-hover hover:text-ink max-md:h-9 max-md:w-9" :title="t('object.more')" @click="menuOpen = !menuOpen">
            <AppIcon fallback="ph:dots-three" :size="17" />
          </button>
          <PopoverMenu v-model:open="menuOpen" :anchor="menuAnchor" placement="bottom-end" width="12rem">
            <RouterLink :to="`/t/${object.typeId}`" class="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover">
              <AppIcon fallback="ph:cube" /> {{ t('object.openType') }}
            </RouterLink>
            <button v-if="!object.deletedAt" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" @click="copyObjectLink(object.id), (menuOpen = false)">
              <AppIcon fallback="ph:link" /> {{ t('nav.copyLink') }}
            </button>
            <button v-if="!object.deletedAt && !info" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" @click="saveTemplateFrom">
              <AppIcon fallback="ph:copy-simple" /> {{ t('object.saveAsTemplate') }}
            </button>
            <button v-if="!object.deletedAt && !info" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" @click="pinFrom">
              <AppIcon fallback="ph:push-pin" /> {{ isInSidebar(object.id) ? t('actions.pinnedInSidebar') : t('actions.pinToSidebar') }}
              <AppIcon fallback="ph:caret-right" :size="12" class="ml-auto text-ink-faint" />
            </button>
            <button v-if="!object.deletedAt && !info" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" :title="t('object.remindMeTitle')" data-remind-me @click="remindMe">
              <AppIcon fallback="ph:bell-ringing" /> {{ reminderRule ? t('object.reminder') : t('object.remindMe') }}
              <AppIcon v-if="reminderRule" fallback="ph:check" :size="13" class="ml-auto text-accent" />
            </button>
            <button v-if="!object.deletedAt && !info" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" :title="t('home.useAsHomeTitle')" @click="setHome(homeId === object.id ? null : object.id), (menuOpen = false)">
              <AppIcon fallback="ph:house" /> {{ t('home.useAsHome') }}
              <AppIcon v-if="homeId === object.id" fallback="ph:check" :size="13" class="ml-auto text-accent" />
            </button>
            <button v-if="!object.deletedAt && !info" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" :title="t('object.agentContextTitle')" @click="toggleAgentContext">
              <AppIcon fallback="ph:robot" /> {{ t('object.agentContext') }}
              <AppIcon v-if="agentContext" fallback="ph:check" :size="13" class="ml-auto text-accent" />
            </button>
            <button v-if="!object.deletedAt" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" @click="coverMenuFrom">
              <AppIcon fallback="ph:image" /> {{ coverUploading ? t('object.coverUploadingFull') : object.coverUrl ? t('object.coverChangeMenu') : t('object.coverAddMenu') }}
            </button>
            <template v-if="object.deletedAt">
              <button class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-hover" @click="restore">
                <AppIcon fallback="ph:arrow-counter-clockwise" /> {{ t('common.restore') }}
              </button>
              <button class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-red-600 hover:bg-hover" @click="deleteForever">
                <AppIcon fallback="ph:trash" /> {{ t('trash.deleteForeverMenu') }}
              </button>
            </template>
            <button v-else-if="info" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-red-600 hover:bg-hover" @click="menuOpen = false, removeTemplate()">
              <AppIcon fallback="ph:trash" /> {{ info.kind === 'snippet' ? t('object.deleteSnippet') : t('object.deleteTemplate') }}
            </button>
            <button v-else class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-red-600 hover:bg-hover" @click="remove">
              <AppIcon fallback="ph:trash" /> {{ t('nav.moveToTrash') }}
            </button>
          </PopoverMenu>
        </div>
      </div>

      <textarea
        v-if="info?.kind !== 'snippet' && !boardLayout"
        ref="titleInput"
        v-model="object.title"
        data-large-text
        rows="1"
        class="mt-2 w-full resize-none overflow-hidden bg-transparent text-[1.8rem] font-bold md:text-[2.1rem] leading-tight tracking-tight outline-none placeholder:text-ink-faint/60"
        :placeholder="titlePlaceholder"
        @input="autosize(), changed()"
        @keydown.enter.prevent="focusBody"
      />

      <div v-if="offeredTemplates.length && bodyEmpty" class="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-ink-faint" data-template-offer>
        <AppIcon fallback="ph:copy-simple" :size="14" />
        <span>{{ t('object.startFromTemplate') }}</span>
        <template v-for="(tpl, i) in offeredTemplates" :key="tpl.id">
          <span v-if="i" aria-hidden="true">·</span>
          <button class="rounded px-1 font-medium text-ink-soft hover:bg-hover hover:text-ink" @click="startFrom(tpl)">{{ tpl.template!.name }}</button>
        </template>
      </div>

      <div v-if="info?.kind !== 'snippet'" class="mt-2 flex flex-wrap items-center gap-1.5">
        <AppIcon fallback="ph:tag" class="text-ink-faint" />
        <ObjectChip v-for="id in object.tagIds" :key="id" :id="id" tag removable @remove="removeTag(id)" />
        <button ref="tagAnchor" class="rounded-md px-1.5 py-0.5 text-sm text-ink-faint hover:bg-hover hover:text-ink" @click="tagOpen = !tagOpen">
          {{ object.tagIds.length ? '+' : t('object.addTags') }}
        </button>
        <PopoverMenu v-model:open="tagOpen" :anchor="tagAnchor" width="16rem">
          <ObjectPicker :type-ids="tagType ? [tagType.id] : []" :exclude="object.tagIds" :create-label="t('object.newTag')" @pick="addTag" @create="createTag" />
        </PopoverMenu>
      </div>

      <div v-if="(valueFields.length || type) && info?.kind !== 'snippet'" class="mt-6">
        <div v-if="!info && (object.aliases.length || !object.deletedAt)" class="vasta-prop-row">
          <div class="vasta-prop-name">
            <AppIcon fallback="ph:text-aa" class="text-ink-faint" />
            <span class="truncate">{{ t('object.aliases') }}</span>
          </div>
          <div class="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1.5 px-2">
            <span v-for="(alias, index) in object.aliases" :key="index" class="inline-flex max-w-full items-center gap-1 rounded-md bg-hover px-1.5 py-0.5 text-sm">
              <button class="truncate enabled:hover:underline" :disabled="!!object.deletedAt" :title="object.deletedAt ? alias : t('common.renameAction') + ' ' + alias" @click="editAlias(index)">{{ alias }}</button>
              <button v-if="!object.deletedAt" class="shrink-0 text-ink-faint hover:text-ink" :aria-label="t('common.remove') + ' ' + alias" @click="removeAlias(index)">
                <AppIcon fallback="ph:x" :size="12" />
              </button>
            </span>
            <button v-if="!object.deletedAt" class="rounded-md px-1.5 py-0.5 text-sm text-ink-faint hover:bg-hover hover:text-ink" :aria-label="t('object.addAlias')" @click="editAlias()">
              {{ object.aliases.length ? '+' : t('common.add') }}
            </button>
          </div>
        </div>
        <div v-if="showOwnDate" class="vasta-prop-row">
          <div class="vasta-prop-name">
            <AppIcon fallback="ph:calendar-blank" class="text-ink-faint" />
            <span class="truncate">{{ t('dateEditor.date') }}</span>
          </div>
          <div class="min-h-8 flex min-w-0 flex-1 items-center"><DateValueEditor :value="object.date" @update="setOwnDate" /></div>
        </div>
        <template v-if="isTagObject || isHabit">
          <div class="vasta-prop-row">
            <div class="vasta-prop-name"><AppIcon fallback="ph:palette" class="text-ink-faint" /><span>{{ t('object.color') }}</span></div>
            <div class="flex min-h-8 flex-1 items-center">
              <button ref="colorAnchor" class="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-hover" @click="colorOpen = !colorOpen">
                <span class="h-3.5 w-3.5 rounded-full" :class="swatchClasses[shownColor]" />
                <span v-if="object.color">{{ t(`color.${object.color}`) }}</span>
                <span v-else class="text-ink-faint">{{ isTagObject && colorSource(object) ? t('object.colorFrom', { name: colorSource(object)!.title }) : t('common.default') }}</span>
              </button>
              <PopoverMenu v-model:open="colorOpen" :anchor="colorAnchor" width="auto">
                <div class="space-y-2 p-2">
                  <ColorPicker :color="object.color" @pick="setColor" />
                  <button v-if="object.color" class="w-full rounded-md px-2 py-1 text-left text-xs text-ink-soft hover:bg-hover" @click="setColor(undefined)">{{ object.parentId ? t('object.colorParent') : t('object.colorDefault') }}</button>
                </div>
              </PopoverMenu>
            </div>
          </div>
          <div v-if="isTagObject" class="vasta-prop-row">
            <div class="vasta-prop-name"><AppIcon fallback="ph:tree-structure" class="text-ink-faint" /><span>{{ t('object.parentTag') }}</span></div>
            <div class="flex min-h-9 flex-1 flex-wrap items-center gap-1 py-1">
              <ObjectChip v-if="object.parentId" :id="object.parentId" tag removable @remove="setParent(undefined)" />
              <button ref="parentAnchor" class="rounded-md px-1.5 py-0.5 text-ink-faint hover:bg-hover hover:text-ink" @click="parentOpen = !parentOpen">
                {{ object.parentId ? t('object.change') : t('object.none') }}
              </button>
              <PopoverMenu v-model:open="parentOpen" :anchor="parentAnchor" width="16rem">
                <ObjectPicker :type-ids="tagType ? [tagType.id] : []" :exclude="[object.id]" :create-label="t('object.newTag')" @pick="setParent" @create="createParent" />
              </PopoverMenu>
            </div>
          </div>
        </template>
        <div v-for="def in visibleFields" :key="def.id" class="vasta-prop-row">
          <div class="vasta-prop-name">
            <!-- A food's nutrients wear their color, as everywhere else. -->
            <span v-if="isFoodOrRecipe && isNutrientKey(def.id)" class="grid w-4 shrink-0 place-items-center"><span class="h-2.5 w-2.5 rounded-full" :style="{ background: nutrientColor(def.id) }" /></span>
            <AppIcon v-else :icon="def.icon" :fallback="isHabit && def.id === HABIT_REMIND_PROPERTY_ID ? 'ph:alarm' : kindIcon(def.kind)" class="text-ink-faint" />
            <span class="truncate">{{ propName(def) }}</span>
          </div>
          <!-- A habit's "Remind at" is a time of day, kept as "HH:MM" text. -->
          <div v-if="isHabit && def.id === HABIT_REMIND_PROPERTY_ID" class="flex min-h-8 flex-1 items-center gap-1">
            <input
              type="time"
              :value="habitRemindAt(object) ?? ''"
              class="rounded-md bg-transparent px-2 py-1 tabular-nums outline-none hover:bg-hover focus:bg-hover"
              :class="habitRemindAt(object) ? '' : 'text-ink-faint'"
              @change="setRemindAt(def, ($event.target as HTMLInputElement).value)"
            />
            <button v-if="habitRemindAt(object)" class="rounded-md p-1 text-ink-faint hover:bg-hover hover:text-ink" :title="t('object.noReminder')" @click="setRemindAt(def, '')">
              <AppIcon fallback="ph:x" :size="13" />
            </button>
            <span v-else class="text-xs text-ink-faint">{{ t('object.noReminder') }}</span>
          </div>
          <!-- A formula is computed: shown, not edited (its expression is in the type's settings). -->
          <div v-else-if="def.kind === 'formula'" class="flex min-h-8 min-w-0 flex-1 items-center py-1 pl-3.5 pr-2" :title="formulaToNames(def.expression, type!, workspace.types)">
            <PropertyDisplay :def="def" :value="undefined" :object="object" wrap />
          </div>
          <div v-else-if="fills[def.id] !== undefined" class="flex min-h-8 flex-1 items-center gap-1 pl-2">
            <button class="rounded-md bg-violet-50 px-1.5 py-0.5 font-mono text-xs text-violet-700 ring-1 ring-violet-200 hover:brightness-95 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900" :title="t('object.editPlaceholder')" @click="setFill(def)" v-text="braced(fills[def.id]!)" />
            <button class="rounded-md p-1 text-ink-faint hover:bg-hover hover:text-ink" :title="t('object.valueInstead')" @click="clearFill(def)"><AppIcon fallback="ph:x" :size="13" /></button>
          </div>
          <div v-else-if="fillable(def)" class="group/fill flex min-w-0 flex-1 items-center">
            <PropertyValueEditor :def="def" :value="object.props[def.id]" @update="setProp(def, $event)" @add-option="addOption(def, $event)" />
            <button class="mr-1 shrink-0 rounded-md px-1.5 py-0.5 font-mono text-xs text-ink-faint opacity-0 hover:bg-hover hover:text-ink group-hover/fill:opacity-100 [@media(hover:none)]:opacity-100" :title="t('object.fillFromPlaceholderHint')" @click="setFill(def)" v-text="braced(' ')" />
          </div>
          <PropertyValueEditor v-else :def="def" :value="object.props[def.id]" @update="setProp(def, $event)" @add-option="addOption(def, $event)" />
        </div>
        <ReverseRelations v-if="!info" :object-id="object.id" :type-id="object.typeId" :show-empty="showAllFields" />
        <p v-if="ruleProblems.length" class="mt-1 flex items-center gap-1.5 px-1 text-xs text-amber-600 dark:text-amber-400" :title="t('object.ruleProblemsTitle', { type: type ? typeName(type) : t('object.objectFallback') })">
          <AppIcon fallback="ph:warning" :size="13" /> {{ type ? typeName(type) : '' }}: {{ ruleProblems.join('; ') }}
        </p>
        <div class="mt-1 flex gap-3 text-xs text-ink-faint">
          <button v-if="hiddenCount" class="rounded px-1 py-1 hover:text-ink" @click="showAllFields = true">{{ tc(hiddenCount, 'object.showEmptyProps.one', 'object.showEmptyProps.other') }}</button>
          <button ref="addAnchor" class="flex items-center gap-1 rounded px-1 py-1 hover:text-ink" @click="addOpen = !addOpen">
            <AppIcon fallback="ph:plus" :size="12" /> {{ t('object.addPropertyTo', { type: type ? typeName(type) : '' }) }}
          </button>
        </div>
        <PopoverMenu v-model:open="addOpen" :anchor="addAnchor" width="15rem">
          <input
            v-model="newProperty.name"
            class="mb-1 w-full rounded-lg bg-hover px-2.5 py-1.5 text-sm outline-none placeholder:text-ink-faint"
            :placeholder="t('object.propertyName')"
            @keydown.enter.prevent="addProperty"
          />
          <button
            v-for="k in KINDS"
            :key="k.kind"
            class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-hover"
            :class="newProperty.kind === k.kind ? 'bg-hover' : ''"
            @click="newProperty.kind = k.kind"
          >
            <AppIcon :fallback="k.icon" class="text-ink-soft" /> {{ k.label }}
            <AppIcon v-if="newProperty.kind === k.kind" fallback="ph:check" class="ml-auto text-accent" />
          </button>
          <input
            v-if="newProperty.kind === 'formula'"
            v-model="newProperty.formula"
            class="mt-1 w-full rounded-lg bg-hover px-2.5 py-1.5 font-mono text-xs outline-none placeholder:text-ink-faint"
            placeholder="{Price} * {Quantity}"
            @keydown.enter.prevent="addProperty"
          />
          <button class="mt-1 w-full rounded-lg bg-ink px-2.5 py-1.5 text-sm text-surface disabled:opacity-40" :disabled="!newProperty.name.trim()" @click="addProperty">
            {{ t('object.addProperty') }}
          </button>
        </PopoverMenu>
      </div>

      </template>

      <HabitStats v-if="isHabit && !embedded" :habit="object" />
      <SprintPanel v-if="type?.system === 'sprint' && !embedded && !object.deletedAt" :sprint="object" />
      <HabitChecklist v-if="day && !embedded" :day="day" variant="inline" class="mt-6" />
      <FoodDay v-if="day && !embedded" :key="day" :day="day" class="mt-6" />
      <FoodPanel v-if="isFoodOrRecipe && !embedded" :object="object" class="mt-6" @set="setRawProp" />

      <WeblinkPanel v-if="isWeblink" :object="object" :apply="applyServerChange" :autofocus="isNew" class="mt-6" />
      <MediaView v-else-if="object.media" :media="object.media" :type="type" class="mt-6" />

      <section v-if="isQuery" class="mt-8">
        <div class="rounded-xl border border-line">
          <button class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-ink-soft hover:text-ink" @click="queryOpen = !queryOpen">
            <AppIcon fallback="ph:sliders-horizontal" /> {{ t('object.querySettings') }}
            <AppIcon :fallback="queryOpen ? 'ph:caret-up' : 'ph:caret-down'" class="ml-auto" :size="14" />
          </button>
          <div v-if="queryOpen" class="border-t border-line px-3 py-3">
            <QueryEditor :query="object.query ?? { typeIds: [] }" @update="setQuery" />
          </div>
        </div>
        <QueryResults class="mt-4" :query="object.query ?? { typeIds: [] }" :parent-id="object.id" @table="setQuery({ ...(object.query ?? { typeIds: [] }), table: $event })" @board="setQuery({ ...(object.query ?? { typeIds: [] }), board: $event })" @calendar="setQuery({ ...(object.query ?? { typeIds: [] }), calendar: $event })" />
      </section>

      <Teleport v-if="isWhiteboard && !embedded" defer :to="`#${boardSlot}`" :disabled="!boardLayout">
      <section :ref="boardLayout ? undefined : 'boardSection'" :class="boardLayout ? 'absolute inset-0' : 'mt-4'">
        <div
          :class="boardFull ? 'fixed inset-0 z-40' : boardLayout ? 'absolute inset-0 overflow-hidden' : 'relative h-[max(20rem,calc(100dvh-16rem))] overflow-hidden rounded-xl border border-line'"
          :style="!boardFull && !boardLayout && boardHeight ? { height: `${boardHeight}px` } : undefined"
          @keydown.esc="!$event.defaultPrevented && (boardFull = false)"
        >
          <WhiteboardCanvas v-if="board" :doc="board.doc" :board-id="object.id" :title="object.title" :readonly="!!object.deletedAt" />
          <div v-else class="grid h-full place-items-center text-sm text-ink-faint">{{ boardFailed ? t('object.boardNeedsConnection') : t('object.boardOpening') }}</div>
          <button
            class="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface text-ink-soft shadow-sm hover:bg-hover hover:text-ink"
            :title="boardFull ? t('object.leaveFullScreenEsc') : t('object.fullScreen')"
            :aria-label="boardFull ? t('object.leaveFullScreen') : t('object.fullScreen')"
            @click="toggleBoardFull"
          >
            <AppIcon :fallback="boardFull ? 'ph:corners-in' : 'ph:corners-out'" :size="16" />
          </button>
        </div>
      </section>
      </Teleport>

      <Teleport v-if="isDashboard && !embedded" defer :to="`#${boardSlot}`" :disabled="!boardLayout">
        <section :class="boardLayout ? 'absolute inset-0' : '-mx-3 mt-6'">
          <DashboardGrid v-if="board" :doc="board.doc" :dashboard-id="object.id" :readonly="!!object.deletedAt" :fill="boardLayout" />
          <div v-else class="grid h-full min-h-40 place-items-center text-sm text-ink-faint">{{ boardFailed ? t('object.boardNeedsConnection') : t('object.boardOpening') }}</div>
        </section>
      </Teleport>

      <div v-for="(field, index) in richFields" :key="field.id" :class="embedded && index === 0 ? '' : 'mt-8'">
        <h2 v-if="richFields.length > 1 || index > 0" class="mb-2 text-sm font-semibold text-ink-soft">{{ propName(field) }}</h2>
        <DocEditor
          v-if="editorsReady"
          :key="text ? 'yjs' : 'json'"
          :doc="object.content[field.id]"
          :text="textFields[field.id]"
          :object-id="object.id"
          :reveal="block"
          :template="!!info"
          :cursor="cursorTarget"
          @change="setContent(field.id, $event)"
        />
      </div>

      <ObjectComments v-if="!embedded && !inPane && !day && !object.deletedAt && !isTagObject && !info" :object="object" />

      <TagPanel v-if="isTagObject && !embedded" :tag-id="object.id" />

      <template v-if="!info">
        <BacklinksPanel v-if="variant !== 'tile'" :object-id="object.id" :title="backlinksTitle" :hide-tagged="isTagObject" />
        <ObjectActivity v-if="!embedded && !inPane && !day" :object-id="object.id" :type="type" />
      </template>
    </div>
    </Teleport>
  </article>
</template>
