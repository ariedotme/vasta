<script setup lang="ts">
// A space's name and icon, its members, and creating new spaces. Owners manage members (the server
// enforces it); everyone may rename the space or leave it.
import { computed, ref, watch } from 'vue'
import type { Icon, Id, SpaceRole } from '@vasta/core'
import { api, type Member } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import { confirmDialog, promptDialog } from '../../lib/overlays.ts'
import { session } from '../../lib/session.ts'
import { loadWorkspace, workspace } from '../../lib/state.ts'
import { loadPeople } from '../../lib/people.ts'
import AppIcon from '../AppIcon.vue'
import PersonAvatar from '../PersonAvatar.vue'
import IconPicker from '../IconPicker.vue'
import PopoverMenu from '../PopoverMenu.vue'
import SettingsSection from './SettingsSection.vue'
import { errorText, field, label, primary, secondary } from './styles.ts'

const spaceId = ref<Id>(workspace.space!.id)
/** The export is made by the server; it needs a connection (offline, the link fails like any download). */
const exportMedia = ref(true)
const exportUrl = computed(() => `/api/spaces/${encodeURIComponent(spaceId.value)}/export${exportMedia.value ? '' : '?media=0'}`)
const space = computed(() => workspace.spaces.find((s) => s.id === spaceId.value) ?? workspace.space!)

const name = ref('')
const icon = ref<Icon | undefined>()
const iconAnchor = ref<HTMLElement | null>(null)
const iconOpen = ref(false)
const busy = ref(false)
const error = ref('')

const members = ref<Member[]>([])
const membersError = ref('')
const newUsername = ref('')
const newRole = ref<SpaceRole>('editor')

const me = computed(() => session.user!.id)
const isOwner = computed(() => members.value.some((m) => m.userId === me.value && m.role === 'owner'))
const dirty = computed(() => name.value.trim() !== space.value.name || JSON.stringify(icon.value) !== JSON.stringify(space.value.icon))

// Activity: how long the space keeps who did what (core activity.ts); owners change it.
const retention = ref<number | null>(null)
const retentionLabel = (days: number) =>
  days === 30
    ? t('settings.space.retention.30')
    : days === 90
      ? t('settings.space.retention.90')
      : days === 180
        ? t('settings.space.retention.180')
        : days === 365
          ? t('settings.space.retention.365')
          : days === 0
            ? t('settings.space.retention.0')
            : t('nutrition.daysCount', { count: days })
const RETENTION_CHOICES = [30, 90, 180, 365, 0]
async function loadRetention() {
  try {
    retention.value = (await api.activitySettings(spaceId.value)).retentionDays
  } catch {
    retention.value = null
  }
}
async function setRetention(event: Event) {
  const days = Number((event.target as HTMLSelectElement).value)
  const keep = retention.value
  if (keep !== null && days && (keep === 0 || days < keep)) {
    const ok = await confirmDialog({
      title: t('settings.space.retentionConfirmTitle', { duration: retentionLabel(days) }),
      message: t('settings.space.retentionConfirmMessage'),
      confirmLabel: t('settings.space.retentionConfirmBtn'),
      danger: true,
    })
    if (!ok) {
      ;(event.target as HTMLSelectElement).value = String(keep)
      return
    }
  }
  try {
    retention.value = (await api.setActivitySettings(spaceId.value, days)).retentionDays
  } catch (failure) {
    membersError.value = (failure as Error).message
  }
}

async function loadMembers() {
  try {
    members.value = await api.members(spaceId.value)
  } catch (failure) {
    membersError.value = (failure as Error).message
  }
}

watch(
  spaceId,
  () => {
    name.value = space.value.name
    icon.value = space.value.icon
    error.value = ''
    membersError.value = ''
    void loadMembers()
    void loadRetention()
  },
  { immediate: true }
)

function pickIcon(picked: Icon | undefined) {
  if (picked) icon.value = picked
  iconOpen.value = false
}

async function save() {
  busy.value = true
  error.value = ''
  try {
    const saved = await api.updateSpace(spaceId.value, { name: name.value, ...(icon.value ? { icon: icon.value } : {}) })
    const index = workspace.spaces.findIndex((s) => s.id === saved.id)
    if (index >= 0) workspace.spaces[index] = saved
    if (workspace.space?.id === saved.id) workspace.space = { ...workspace.space, name: saved.name, ...(saved.icon ? { icon: saved.icon } : {}) }
    name.value = saved.name
  } catch (failure) {
    error.value = (failure as Error).message
  } finally {
    busy.value = false
  }
}

