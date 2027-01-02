// What agents (Claude Code, Codex, the Claude app…) can do in Vasta, as one user: the tools of the
// MCP endpoint (mcp.ts), which the remote CLI calls too. Rich text goes in and out as Markdown
// (@vasta/core/markdown). Every write goes through the store and the change feed like the HTTP
// routes, so open apps and synced devices see it. See docs/agents.md.
import { randomUUID } from 'node:crypto'
import type { ColorName, DateValue, Doc, Filter, FilterOperator, FormulaValue, Icon, Id, ObjectRecord, ObjectSummary, ObjectType, PropertyDef, PropertyValue, QueryDef, User } from '@vasta/core'
import {
  BODY_PROPERTY_ID,
  SOURCE_PROPERTY_ID,
  hiddenByTags,
  hiddenTagSet,
  typeRuleProblems,
  COLOR_NAMES,
  childTag,
  isColorName,
  tagPath,
  tagPathParts,
  addDays,
  applyTemplate,
  defaultTemplate,
  findTemplate,
  templateAsks,
  typeTemplates,
  builtinTypeId,
  writeDailyText,
  CommentError,
  addComment,
  commentsOf,
  evaluateFormula,
  findPerson,
  formulaText,
  formulaToNames,
  habitDayValue,
  habitDoneKey,
  habitRemindAt,
  habitStats,
  habitTarget,
  habitUnit,
  habitValue,
  habitWeekdays,
  isHabitDone,
  isHabitPaused,
  isHabitScheduled,
  newObject,
  newType,
  normalizeTypeRules,
  parseProperties,
  querySpace,
  AmountError,
  NutritionError,
  dayEntries,
  entryLabel,
  dayTotals,
  deleteFoodEntry,
  foodBrand,
  foodLineAnswer,
  foodNutrients,
  foodPortions,
  habitFoodRule,
  habitsWithFood,
  goalForDay,
  groupByMeal,
  isDayCounted,
  isFood,
  isNutritionOn,
  isRecipe,
  logFood,
  logFoodLine,
  portionsValue,
  readGoals,
  recipeFacts,
  recipeIngredients,
  sourceUsage,
  weekBudget,
  DEFAULT_MEALS,
  type FoodEntry,
  type FoodPortion,
  type Nutrients,
} from '@vasta/core'
import {
  ARROW_HEADS,
  ARROW_PATHS,
  ARROW_TIPS,
  CARD_VIEWS,
  DASHES,
  FILLS,
  FONT_SIZES,
  SIDES,
  CanvasError,
  MermaidError,
  NODE_SIZE,
  addBoardElements,
  arrowDashPatch,
  boardToMermaid,
  layoutBoardElements,
  arrowTips,
  arrowTipsPatch,
  boardToJsonCanvas,
  graphToElements,
  gridBoxes,
  isAttached,
  isPlaced,
  isShapeName,
  jsonCanvasToElements,
  parseMermaidFlowchart,
  readBoard,
  readDashboard,
  lineDash,
  lineEnds,
  removeBoardElements,
  sendToBack,
  setCover,
  spotAfter,
  updateBoardElements,
  type BoardElement,
  type BoardPatch,
  type Direction,
  type CardView,
  type NewBoardElement,
} from '@vasta/core'
import { completeRepeat } from '@vasta/core/calendar'
import { docToMarkdown, markdownToDoc } from '@vasta/core/markdown'
import type { NodeStore } from '@vasta/core/node'
import { Y, checkDoc } from '@vasta/editor-schema/yjs'
import type { AccountService } from './accounts.ts'
import type { CaptureService } from './capture.ts'
import { isValidDay } from './daily.ts'
import type { ChangeFeed } from './events.ts'
import { parseIcon } from './icons.ts'
import { listInbox } from './inbox.ts'
import { InsistentError, REMINDER_STYLES, type AckMode, type InsistentReminders, type InsistentRule, type LadderStep, type RuleContent, type RuleInput, type RuleWhen } from './insistent.ts'

export class AgentError extends Error {}

/** An element an agent adds to a whiteboard; "ref" names it for arrows in the same edit. */
export interface BoardAddInput extends ElementStyleInput {
  ref?: string
  kind: 'card' | 'text' | 'sticky' | 'shape' | 'frame'
  object?: string
  text?: string
  shape?: string
  title?: string
  color?: string
  x?: number
  y?: number
  w?: number
  h?: number
}
/** An element's look as agents give it (each field for the kinds that have it). */
export interface ElementStyleInput {
  rotation?: number
  fill?: string
  border?: number
  dash?: string
  fontSize?: string
}
/** An arrow's look as agents give it. */
export interface ArrowStyleInput {
  path?: string
  heads?: string
  dashed?: boolean
  dash?: string
  startTip?: string
  endTip?: string
  fromSide?: string
  toSide?: string
  width?: number
}

const oneOf = <T extends string>(what: string, list: readonly T[], value: string): T => {
  if (!list.includes(value as T)) throw new AgentError(`unknown ${what} "${value}" (${list.join(', ')})`)
  return value as T
}

/** An arrow's look checked; defaults ("straight", "end", solid) are left out (or cleared, for a change). */
function arrowStyle(input: ArrowStyleInput, current: BoardElement | undefined, clearing = false): BoardPatch {
  const out: BoardPatch = {}
  if (input.path !== undefined) {
    const path = oneOf('arrow path', ARROW_PATHS, input.path)
    if (path !== 'straight' || clearing) out.path = path === 'straight' ? undefined : path
  }
  if (input.heads !== undefined) {
    const heads = oneOf('arrow heads', ARROW_HEADS, input.heads)
    if (heads !== 'end' || clearing) Object.assign(out, { heads: heads === 'end' ? undefined : heads }, clearing ? { startTip: undefined, endTip: undefined } : {})
  }
  if (input.startTip !== undefined || input.endTip !== undefined) {
    const now = arrowTips(current?.kind === 'arrow' ? current : {})
    Object.assign(out, arrowTipsPatch(input.startTip !== undefined ? oneOf('tip', ARROW_TIPS, input.startTip) : now.start, input.endTip !== undefined ? oneOf('tip', ARROW_TIPS, input.endTip) : now.end))
  }
  if (input.dashed !== undefined && (input.dashed || clearing)) Object.assign(out, arrowDashPatch(input.dashed ? 'dashed' : undefined))
  if (input.dash !== undefined) Object.assign(out, arrowDashPatch(input.dash === 'solid' ? undefined : oneOf('dash', DASHES, input.dash)))
  for (const key of ['fromSide', 'toSide'] as const) if (input[key] !== undefined) out[key] = input[key] === 'auto' ? undefined : oneOf('side', SIDES, input[key])
  if (input.width !== undefined) out.width = input.width > 0 ? input.width : undefined
  return out
}

/** A placed element's look checked, for the fields its kind has; defaults are left out (or cleared). */
function elementStyle(kind: BoardElement['kind'], input: ElementStyleInput): BoardPatch {
  const out: BoardPatch = {}
  if (input.rotation !== undefined && kind !== 'frame') {
    const turn = ((input.rotation % 360) + 360) % 360
    out.rotation = turn === 0 ? undefined : turn
  }
  if (kind === 'shape') {
    if (input.fill !== undefined) out.fill = input.fill === 'tint' ? undefined : oneOf('fill', FILLS, input.fill)
    if (input.border !== undefined) out.border = input.border > 0 ? input.border : undefined
  }
  if ((kind === 'shape' || kind === 'stroke') && input.dash !== undefined) out.dash = input.dash === 'solid' ? undefined : oneOf('dash', DASHES, input.dash)
  if (kind === 'sticky' && input.fontSize !== undefined) out.fontSize = input.fontSize === 'md' ? undefined : oneOf('font size', FONT_SIZES, input.fontSize)
  return out
}

/** What an agent may change in an element. */
export interface BoardPatchInput extends ArrowStyleInput, ElementStyleInput {
  x?: number
  y?: number
  w?: number
  h?: number
  text?: string
  title?: string
  shape?: string
  label?: string
  color?: string | null
  view?: string
  /** A "properties" card's fields: property names (or ids) of its object's type. */
  fields?: string[]
  /** A frame: make it the board's default scene (false: no longer). */
  cover?: boolean
}

export interface AgentOptions {
  store: NodeStore
  accounts: AccountService
  feed: ChangeFeed
  now: () => string
  user: User
  /** The web app's address, for links to objects. */
  webUrl: string
  /** Insistent reminders (docs/reminders.md), when the server sends reminders. */
  insistent?: InsistentReminders
}

export const AGENT_PROPERTY_KINDS = ['text', 'rich-text', 'number', 'checkbox', 'url', 'date', 'select', 'person', 'relation'] as const

/** A property described in words (create_type, update_type). */
export interface AgentPropertyInput {
  name: string
  kind: (typeof AGENT_PROPERTY_KINDS)[number]
  description?: string
  required?: boolean
  /** A select's options, by label. */
  options?: string[]
  multiple?: boolean
  /** A relation's target types, by name (any type when empty). */
  to?: string[]
  /** A date with a time of day. */
  withTime?: boolean
}

export interface AgentTypeInput {
  plural?: string
  description?: string | null
  icon?: string | null
  color?: string | null
  rules?: { cover?: boolean; tags?: boolean }
  /** Properties to add. */
  properties?: AgentPropertyInput[]
}

/** What an agent sends for a reminder's content: a tag by title or path, a saved query by title or id. */
export type AgentReminderContent =
  | { kind: 'target' }
  | { kind: 'tasks' }
  | { kind: 'tag'; tag: string; count?: number }
  | { kind: 'query'; query: string; count?: number }

export interface AgentReminderInput {
  /** The reminder to change; a new one without it. */
  id?: string
  /** What it is about (new reminders only): a habit, a task, an event, any object. */
  object?: Id
  title?: string
  space?: string
  when?: RuleWhen
  content?: AgentReminderContent
  ack?: AckMode
  /** A style (its ladder and repeat); `steps` and `repeat` given too win over it. */
  style?: keyof typeof REMINDER_STYLES
  repeat?: number | null
  steps?: LadderStep[]
  snooze?: number
  climbAfter?: number | null
  escapeAfter?: number
  paused?: boolean
  /** For `tasks`, `tag` and `query`: skip when nothing matches at start time (defaults to true for `tasks`). */
  skipIfEmpty?: boolean
  /** An object to open once it is answered; null: none (the default, the app stays out of the way). */
  openAfter?: Id | null
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()

export class AgentTools {
  private readonly options: AgentOptions
  private readonly captures: CaptureService

  constructor(options: AgentOptions) {
    this.options = options
    this.captures = options.accounts.captureFor(options.user)
  }

  private get store() {
    return this.options.store
  }

  private url(id: Id) {
    return `${this.options.webUrl.replace(/\/$/, '')}/o/${id}`
  }

  private changed(object: ObjectRecord) {
    this.options.feed.emit({ kind: 'object', id: object.id, spaceId: object.spaceId, typeId: object.typeId, updatedAt: object.updatedAt })
  }

  /** The user's spaces agents may see (a space's owners can hide it from them). */
  private visibleSpaces() {
    return this.options.accounts.spacesOf(this.options.user).filter((s) => !s.agents?.hidden)
  }

