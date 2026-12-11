<script setup lang="ts">
// Link the user's Telegram account: the app shows a one-time code, the user sends it to the bot
// (or opens the t.me deep link, which sends it for them). The page polls until the link lands.
// Below, the chats the bot listens in: the server's first account changes them (allowing a chat
// the bot ignored lately, or one by its id), everyone else sees them. Under each chat, its links to
// spaces (made with /space in Telegram), which the same account renames or removes.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { authApi, type ChannelState, type TelegramChat, type TelegramTopic } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import { confirmDialog, promptDialog } from '../../lib/overlays.ts'
import AppIcon from '../AppIcon.vue'
import SettingsSection from './SettingsSection.vue'
import { errorText, field, primary, secondary } from './styles.ts'

const status = ref<{ linked: boolean; bot?: string } | null>(null)
const code = ref<{ code: string; expiresAt: string; bot?: string } | null>(null)
const error = ref('')
let timer: ReturnType<typeof setInterval> | undefined

const deepLink = computed(() => (code.value?.bot ? `https://t.me/${code.value.bot}?start=link-${code.value.code}` : ''))

const channels = ref<ChannelState['telegram'] | null>(null)
const newChat = ref('')
const savingChats = ref(false)

async function load() {
  try {
    status.value = await authApi.telegram()
  } catch (failure) {
    error.value = (failure as Error).message
  }
}
onMounted(load)
onMounted(async () => {
  channels.value = (await authApi.channels().catch(() => null))?.telegram ?? null
})

async function setChats(chats: TelegramChat[]) {
  savingChats.value = true
  error.value = ''
  try {
    channels.value = (await authApi.setTelegramChats(chats)).telegram
  } catch (failure) {
    error.value = (failure as Error).message
  } finally {
    savingChats.value = false
  }
}

const allowChat = (chat: TelegramChat) => setChats([...(channels.value?.allowedChats ?? []), { id: chat.id, ...(chat.title ? { title: chat.title } : {}) }])
const removeChat = (id: number) => setChats((channels.value?.allowedChats ?? []).filter((c) => c.id !== id))

async function addChat() {
  const id = Number(newChat.value.trim())
  if (!Number.isInteger(id) || id === 0) {
    error.value = t('settings.telegram.invalidChatId')
    return
  }
  await allowChat({ id })
  newChat.value = ''
}

async function anyChat() {
  const ok = await confirmDialog({
    title: t('settings.telegram.anyChatTitle'),
    message: t('settings.telegram.anyChatMessage'),
    confirmLabel: t('settings.telegram.anyChatAction'),
  })
  if (ok) await setChats([])
}

/** The list with one chat changed; links to spaces are only renamed or removed here. */
const changeChat = (id: number, change: (chat: TelegramChat) => TelegramChat) =>
  setChats((channels.value?.allowedChats ?? []).map((chat) => (chat.id === id ? change(chat) : chat)))
const unlinkChat = (id: number) => changeChat(id, ({ spaceId: _, spaceName: __, ...chat }) => chat)
const unlinkTopic = (id: number, threadId: number) =>
  changeChat(id, (chat) => ({ ...chat, topics: (chat.topics ?? []).filter((t) => t.threadId !== threadId) }))

async function renameTopic(id: number, topic: TelegramTopic) {
  const title = await promptDialog({ title: t('settings.telegram.renameTopic'), value: topic.title ?? '', placeholder: topicName(topic), optional: true })
  if (title === null) return
  await changeChat(id, (chat) => ({ ...chat, topics: (chat.topics ?? []).map((t) => (t.threadId === topic.threadId ? { ...t, title: title.trim() } : t)) }))
}

const topicName = (topic: TelegramTopic) => topic.title || t('settings.telegram.topic', { id: topic.threadId })
const spaceLabel = (link: { spaceName?: string }) => link.spaceName ?? t('settings.telegram.otherSpace')

const chatName = (chat: TelegramChat) => chat.title ?? (chat.id > 0 ? t('settings.telegram.privateChat') : t('settings.telegram.group'))

function stopPolling() {
  clearInterval(timer)
  timer = undefined
}
onBeforeUnmount(stopPolling)