async function newSpace() {
  const title = await promptDialog({
    title: t('settings.space.newSpaceTitle'),
    message: t('settings.space.newSpaceMessage'),
    placeholder: t('settings.space.newSpacePlaceholder'),
    confirmLabel: t('settings.space.createSpace'),
  })
  if (!title) return
  try {
    const created = await api.createSpace({ name: title })
    await loadWorkspace(created.id)
    spaceId.value = created.id
  } catch (failure) {
    error.value = (failure as Error).message
  }
}

/** Run a member change and show the server's reason when it refuses. */
async function change(run: () => Promise<unknown>) {
  membersError.value = ''
  try {
    await run()
    await loadMembers()
    void loadPeople()
  } catch (failure) {
    membersError.value = (failure as Error).message
    await loadMembers()
  }
}

function setRole(member: Member, event: Event) {
  const role = (event.target as HTMLSelectElement).value as SpaceRole
  return change(() => api.setMemberRole(spaceId.value, member.userId, role))
}

async function addMember() {
  const username = newUsername.value.trim()
  if (!username) return
  await change(() => api.addMember(spaceId.value, username, newRole.value))
  if (!membersError.value) newUsername.value = ''
}

async function deleteSpace() {
  const target = space.value
  const ok = await confirmDialog({
    title: t('settings.space.deleteTitle', { name: target.name }),
    message: members.value.length > 1 ? t('settings.space.deleteMessageMany', { count: members.value.length }) : t('settings.space.deleteMessageOne'),
    confirmLabel: t('settings.space.deleteSpace'),
    danger: true,
    requireText: target.name,
  })
  if (!ok) return
  error.value = ''
  try {
    await api.deleteSpace(target.id, target.name)
    const next = workspace.spaces.find((s) => s.id !== target.id)!
    await loadWorkspace(workspace.space?.id === target.id ? next.id : workspace.space!.id)
    spaceId.value = workspace.space!.id
  } catch (failure) {
    error.value = (failure as Error).message
  }
}

async function remove(member: Member) {
  const leaving = member.userId === me.value
  const ok = await confirmDialog({
    title: leaving ? t('settings.space.leaveTitle', { name: space.value.name }) : t('settings.space.removeMemberTitle', { member: member.name, space: space.value.name }),
    message: leaving ? t('settings.space.leaveMessage') : t('settings.space.removeMemberMessage'),
    confirmLabel: leaving ? t('settings.space.leaveSpace') : t('common.remove'),
    danger: true,
  })
  if (!ok) return
  if (!leaving) return change(() => api.removeMember(spaceId.value, member.userId))
  try {
    await api.removeMember(spaceId.value, member.userId)
    const next = workspace.spaces.find((s) => s.id !== spaceId.value)!
    await loadWorkspace(workspace.space?.id === spaceId.value ? next.id : workspace.space!.id)
    spaceId.value = workspace.space!.id
  } catch (failure) {
    membersError.value = (failure as Error).message
  }
}
</script>