  /**
   * A space of the user by id or name; their capture space when not given. `write`: the change
   * about to be made there is refused when the space is read-only for agents.
   */
  private space(query?: string, write = false) {
    const spaces = this.visibleSpaces()
    let space: (typeof spaces)[number] | undefined
    if (!query) {
      const id = this.options.accounts.captureSpaceId(this.options.user)
      space = spaces.find((s) => s.id === id) ?? spaces[0]
      if (!space) throw new AgentError('you have no spaces')
    } else {
      space = spaces.find((s) => s.id === query) ?? spaces.find((s) => fold(s.name) === fold(query))
      if (!space) throw new AgentError(`unknown space "${query}" (list_spaces shows yours)`)
    }
    if (write) this.writable(space.id)
    return space
  }

  /** Refuse a change in a space that is read-only for agents. */
  private writable(spaceId: Id) {
    const space = this.store.getSpace(spaceId)
    if (space?.agents?.readOnly) throw new AgentError(`the space "${space.name}" is read-only for agents (the user set it so in Settings › Agents); nothing was changed`)
  }

  private readonly hiddenTagCache = new Map<Id, Set<Id>>()
  /** A space's tags hidden from agents, with the ones nested under them. */
  private hiddenTags(spaceId: Id): Set<Id> {
    let hidden = this.hiddenTagCache.get(spaceId)
    if (!hidden) {
      const settings = this.store.getSpace(spaceId)?.agents
      hidden = settings?.hiddenTagIds?.length ? hiddenTagSet(settings, this.store.listObjects(builtinTypeId(spaceId, 'tag'))) : new Set()
      this.hiddenTagCache.set(spaceId, hidden)
    }
    return hidden
  }

  /** Whether agents may see an object: not in a hidden space, without a hidden tag. */
  private visible(object: Pick<ObjectSummary, 'id' | 'spaceId' | 'tagIds'>) {
    const space = this.store.getSpace(object.spaceId)
    return !!space && !space.agents?.hidden && !hiddenByTags(object, this.hiddenTags(object.spaceId))
  }

  private visibleId = (id: Id) => {
    const summary = this.store.getObjectSummaries([id])[0]
    return !!summary && this.visible(summary)
  }

  private type(spaceId: Id, query: string): ObjectType {
    const type = this.captures.resolveType(spaceId, query)
    if (!type || type.deletedAt) throw new AgentError(`unknown type "${query}" (list_types shows the space's types)`)
    return type
  }

  /** An object the user can reach (not in the trash) and agents may see; `write`: and change. */
  private object(id: Id, write = false): ObjectRecord {
    const object = this.store.getObject(id)
    if (!object || object.deletedAt || !this.options.accounts.canUse(this.options.user.id, object.spaceId) || !this.visible(object)) throw new AgentError(`no object ${id}`)
    if (write) this.writable(object.spaceId)
    return object
  }

  private context(spaceId?: Id) {
    return spaceId ? this.captures.lineContext(spaceId) : { today: this.captures.today(), timeZone: this.captures.timeZone }
  }

  private titleOf = (id: Id) => this.store.getObjectSummaries([id])[0]?.title

  /** The properties of an object's type. */
  private propertiesOf(objectId: Id) {
    const object = this.store.getObject(objectId)
    return (object && this.store.getType(object.typeId)?.properties) || []
  }
  private propertyName = (objectId: Id, propertyId: string) => this.propertiesOf(objectId).find((p) => p.id === propertyId)?.name
  /** A property of an object's type by id or name (any case). */
  private propertyId(objectId: Id, key: string) {
    const properties = this.propertiesOf(objectId)
    const found = properties.find((p) => p.id === key) ?? properties.find((p) => fold(p.name) === fold(key))
    if (!found) throw new AgentError(`no property "${key}" on that card's type (${properties.map((p) => p.name).join(', ') || 'it has none'})`)
    return found.id
  }

  /** A person as agents see them: "Name (username)". */
  private personName = (id: Id) => {
    const user = this.store.getUser(id)
    return user ? `${user.name} (${user.username})` : id
  }

  // Reading -------------------------------------------------------------------

  spaces() {
    const captureSpace = this.options.accounts.captureSpaceId(this.options.user)
    const spaces = this.visibleSpaces()
    const fallback = spaces.some((s) => s.id === captureSpace) ? captureSpace : spaces[0]?.id
    return spaces.map((s) => ({
      id: s.id,
      name: s.name,
      ...(s.id === fallback ? { default: true } : {}),
      ...(s.agents?.readOnly ? { readOnly: true } : {}),
      ...(s.agents?.instructions ? { instructions: s.agents.instructions } : {}),
    }))
  }

  /**
   * The user's instructions for agents, from each space they can see (Settings › Agents), as the
   * MCP sends them when an agent connects; empty when no space has any.
   */
  instructions(): string {
    const spaces = this.spaces().filter((s) => s.instructions)
    if (!spaces.length) return ''
    const parts = spaces.map((s) => `## ${s.name}${s.default ? ' (the default space)' : ''}${s.readOnly ? ' (read-only for agents)' : ''}\n${s.instructions}`)
    return `The user's own instructions for agents, by space. Follow them:\n\n${parts.join('\n\n')}`
  }

  /**
   * A space's types, with their properties by name only: a long list otherwise. `type` gives one of
   * them, and `full` all of them, with each property's kind, options and the rest.
   */
  types(input: { space?: string; type?: string; full?: boolean } = {}) {
    const space = this.space(input.space)
    const only = input.type?.trim() ? this.type(space.id, input.type) : undefined
    const full = input.full ?? !!only
    const all = this.store.listTypes(space.id)
    const typeNames = new Map(all.map((t) => [t.id, t.name]))
    const counts = this.store.typeCounts(space.id)
    return all
      .filter((t) => !t.deletedAt && (!only || t.id === only.id))
      .map((t) => ({
        id: t.id,
        name: t.name,
        plural: t.pluralName,
        ...(t.system ? { builtIn: t.system } : {}),
        ...(t.description ? { description: t.description } : {}),
        ...(this.rulesOf(t) ? { rules: this.rulesOf(t) } : {}),
        objects: counts[t.id] ?? 0,
        ...(full
          ? { properties: t.properties.map((p) => describeProperty(p, typeNames, t, all)) }
          : { properties: t.properties.map((p) => p.name), ...(required(t).length ? { required: required(t) } : {}) }),
      }))
  }

  // Types --------------------------------------------------------------------------------

  /** A property an agent describes in words, as the type keeps it. */
  private propertyDef(spaceId: Id, input: AgentPropertyInput): PropertyDef {
    const name = input.name?.trim()
    if (!name) throw new AgentError('a property needs a name')
    const base = { id: randomUUID(), name, ...(input.description?.trim() ? { description: input.description.trim() } : {}), ...(input.required ? { required: true } : {}) }
    switch (input.kind) {
      case 'text':
      case 'rich-text':
      case 'checkbox':
      case 'url':
        return { ...base, kind: input.kind }
      case 'number':
        return { ...base, kind: 'number' }
      case 'date':
        return { ...base, kind: 'date', ...(input.withTime ? { withTime: true } : {}) }
      case 'select': {
        const labels = [...new Set((input.options ?? []).map((o) => o.trim()).filter(Boolean))]
        return { ...base, kind: 'select', multiple: !!input.multiple, options: labels.map((label) => ({ id: randomUUID(), label })) }
      }
      case 'person':
        return { ...base, kind: 'person', multiple: !!input.multiple }
      case 'relation': {
        const targetTypeIds = (input.to ?? []).map((t) => this.type(spaceId, t).id)
        return { ...base, kind: 'relation', multiple: !!input.multiple, targetTypeIds }
      }
      default:
        throw new AgentError(`property kinds: ${AGENT_PROPERTY_KINDS.join(', ')}`)
    }
  }

  private typeView(type: ObjectType) {
    return this.types({ space: type.spaceId, type: type.id })[0]!
  }

  /** A new type in a space: its name, a description of how its objects are written, properties and rules. */
  createType(input: AgentTypeInput & { name: string; space?: string }) {
    const space = this.space(input.space, true)
    const name = input.name?.trim()
    if (!name) throw new AgentError('a type needs a name')
    if (this.store.listTypes(space.id).some((t) => !t.deletedAt && fold(t.name) === fold(name))) throw new AgentError(`the space already has a type "${name}"`)
    const at = this.options.now()
    const type: ObjectType = newType(space.id, { name, ...(input.plural ? { pluralName: input.plural } : {}) }, randomUUID(), at)
    this.applyType(type, input)
    this.store.putType(type)
    this.options.feed.emit({ kind: 'type', id: type.id, spaceId: type.spaceId })
    return this.typeView(type)
  }

  /** Change a type: its name, description, icon, color and rules, and new properties (none are removed here). */
  updateType(input: AgentTypeInput & { type: string; space?: string; name?: string }) {
    const space = this.space(input.space, true)
    const current = this.type(space.id, input.type)
    const type: ObjectType = structuredClone(current)
    if (input.name !== undefined) {
      const name = input.name.trim()
      if (!name) throw new AgentError('a type needs a name')
      if (this.store.listTypes(space.id).some((t) => t.id !== type.id && !t.deletedAt && fold(t.name) === fold(name))) throw new AgentError(`the space already has a type "${name}"`)
      type.name = name
    }
    this.applyType(type, input)
    type.updatedAt = this.options.now()
    this.store.putType(type)
    this.options.feed.emit({ kind: 'type', id: type.id, spaceId: type.spaceId })
    return this.typeView(type)
  }

  private applyType(type: ObjectType, input: AgentTypeInput) {
    if (input.plural !== undefined) type.pluralName = input.plural.trim() || type.name
    if (input.description !== undefined) {
      const text = input.description?.trim()
      if (text) type.description = text
      else delete type.description
    }
    if (input.icon !== undefined) {
      if (input.icon === null) delete type.icon
      else type.icon = this.icon(input.icon)
    }
    if (input.color !== undefined) {
      if (input.color === null) delete type.color
      else type.color = this.color(input.color)
    }
    if (input.rules !== undefined) {
      const rules = normalizeTypeRules({ ...type.rules, ...input.rules })
      if (rules) type.rules = rules
      else delete type.rules
    }
    for (const property of input.properties ?? []) {
      if (type.properties.some((p) => fold(p.name) === fold(property.name ?? ''))) throw new AgentError(`${type.name} already has a property "${property.name}"`)
      type.properties.push(this.propertyDef(type.spaceId, property))
    }
  }

  /** What every object of a type must have besides its required properties (marked on them), if anything. */
  private rulesOf(type: ObjectType) {
    const out = { ...(type.rules?.cover ? { cover: true } : {}), ...(type.rules?.tags ? { tags: true } : {}) }
    return Object.keys(out).length ? out : undefined
  }

  /** Refuse a write that leaves an object without what its type's rules ask for. */
  private followRules(type: ObjectType, object: ObjectRecord) {
    const problems = typeRuleProblems(type, object)
    if (problems.length) throw new AgentError(`${type.name} rules: ${problems.join('; ')}. Nothing was saved: give them and try again (list_types shows each type's rules).`)
  }

