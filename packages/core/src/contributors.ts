// Contributors: members of a space (SpaceRole 'contributor') who read everything in it, comment,
// and change only the properties a type opens to them (PropertyDef.contributors), on every object
// or only where they are an assignee. Deny by default: the server's store refuses every other write
// they make (Store.checkContributor), whichever way it comes (a sync push, the HTTP API, the MCP,
// a capture, Telegram), as it refuses another member's comment (comments.ts).
import { COMMENT_PREFIX } from './comments.ts'
import type { Id, ObjectRecord, ObjectType, PropertyDef } from './model.ts'
import { PLAIN_FIELDS, canonicalJson } from './sync.ts'

/** How a refusal names a field a contributor may not change. */
const FIELD_NAMES: Record<string, string> = {
  typeId: 'the type',
  coverUrl: 'the cover',
  tagIds: 'tags',
  collectionIds: 'collections',
  parentId: 'the parent',
  deletedAt: 'move objects to or from the trash',
}

/** Whether `userId` is a value of one of the object's person properties (its assignee, a reviewer). */
export function isAssignee(object: Pick<ObjectRecord, 'props'>, type: Pick<ObjectType, 'properties'> | undefined, userId: Id): boolean {
  return (type?.properties ?? []).some((p) => {
    const value = object.props[p.id]
    return p.kind === 'person' && value?.kind === 'person' && value.value.includes(userId)
  })
}

/** Whether a contributor may change property `def` of `object` (as it was before the write). */
export function contributorMayEdit(def: PropertyDef | undefined, object: Pick<ObjectRecord, 'props'>, type: Pick<ObjectType, 'properties'> | undefined, userId: Id): boolean {
  if (def?.contributors === 'edit') return true
  return def?.contributors === 'assigned' && isAssignee(object, type, userId)
}

/**
 * Why a contributor's write of `after` over `before` is refused, or undefined when it only changes
 * comments (whose authorship is checked apart) and properties open to them. `textChanged`: the
 * write changes the object's rich text.
 */
export function contributorWriteProblem(
  before: ObjectRecord | undefined,
  after: ObjectRecord,
  type: ObjectType | undefined,
  userId: Id,
  textChanged: boolean
): string | undefined {
  if (!before) return 'contributors cannot create objects'
  if (before.template || after.template) return 'contributors cannot change templates'
  if (before.spaceId !== after.spaceId) return 'contributors cannot move objects to another space'
  if (textChanged) return 'contributors cannot change the text'
  const record = (object: ObjectRecord) => object as unknown as Record<string, unknown>
  for (const field of PLAIN_FIELDS.objects) {
    if (canonicalJson(record(before)[field] ?? null) === canonicalJson(record(after)[field] ?? null)) continue
    const name = FIELD_NAMES[field] ?? `the ${field}`
    return field === 'deletedAt' ? `contributors cannot ${name}` : `contributors cannot change ${name}`
  }
  const keys = new Set([...Object.keys(before.props), ...Object.keys(after.props)])
  for (const key of keys) {
    if (key.startsWith(COMMENT_PREFIX)) continue
    if (canonicalJson(before.props[key] ?? null) === canonicalJson(after.props[key] ?? null)) continue
    const def = type?.properties.find((p) => p.id === key)
    if (contributorMayEdit(def, before, type, userId)) continue
    if (def?.contributors === 'assigned') return `contributors can change ${def.name} only where they are an assignee`
    return `contributors cannot change ${def ? def.name : key}`
  }
  return undefined
}