<template>
  <SettingsSection id="space" :title="t('settings.section.space')">
    <template #actions>
      <select v-if="workspace.spaces.length > 1" v-model="spaceId" class="rounded-md bg-hover px-2 py-0.5 text-sm outline-none" :title="t('settings.space.spaceToChange')">
        <option v-for="option in workspace.spaces" :key="option.id" :value="option.id">{{ option.name }}</option>
      </select>
      <button class="ml-auto flex items-center gap-1.5 text-sm text-ink-soft hover:text-ink" @click="newSpace"><AppIcon fallback="ph:plus" :size="14" /> {{ t('settings.space.newSpaceTitle') }}</button>
    </template>

    <form class="flex items-end gap-3" @submit.prevent="save">
      <button
        ref="iconAnchor"
        type="button"
        class="grid h-[2.375rem] w-[2.375rem] shrink-0 place-items-center rounded-lg border border-line hover:bg-hover"
        :title="t('object.changeIcon')"
        @click="iconOpen = !iconOpen"
      >
        <AppIcon :icon="icon" fallback="ph:planet" :size="20" class="text-ink-soft" />
      </button>
      <PopoverMenu v-model:open="iconOpen" :anchor="iconAnchor" width="auto">
        <div class="p-2"><IconPicker :icon="icon" @pick="pickIcon" /></div>
      </PopoverMenu>
      <label :class="label" class="flex-1">
        {{ t('typeSettings.name') }}
        <input v-model="name" :class="field" />
      </label>
      <button type="submit" :class="primary" class="mb-0.5" :disabled="!dirty || !name.trim() || busy">{{ t('common.save') }}</button>
    </form>
    <p v-if="error" :class="errorText" class="mt-2">{{ error }}</p>

    <h3 class="mt-6 mb-2 text-sm font-medium">{{ t('settings.space.members') }}</h3>
    <ul class="divide-y divide-line rounded-xl border border-line">
      <li v-for="member in members" :key="member.userId" class="flex items-center gap-3 px-3 py-2 text-sm">
        <PersonAvatar :id="member.userId" :name="member.name" :size="22" />
        <div class="min-w-0 flex-1">
          <div class="truncate">{{ member.name }}<span v-if="member.userId === me" class="text-ink-faint">{{ t('settings.space.you') }}</span></div>
          <div class="truncate text-xs text-ink-faint">{{ member.username }}</div>
        </div>
        <select
          v-if="isOwner"
          :value="member.role"
          class="rounded-md bg-hover px-2 py-1 text-sm outline-none"
          :aria-label="t('settings.space.roleOf', { name: member.name })"
          @change="setRole(member, $event)"
        >
          <option value="owner">{{ t('settings.space.role.owner') }}</option>
          <option value="editor">{{ t('settings.space.role.editor') }}</option>
          <option value="contributor">{{ t('settings.space.role.contributor') }}</option>
        </select>
        <span v-else class="text-xs text-ink-soft">{{ t(`settings.space.role.${member.role}`) }}</span>
        <button
          v-if="isOwner || member.userId === me"
          class="rounded-md p-1.5 text-ink-faint hover:bg-hover hover:text-ink disabled:opacity-30"
          :title="member.userId === me ? (workspace.spaces.length > 1 ? t('settings.space.leaveThisSpace') : t('settings.space.onlySpace')) : t('settings.space.removeFromSpace')"
          :disabled="member.userId === me && workspace.spaces.length <= 1"
          @click="remove(member)"
        >
          <AppIcon :fallback="member.userId === me ? 'ph:sign-out' : 'ph:x'" :size="14" />
        </button>
      </li>
    </ul>
    <form v-if="isOwner" class="mt-3 flex flex-wrap items-center gap-2" @submit.prevent="addMember">
      <input v-model="newUsername" class="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm outline-none focus:border-line-strong" :placeholder="t('settings.space.usernameToAdd')" autocapitalize="off" autocomplete="off" spellcheck="false" />
      <select v-model="newRole" class="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm outline-none">
        <option value="editor">{{ t('settings.space.role.editor') }}</option>
        <option value="contributor">{{ t('settings.space.role.contributor') }}</option>
        <option value="owner">{{ t('settings.space.role.owner') }}</option>
      </select>
      <button type="submit" :class="secondary" :disabled="!newUsername.trim()">{{ t('common.add') }}</button>
    </form>
    <p class="mt-2 text-xs text-ink-faint">
      {{ t('settings.space.membersHint') }}
    </p>
    <p v-if="membersError" :class="errorText" class="mt-2">{{ membersError }}</p>

    <div v-if="retention !== null" class="mt-6 flex flex-wrap items-center gap-3">
      <div class="min-w-0 flex-1 text-sm">
        <div class="font-medium">{{ t('settings.space.activityHistory') }}</div>
        <div class="text-xs text-ink-faint">{{ t('settings.space.activityHistoryHint') }}</div>
      </div>
      <select v-if="isOwner" :value="retention" class="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm outline-none" :aria-label="t('settings.space.keepActivityLabel')" @change="setRetention">
        <option v-for="days in RETENTION_CHOICES" :key="days" :value="days">{{ t('settings.space.keepDuration', { duration: retentionLabel(days).toLowerCase() }) }}</option>
      </select>
      <span v-else class="text-sm text-ink-soft">{{ t('settings.space.keptDuration', { duration: retentionLabel(retention).toLowerCase() }) }}</span>
    </div>

    <div class="mt-6 flex flex-wrap items-center gap-3">
      <div class="min-w-0 flex-1 text-sm">
        <div class="font-medium">{{ t('settings.space.exportTitle') }}</div>
        <div class="text-xs text-ink-faint">
          {{ t('settings.space.exportHint') }}
        </div>
        <label class="mt-1.5 flex items-center gap-1.5 text-xs text-ink-soft">
          <input v-model="exportMedia" type="checkbox" class="h-3.5 w-3.5 accent-[var(--color-accent)]" />
          {{ t('settings.space.exportWithMedia') }}
        </label>
      </div>
      <a :class="secondary" :href="exportUrl" download>{{ t('settings.space.exportBtn') }}</a>
    </div>

    <div v-if="isOwner" class="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 px-3 py-2.5 dark:border-red-900/60">
      <div class="min-w-0 flex-1 text-sm">
        <div class="font-medium">{{ t('settings.space.deleteHeading') }}</div>
        <div class="text-xs text-ink-faint">{{ workspace.spaces.length > 1 ? t('settings.space.deleteHint') : t('settings.space.onlySpaceDeleteHint') }}</div>
      </div>
      <button class="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:hover:bg-red-950" :disabled="workspace.spaces.length <= 1" @click="deleteSpace">
        {{ t('settings.space.deleteSpaceBtn') }}
      </button>
    </div>
  </SettingsSection>
</template>