  private summary(object: ObjectSummary) {
    const type = this.store.getType(object.typeId)
    return {
      id: object.id,
      title: object.title,
      type: type?.name ?? '',
      updatedAt: object.updatedAt,
      ...(object.date ? { date: dateText(object.date) } : {}),
      ...(object.preview ? { preview: object.preview } : {}),
      url: this.url(object.id),
    }
  }

  search(text: string, options: { space?: string; limit?: number } = {}) {
    const space = this.space(options.space)
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100)
    // Some matches may be hidden from agents: ask for more, then keep what they may see.
    const extra = this.hiddenTags(space.id).size ? limit * 3 : limit
    return this.store.search(space.id, text, extra).filter((o) => this.visible(o)).slice(0, limit).map((o) => this.summary(o))
  }

  /** An object with its properties in words and its text as Markdown. */
  private coverUrl(value: string): string {
    const url = URL.parse(value.trim())
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw new AgentError('coverUrl must be an HTTP(S) URL')
    return url.href
  }

  private icon(value: string): Icon {
    const icon = parseIcon(value)
    if ('error' in icon) throw new AgentError(icon.error)
    return icon
  }

  private color(value: string): ColorName {
    const color = value.trim().toLowerCase()
    if (!isColorName(color)) throw new AgentError(`unknown color "${value}": use ${COLOR_NAMES.join(', ')} (null for the default)`)
    return color
  }

  /** Icon and color as given (null clears one), onto an object. */
  private looks(object: ObjectRecord, input: { icon?: string | null; color?: string | null }) {
    if (input.icon === null) delete object.icon
    else if (input.icon !== undefined) object.icon = this.icon(input.icon)
    if (input.color === null) delete object.color
    else if (input.color !== undefined) object.color = this.color(input.color)
  }

  /**
   * The ids of the tags paths name ("recipe/breakfast"), level by level as the app does; missing
   * levels are made (into `made`, to be saved with the object) unless `made` is not given, when a
   * path that names no tag is left out.
   */
  private tagIds(spaceId: Id, paths: string[], made?: ObjectRecord[]): Id[] {
    const tagType = this.store.getType(builtinTypeId(spaceId, 'tag'))
    if (!tagType) throw new AgentError('this space has no tags')
    const tags: Pick<ObjectRecord, 'id' | 'title' | 'parentId'>[] = [...this.store.listObjects(tagType.id), ...(made ?? [])]
    const ids: Id[] = []
    for (const path of paths) {
      const parts = tagPathParts(path)
      if (!parts.length) throw new AgentError(`"${path}" is not a tag`)
      let parentId: Id | undefined
      for (const title of parts) {
        let tag = childTag(tags, parentId, title)
        if (!tag && made) {
          const created = newObject(tagType, { title, ...(parentId ? { parentId } : {}) }, randomUUID(), this.options.now())
          made.push(created)
          tags.push(created)
          tag = created
        }
        parentId = tag?.id
        if (!tag) break
      }
      if (parentId && !ids.includes(parentId)) ids.push(parentId)
    }
    return ids
  }

  /** An object's tags after a change: added, removed or replaced by paths. */
  private retag(object: ObjectRecord, paths: string[], mode: 'add' | 'remove' | 'replace', made: ObjectRecord[]): Id[] {
    if (mode === 'replace') return this.tagIds(object.spaceId, paths, made)
    if (mode === 'add') return [...new Set([...object.tagIds, ...this.tagIds(object.spaceId, paths, made)])]
    // A one-part path also removes a nested tag of that title ("breakfast" for recipe/breakfast).
    const titles = new Set(paths.map(tagPathParts).filter((p) => p.length === 1).map((p) => p[0]!.toLowerCase()))
    const gone = new Set(this.tagIds(object.spaceId, paths))
    return object.tagIds.filter((id) => !gone.has(id) && !titles.has((this.titleOf(id) ?? '').trim().toLowerCase()))
  }

  setPinned(id: Id, pinned: boolean) {
    const object = this.object(id, true)
    const space = this.store.getSpace(object.spaceId)!
    const alreadyPinned = space.sidebar.some((section) => section.items.includes(id))
    if (pinned && !alreadyPinned) {
      const section = space.sidebar[0] ?? { id: randomUUID(), name: 'Pinned', items: [] }
      if (!space.sidebar.length) space.sidebar.push(section)
      section.items.push(id)
    } else if (!pinned && alreadyPinned) {
      for (const section of space.sidebar) section.items = section.items.filter((item) => item !== id)
    }
    if (pinned !== alreadyPinned) {
      this.store.putSpace(space)
      this.options.feed.emit({ kind: 'space', id: space.id, spaceId: space.id })
    }
    return this.getObject(id)
  }

  getObject(id: Id) {
    const object = this.object(id)
    const type = this.store.getType(object.typeId)
    const titles = (ids: Id[]) => ids.filter(this.visibleId).map((i) => ({ id: i, title: this.titleOf(i) ?? '' }))
    const properties: Record<string, unknown> = {}
    const text: Record<string, string> = {}
    const types = new Map(this.store.listTypes(object.spaceId).map((t) => [t.id, t]))
    for (const def of type?.properties ?? []) {
      if (def.kind === 'formula') {
        const related = (id: Id) => this.store.getObjectSummaries([id]).find((o) => o.spaceId === object.spaceId)
        // The other side of a relation (`{Tasks}`): objects the agent may see that point here.
        const referrers = (id: Id, relation: Id) =>
          this.store.referrers([id], [relation]).flatMap((r) => (r.object.spaceId === object.spaceId && this.visible(r.object) ? [r.object] : []))
        const value = evaluateFormula(object, def, { types, related, referrers, personName: (id) => this.store.getUser(id)?.name, ...this.context() })
        if (value.kind !== 'empty') properties[def.name] = formulaOutput(value, this.captures.timeZone)
        continue
      }
      if (def.kind === 'rich-text') {
        const markdown = docToMarkdown(object.content[def.id], { titleOf: this.titleOf })
        if (markdown.trim()) text[def.name] = markdown
        continue
      }
      const value = object.props[def.id]
      if (value) properties[def.name] = valueOf(def, value, titles, this.personName)
    }
    const backlinks = this.store
      .backlinks(object.id)
      .filter((b) => this.options.accounts.canUse(this.options.user.id, b.object.spaceId) && !b.object.deletedAt && this.visible(b.object))
      .map((b) => {
        // A relation pointing here, under the name its type gives this side ("Wrote").
        const def = b.kind === 'relation' ? this.store.getType(b.object.typeId)?.properties.find((p) => p.id === b.via) : undefined
        const as = def?.kind === 'relation' ? def.reverseName?.trim() : undefined
        return { id: b.object.id, title: b.object.title, kind: b.kind, ...(as ? { as } : {}) }
      })
    const space = this.store.getSpace(object.spaceId)
    const missing = type ? typeRuleProblems(type, object) : []
    return {
      id: object.id,
      title: object.title,
      aliases: object.aliases,
      type: type?.name ?? '',
      // The user's own description of the type: how they want its objects written.
      ...(type?.description ? { typeDescription: type.description } : {}),
      space: space?.name ?? '',
      url: this.url(object.id),
      coverUrl: object.coverUrl ?? null,
      icon: object.icon?.value ?? null,
      color: object.color ?? null,
      pinned: this.store.getSpace(object.spaceId)?.sidebar.some((section) => section.items.includes(id)) ?? false,
      createdAt: object.createdAt,
      updatedAt: object.updatedAt,
      ...(object.createdBy ? { createdBy: this.personName(object.createdBy) } : {}),
      ...(object.updatedBy ? { updatedBy: this.personName(object.updatedBy) } : {}),
      ...(object.createdVia ? { createdVia: object.createdVia } : {}),
      ...(object.updatedVia ? { updatedVia: object.updatedVia } : {}),
      ...(space?.agents?.context?.includes(object.id) ? { agentContext: true } : {}),
      ...(missing.length ? { missing } : {}),
      ...(object.date ? { date: dateText(object.date) } : {}),
      ...(object.tagIds.length ? { tags: object.tagIds.map((id) => tagPath(id, (at) => this.store.getObjectSummaries([at])[0])) } : {}),
      ...(object.media?.url ? { link: object.media.url } : {}),
      ...(Object.keys(properties).length ? { properties } : {}),
      ...(commentsOf(object).length ? { comments: commentsOf(object).map((c) => ({ by: this.personName(c.author), at: c.at, text: c.text })) } : {}),
      ...this.foodFacts(object),
      text,
      ...(type?.system === 'whiteboard' ? { board: `${readBoard(this.store.loadText(object.id) ?? new Y.Doc()).length} elements; read them with get_board, change them with edit_board` } : {}),
      ...(type?.system === 'dashboard' ? { dashboard: this.dashboardFacts(object.id) } : {}),
      ...(backlinks.length ? { backlinks } : {}),
    }
  }

  /** A dashboard's tabs and tiles in a line; its text (above) holds the tiles in reading order. */
  private dashboardFacts(id: Id): string {
    const { tabs, tiles } = readDashboard(this.store.loadText(id) ?? new Y.Doc())
    const names = tabs.map((tab) => tab.title?.trim() || 'untitled')
    return `${tabs.length} tab${tabs.length === 1 ? '' : 's'} (${names.join(', ')}), ${tiles.length} tile${tiles.length === 1 ? '' : 's'}; its text lists the pages and text it shows, tab by tab (a tab's title as a heading); it is changed in the app`
  }

  // Whiteboards ---------------------------------------------------------------------------------
  // A board's elements live in its Y.Doc (core board.ts); agents read and write them as nodes and
  // arrows with ids, and the change syncs like an edit made on a device.

  private whiteboard(id: Id) {
    const object = this.object(id)
    if (this.store.getType(object.typeId)?.system !== 'whiteboard') throw new AgentError(`"${object.title}" is not a whiteboard`)
    return object
  }

