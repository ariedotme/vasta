// Contributors (contributors.ts): they read a space, comment, and change only the properties a type
// opens to them. Every other write is refused by the server's store, whichever way it comes.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { describe, expect, it, vi } from 'vitest'
import {
  ASSIGNEE_PROPERTY_ID,
  SYNC_PROTOCOL,
  WriteRefused,
  addComment,
  builtinTypeId,
  commentsOf,
  contributorWriteProblem,
  createBuiltinTypes,
  newObject,
  type Doc,
  type ObjectRecord,
  type ObjectType,
} from '@vasta/core'
import { mediaKey } from '@vasta/core/media'
import { NodeMediaStore } from '@vasta/core/media-node'
import { NodeStore } from '@vasta/core/node'
import { Y, writeContent, type JsonDoc } from '@vasta/editor-schema/yjs'
import { runAs } from '../src/actor.ts'
import { createApp } from '../src/app.ts'
import { CaptureService } from '../src/capture.ts'
import { ChangeFeed } from '../src/events.ts'
import { TelegramBot, type TelegramMessage } from '../src/telegram.ts'
import { asUser, paragraphs } from './helpers.ts'

const AT = '2026-12-11T12:00:00.000Z'
const json = (body: unknown, method = 'POST') => ({ method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const select = (id: string) => ({ kind: 'select' as const, value: [id] })

function setup() {
  const store = new NodeStore(':memory:')
  for (const [id, name] of [['s', 'Team'], ['own', 'Mine']] as const) {
    store.putSpace({ id, name, sidebar: [], createdAt: AT })
    for (const type of createBuiltinTypes(id, AT)) store.putType(type)
  }
  // Tasks open Status to contributors, and Due only where they are the assignee.
  const taskType = store.getType(builtinTypeId('s', 'task'))!
  store.putType({
    ...taskType,
    properties: taskType.properties.map((p) => (p.id === 'status' ? { ...p, contributors: 'edit' as const } : p.id === 'due' ? { ...p, contributors: 'assigned' as const } : p)),
  })
  const media = new NodeMediaStore(mkdtempSync(path.join(tmpdir(), 'vasta-contributors-')))
  const feed = new ChangeFeed()
  const app = createApp({ store, media, feed, now: () => AT })
  const arie = asUser(app, store, { username: 'arie', spaces: ['s', 'own'] })
  const intern = asUser(app, store, { username: 'intern', spaces: ['s'], role: 'contributor' })
  store.putMember({ spaceId: 'own', userId: intern.user.id, role: 'owner', createdAt: AT })
  const task = (id: string, props: ObjectRecord['props'] = {}) =>
    store.putObject({
      ...newObject(store.getType(builtinTypeId('s', 'task'))!, { title: `Task ${id}`, props: { status: select('todo'), ...props }, content: { body: paragraphs('Steps') as Doc } }, id, AT),
    })
  const mine = task('mine', { [ASSIGNEE_PROPERTY_ID]: { kind: 'person', value: [intern.user.id] } })
  const theirs = task('theirs')
  return { store, app, media, feed, arie, intern, mine, theirs }
}

describe('contributors', () => {
  it('decide in core what a write may change', () => {
    const { store, intern, mine, theirs } = setup()
    const type = store.getType(mine.typeId) as ObjectType
    const me = intern.user.id
    const problem = (before: ObjectRecord | undefined, after: ObjectRecord, text = false) => contributorWriteProblem(before, after, type, me, text)
    expect(problem(mine, { ...mine, props: { ...mine.props, status: select('done') } })).toBeUndefined()
    expect(problem(mine, { ...mine, props: { ...mine.props, due: { kind: 'date', value: { start: '2026-12-12', resolution: 'day' } } } })).toBeUndefined()
    expect(problem(theirs, { ...theirs, props: { ...theirs.props, due: { kind: 'date', value: { start: '2026-12-12', resolution: 'day' } } } })).toBe('contributors can change Due only where they are an assignee')
    expect(problem(mine, { ...mine, props: { ...mine.props, priority: select('high') } })).toBe('contributors cannot change Priority')
    expect(problem(mine, { ...mine, title: 'Renamed' })).toBe('contributors cannot change the title')
    expect(problem(mine, { ...mine, tagIds: ['t'] })).toBe('contributors cannot change tags')
    expect(problem(mine, { ...mine, coverUrl: '/media/x' })).toBe('contributors cannot change the cover')
    expect(problem(mine, { ...mine, deletedAt: AT })).toBe('contributors cannot move objects to or from the trash')
    expect(problem(mine, mine, true)).toBe('contributors cannot change the text')
    expect(problem(undefined, mine)).toBe('contributors cannot create objects')
    // Comments are checked apart (their authorship); updatedAt is not a field.
    const commented = structuredClone(mine)
    addComment(commented, me, 'Done?', AT)
    expect(problem(mine, { ...commented, updatedAt: '2026-12-11T13:00:00.000Z' })).toBeUndefined()
  })

  it('change flagged properties and comment over the HTTP API, and nothing else', async () => {
    const { store, intern, mine, theirs } = setup()
    const get = (id: string) => store.getObject(id)!
    const put = (object: ObjectRecord) => intern.request(`/api/objects/${object.id}`, json(object, 'PUT'))

    // Allowed: a flagged property, Due on a task assigned to them, a comment of theirs.
    expect((await put({ ...get(mine.id), props: { ...get(mine.id).props, status: select('done') } })).status).toBe(200)
    expect(get(mine.id).props.status).toEqual(select('done'))
    expect((await put({ ...get(mine.id), props: { ...get(mine.id).props, due: { kind: 'date', value: { start: '2026-12-12', resolution: 'day' } } } })).status).toBe(200)
    const commented = get(theirs.id)
    addComment(commented, intern.user.id, 'Started on it', AT)
    expect((await put(commented)).status).toBe(200)
    expect(commentsOf(get(theirs.id)).map((c) => c.text)).toEqual(['Started on it'])

    // Refused, with nothing written: the rest of the object, Due where not assigned, the text.
    const refused = async (object: ObjectRecord, error: string) => {
      const response = await put(object)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error })
    }
    await refused({ ...get(mine.id), title: 'Renamed' }, 'contributors cannot change the title')
    await refused({ ...get(mine.id), props: { ...get(mine.id).props, status: select('todo'), priority: select('high') } }, 'contributors cannot change Priority')
    await refused({ ...get(theirs.id), props: { ...get(theirs.id).props, due: { kind: 'date', value: { start: '2026-12-12', resolution: 'day' } } } }, 'contributors can change Due only where they are an assignee')
    await refused({ ...get(mine.id), content: { body: paragraphs('Rewritten') as Doc } }, 'contributors cannot change the text')
    expect(get(mine.id)).toMatchObject({ title: 'Task mine', props: { status: select('done') } })

    // Making, trashing and deleting objects; types, the space, calendars and files.
    expect((await intern.request('/api/objects', json({ typeId: builtinTypeId('s', 'task'), title: 'New' }))).status).toBe(403)
    expect((await intern.request(`/api/objects/${mine.id}`, { method: 'DELETE' })).status).toBe(403)
    expect(get(mine.id).deletedAt).toBeUndefined()
    const taskType = store.getType(builtinTypeId('s', 'task'))!
    expect((await intern.request(`/api/types/${taskType.id}`, json({ ...taskType, name: 'Chore' }, 'PUT'))).status).toBe(403)
    expect((await intern.request('/api/types', json({ spaceId: 's', name: 'Idea', pluralName: 'Ideas' }))).status).toBe(403)
    expect((await intern.request('/api/spaces/s', json({ name: 'Mine now' }, 'PUT'))).status).toBe(403)
    expect(store.getSpace('s')!.name).toBe('Team')
    expect((await intern.request('/api/spaces/s/calendar-sources', json({ name: 'Holidays', url: 'https://calendar.example/h.ics' }))).status).toBe(403)
    expect(store.listCalendarSources('s')).toEqual([])
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'notes.txt', { type: 'text/plain' }))
    const upload = await intern.request('/api/spaces/s/files', { method: 'POST', body: form })
    expect(upload.status).toBe(403)
    expect(await upload.json()).toEqual({ error: 'contributors cannot upload files' })
    expect((await intern.request('/api/spaces/s/trash', { method: 'DELETE' })).status).toBe(403)

    // In a space of their own they are its owner, and write as usual.
    expect((await intern.request('/api/objects', json({ typeId: builtinTypeId('own', 'task'), title: 'Mine' }))).status).toBe(201)
  })

  it('have a sync push refused change by change', async () => {
    const { store, intern, mine } = setup()
    // Strictly after setup()'s HLCs even when both run in the same millisecond.
    const hlc = `${new Date(Date.now() + 1000).toISOString()}-0000-device-intern`
    // A text change as a device makes it: a Yjs update over the server's document.
    const yjsText = () => {
      const ydoc = store.loadText(mine.id)!
      const vector = Y.encodeStateVector(ydoc)
      writeContent(ydoc, { body: paragraphs('Rewritten') as JsonDoc }, undefined, ['body'])
      return Buffer.from(Y.encodeStateAsUpdate(ydoc, vector)).toString('base64')
    }
    const pushed = (await (
      await intern.request('/api/sync/push', json({
        protocol: SYNC_PROTOCOL,
        changes: [
          { table: 'objects', id: mine.id, fields: { 'props.status': { value: select('doing'), hlc } } },
          { table: 'objects', id: mine.id, fields: { title: { value: 'Renamed', hlc } } },
          { table: 'objects', id: mine.id, text: yjsText() },
          { table: 'objects', id: 'new', spaceId: 's', fields: { typeId: { value: builtinTypeId('s', 'task'), hlc }, title: { value: 'New', hlc } } },
          { table: 'types', id: builtinTypeId('s', 'task'), fields: { name: { value: 'Chore', hlc } } },
          { table: 'spaces', id: 's', fields: { sidebar: { value: [], hlc } } },
        ],
      }))
    ).json()) as { changes: { error?: string }[] }
    expect(pushed.changes.map((c) => c.error)).toEqual([
      undefined,
      'contributors cannot change the title',
      'contributors cannot change the text',
      'contributors cannot create objects',
      'contributors cannot change types or their views',
      'contributors cannot change the space or its sidebar',
    ])
    expect(store.getObject(mine.id)).toMatchObject({ title: 'Task mine', props: { status: select('doing') } })
    expect(store.getObject('new')).toBeUndefined()
    expect(store.getType(builtinTypeId('s', 'task'))!.name).toBe('Task')
  })

  it('have an agent of theirs held to the same', async () => {
    const { store, app, intern, mine } = setup()
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://vasta.test/mcp'), {
        fetch: async (url, init) => {
          const headers = new Headers(init?.headers)
          headers.set('authorization', `Bearer ${intern.secret}`)
          return app.request(url.toString(), { ...init, headers })
        },
      })
    )
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
      if (result.isError) throw new Error(result.content[0]!.text)
      return JSON.parse(result.content[0]!.text)
    }
    expect(await call('update_object', { id: mine.id, properties: { Status: 'Done' } })).toMatchObject({ properties: { Status: 'Done' } })
    await expect(call('update_object', { id: mine.id, title: 'Renamed' })).rejects.toThrow('contributors cannot change the title')
    await expect(call('update_object', { id: mine.id, properties: { Priority: 'High' } })).rejects.toThrow('contributors cannot change Priority')
    await expect(call('update_object', { id: mine.id, markdown: 'more' })).rejects.toThrow('contributors cannot change the text')
    await expect(call('create_object', { type: 'Task', title: 'New', space: 's' })).rejects.toThrow('contributors cannot create objects')
    await expect(call('trash_object', { id: mine.id })).rejects.toThrow('contributors cannot move objects to or from the trash')
    expect(store.getObject(mine.id)).toMatchObject({ title: 'Task mine', props: { status: select('done') } })
    await client.close()
  })

  it('cannot capture into the space, from the app or Telegram', async () => {
    const { store, media, feed, intern } = setup()
    const response = await intern.request('/api/spaces/s/captures', json({ text: 'an idea' }))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'contributors cannot create objects' })

    // A Telegram message captured as them into the team's space: refused, and the bot says so.
    const capture = new CaptureService({ store, media, feed, now: () => AT, timeZone: 'UTC', defaultSpaceId: 's', actor: intern.user.id })
    const replies: string[] = []
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string }
      if (String(input).endsWith('/sendMessage') && body.text) replies.push(body.text)
      return Response.json({ ok: true, result: true })
    }) as typeof globalThis.fetch
    const bot = new TelegramBot({ token: 't', captureFor: () => capture, store, fetch, log: { info() {}, warn() {}, error() {} } })
    const message = (text: string): TelegramMessage => ({ message_id: 1, date: 0, chat: { id: 42, type: 'private' }, from: { id: 7, first_name: 'Intern' }, text })
    await bot.handle(message('an idea'))
    await bot.handle(message('/task Water the plants'))
    expect(replies).toEqual(['Not saved: contributors cannot create objects', 'Not saved: contributors cannot create objects'])
    expect(store.listObjects(builtinTypeId('s', 'task')).map((t) => t.title).sort()).toEqual(['Task mine', 'Task theirs'])
    expect(store.listObjects(builtinTypeId('s', 'daily-note'))).toEqual([])
  })

  it('are not held back by the server’s own writes, nor by writes in their name in other spaces', () => {
    const { store, intern, mine } = setup()
    // A write nobody made (a job, an import) is not a contributor's.
    store.putObject({ ...store.getObject(mine.id)!, title: 'Renamed by a job' })
    expect(store.getObject(mine.id)!.title).toBe('Renamed by a job')
    expect(() => runAs(intern.user.id, () => store.putObject({ ...store.getObject(mine.id)!, title: 'No' }))).toThrow(WriteRefused)
    runAs(intern.user.id, () => store.putSpace({ ...store.getSpace('own')!, name: 'My notes' }))
    expect(store.getSpace('own')!.name).toBe('My notes')
  })

  it('are refused before the server fetches pages, syncs feeds or stores files for them', async () => {
    const { store, app, media, intern } = setup()
    const fetched = vi.spyOn(globalThis, 'fetch')
    try {
      const refusal = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error]
      const weblink = store.putObject(newObject(store.getType(builtinTypeId('s', 'weblink'))!, { title: 'A page', props: {} }, 'link', AT))
      const weblinks = 'contributors cannot save or refresh weblinks'
      expect(await refusal(await intern.request('/api/spaces/s/weblinks', json({ url: 'https://example.com/a' })))).toEqual([403, weblinks])
      expect(await refusal(await intern.request(`/api/objects/${weblink.id}/weblink`, json({ url: 'https://example.com/b' }, 'PUT')))).toEqual([403, weblinks])
      expect(await refusal(await intern.request(`/api/objects/${weblink.id}/refresh-link`, { method: 'POST' }))).toEqual([403, weblinks])
      expect(await refusal(await intern.request(`/api/objects/${weblink.id}/readable`, { method: 'POST' }))).toEqual([403, weblinks])

      store.putCalendarSource({ id: 'holidays', spaceId: 's', name: 'Holidays', url: 'https://calendar.example/h.ics', enabled: true, createdAt: AT })
      expect(await refusal(await intern.request('/api/calendar-sources/holidays/sync', { method: 'POST' }))).toEqual([403, 'contributors cannot sync calendar subscriptions'])
      expect(fetched).not.toHaveBeenCalled()

      // Files for an import: refused for the space they are for, and without one for someone who
      // is a contributor in every space they have. The intern owns a space of their own, so may.
      const data = new Uint8Array([4, 5, 6])
      const key = mediaKey(data, 'photo.png')
      const putFile = (who: typeof intern, query = '') => who.request(`/api/import/media/${key}${query}`, { method: 'PUT', body: data })
      expect(await refusal(await putFile(intern, '?space=s'))).toEqual([403, 'contributors cannot upload files'])
      const guest = asUser(app, store, { username: 'guest', spaces: ['s'], role: 'contributor' })
      expect(await refusal(await putFile(guest))).toEqual([403, 'contributors cannot upload files'])
      expect(await media.has(key)).toBe(false)
      expect((await putFile(intern)).status).toBe(204)
      expect(await media.has(key)).toBe(true)
      expect(await refusal(await intern.request('/api/spaces/s/import/capacities', json({ markdown: {}, media: {} })))).toEqual([403, 'contributors cannot import notes'])
    } finally {
      fetched.mockRestore()
    }
  })

  it('cannot move an object into a space where they are a contributor', () => {
    const { store, intern } = setup()
    // The intern owns "own" and is a contributor in "s".
    const page = runAs(intern.user.id, () => store.putObject(newObject(store.getType(builtinTypeId('own', 'page'))!, { title: 'Draft', props: {} }, 'draft', AT)))
    expect(() => runAs(intern.user.id, () => store.putObject({ ...page, spaceId: 's', typeId: builtinTypeId('s', 'page') }))).toThrow('contributors cannot move objects into this space')
    expect(store.getObject(page.id)!.spaceId).toBe('own')
  })

  it('are a role owners can give, by API and invite', async () => {
    const { store, arie } = setup()
    const ana = asUser({ request: () => new Response() }, store, { username: 'ana', spaces: [] })
    expect((await arie.request('/api/spaces/s/members', json({ username: 'ana', role: 'contributor' }))).status).toBe(201)
    expect(store.memberRole('s', ana.user.id)).toBe('contributor')
    expect((await arie.request(`/api/spaces/s/members/${ana.user.id}`, json({ role: 'editor' }, 'PUT'))).status).toBe(200)
    expect(store.memberRole('s', ana.user.id)).toBe('editor')
    expect((await arie.request(`/api/spaces/s/members/${ana.user.id}`, json({ role: 'contributor' }, 'PUT'))).status).toBe(200)
    expect(store.memberRole('s', ana.user.id)).toBe('contributor')
    const invite = (await (await arie.request('/api/auth/invites', json({ spaceId: 's', role: 'contributor' }))).json()) as { invite: { role: string } }
    expect(invite.invite.role).toBe('contributor')
  })
})
