// Settings of the capture channels the server runs, kept in the database (meta) so the app can
// change them: the chats the Telegram bot listens in, and the chats it ignored lately (so one can
// be allowed with a click). TELEGRAM_ALLOWED_CHAT_IDS is only the first value: it seeds the list
// once, and Settings › Telegram changes it from then on. A chat in the list, or a forum topic in
// it, can be linked to a space (`/space <name>` in Telegram): what members of that space send there
// is captured into it rather than into their capture space.
import type { Id } from '@vasta/core'
import type { NodeStore } from '@vasta/core/node'

/** A forum topic of a chat, linked to a space. */
export interface TelegramTopic {
  /** Telegram's message_thread_id. */
  threadId: number
  /** The topic's name when the bot saw it being created, or one given in Settings. */
  title?: string
  spaceId: Id
}

export interface TelegramChat {
  id: number
  /** The group's title, or the person's name in a private chat, when the bot has seen it. */
  title?: string
  /** Captures in this chat go to this space (a topic's own space wins). */
  spaceId?: Id
  topics?: TelegramTopic[]
}

export interface IgnoredChat extends TelegramChat {
  /** When the bot last ignored a message there. */
  at: string
}

const ALLOWED_KEY = 'telegram.allowedChats'
const IGNORED_KEY = 'telegram.ignoredChats'
const IGNORED_KEPT = 10

export class ChannelSettings {
  private readonly store: NodeStore

  constructor(store: NodeStore) {
    this.store = store
  }

  /** Use the env list when the app never set one. */
  seedAllowedChats(ids: number[]) {
    if (this.store.getMeta(ALLOWED_KEY) === undefined && ids.length) this.setAllowedChats(ids.map((id) => ({ id })))
  }

  /** The chats the bot listens in; empty: any chat a linked account writes in. */
  allowedChats(): TelegramChat[] {
    return read<TelegramChat[]>(this.store.getMeta(ALLOWED_KEY)) ?? []
  }

  setAllowedChats(chats: TelegramChat[]) {
    const seen = new Set<number>()
    const clean = chats.flatMap((chat) => {
      const id = Number(chat.id)
      if (!Number.isInteger(id) || id === 0 || seen.has(id)) return []
      seen.add(id)
      const title = cleanTitle(chat.title)
      const spaceId = cleanId(chat.spaceId)
      const topics = cleanTopics(chat.topics)
      return [{ id, ...(title ? { title } : {}), ...(spaceId ? { spaceId } : {}), ...(topics.length ? { topics } : {}) }]
    })
    this.store.setMeta(ALLOWED_KEY, JSON.stringify(clean))
    // An allowed chat is not "ignored" any more.
    this.store.setMeta(IGNORED_KEY, JSON.stringify(this.ignoredChats().filter((c) => !seen.has(c.id))))
    return clean
  }

  /** The space a chat, or a topic of it, is linked to; undefined when neither is. */
  linkedSpace(chatId: number, threadId?: number): Id | undefined {
    const chat = this.allowedChats().find((c) => c.id === chatId)
    const topic = threadId === undefined ? undefined : chat?.topics?.find((t) => t.threadId === threadId)
    return topic?.spaceId ?? chat?.spaceId
  }

  /**
   * Link a listed chat, or one of its topics, to a space (null unlinks). False when the chat is
   * not in the list.
   */
  linkSpace(chatId: number, link: { threadId?: number; title?: string; chatTitle?: string; spaceId: Id | null }): boolean {
    const chats = this.allowedChats()
    const chat = chats.find((c) => c.id === chatId)
    if (!chat) return false
    // A chat listed by its id alone gets its title, to show next to the link.
    if (!chat.title && link.chatTitle) chat.title = link.chatTitle
    if (link.threadId === undefined) {
      if (link.spaceId) chat.spaceId = link.spaceId
      else delete chat.spaceId
    } else {
      const rest = (chat.topics ?? []).filter((t) => t.threadId !== link.threadId)
      const old = chat.topics?.find((t) => t.threadId === link.threadId)
      const title = link.title ?? old?.title
      chat.topics = link.spaceId ? [...rest, { threadId: link.threadId, ...(title ? { title } : {}), spaceId: link.spaceId }] : rest
    }
    this.setAllowedChats(chats)
    return true
  }

  /** Chats whose messages the bot ignored because they are not in the list, latest first. */
  ignoredChats(): IgnoredChat[] {
    return read<IgnoredChat[]>(this.store.getMeta(IGNORED_KEY)) ?? []
  }

  noteIgnoredChat(chat: TelegramChat, at: string) {
    const rest = this.ignoredChats().filter((c) => c.id !== chat.id)
    this.store.setMeta(IGNORED_KEY, JSON.stringify([{ ...chat, at }, ...rest].slice(0, IGNORED_KEPT)))
  }
}

const cleanTitle = (title: unknown) => (typeof title === 'string' ? title.trim().slice(0, 200) : '')
const cleanId = (id: unknown) => (typeof id === 'string' && id.trim() ? id.trim() : undefined)

function cleanTopics(topics: unknown): TelegramTopic[] {
  if (!Array.isArray(topics)) return []
  const seen = new Set<number>()
  return topics.flatMap((topic: Partial<TelegramTopic>) => {
    const threadId = Number(topic?.threadId)
    const spaceId = cleanId(topic?.spaceId)
    if (!Number.isInteger(threadId) || threadId <= 0 || seen.has(threadId) || !spaceId) return []
    seen.add(threadId)
    const title = cleanTitle(topic.title)
    return [{ threadId, ...(title ? { title } : {}), spaceId }]
  })
}

function read<T>(value: string | undefined): T | undefined {
  if (!value) return undefined
  try {
    return JSON.parse(value) as T
  } catch {
    return undefined
  }
}