  /** An object of the board's space by id, link or exact title. */
  private boardObject(spaceId: Id, query: string): Id {
    const link = /\/o\/([^/?#\s]+)/.exec(query)?.[1]
    const byId = this.store.getObject(link ? decodeURIComponent(link) : query)
    if (byId && !byId.deletedAt && byId.spaceId === spaceId && this.visible(byId)) return byId.id
    const found = this.store.search(spaceId, query, 20).find((o) => fold(o.title) === fold(query) && this.visible(o))
    if (!found) throw new AgentError(`no object "${query}" in the board's space (search finds objects; use its id)`)
    return found.id
  }

  /** What an agent sees of an element (a stroke's ink left out; boxes in board coordinates). */
  private boardElement(element: BoardElement, all: Map<Id, BoardElement>) {
    if (element.kind === 'arrow') {
      const { id, from, to, label, color, relation, path, heads, fromSide, toSide, width, mentioned } = element
      const tips = arrowTips(element)
      const dash = lineDash(element)
      return {
        id, kind: 'arrow', from, to,
        ...{ label, color, relation, path, heads, fromSide, toSide, width },
        ...(tips.start !== 'none' || tips.end !== 'arrow' ? { startTip: tips.start, endTip: tips.end } : {}),
        ...(dash ? { dash, dashed: true } : {}),
        ...(mentioned ? { mentioned } : {}),
      }
    }
    let box = { x: element.x, y: element.y, w: element.w, h: element.h }
    if (isAttached(element)) {
      const parent = all.get(element.parent)
      if (parent && isPlaced(parent)) box = { x: parent.x + element.x * parent.w, y: parent.y + element.y * parent.h, w: element.w * parent.w, h: element.h * parent.h }
    }
    const rounded = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }
    const base = { id: element.id, kind: element.kind, ...rounded, ...(element.color ? { color: element.color } : {}), ...(element.rotation ? { rotation: element.rotation } : {}) }
    switch (element.kind) {
      case 'card': {
        const fields = element.fields?.length ? { fields: element.fields.map((f) => this.propertyName(element.objectId, f) ?? f) } : {}
        const title = this.titleOf(element.objectId) === undefined ? '(deleted)' : this.visibleId(element.objectId) ? this.titleOf(element.objectId)! : '(hidden)'
        return { ...base, object: { id: element.objectId, title }, ...(element.view ? { view: element.view } : {}), ...fields }
      }
      case 'text':
        return { ...base, text: element.text }
      case 'sticky':
        return { ...base, text: element.text, ...(element.fontSize ? { fontSize: element.fontSize } : {}) }
      case 'shape':
        return { ...base, shape: element.shape, text: element.text, ...(element.fill ? { fill: element.fill } : {}), ...(element.border ? { border: element.border } : {}), ...(element.dash ? { dash: element.dash } : {}) }
      case 'frame':
        return { ...base, ...(element.title ? { title: element.title } : {}), ...(element.cover ? { cover: true } : {}) }
      case 'line': {
        // A loose arrow: its ends rather than its box.
        const { start, end } = lineEnds(element)
        const tips = arrowTips(element)
        return {
          id: element.id, kind: 'line', start, end,
          ...(element.color ? { color: element.color } : {}),
          ...(element.path ? { path: element.path } : {}),
          ...(tips.start !== 'none' || tips.end !== 'arrow' ? { startTip: tips.start, endTip: tips.end } : {}),
          ...(element.dash ? { dash: element.dash } : {}),
          ...(element.width ? { width: element.width } : {}),
        }
      }
      case 'stroke':
        return { ...base, ...(element.parent ? { drawnOn: element.parent } : {}), ...(element.highlight ? { highlight: true } : {}), ...(element.dash ? { dash: element.dash } : {}) }
    }
  }

  /** A board's elements and arrows; "canvas" gives it as a JSON Canvas (jsoncanvas.org) instead. */
  getBoard(id: Id, format: 'elements' | 'canvas' | 'mermaid' = 'elements') {
    const object = this.whiteboard(id)
    const elements = readBoard(this.store.loadText(id) ?? new Y.Doc())
    if (format === 'mermaid') return { id: object.id, title: object.title, mermaid: boardToMermaid(elements, this.titleOf) }
    if (format === 'canvas') return boardToJsonCanvas(elements, (objectId) => (this.titleOf(objectId) !== undefined ? { title: this.titleOf(objectId)!, url: this.url(objectId) } : undefined))
    const all = new Map(elements.map((e) => [e.id, e]))
    return {
      id: object.id,
      title: object.title,
      url: this.url(object.id),
      elements: elements.filter((e) => e.kind !== 'arrow').map((e) => this.boardElement(e, all)),
      arrows: elements.filter((e) => e.kind === 'arrow').map((e) => this.boardElement(e, all)),
    }
  }

  /**
   * Change a board in one step: add elements (placed where given, else in a grid to the right of
   * what is there) and arrows between new ("ref") or existing elements, change or remove
   * elements, add a Mermaid flowchart or a JSON Canvas. Returns the board, and the ids given to refs.
   */
  editBoard(input: {
    id: Id
    add?: BoardAddInput[]
    arrows?: ({ from: string; to: string; label?: string; color?: string } & ArrowStyleInput)[]
    update?: (BoardPatchInput & { id: Id })[]
    remove?: Id[]
    mermaid?: string
    canvas?: unknown
    /** Lay the whole board out afterwards: in layers along its arrows, or in a grid. */
    layout?: Direction | 'grid'
  }) {
    const object = this.whiteboard(input.id)
    this.writable(object.spaceId)
    const doc = this.store.loadText(object.id) ?? new Y.Doc()
    const existing = readBoard(doc)
    const known = new Map(existing.map((e) => [e.id, e]))
    const refs: Record<string, Id> = {}
    const color = (value: string | undefined | null) => {
      if (value === undefined || value === null) return undefined
      if (!isColorName(value)) throw new AgentError(`unknown color "${value}" (${COLOR_NAMES.join(', ')})`)
      return value
    }

    // New elements: their boxes where given, else laid out together after the board's content.
    const additions: (NewBoardElement & { id: Id })[] = []
    const unplaced: { element: NewBoardElement & { id: Id }; size: { w: number; h: number } }[] = []
    for (const item of input.add ?? []) {
      const id = randomUUID()
      if (item.ref) {
        if (refs[item.ref]) throw new AgentError(`ref "${item.ref}" is used twice`)
        refs[item.ref] = id
      }
      const usual = item.kind === 'sticky' ? { w: 180, h: 180 } : item.kind === 'frame' ? { w: 640, h: 420 } : item.kind === 'text' ? { w: 240, h: 40 } : item.kind === 'card' ? { w: 260, h: 150 } : NODE_SIZE
      const size = { w: Math.max(24, Math.round(item.w ?? usual.w)), h: Math.max(24, Math.round(item.h ?? usual.h)) }
      const look = color(item.color) ? { color: color(item.color)! } : {}
      let element: NewBoardElement & { id: Id }
      const box = { x: Math.round(item.x ?? 0), y: Math.round(item.y ?? 0), ...size }
      if (item.kind === 'card') {
        if (!item.object) throw new AgentError('a card needs "object" (an object id or exact title)')
        element = { id, kind: 'card', objectId: this.boardObject(object.spaceId, item.object), ...box }
      } else if (item.kind === 'shape') {
        if (item.shape !== undefined && !isShapeName(item.shape)) throw new AgentError(`unknown shape "${item.shape}"`)
        element = { id, kind: 'shape', shape: item.shape ?? 'rectangle', text: item.text ?? '', ...box, ...look }
      } else if (item.kind === 'frame') element = { id, kind: 'frame', ...box, ...look, ...(item.title ? { title: item.title } : {}) }
      else if (item.kind === 'sticky' || item.kind === 'text') element = { id, kind: item.kind, text: item.text ?? '', ...box, ...look }
      else throw new AgentError(`unknown kind "${String((item as { kind: unknown }).kind)}" (card, text, sticky, shape, frame)`)
      Object.assign(element, Object.fromEntries(Object.entries(elementStyle(element.kind, item)).filter(([, v]) => v !== undefined)))
      additions.push(element)
      if (item.x === undefined || item.y === undefined) unplaced.push({ element, size })
    }
    const spots = gridBoxes(unplaced.map((u) => u.size), spotAfter([...existing, ...additions.filter((a) => !unplaced.some((u) => u.element === a))] as BoardElement[]))
    unplaced.forEach((u, i) => Object.assign(u.element, spots[i]))

    const resolve = (key: string) => {
      const id = refs[key] ?? (known.has(key) ? key : undefined)
      if (!id) throw new AgentError(`no element "${key}" (an id from get_board, or a ref of an added element)`)
      return id
    }
    for (const arrow of input.arrows ?? []) {
      const from = resolve(arrow.from)
      const to = resolve(arrow.to)
      if (from === to) throw new AgentError('an arrow needs two different elements')
      additions.push({ id: randomUUID(), kind: 'arrow', from, to, ...(arrow.label ? { label: arrow.label } : {}), ...(color(arrow.color) ? { color: color(arrow.color)! } : {}), ...arrowStyle(arrow, undefined) })
    }

    // A flowchart or a canvas goes after everything else.
    const after = () => spotAfter([...existing, ...additions] as BoardElement[])
    if (input.mermaid) {
      try {
        const graph = parseMermaidFlowchart(input.mermaid)
        additions.push(...graphToElements(graph, after(), randomUUID, (label) => this.store.search(object.spaceId, label, 10).find((o) => fold(o.title) === fold(label) && o.id !== object.id)?.id))
      } catch (error) {
        if (error instanceof MermaidError) throw new AgentError(error.message)
        throw error
      }
    }
    if (input.canvas !== undefined) {
      try {
        const canvas = typeof input.canvas === 'string' ? JSON.parse(input.canvas) : input.canvas
        const linked = (text: string) => {
          const match = /^\[[^\]]*\]\(([^)]+)\)$|^(\S+)$/.exec(text)
          const target = match?.[1] ?? match?.[2]
          if (!target || !/\/o\//.test(target)) return undefined
          try {
            return this.boardObject(object.spaceId, target)
          } catch {
            return undefined
          }
        }
        // The canvas's own corner goes where new content goes.
        const at = after()
        const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : []
        const minX = Math.min(0, ...nodes.map((n: { x?: number }) => n.x ?? 0))
        const minY = Math.min(0, ...nodes.map((n: { y?: number }) => n.y ?? 0))
        additions.push(...jsonCanvasToElements(canvas, randomUUID, linked, { x: at.x - minX, y: at.y - minY }))
      } catch (error) {
        if (error instanceof CanvasError || error instanceof SyntaxError) throw new AgentError(`canvas: ${error.message}`)
        throw error
      }
    }

    const patches: Record<Id, BoardPatch> = {}
    let cover: Id | null | undefined
    for (const change of input.update ?? []) {
      const element = known.get(change.id)
      if (!element) throw new AgentError(`no element "${change.id}" on the board`)
      const patch: BoardPatch = {}
      if (element.kind === 'arrow') {
        if (change.label !== undefined) patch.label = change.label || undefined
        Object.assign(patch, arrowStyle(change, element, true))
      } else {
        Object.assign(patch, elementStyle(element.kind, change))
        if (change.fields !== undefined && element.kind === 'card') patch.fields = change.fields.length ? change.fields.map((f) => this.propertyId(element.objectId, f)) : undefined
        for (const key of ['x', 'y', 'w', 'h'] as const) if (change[key] !== undefined && !isAttached(element)) patch[key] = Math.round(change[key])
        if (change.text !== undefined && 'text' in element) patch.text = change.text
        if (change.title !== undefined && element.kind === 'frame') patch.title = change.title || undefined
        if (change.cover !== undefined && element.kind === 'frame') cover = change.cover ? element.id : cover === undefined && element.cover ? null : cover
        if (change.view !== undefined && element.kind === 'card') {
          if (!CARD_VIEWS.includes(change.view as CardView)) throw new AgentError(`unknown card view "${change.view}" (${CARD_VIEWS.join(', ')})`)
          patch.view = change.view === 'card' ? undefined : (change.view as CardView)
        }
        if (change.shape !== undefined && element.kind === 'shape') {
          if (!isShapeName(change.shape)) throw new AgentError(`unknown shape "${change.shape}"`)
          patch.shape = change.shape
        }
      }
      if (change.color !== undefined && element.kind !== 'card') patch.color = change.color === null ? undefined : color(change.color)
      patches[change.id] = patch
    }
    for (const id of input.remove ?? []) if (!known.has(id)) throw new AgentError(`no element "${id}" on the board`)

    doc.transact(() => {
      const ids = addBoardElements(doc, additions)
      const frames = additions.filter((a) => a.kind === 'frame').map((a) => a.id)
      if (frames.length) sendToBack(doc, frames)
      if (Object.keys(patches).length) updateBoardElements(doc, patches)
      if (input.remove?.length) removeBoardElements(doc, input.remove)
      if (cover !== undefined) setCover(doc, cover)
      if (input.layout) {
        if (!['down', 'right', 'up', 'left', 'grid'].includes(input.layout)) throw new AgentError(`unknown layout "${input.layout}" (down, right, up, left, grid)`)
        updateBoardElements(doc, layoutBoardElements(readBoard(doc), input.layout))
      }
      return ids
    })
    const saved = this.store.putObject({ ...object, updatedAt: this.options.now() }, undefined, doc)
    this.changed(saved)
    return { ...this.getBoard(saved.id), ...(Object.keys(refs).length ? { refs } : {}) }
  }