async function start() {
  error.value = ''
  try {
    code.value = await authApi.telegramCode()
  } catch (failure) {
    error.value = (failure as Error).message
    return
  }
  stopPolling()
  timer = setInterval(async () => {
    if (code.value && Date.parse(code.value.expiresAt) <= Date.now()) {
      code.value = null
      stopPolling()
      return
    }
    await load()
    if (status.value?.linked) {
      code.value = null
      stopPolling()
    }
  }, 3000)
}

async function unlink() {
  const ok = await confirmDialog({
    title: t('settings.telegram.unlinkTitle'),
    message: t('settings.telegram.unlinkMessage'),
    confirmLabel: t('settings.telegram.unlink'),
    danger: true,
  })
  if (!ok) return
  try {
    await authApi.unlinkTelegram()
    await load()
  } catch (failure) {
    error.value = (failure as Error).message
  }
}
</script>

<template>
  <SettingsSection id="telegram" :title="t('settings.section.telegram')" :description="t('settings.telegram.description')">
    <template v-if="status">
      <div v-if="status.linked" class="flex flex-wrap items-center gap-3 text-sm">
        <span class="flex items-center gap-1.5"><AppIcon fallback="ph:check-circle" class="text-accent" /> {{ t('settings.telegram.linked') }}<template v-if="status.bot">{{ t('settings.telegram.linkedTo') }}<a :href="`https://t.me/${status.bot}`" target="_blank" rel="noopener" class="text-accent hover:underline">@{{ status.bot }}</a></template></span>
        <button :class="secondary" @click="unlink">{{ t('settings.telegram.unlink') }}</button>
      </div>
      <div v-else-if="code" class="rounded-xl border border-line bg-canvas p-3 text-sm">
        <p v-if="code.bot" class="mb-3">
          {{ t('settings.telegram.openBotBefore') }}<a :href="`https://t.me/${code.bot}`" target="_blank" rel="noopener" class="text-accent hover:underline">@{{ code.bot }}</a>{{ t('settings.telegram.openBotAfter') }}
        </p>
        <p v-else class="mb-3">{{ t('settings.telegram.sendToBot') }}</p>
        <code class="block rounded-md bg-surface px-3 py-2 font-mono text-base tracking-wider ring-1 ring-line">/link {{ code.code }}</code>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <a v-if="deepLink" :href="deepLink" target="_blank" rel="noopener" :class="primary" class="inline-flex items-center gap-1.5"><AppIcon fallback="ph:telegram-logo" /> {{ t('settings.telegram.openInTelegram') }}</a>
          <button :class="secondary" @click="code = null">{{ t('common.cancel') }}</button>
          <span class="text-xs text-ink-faint">{{ t('settings.telegram.codeHint') }}</span>
        </div>
      </div>
      <div v-else class="flex flex-wrap items-center gap-3 text-sm">
        <span class="text-ink-soft">{{ t('settings.telegram.notLinked') }}</span>
        <button :class="primary" @click="start">{{ t('settings.telegram.linkButton') }}</button>
        <span v-if="!status.bot" class="text-xs text-ink-faint">{{ t('settings.telegram.noBotHint') }}</span>
      </div>
    </template>
    <div v-if="channels?.running" class="mt-6" data-testid="telegram-chats">
      <h3 class="text-sm font-medium">{{ t('settings.telegram.chatsHeading') }}</h3>
      <p class="mt-1 text-sm text-ink-soft">
        <template v-if="channels.allowedChats.length">{{ t('settings.telegram.chatsRestricted') }}</template>
        <template v-else>{{ t('settings.telegram.chatsAny') }}</template>
        {{ t('settings.telegram.unlinkedIgnored') }}
      </p>
      <ul v-if="channels.allowedChats.length" class="mt-3 divide-y divide-line rounded-xl border border-line text-sm">
        <li v-for="chat in channels.allowedChats" :key="chat.id" class="px-3 py-2">
          <div class="flex items-center gap-3">
            <AppIcon :fallback="chat.id > 0 ? 'ph:user' : 'ph:users-three'" class="text-ink-soft" />
            <span class="min-w-0 flex-1 truncate">{{ chatName(chat) }} <span class="text-xs text-ink-faint">{{ chat.id }}</span></span>
            <button v-if="channels.manage" class="text-xs text-ink-soft hover:text-red-600" :disabled="savingChats" @click="removeChat(chat.id)">{{ t('common.remove') }}</button>
          </div>
          <ul v-if="chat.spaceId || chat.topics?.length" class="mt-1.5 space-y-1 pl-7 text-xs" data-testid="telegram-space-links">
            <li v-if="chat.spaceId" class="flex items-center gap-2">
              <AppIcon fallback="ph:arrow-elbow-down-right" :size="13" class="text-ink-faint" />
              <span class="min-w-0 flex-1 truncate text-ink-soft">{{ t('settings.telegram.wholeChat') }} → <span class="text-ink">{{ spaceLabel(chat) }}</span></span>
              <button v-if="channels.manage" class="text-ink-soft hover:text-red-600" :disabled="savingChats" @click="unlinkChat(chat.id)">{{ t('settings.telegram.unlinkSpace') }}</button>
            </li>
            <li v-for="topic in chat.topics" :key="topic.threadId" class="flex items-center gap-2">
              <AppIcon fallback="ph:hash" :size="13" class="text-ink-faint" />
              <span class="min-w-0 flex-1 truncate text-ink-soft">{{ topicName(topic) }} → <span class="text-ink">{{ spaceLabel(topic) }}</span></span>
              <template v-if="channels.manage">
                <button class="text-ink-soft hover:underline" :disabled="savingChats" @click="renameTopic(chat.id, topic)">{{ t('common.rename') }}</button>
                <button class="text-ink-soft hover:text-red-600" :disabled="savingChats" @click="unlinkTopic(chat.id, topic.threadId)">{{ t('settings.telegram.unlinkSpace') }}</button>
              </template>
            </li>
          </ul>
        </li>
      </ul>
      <p v-if="channels.allowedChats.length" class="mt-2 text-xs text-ink-faint">{{ t('settings.telegram.spaceHint') }}</p>
      <template v-if="channels.manage">
        <div v-if="channels.allowedChats.length && channels.ignoredChats?.length" class="mt-4">
          <h4 class="text-xs text-ink-faint">{{ t('settings.telegram.ignoredLately') }}</h4>
          <ul class="mt-1 divide-y divide-line rounded-xl border border-dashed border-line text-sm">
            <li v-for="chat in channels.ignoredChats" :key="chat.id" class="flex items-center gap-3 px-3 py-2">
              <AppIcon :fallback="chat.id > 0 ? 'ph:user' : 'ph:users-three'" class="text-ink-faint" />
              <span class="min-w-0 flex-1 truncate">{{ chatName(chat) }} <span class="text-xs text-ink-faint">{{ chat.id }}</span></span>
              <button :class="secondary" class="!py-1 text-xs" :disabled="savingChats" @click="allowChat(chat)">{{ t('settings.telegram.allow') }}</button>
            </li>
          </ul>
        </div>
        <form class="mt-4 flex flex-wrap items-center gap-2" @submit.prevent="addChat">
          <input v-model="newChat" :class="field" class="!mt-0 !w-56" inputmode="numeric" :placeholder="t('settings.telegram.chatIdPlaceholder')" :aria-label="t('settings.telegram.chatIdAria')" />
          <button :class="secondary" :disabled="!newChat.trim() || savingChats">{{ channels.allowedChats.length ? t('settings.telegram.addChat') : t('settings.telegram.listenOnlyThis') }}</button>
          <button v-if="channels.allowedChats.length" type="button" class="text-xs text-ink-soft hover:underline" :disabled="savingChats" @click="anyChat">{{ t('settings.telegram.anyChatAction') }}</button>
        </form>
        <p class="mt-2 text-xs text-ink-faint">{{ t('settings.telegram.chatIdHint') }}</p>
      </template>
      <p v-else class="mt-2 text-xs text-ink-faint">{{ t('settings.telegram.adminOnlyChats') }}</p>
    </div>
    <p v-if="error" :class="errorText" class="mt-2">{{ error }}</p>
  </SettingsSection>
</template>
