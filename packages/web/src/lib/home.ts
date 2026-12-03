// Home: the page a space opens with (a dashboard, usually), chosen per space in Settings › Home and
// kept on the account, so every device has it. Off until one is chosen; then it is the sidebar's
// first row, ⌘` (or G H) opens it, and so does the app's start page.
import { computed } from 'vue'
import type { Id } from '@vasta/core'
import { router } from '../router.ts'
import { authApi } from './api.ts'
import { session } from './session.ts'
import { lastError, workspace } from './state.ts'

/** The open space's Home page, if it has one. */
export const homeId = computed<Id | undefined>(() => (workspace.space ? session.user?.home?.[workspace.space.id] : undefined))

/** Open the space's Home; false when it has none. */
export function openHome(): boolean {
  if (!homeId.value) return false
  void router.push(`/o/${homeId.value}`)
  return true
}

/** Make an object the open space's Home (null: no Home). */
export async function setHome(objectId: Id | null) {
  if (!workspace.space) return
  try {
    session.user = await authApi.updateProfile({ home: { spaceId: workspace.space.id, objectId } })
  } catch (error) {
    lastError.value = (error as Error).message
  }
}