  /** A day's note ("YYYY-MM-DD", today by default, in the user's calendar). */
  dailyNote(options: { day?: string; space?: string } = {}) {
    const space = this.space(options.space)
    const day = options.day ?? this.captures.today()
    if (!isValidDay(day)) throw new AgentError('day must be YYYY-MM-DD')
    const note = this.store.findObjectOnDay(builtinTypeId(space.id, 'daily-note'), day)
    return note && this.visible(note) ? { day, ...this.getObject(note.id) } : { day, id: null }
  }

  writeDailyNote(markdown: string, spaceQuery?: string, day = this.captures.today()) {
    if (!isValidDay(day)) throw new AgentError('day must be YYYY-MM-DD')
    const blocks = this.doc(markdown).content
    if (!blocks.some((block) => block.type !== 'paragraph' || block.content?.length)) throw new AgentError('daily note text is required')
    const space = this.space(spaceQuery, true)
    const existing = this.store.findObjectOnDay(builtinTypeId(space.id, 'daily-note'), day)
    if (existing && !this.visible(existing)) throw new AgentError(`the daily note of ${day} is hidden from agents`)
    const note = writeDailyText(this.store, space.id, day, this.options.now(), blocks)
    this.changed(note)
    return { day, ...this.getObject(note.id) }
  }

  /**
   * Objects of some types (names or ids; all types when empty), filtered and sorted like a query
   * in the app. Fields are property names (or ids), a relation's field as "Author.Country", or
   * built-in fields: title, tags, createdAt, updatedAt, createdBy, updatedBy, date, type. Select values
   * are option labels; people are usernames or names ("me": the user).
   */
  query(options: { space?: string; types?: string[]; where?: AgentFilter[]; match?: 'all' | 'any'; sort?: { field: string; direction?: 'asc' | 'desc' }[]; limit?: number } = {}) {
    const space = this.space(options.space)
    const types = (options.types ?? []).map((t) => this.type(space.id, t))
    const all = this.store.listTypes(space.id).filter((t) => !t.deletedAt)
    const field = (name: string) => resolveField(name, types.length ? types : all, all)
    const query: QueryDef = {
      typeIds: types.map((t) => t.id),
      ...(options.where?.length
        ? {
            filter: {
              kind: 'group',
              operator: options.match === 'any' ? 'or' : 'and',
              items: options.where.map((w): Filter => {
                const { path, def } = field(w.field)
                const person = def?.kind === 'person' || path === 'createdBy' || path === 'updatedBy'
                const value = def?.kind === 'select' ? selectValue(def, w.value) : person ? this.personValue(space.id, w.value) : w.value
                return { kind: 'filter', field: path, operator: w.operator, ...(value !== undefined ? { value: { kind: 'literal', value } } : {}) }
              }),
            },
          }
        : {}),
      ...(options.sort?.length ? { sort: options.sort.map((r) => ({ field: field(r.field).path, direction: r.direction ?? 'asc' })) } : {}),
    }
    const rows = querySpace(this.store, space.id, { query, today: this.captures.today(), timeZone: this.captures.timeZone, me: this.options.user.id, people: this.store.people(space.id) }, this.options.now())
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500)
    const seen = rows.filter((o) => this.visible(o))
    return { total: seen.length, objects: seen.slice(0, limit).map((o) => this.summary(o)) }
  }

  /** Usernames or names (or "me") as the user ids a person filter compares; unknown ones stay as given. */
  private personValue(spaceId: Id, value: AgentFilter['value']) {
    if (value === undefined) return value
    const people = this.store.people(spaceId)
    const id = (name: string) => findPerson(people, name, this.options.user.id)?.id ?? name
    return Array.isArray(value) ? value.map(id) : [id(String(value))]
  }

  /** What was captured in the last days (newest first), with the objects in each item. */
  inbox(options: { space?: string; days?: number; includeDone?: boolean } = {}) {
    const space = this.space(options.space)
    const items = listInbox(this.store, space.id, this.captures.today(), Math.min(Math.max(options.days ?? 7, 1), 365)).filter((i) => options.includeDone || !i.done)
    return items.map((item) => ({
      id: item.id,
      day: item.day,
      at: item.at,
      channel: item.channel,
      done: item.done,
      dailyNoteId: item.noteId,
      text: docToMarkdown({ type: 'doc', content: item.content }, { titleOf: this.titleOf }),
      objects: item.objectIds.filter(this.visibleId).map((id) => ({ id, title: this.titleOf(id) ?? '' })),
    }))
  }

  // Writing -------------------------------------------------------------------

  private doc(markdown: string): Doc {
    try {
      return checkDoc(markdownToDoc(markdown) as never) as Doc
    } catch (error) {
      throw new AgentError(`the Markdown does not make a valid document: ${(error as Error).message}`)
    }
  }

  /** Values by property name; select options and related objects are created when missing. */
  private props(type: ObjectType, values: Record<string, unknown>) {
    const toClear = Object.entries(values).flatMap(([key, value]) => (value === null || value === '' ? [key] : []))
    const parsed = parseProperties(type, Object.fromEntries(Object.entries(values).filter(([key]) => !toClear.includes(key))), this.context(type.spaceId))
    if (parsed.errors.length) throw new AgentError(`could not set ${parsed.errors.join('; ')}`)
    const cleared = toClear.map((key) => {
      const def = type.properties.find((p) => p.id === key || fold(p.name) === fold(key))
      if (!def) throw new AgentError(`could not set ${key}: no such property`)
      return def.id
    })
    const { props, related } = this.captures.applyLine(type.spaceId, type, parsed)
    return { props, related, cleared }
  }

  private textField(type: ObjectType, field?: string): Id {
    const fields = type.properties.filter((p) => p.kind === 'rich-text')
    if (!field) return fields[0]?.id ?? BODY_PROPERTY_ID
    const def = fields.find((p) => p.id === field || fold(p.name) === fold(field))
    if (!def) throw new AgentError(`${type.name} has no text field "${field}" (it has ${fields.map((p) => p.name).join(', ') || 'none'})`)
    return def.id
  }

  /** The space's templates (by type) and snippets, with the questions each asks. */
  templates(spaceQuery?: string) {
    const space = this.space(spaceQuery)
    const typeNames = new Map(this.store.listTypes(space.id).map((t) => [t.id, t.name]))
    return this.store.listTemplates(space.id).map((t) => ({
      id: t.id,
      name: t.template!.name,
      kind: t.template!.kind,
      ...(t.template!.kind === 'template' ? { type: typeNames.get(t.typeId) ?? '', ...(t.template!.default ? { default: true } : {}) } : {}),
      ...(t.template!.kind === 'snippet' && t.template!.trigger ? { trigger: t.template!.trigger } : {}),
      asks: templateAsks(t),
    }))
  }

  /**
   * A new object. It starts from the type's default template, or the one `template` names
   * ("blank" for none), its questions answered by `answers`; the given title, properties and
   * Markdown win over the template's (the Markdown goes after its text).
   */
  createObject(input: { type: string; coverUrl?: string; title?: string; space?: string; properties?: Record<string, unknown>; markdown?: string; template?: string; answers?: Record<string, string>; tags?: string[]; icon?: string | null; color?: string | null }) {
    const space = this.space(input.space, true)
    const type = this.type(space.id, input.type)
    if (type.system === 'daily-note') throw new AgentError('daily notes are written by write_daily_note')
    const { props: given, related } = this.props(type, input.properties ?? {})
    const templates = this.store.listTemplates(space.id)
    const wanted = input.template?.trim()
    const template = wanted?.toLowerCase() === 'blank' ? undefined : wanted ? findTemplate(templates, type.id, wanted) : defaultTemplate(templates, type.id)
    if (wanted && wanted.toLowerCase() !== 'blank' && !template) {
      const names = typeTemplates(templates, type.id).map((t) => t.template!.name)
      throw new AgentError(`${type.name} has no template “${wanted}”${names.length ? ` (it has ${names.join(', ')})` : ''}`)
    }
    const at = this.options.now()
    const made = template
      ? applyTemplate(template, type, {
          at,
          today: this.captures.today(),
          timeZone: this.captures.timeZone,
          ...(input.title?.trim() ? { title: input.title.trim() } : {}),
          me: this.options.user.id,
          people: this.store.people(space.id),
          answers: input.answers ?? {},
          types: new Map(this.store.listTypes(space.id).map((t) => [t.id, t])),
        })
      : undefined
    const field = this.textField(type)
    const content = { ...made?.content }
    if (input.markdown?.trim()) content[field] = { type: 'doc' as const, content: [...(content[field]?.content ?? []), ...this.doc(input.markdown).content] }
    const props = { ...made?.props, ...given }
    const extra = template ? { tagIds: [...template.tagIds], ...(template.icon ? { icon: template.icon } : {}) } : {}
    const object = newObject(type, { ...extra, ...(input.coverUrl !== undefined ? { coverUrl: this.coverUrl(input.coverUrl) } : {}), title: made?.title ?? input.title?.trim() ?? '', props, content }, randomUUID(), at)
    this.looks(object, input)
    const tags: ObjectRecord[] = []
    if (input.tags?.length) object.tagIds = this.retag(object, input.tags, 'add', tags)
    this.followRules(type, object)
    const stored = this.store.transaction(() => {
      for (const other of [...tags, ...related]) this.store.putObject(other)
      return this.store.putObject(object)
    })
    for (const other of [...tags, ...related]) this.changed(other)
    this.changed(stored)
    return this.getObject(stored.id)
  }

  /**
   * Change an object: its title, properties (null clears one), and text: Markdown appended to a
   * text field (the first by default), put before it, or replacing it.
   */
  /** A comment on an object, as the user (@username mentions a member). */
  addComment(input: { id: Id; text: string }) {
    const existing = this.object(input.id, true)
    const object: ObjectRecord = { ...existing, props: { ...existing.props }, updatedAt: this.options.now() }
    try {
      addComment(object, this.options.user.id, input.text, this.options.now())
    } catch (error) {
      if (error instanceof CommentError) throw new AgentError(error.message)
      throw error
    }
    const saved = this.store.putObject(object)
    this.changed(saved)
    return { id: saved.id, comments: commentsOf(saved).length, url: this.url(saved.id) }
  }

  updateObject(input: {
    id: Id
    coverUrl?: string | null
    title?: string
    aliases?: string[]
    properties?: Record<string, unknown>
    markdown?: string
    mode?: 'append' | 'prepend' | 'replace'
    field?: string
    tags?: string[]
    tagsMode?: 'add' | 'remove' | 'replace'
    icon?: string | null
    color?: string | null
  }) {
    const existing = this.object(input.id, true)
    const type = this.store.getType(existing.typeId)
    if (!type) throw new AgentError(`no type for ${input.id}`)
    const object: ObjectRecord = { ...existing, props: { ...existing.props }, content: { ...existing.content } }
    if (input.coverUrl === null) delete object.coverUrl
    else if (input.coverUrl !== undefined) object.coverUrl = this.coverUrl(input.coverUrl)
    if (input.title !== undefined) object.title = input.title.trim()
    if (input.aliases !== undefined) object.aliases = [...new Set(input.aliases)]
    this.looks(object, input)
    const tags: ObjectRecord[] = []
    if (input.tags) object.tagIds = this.retag(object, input.tags, input.tagsMode ?? 'add', tags)
    let related: ObjectRecord[] = []
    if (input.properties) {
      const changes = this.props(type, input.properties)
      Object.assign(object.props, changes.props)
      for (const id of changes.cleared) delete object.props[id]
      related = changes.related
    }
    if (input.markdown !== undefined) {
      const field = this.textField(type, input.field)
      const mode = input.mode ?? 'append'
      if (mode === 'replace') {
        if (input.markdown.trim()) object.content[field] = this.doc(input.markdown)
        else delete object.content[field]
      } else {
        const added = this.doc(input.markdown).content
        const current = [...(object.content[field]?.content ?? [])]
        // An empty last (or first) line is where the editor's cursor waits; the new text takes it.
        const blank = (node: (typeof current)[number] | undefined) => node?.type === 'paragraph' && !node.content?.length
        if (mode === 'append') while (blank(current.at(-1))) current.pop()
        else while (blank(current[0])) current.shift()
        object.content[field] = { type: 'doc', content: mode === 'append' ? [...current, ...added] : [...added, ...current] }
      }
    }
    object.updatedAt = this.options.now()
    this.followRules(type, object)
    related = [...tags, ...related]
    const stored = this.store.transaction(() => {
      for (const other of related) this.store.putObject(other)
      return this.store.putObject(completeRepeat(object, existing, type, this.captures.timeZone))
    })
    for (const other of related) this.changed(other)
    this.changed(stored)
    return this.getObject(stored.id)
  }

  // Habits --------------------------------------------------------------------

  /** A habit by id or title (accents and case ignored) in a space. */
  private habit(query: string, spaceId: Id): ObjectRecord {
    const byId = this.store.getObject(query)
    if (byId && !byId.deletedAt && byId.spaceId === spaceId && this.store.getType(byId.typeId)?.system === 'habit') return byId
    const type = this.store.getType(builtinTypeId(spaceId, 'habit'))
    const match = type ? this.store.listObjects(type.id).find((h) => fold(h.title) === fold(query)) : undefined
    if (!match) throw new AgentError(`no habit "${query}" (list_habits shows them)`)
    return this.object(match.id)
  }

  private habitInfo(habit: Pick<ObjectSummary, 'id' | 'title' | 'props' | 'createdAt'>, day: string, recent: number) {
    const stats = habitStats(habit, this.captures.today())
    const target = habitTarget(habit)
    const weekdays = habitWeekdays(habit)
    return {
      id: habit.id,
      title: habit.title,
      url: this.url(habit.id),
      ...(weekdays.length ? { repeatsOn: weekdays } : { repeatsOn: 'every day' }),
      ...(target ? { dailyGoal: target, unit: habitUnit(habit) || undefined } : {}),
      ...(habitFoodRule(habit) ? { fromFood: habitFoodRule(habit) } : {}),
      ...(habitRemindAt(habit) ? { remindAt: habitRemindAt(habit) } : {}),
      ...(isHabitPaused(habit) ? { paused: true } : {}),
      day: { day, scheduled: isHabitScheduled(habit, day), done: isHabitDone(habit, day), ...(target ? { amount: habitValue(habit, day) } : {}) },
      stats: {
        currentStreak: stats.current,
        bestStreak: stats.best,
        thisWeek: `${stats.weekDone}/${stats.weekScheduled}`,
        last30Days: `${Math.round(stats.rate30 * 100)}%`,
        timesDone: stats.total,
        ...(target ? { averagePerDay: Math.round(stats.average30 * 10) / 10 } : {}),
      },
      ...(recent > 0
        ? {
            recent: Array.from({ length: recent }, (_, i) => addDays(day, i - recent + 1)).map((d) =>
              target ? { day: d, amount: habitValue(habit, d), done: isHabitDone(habit, d) } : { day: d, done: isHabitDone(habit, d) }
            ),
          }
        : {}),
    }
  }

  /** The habits of a space with a day's state (today by default), streaks and rates, and the last `recent` days. */
  habits(options: { space?: string; day?: string; recent?: number } = {}) {
    const space = this.space(options.space)
    const day = options.day ?? this.captures.today()
    if (!isValidDay(day)) throw new AgentError('day must be YYYY-MM-DD')
    const type = this.store.getType(builtinTypeId(space.id, 'habit'))
    if (!type) return []
    const recent = Math.min(Math.max(options.recent ?? 7, 0), 60)
    const habits = habitsWithFood(this.store, space.id, this.store.listObjects(type.id).filter((h) => this.visible(h)), this.captures.today())
    return habits.sort((a, b) => a.title.localeCompare(b.title)).map((habit) => this.habitInfo(habit, day, recent))
  }

  /**
   * Log a habit on a day (today by default): done or not, or for a habit with a daily goal an
   * amount (set it, or `add` to what is there).
   */
  logHabit(input: { habit: string; space?: string; day?: string; done?: boolean; amount?: number; add?: number }) {
    const space = this.space(input.space, true)
    const day = input.day ?? this.captures.today()
    if (!isValidDay(day)) throw new AgentError('day must be YYYY-MM-DD')
    const habit = this.habit(input.habit, space.id)
    if (habitFoodRule(habit)) throw new AgentError(`"${habit.title}" is done from what is logged in Food; log food instead (log_food)`)
    const target = habitTarget(habit)
    let amount: number
    if (input.add !== undefined) amount = habitValue(habit, day) + input.add
    else if (input.amount !== undefined) amount = input.amount
    else amount = input.done === false ? 0 : (target ?? 1)
    if (!Number.isFinite(amount) || amount < 0) throw new AgentError('the amount must be 0 or more')
    if (!target) amount = amount > 0 ? 1 : 0
    const object: ObjectRecord = { ...habit, props: { ...habit.props }, updatedAt: this.options.now() }
    const value = habitDayValue(habit, amount)
    if (value) object.props[habitDoneKey(day)] = value
    else delete object.props[habitDoneKey(day)]
    const stored = this.store.putObject(object)
    this.changed(stored)
    return this.habitInfo(stored, day, 7)
  }

  // Nutrition -------------------------------------------------------------------

  /** A food's nutrients per 100 g and portions, or a recipe's ingredients and what it comes to, for get_object. */
  private foodFacts(object: ObjectRecord): Record<string, unknown> {
    if (isFood(object)) {
      const per100 = foodNutrients(object)
      return { nutrition: { per100g: per100 ?? 'no data yet', portions: foodPortions(object), ...(foodBrand(object) ? { brand: foodBrand(object) } : {}) } }
    }
    if (!isRecipe(object)) return {}
    const lookup = (id: Id) => this.store.getObjectSummaries([id])[0]
    const facts = recipeFacts(object, lookup)
    return {
      nutrition: {
        ingredients: recipeIngredients(object).map((i) => ({ id: i.id, title: this.titleOf(i.id) ?? '(deleted)', grams: i.grams })),
        grams: facts.grams,
        ...(facts.per100 ? { per100g: facts.per100 } : {}),
        ...(facts.servingGrams ? { servingGrams: facts.servingGrams } : {}),
        ...(facts.missing.length ? { missingData: facts.missing.map((id) => this.titleOf(id) ?? id) } : {}),
      },
    }
  }

  private nutritionSpace(query?: string, write = false) {
    const space = this.space(query, write)
    if (!isNutritionOn(space)) throw new AgentError(`${space.name} does not track food (Settings › Food tracking in the app turns it on)`)
    return space
  }

  /** A food or recipe by id or title (accents, case and plurals ignored). */
  private foodSource(query: string, spaceId: Id): ObjectSummary {
    const sources = [...this.store.listObjects(builtinTypeId(spaceId, 'food')), ...this.store.listObjects(builtinTypeId(spaceId, 'recipe'))].filter((s) => !s.deletedAt)
    const found = sources.find((s) => s.id === query) ?? sources.find((s) => fold(s.title) === fold(query))
    if (!found) throw new AgentError(`no food or recipe "${query}" (search for it, or save_food makes one)`)
    return found
  }

  /**
   * Log what was eaten: a line as after /food ("2 slices of bread, coffee 200 ml at breakfast"),
   * or one food or recipe with an amount. Today by default.
   */
  logFood(input: { text?: string; food?: string; amount?: string; meal?: string; day?: string; space?: string }) {
    const space = this.nutritionSpace(input.space, true)
    const today = this.captures.today()
    const day = input.day ?? today
    if (!isValidDay(day)) throw new AgentError('day must be YYYY-MM-DD')
    const now = this.options.now()
    try {
      if (input.food) {
        const meals = space.nutrition?.meals ?? DEFAULT_MEALS
        const meal = input.meal ? meals.find((m) => m.id === input.meal || fold(m.name) === fold(input.meal!)) : undefined
        if (input.meal && !meal) throw new AgentError(`no meal "${input.meal}" (${meals.map((m) => m.name).join(', ')})`)
        const source = this.foodSource(input.food, space.id)
        const result = logFood(this.store, space.id, { sourceId: source.id, amount: input.amount ?? '', day, ...(meal ? { meal: meal.id } : {}), timeZone: this.captures.timeZone }, now)
        this.changed(result.note)
        return { logged: [{ id: result.entryId, ...result.entry }], ...this.nutritionDay({ space: space.id, day }) }
      }
      if (!input.text?.trim()) throw new AgentError('give text (as after /food) or a food and an amount')
      const result = logFoodLine(this.store, space.id, input.text, { today: day, timeZone: this.captures.timeZone }, now)
      for (const food of result.created) this.changed(food)
      if (result.note) this.changed(result.note)
      const answer = foodLineAnswer(result, today)
      return { day: result.day, logged: answer.entries, created: answer.created, problems: answer.problems, summary: answer.summary }
    } catch (error) {
      if (error instanceof NutritionError || error instanceof AmountError) throw new AgentError(error.message)
      throw error
    }
  }

  /** A day of food: its meals with their entries, totals, the goal and the week's budget. Today by default. */
  nutritionDay(input: { day?: string; space?: string } = {}) {
    const space = this.nutritionSpace(input.space)
    const day = input.day ?? this.captures.today()
    if (!isValidDay(day)) throw new AgentError('day must be YYYY-MM-DD')
    const dailyType = builtinTypeId(space.id, 'daily-note')
    const noteOn = (d: string) => this.store.findObjectOnDay(dailyType, d)
    const note = noteOn(day)
    const entries = note ? dayEntries(note) : []
    const goals = readGoals(this.store.listObjects(builtinTypeId(space.id, 'nutrition-goal')))
    const goal = goalForDay(goals, day)
    const week = weekBudget(goals, day, (d) => {
      const n = noteOn(d)
      return n ? dayTotals(dayEntries(n)).kcal : 0
    })
    const entry = (id: Id, e: FoodEntry) => ({ id, name: entryLabel(e), amount: e.amount, grams: e.grams, ...(e.nutrients ? { nutrients: e.nutrients } : { needsData: true }), ...(e.sourceId ? { foodId: e.sourceId } : {}), ...(e.quick ? { quick: true } : {}) })
    return {
      day,
      ...(note ? { dailyNoteId: note.id, url: this.url(note.id) } : {}),
      counted: isDayCounted(note),
      totals: dayTotals(entries),
      ...(goal ? { goal } : {}),
      ...(week ? { week } : {}),
      meals: groupByMeal(entries, space.nutrition?.meals ?? DEFAULT_MEALS, this.captures.timeZone).map((g) => ({
        meal: g.meal.name,
        totals: g.totals,
        entries: g.entries.map((e) => entry(e.id, e.entry)),
      })),
    }
  }

  /** Take an entry off a day (its id from nutrition_day). */
  deleteFoodEntry(input: { day?: string; entry: string; space?: string }) {
    const space = this.nutritionSpace(input.space, true)
    const day = input.day ?? this.captures.today()
    const note = this.store.findObjectOnDay(builtinTypeId(space.id, 'daily-note'), day)
    const stored = note ? deleteFoodEntry(this.store, note.id, input.entry, this.options.now()) : undefined
    if (!stored) throw new AgentError(`no entry ${input.entry} on ${day} (nutrition_day lists them)`)
    this.changed(stored)
    return this.nutritionDay({ space: space.id, day })
  }

  /**
   * Make a food or change one (by id or title): nutrients as on a label, per `per` grams (100 by
   * default; kept per 100 g), its brand and portions. Portions given replace the ones it had.
   */
  saveFood(input: { food: string; space?: string; per?: number; nutrients?: Partial<Nutrients>; brand?: string; portions?: FoodPortion[] }) {
    const space = this.nutritionSpace(input.space, true)
    const type = this.store.getType(builtinTypeId(space.id, 'food'))!
    let existing: ObjectSummary | undefined
    try {
      existing = this.foodSource(input.food, space.id)
    } catch {}
    if (existing && !isFood(existing)) throw new AgentError(`"${existing.title}" is a recipe; edit its ingredients in the app`)
    const now = this.options.now()
    const object: ObjectRecord = existing ? { ...this.object(existing.id), updatedAt: now } : newObject(type, { title: input.food.trim() }, randomUUID(), now)
    object.props = { ...object.props }
    const per = input.per && input.per > 0 ? input.per : 100
    for (const [key, value] of Object.entries(input.nutrients ?? {})) {
      if (!['kcal', 'protein', 'carbs', 'fat', 'fiber'].includes(key) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
      object.props[key] = { kind: 'number', value: Math.round(((value * 100) / per) * 100) / 100 }
    }
    if (input.brand !== undefined) {
      if (input.brand.trim()) object.props.brand = { kind: 'text', value: input.brand.trim() }
      else delete object.props.brand
    }
    if (input.portions) {
      const portions = input.portions.filter((p) => p.name?.trim() && p.grams > 0).map((p) => ({ name: p.name.trim(), grams: p.grams }))
      if (portions.length) object.props.portions = portionsValue(portions)
      else delete object.props.portions
    }
    const stored = this.store.putObject(object)
    this.changed(stored)
    const usage = sourceUsage(this.store.listObjects(builtinTypeId(space.id, 'daily-note')), stored.id)
    return { ...this.getObject(stored.id), timesEaten: usage.count }
  }

  /** A note into today's daily note, like the quick capture (links in it are saved as weblinks). */
  async capture(input: { text: string; space?: string }) {
    const space = this.space(input.space, true)
    const result = await this.captures.note({ text: input.text, spaceId: space.id, channel: 'agent' })
    return { dailyNoteId: result.dailyNote!.id, url: this.url(result.dailyNote!.id), objects: result.objects.map((o) => ({ id: o.id, title: o.title })) }
  }

  // Agent context, recall and the trash ---------------------------------------------------------

  /** Mark an object as agent context (what recall returns every time), or unmark it. */
  setAgentContext(id: Id, on: boolean) {
    const object = this.object(id, true)
    const space = this.store.getSpace(object.spaceId)!
    const context = space.agents?.context ?? []
    if (on !== context.includes(id)) {
      const next = on ? [...context, id] : context.filter((item) => item !== id)
      const { context: _old, ...rest } = space.agents ?? {}
      const agents = { ...rest, ...(next.length ? { context: next } : {}) }
      const { agents: _agents, ...base } = space
      this.store.putSpace(Object.keys(agents).length ? { ...base, agents } : base)
      this.options.feed.emit({ kind: 'space', id: space.id, spaceId: space.id })
    }
    return this.getObject(id)
  }

  /**
   * What an agent needs to know of the user in a space, in one call: their instructions for agents,
   * with a topic the objects about it, and the objects marked as agent context: a summary of each
   * next to a topic, their whole text without one or when `full` asks for it.
   */
  recall(input: { topic?: string; full?: boolean; space?: string; limit?: number } = {}) {
    const space = this.space(input.space)
    const settings = this.store.getSpace(space.id)?.agents
    const topic = input.topic?.trim()
    const full = input.full ?? !topic
    const marked = new Map(this.store.getObjectSummaries(settings?.context ?? []).map((o) => [o.id, o]))
    const context = (settings?.context ?? [])
      .map((id) => marked.get(id))
      .filter((o): o is ObjectSummary => !!o && !o.deletedAt && o.spaceId === space.id && this.visible(o))
    const related = topic ? this.related(space.id, topic, input.limit ?? 10, new Set(context.map((o) => o.id))) : undefined
    return {
      space: space.name,
      ...(settings?.readOnly ? { readOnly: true } : {}),
      ...(settings?.instructions ? { instructions: settings.instructions } : {}),
      ...(related ? { related } : {}),
      context: context.map((o) => (full ? this.contextText(o.id) : this.contextSummary(o))),
    }
  }

  /**
   * The objects about a topic, but for `except`: those with all its words, then, when they are too
   * few, those with some, best first, down to a share of the best one's score (below it, a match
   * is mostly chance).
   */
  private related(spaceId: Id, topic: string, limit: number, except: Set<Id>) {
    const found = new Map<Id, ObjectSummary>()
    const add = (object: ObjectSummary) => found.size < limit && !except.has(object.id) && found.set(object.id, object)
    // Asks for more than it needs: some are left out or found already, or hidden from agents (as in search).
    const ask = (limit * 2 + except.size) * (this.hiddenTags(spaceId).size ? 3 : 1)
    for (const object of this.store.search(spaceId, topic, ask)) if (this.visible(object)) add(object)
    if (found.size < limit) {
      const some = this.store.searchAny(spaceId, topic, ask).filter(({ object }) => this.visible(object))
      for (const { object, score } of some) if (score >= some[0]!.score * RECALL_CUTOFF) add(object)
    }
    return [...found.values()].map((o) => this.summary(o))
  }

  private contextSummary(object: ObjectSummary) {
    const { id, title, type, url, preview } = this.summary(object)
    return { id, title, type, url, ...(preview ? { preview } : {}) }
  }

  private contextText(id: Id) {
    const full = this.getObject(id)
    const text = Object.entries(full.text).map(([name, markdown]) => (Object.keys(full.text).length > 1 ? `### ${name}\n${markdown}` : markdown)).join('\n\n')
    return {
      id: full.id,
      title: full.title,
      type: full.type,
      url: full.url,
      ...(full.properties ? { properties: full.properties } : {}),
      ...(full.tags ? { tags: full.tags } : {}),
      ...(text ? { text: text.length > RECALL_TEXT ? `${text.slice(0, RECALL_TEXT)}… (get_object has the rest)` : text } : {}),
    }
  }

  /** Move an object to the trash, where the user can restore it for TRASH_DAYS; never a deletion for good. */
  trash(id: Id) {
    const object = this.object(id, true)
    const at = this.options.now()
    this.store.deleteObject(object.id, at)
    const trashed = this.store.getObject(object.id)
    if (trashed) this.changed(trashed)
    // A quote's source lost its highlight.
    const source = trashed?.props[SOURCE_PROPERTY_ID]
    if (source?.kind === 'relation') for (const sourceId of source.value) {
      const record = this.store.getObject(sourceId)
      if (record) this.changed(record)
    }
    return { id: object.id, title: object.title, trashed: true, note: 'In the trash: the user can restore it there for 30 days (or restore_object can).' }
  }

  /** Take an object out of the trash. */
  restore(id: Id) {
    const object = this.store.getObject(id)
    if (!object || !object.deletedAt || !this.options.accounts.canUse(this.options.user.id, object.spaceId) || !this.visible(object)) throw new AgentError(`no object ${id} in the trash`)
    this.writable(object.spaceId)
    const result = this.store.restoreObject(id, this.options.now())
    if (!result) throw new AgentError(`no object ${id} in the trash`)
    if (result.type) this.options.feed.emit({ kind: 'type', id: result.type.id, spaceId: result.type.spaceId })
    this.changed(result.object)
    return this.getObject(id)
  }

  // Reminders (docs/reminders.md) ------------------------------------------

  /** Whether the server sends reminders (the MCP offers the reminder tools only then). */
  get remindersOn() {
    return !!this.options.insistent
  }

  private get insistent(): InsistentReminders {
    if (!this.options.insistent) throw new AgentError('reminders are off on this server')
    return this.options.insistent
  }

  /** A rule agents may see: in a space they see, about an object they see, showing a tag or query they see. */
  private reminderVisible(rule: InsistentRule) {
    if (!this.visibleSpaces().some((s) => s.id === rule.spaceId)) return false
    if (rule.objectId && !this.visibleId(rule.objectId)) return false
    if (rule.content.kind === 'tag' && this.hiddenTags(rule.spaceId).has(rule.content.tagId)) return false
    if (rule.content.kind === 'query' && !this.visibleId(rule.content.queryId)) return false
    return true
  }

  private reminderRule(id: string, write = false): InsistentRule {
    const rule = this.insistent.rule(this.options.user.id, id)
    if (!rule || !this.reminderVisible(rule)) throw new AgentError(`no reminder ${id} (list_reminders shows them)`)
    if (write) this.writable(rule.spaceId)
    return rule
  }

  private reminderView(rule: InsistentRule) {
    const { content } = rule
    const styles = Object.keys(REMINDER_STYLES) as (keyof typeof REMINDER_STYLES)[]
    const style = styles.find((p) => REMINDER_STYLES[p].repeat === rule.repeat && JSON.stringify(REMINDER_STYLES[p].steps) === JSON.stringify(rule.steps)) ?? 'custom'
    return {
      id: rule.id,
      name: this.insistent.titleOf(rule),
      ...(rule.objectId ? { about: { id: rule.objectId, title: this.titleOf(rule.objectId) ?? '', url: this.url(rule.objectId) } } : {}),
      space: this.store.getSpace(rule.spaceId)?.name ?? rule.spaceId,
      when: rule.when,
      content:
        content.kind === 'tag'
          ? { kind: 'tag', tag: this.titleOf(content.tagId) ?? content.tagId, count: content.count ?? 1 }
          : content.kind === 'query'
            ? { kind: 'query', query: this.titleOf(content.queryId) ?? content.queryId, count: content.count ?? 1 }
            : content,
      ack: rule.ack,
      style,
      repeat: rule.repeat,
      steps: rule.steps,
      snooze: rule.snooze,
      climbAfter: rule.climbAfter,
      escapeAfter: rule.escapeAfter,
      ...(rule.openAfter && this.visibleId(rule.openAfter) ? { openAfter: { id: rule.openAfter, title: this.titleOf(rule.openAfter) ?? '' } } : {}),
      ...(rule.skipIfEmpty !== undefined ? { skipIfEmpty: rule.skipIfEmpty } : {}),
      ...(rule.paused ? { paused: true } : {}),
      stats: this.insistent.stats(this.options.user, rule.id),
    }
  }

  private reminderContent(spaceId: Id, content: AgentReminderContent): RuleContent {
    const count = 'count' in content && content.count !== undefined ? { count: content.count } : {}
    switch (content.kind) {
      case 'target':
      case 'tasks':
        return { kind: content.kind }
      case 'tag': {
        const [tagId] = this.tagIds(spaceId, [content.tag])
        if (!tagId || this.hiddenTags(spaceId).has(tagId)) throw new AgentError(`no tag "${content.tag}" in this space`)
        return { kind: 'tag', tagId, ...count }
      }
      case 'query': {
        const queries = this.store.listObjects(builtinTypeId(spaceId, 'query')).filter((o) => !o.deletedAt && this.visible(o))
        const query = queries.find((o) => o.id === content.query) ?? queries.find((o) => fold(o.title) === fold(content.query))
        if (!query) throw new AgentError(`no saved query "${content.query}" in this space`)
        return { kind: 'query', queryId: query.id, ...count }
      }
      default:
        throw new AgentError('content is "target", "tasks", "tag" or "query"')
    }
  }

  /** The user's insistent reminders (about one object, with `object`), and the ones asking right now. */
  listReminders(input: { object?: Id } = {}) {
    const user = this.options.user
    const rules = (input.object ? this.insistent.rulesFor(user.id, this.object(input.object).id) : this.insistent.rules(user.id)).filter((r) => this.reminderVisible(r))
    const ids = new Set(rules.map((r) => r.id))
    const asking = this.insistent
      .openNags(user.id)
      .filter((n) => ids.has(n.ruleId))
      .map((n) => ({ id: n.id, reminder: n.ruleId, day: n.day, startedAt: new Date(n.startedAt).toISOString(), step: n.step, sent: n.sent, snoozes: n.snoozes }))
    return { reminders: rules.map((r) => this.reminderView(r)), ...(asking.length ? { askingNow: asking } : {}) }
  }

  /** Make a reminder (without `id`) or change one; what is not given keeps its value (or the default that fits the object). */
  setReminder(input: AgentReminderInput) {
    const user = this.options.user
    const current = input.id ? this.reminderRule(input.id, true) : undefined
    if (current && input.object && input.object !== current.objectId) throw new AgentError("a reminder's object cannot change: make a new reminder")
    const object = !current && input.object ? this.object(input.object, true) : undefined
    const spaceId = current?.spaceId ?? object?.spaceId ?? this.space(input.space, true).id
    const changes: RuleInput = {}
    if (input.title !== undefined) changes.title = input.title
    if (input.when) changes.when = input.when
    if (input.content) changes.content = this.reminderContent(spaceId, input.content)
    if (input.ack) changes.ack = input.ack
    if (input.style) {
      const style = REMINDER_STYLES[input.style]
      if (!style) throw new AgentError(`the styles are ${Object.keys(REMINDER_STYLES).join(', ')}`)
      changes.repeat = style.repeat
      changes.steps = style.steps
    }
    if (input.repeat !== undefined) changes.repeat = input.repeat
    if (input.steps) changes.steps = input.steps
    if (input.snooze !== undefined) changes.snooze = input.snooze
    if (input.climbAfter !== undefined) changes.climbAfter = input.climbAfter
    if (input.escapeAfter !== undefined) changes.escapeAfter = input.escapeAfter
    if (input.paused !== undefined) changes.paused = input.paused
    if (input.skipIfEmpty !== undefined) changes.skipIfEmpty = input.skipIfEmpty
    if (input.openAfter !== undefined) changes.openAfter = input.openAfter === null ? null : this.object(input.openAfter).id
    try {
      const rule = current ? this.insistent.update(user, current.id, changes) : this.insistent.create(user, { ...changes, spaceId, ...(object ? { objectId: object.id } : {}) })
      return this.reminderView(rule)
    } catch (error) {
      if (error instanceof InsistentError) throw new AgentError(error.message)
      throw error
    }
  }

  /** Remove a reminder, with its history. */
  removeReminder(id: string) {
    const rule = this.reminderRule(id, true)
    this.insistent.remove(this.options.user.id, rule.id)
    return { id: rule.id, name: this.insistent.titleOf(rule), removed: true }
  }

  /** Start a reminder now, to try it: its first step goes out at once, then it repeats and climbs until answered. */
  async startReminder(id: string) {
    const rule = this.reminderRule(id, true)
    try {
      const nag = await this.insistent.startNow(this.options.user, rule.id)
      return { started: true, nag, note: 'Its first step went out now. It repeats and climbs its ladder until it is answered, snoozed or skipped (pausing the reminder stops it).' }
    } catch (error) {
      if (error instanceof InsistentError) throw new AgentError(error.message)
      throw error
    }
  }
}

/** How much of each context object's text recall returns, when it returns it. */
const RECALL_TEXT = 4000
/** What share of the best match's score an object with only some of a topic's words needs. */
const RECALL_CUTOFF = 0.4

export interface AgentFilter {
  field: string
  operator: FilterOperator
  value?: string | number | boolean | string[]
}

const BUILT_IN_FIELDS = ['title', 'tags', 'collections', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'createdVia', 'updatedVia', 'date', 'type']

/** A query field path from names: a property of `types`, or "Relation.Field" through a relation. */
function resolveField(name: string, types: ObjectType[], all: ObjectType[]): { path: string; def?: PropertyDef } {
  const find = (among: ObjectType[], wanted: string) =>
    among.flatMap((t) => t.properties).find((p) => p.id === wanted) ?? among.flatMap((t) => t.properties).find((p) => fold(p.name) === fold(wanted))
  const builtIn = BUILT_IN_FIELDS.find((f) => fold(f) === fold(name))
  if (builtIn) return { path: builtIn }
  const direct = find(types, name)
  if (direct) return { path: direct.id, def: direct }
  const dot = name.indexOf('.')
  if (dot > 0) {
    const relation = find(types, name.slice(0, dot))
    if (relation?.kind === 'relation') {
      const targets = relation.targetTypeIds.length ? all.filter((t) => relation.targetTypeIds.includes(t.id)) : all
      const rest = name.slice(dot + 1)
      const inner = BUILT_IN_FIELDS.find((f) => fold(f) === fold(rest))
      if (inner) return { path: `${relation.id}.${inner}` }
      const def = find(targets, rest)
      if (def) return { path: `${relation.id}.${def.id}`, def }
    }
  }
  throw new AgentError(`unknown field "${name}"`)
}

/** Option labels as the option ids a select filter compares. */
function selectValue(def: PropertyDef, value: AgentFilter['value']) {
  if (def.kind !== 'select' || value === undefined) return value
  const id = (label: string) => def.options.find((o) => o.id === label || fold(o.label) === fold(label))?.id ?? label
  return Array.isArray(value) ? value.map(id) : [id(String(value))]
}

/** The names of the properties every object of a type must have. */
const required = (type: ObjectType) => type.properties.filter((p) => p.required && p.kind !== 'formula').map((p) => p.name)

function describeProperty(def: PropertyDef, typeNames: Map<Id, string>, type: ObjectType, types: ObjectType[]) {
  const base = { id: def.id, name: def.name, kind: def.kind, ...(def.required && def.kind !== 'formula' ? { required: true } : {}) }
  if (def.kind === 'formula') return { ...base, formula: formulaToNames(def.expression, type, types) }
  if (def.kind === 'select') return { ...base, multiple: def.multiple, options: def.options.map((o) => o.label) }
  if (def.kind === 'relation') return { ...base, multiple: def.multiple, ...(def.targetTypeIds.length ? { targets: def.targetTypeIds.map((id) => typeNames.get(id) ?? id) } : {}), ...(def.reverseName?.trim() ? { reverseName: def.reverseName.trim() } : {}) }
  if (def.kind === 'person') return { ...base, multiple: def.multiple }
  if (def.kind === 'date') return { ...base, ...(def.withTime ? { withTime: true } : {}) }
  return base
}

export function dateText(date: DateValue): string {
  const one = (iso: string) => (date.resolution === 'day' ? iso.slice(0, 10) : iso)
  return [one(date.start), date.end ? ` – ${one(date.end)}` : '', date.rrule ? ` (repeats: ${date.rrule})` : ''].join('')
}

/** A formula's value for agents: numbers, booleans and lists as JSON, dates as text, errors said. */
function formulaOutput(value: FormulaValue, timeZone: string): unknown {
  switch (value.kind) {
    case 'number':
    case 'checkbox':
      return value.value
    case 'date':
      return dateText(value.value)
    case 'list':
      return value.value.map((item) => formulaOutput(item, timeZone))
    case 'error':
      return { error: value.message }
    default:
      return formulaText(value, timeZone)
  }
}

export function valueOf(def: PropertyDef, value: PropertyValue, titles: (ids: Id[]) => { id: Id; title: string }[], personName: (id: Id) => string): unknown {
  switch (value.kind) {
    case 'date':
      return dateText(value.value)
    case 'select': {
      const labels = value.value.map((id) => (def.kind === 'select' ? def.options.find((o) => o.id === id)?.label : undefined) ?? id)
      return def.kind === 'select' && def.multiple ? labels : labels[0]
    }
    case 'relation':
      return titles(value.value)
    case 'person': {
      const names = value.value.map(personName)
      return def.kind === 'person' && def.multiple ? names : names[0]
    }
    default:
      return value.value
  }
}
