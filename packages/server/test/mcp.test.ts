import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { describe, expect, it } from 'vitest'
import { createBuiltinTypes, newObject, newType, setNutritionEnabled, type ObjectType } from '@vasta/core'
import { NodeMediaStore } from '@vasta/core/media-node'
import { NodeStore } from '@vasta/core/node'
import { createApp } from '../src/app.ts'
import { CaptureService } from '../src/capture.ts'
import { ChangeFeed, type ChangeEvent } from '../src/events.ts'
import { asUser } from './helpers.ts'

const AT = '2026-10-19T15:00:00.000Z'

async function setup() {
  const store = new NodeStore(':memory:')
  for (const [id, name] of [['s', 'Notes'], ['x', 'Not mine']] as const) {
    store.putSpace({ id, name, sidebar: [], createdAt: AT })
    for (const type of createBuiltinTypes(id, AT)) store.putType(type)
  }
  const book: ObjectType = {
    ...newType('s', { name: 'Book', pluralName: 'Books' }, 'book', AT),
    properties: [
      { id: 'body', kind: 'rich-text', name: 'Notes' },
      { id: 'author', kind: 'relation', name: 'Author', targetTypeIds: [], multiple: false },
      { id: 'rating', kind: 'number', name: 'Rating' },
      { id: 'genre', kind: 'select', name: 'Genre', multiple: false, options: [{ id: 'g1', label: 'Sci-fi' }] },
      { id: 'started', kind: 'date', name: 'Started' },
    ],
  }
  store.putType(book)
  const media = new NodeMediaStore(mkdtempSync(path.join(tmpdir(), 'vasta-mcp-')))
  const feed = new ChangeFeed()
  const events: ChangeEvent[] = []
  feed.subscribe((e) => events.push(e))
  const capture = new CaptureService({ store, media, feed, now: () => AT, timeZone: 'America/Sao_Paulo' })
  const app = createApp({ store, media, feed, capture, now: () => AT, webUrl: 'https://notes.example' })
  const arie = asUser(app, store, { username: 'arie', spaces: ['s'] })
  const connect = async (secret?: string) => {
    const client = new Client({ name: 'test', version: '1' })
    const transport = new StreamableHTTPClientTransport(new URL('http://vasta.test/mcp'), {
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers)
        if (secret) headers.set('authorization', `Bearer ${secret}`)
        return app.request(url.toString(), { ...init, headers })
      },
    })
    await client.connect(transport)
    return client
  }
  const client = await connect(arie.secret)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
    if (result.isError) throw new Error(result.content[0]!.text)
    return JSON.parse(result.content[0]!.text)
  }
  return { store, app, events, connect, call, client }
}

describe('MCP endpoint', () => {
  it('reads existing aliases, replaces them for search and clears them only when asked', async () => {
    const { call, store } = await setup()
    const { id } = await call('create_object', { type: 'Page', title: 'Plan' })
    store.putObject({ ...store.getObject(id)!, aliases: ['Roadmap'] })
    expect((await call('get_object', { id })).aliases).toEqual(['Roadmap'])
    expect((await call('update_object', { id, title: 'New plan' })).aliases).toEqual(['Roadmap'])

    const updated = await call('update_object', { id, aliases: [' Milestones ', '年度, 计划', 'Milestones'] })
    expect(updated.aliases).toEqual(['Milestones', '年度, 计划'])
    expect((await call('get_object', { id })).aliases).toEqual(updated.aliases)
    expect((await call('search', { query: 'Milestones' })).map((o: { id: string }) => o.id)).toEqual([id])
    expect(await call('search', { query: 'Roadmap' })).toEqual([])

    for (const aliases of ['title', [false], ['One', ' '], null]) {
      await expect(call('update_object', { id, title: 'Invalid', aliases })).rejects.toThrow()
    }
    expect(store.getObject(id)).toMatchObject({ title: 'New plan', aliases: updated.aliases })
    expect((await call('update_object', { id, aliases: [] })).aliases).toEqual([])
    expect(store.getObject(id)!.aliases).toEqual([])
    expect(await call('search', { query: 'Milestones' })).toEqual([])
  })

  it('assigns tasks to members by username and finds what is assigned to the user', async () => {
    const { store, app, call } = await setup()
    const ana = asUser(app, store, { username: 'ana', spaces: ['s'] })
    store.putUser({ ...store.getUser(ana.user.id)!, name: 'Ana Lima' })
    const types = await call('list_types', { full: true })
    expect(types.find((t: { name: string }) => t.name === 'Task').properties.find((p: { name: string }) => p.name === 'Assignee')).toEqual({ id: 'assignee', name: 'Assignee', kind: 'person', multiple: false })
    const forAna = await call('create_object', { type: 'Task', title: 'Water the plants', properties: { Assignee: 'ana' } })
    await call('create_object', { type: 'Task', title: 'Pay the bills', properties: { Assignee: 'me' } })
    expect(await call('get_object', { id: forAna.id })).toMatchObject({ properties: { Assignee: 'Ana Lima (ana)' }, createdBy: 'arie (arie)', updatedBy: 'arie (arie)' })
    const mine = await call('query', { types: ['Task'], where: [{ field: 'Assignee', operator: 'contains', value: 'me' }] })
    expect(mine.objects.map((o: { title: string }) => o.title)).toEqual(['Pay the bills'])
    const anas = await call('query', { types: ['Task'], where: [{ field: 'Assignee', operator: 'contains', value: 'Ana Lima' }] })
    expect(anas.objects.map((o: { title: string }) => o.title)).toEqual(['Water the plants'])
    await expect(call('create_object', { type: 'Task', title: 'Nope', properties: { Assignee: 'bob' } })).rejects.toThrow('Assignee')
    await call('add_comment', { id: forAna.id, text: 'Before Friday, @ana' })
    expect((await call('get_object', { id: forAna.id })).comments).toEqual([{ by: 'arie (arie)', at: expect.any(String), text: 'Before Friday, @ana' }])
    await expect(call('add_comment', { id: forAna.id, text: '  ' })).rejects.toThrow('needs text')
  })

  it('makes a repeating task set to done due next time', async () => {
    const { store, call } = await setup()
    const type = store.listTypes('s').find((t) => t.system === 'task')!
    const bins = store.putObject(newObject(type, { title: 'Bins', props: { status: { kind: 'select', value: ['todo'] }, due: { kind: 'date', value: { start: '2026-11-02T00:00:00.000Z', resolution: 'day', rrule: 'FREQ=WEEKLY' } } } }, 'bins', AT))
    await call('update_object', { id: bins.id, properties: { Status: 'Done' } })
    expect(store.getObject(bins.id)!.props).toMatchObject({ status: { value: ['todo'] }, due: { value: { start: '2026-11-09T00:00:00.000Z' } } })
  })

  it('offers the tools, limited to the token user’s spaces', async () => {
    const { client, call } = await setup()
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(['add_comment', 'capture', 'create_object', 'create_type', 'delete_food_entry', 'edit_board', 'get_board', 'get_daily_note', 'get_object', 'list_habits', 'list_inbox', 'list_spaces', 'list_templates', 'list_types', 'log_food', 'log_habit', 'nutrition_day', 'query', 'recall', 'restore_object', 'save_food', 'search', 'set_agent_context', 'set_pinned', 'trash_object', 'update_object', 'update_type', 'write_daily_note'])
    expect(await call('list_spaces')).toEqual([{ id: 's', name: 'Notes', default: true }])
    const types = await call('list_types', { full: true })
    expect(types.find((t: { name: string }) => t.name === 'Book').properties.find((p: { name: string }) => p.name === 'Genre')).toEqual({ id: 'genre', name: 'Genre', kind: 'select', multiple: false, options: ['Sci-fi'] })
    await expect(call('list_types', { space: 'Not mine' })).rejects.toThrow('unknown space')
  })

  it('lists types with their properties by name, and in full for one type or when asked', async () => {
    const { store, call, client } = await setup()
    const book = store.listTypes('s').find((t) => t.name === 'Book')!
    store.putType({ ...book, description: 'One per edition.', properties: book.properties.map((p) => (p.id === 'author' ? { ...p, required: true } : p)) })
    const brief = await call('list_types')
    expect(brief.length).toBeGreaterThan(1)
    expect(brief.find((t: { id: string }) => t.id === 'book')).toEqual({ id: 'book', name: 'Book', plural: 'Books', description: 'One per edition.', objects: 0, properties: ['Notes', 'Author', 'Rating', 'Genre', 'Started'], required: ['Author'] })
    const full = await call('list_types', { full: true })
    expect(full.map((t: { id: string }) => t.id)).toEqual(brief.map((t: { id: string }) => t.id))
    const one = await call('list_types', { type: 'books' })
    expect(one).toEqual([full.find((t: { id: string }) => t.id === 'book')])
    expect(one[0].properties).toContainEqual({ id: 'genre', name: 'Genre', kind: 'select', multiple: false, options: ['Sci-fi'] })
    expect(await call('list_types', { type: 'book' })).toEqual(one)
    expect((await call('list_types', { type: 'Book', full: false }))[0].properties).toContain('Genre')
    await expect(call('list_types', { type: 'Movie' })).rejects.toThrow('unknown type "Movie"')
    // Answers come without indentation.
    const raw = (await client.callTool({ name: 'list_types', arguments: {} })) as { content: { text: string }[] }
    expect(raw.content[0]!.text).toBe(JSON.stringify(brief))
  })

  it('creates and reads objects with properties and Markdown text', async () => {
    const { call, store, events } = await setup()
    const created = await call('create_object', {
      type: 'books',
      title: 'Dune',
      properties: { author: 'Frank Herbert', rating: 5, Genre: 'Sci-fi', started: '2026-10-01' },
      markdown: '# Thoughts\n\nThe spice **must** flow.\n\n- [ ] finish it',
    })
    expect(created).toMatchObject({
      title: 'Dune',
      type: 'Book',
      space: 'Notes',
      url: `https://notes.example/o/${created.id}`,
      properties: { Author: [{ title: 'Frank Herbert' }], Rating: 5, Genre: 'Sci-fi', Started: '2026-10-01' },
      text: { Notes: '# Thoughts\n\nThe spice **must** flow.\n\n- [ ] finish it' },
    })
    // The author did not exist: a page was made for them, and it links back.
    const author = await call('get_object', { id: created.properties.Author[0].id })
    expect(author).toMatchObject({ title: 'Frank Herbert', type: 'Page', backlinks: [{ id: created.id, title: 'Dune', kind: 'relation' }] })
    // Named on the other side, the link back carries that name.
    const book = store.getType(store.getObject(created.id)!.typeId)!
    store.putType({ ...book, properties: book.properties.map((p) => (p.id === 'author' && p.kind === 'relation' ? { ...p, reverseName: 'Wrote' } : p)) })
    expect((await call('get_object', { id: author.id })).backlinks).toEqual([{ id: created.id, title: 'Dune', kind: 'relation', as: 'Wrote' }])
    expect((await call('list_types', { full: true })).find((t: { name: string }) => t.name === 'Book').properties.find((p: { id: string }) => p.id === 'author')).toMatchObject({ reverseName: 'Wrote' })
    expect(store.getObject(created.id)!.content.body!.content[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } })
    expect(events.filter((e) => e.kind === 'object').map((e) => (e as { id: string }).id)).toEqual(expect.arrayContaining([created.id, author.id]))
    expect((await call('search', { query: 'spice' })).map((o: { id: string }) => o.id)).toEqual([created.id])
    await expect(call('create_object', { type: 'Book', properties: { pages: 3 } })).rejects.toThrow('pages: no such property')
    await expect(call('create_object', { type: 'Movie' })).rejects.toThrow('unknown type "Movie"')
  })

  it('appends to, prepends to and replaces text, and changes properties', async () => {
    const { call } = await setup()
    const { id } = await call('create_object', { type: 'Page', title: 'Plan', markdown: 'first' })
    await call('update_object', { id, markdown: 'second' })
    await call('update_object', { id, markdown: 'zeroth', mode: 'prepend' })
    expect((await call('get_object', { id })).text.Notes).toBe('zeroth\n\nfirst\n\nsecond')
    const book = await call('create_object', { type: 'Book', title: 'Old', properties: { rating: 2 } })
    const changed = await call('update_object', { id: book.id, title: 'New', properties: { rating: null, genre: 'Fantasy' }, markdown: 'all new', mode: 'replace' })
    expect(changed).toMatchObject({ title: 'New', properties: { Genre: 'Fantasy' }, text: { Notes: 'all new' } })
    expect(changed.properties.Rating).toBeUndefined()
    // A new option was added to the type, as the app and the captures do.
    expect((await call('list_types', { full: true })).find((t: { name: string }) => t.name === 'Book').properties.find((p: { name: string }) => p.name === 'Genre').options).toEqual(['Sci-fi', 'Fantasy'])
    await expect(call('update_object', { id: 'nope' })).rejects.toThrow('no object nope')
  })

  it('shows formula values, filters by them, and refuses to set them', async () => {
    const { call, store } = await setup()
    const book = store.getType('book')!
    store.putType({
      ...book,
      properties: [
        ...book.properties,
        { id: 'score', kind: 'formula', name: 'Score', expression: '{rating} * 2' },
        { id: 'by', kind: 'formula', name: 'By', expression: '"by " + {author}' },
      ],
    })
    const dune = await call('create_object', { type: 'Book', title: 'Dune', properties: { rating: 5, author: 'Frank Herbert' } })
    await call('create_object', { type: 'Book', title: 'Emma', properties: { rating: 3 } })
    expect(dune.properties).toMatchObject({ Score: 10, By: 'by Frank Herbert' })
    const types = await call('list_types', { full: true })
    expect(types.find((t: { name: string }) => t.name === 'Book').properties.find((p: { name: string }) => p.name === 'Score')).toEqual({ id: 'score', name: 'Score', kind: 'formula', formula: '{Rating} * 2' })
    const titles = async (args: Record<string, unknown>) => (await call('query', { types: ['Book'], ...args })).objects.map((o: { title: string }) => o.title)
    expect(await titles({ where: [{ field: 'Score', operator: 'gt', value: 6 }] })).toEqual(['Dune'])
    expect(await titles({ sort: [{ field: 'score', direction: 'asc' }] })).toEqual(['Emma', 'Dune'])
    // The formula reads the related author, which the query loads for it.
    expect(await titles({ where: [{ field: 'By', operator: 'contains', value: 'herbert' }] })).toEqual(['Dune'])
    await expect(call('update_object', { id: dune.id, properties: { score: 3 } })).rejects.toThrow('computed by a formula')
  })

  it('sets and clears covers, pins and unpins, and writes a daily note only on demand', async () => {
    const { call } = await setup()
    const object = await call('create_object', { type: 'Page', title: 'Covered', coverUrl: 'https://example.com/cover.png' })
    expect(object).toMatchObject({ coverUrl: 'https://example.com/cover.png', pinned: false })
    await call('set_pinned', { id: object.id, pinned: true })
    expect(await call('get_object', { id: object.id })).toMatchObject({ pinned: true, coverUrl: object.coverUrl })
    await call('set_pinned', { id: object.id, pinned: false })
    expect(await call('update_object', { id: object.id, coverUrl: null })).toMatchObject({ pinned: false, coverUrl: null })
    expect(await call('get_daily_note')).toMatchObject({ id: null })
    await expect(call('write_daily_note', { markdown: '  ' })).rejects.toThrow('daily note text is required')
    expect(await call('get_daily_note')).toMatchObject({ id: null })
    expect(await call('write_daily_note', { markdown: 'First entry' })).toMatchObject({ text: { Notes: 'First entry' } })
  })

  it('captures into today’s note, lists the inbox and reads daily notes', async () => {
    const { call } = await setup()
    const captured = await call('capture', { text: 'Call the dentist' })
    const today = await call('get_daily_note')
    expect(today.id).toBe(captured.dailyNoteId)
    expect(today.day).toBe('2026-10-19')
    expect(today.text.Notes).toContain('Call the dentist')
    const inbox = await call('list_inbox')
    expect(inbox).toMatchObject([{ channel: 'agent', day: '2026-10-19', done: false, text: 'Call the dentist', dailyNoteId: today.id }])
    await call('update_object', { id: today.id, markdown: '## Evening\n\nRead [@Dune](vasta://o/dune-id).' })
    const note = await call('get_daily_note', { day: '2026-10-19' })
    expect(note.text.Notes.endsWith('## Evening\n\nRead [@Dune](vasta://o/dune-id).')).toBe(true)
    // The captured item is still a captured item.
    expect(await call('list_inbox')).toHaveLength(1)
    await expect(call('get_daily_note', { day: '19/10' })).rejects.toThrow()
  })

  it('lists habits and logs them, with amounts toward a daily goal', async () => {
    const { call, events } = await setup()
    await call('create_object', { type: 'Habit', title: 'Meditate' })
    await call('create_object', { type: 'Habit', title: 'Água', properties: { 'Daily goal': 8, Unit: 'copos' } })
    let water = await call('log_habit', { habit: 'agua', add: 3 })
    expect(water.day).toEqual({ day: '2026-10-19', scheduled: true, done: false, amount: 3 })
    water = await call('log_habit', { habit: water.id, add: 5 })
    expect(water.day.done).toBe(true)
    expect(water.stats.currentStreak).toBe(1)
    await call('log_habit', { habit: 'Meditate', day: '2026-10-18' })
    const habits = await call('list_habits', { recent: 2 })
    expect(habits.map((h: { title: string; day: { done: boolean } }) => [h.title, h.day.done])).toEqual([['Água', true], ['Meditate', false]])
    expect(habits[1].recent).toEqual([{ day: '2026-10-18', done: true }, { day: '2026-10-19', done: false }])
    expect((await call('log_habit', { habit: 'Meditate', day: '2026-10-18', done: false })).recent.at(-1)).toEqual({ day: '2026-10-18', done: false })
    expect(events.filter((e) => e.kind === 'object').length).toBeGreaterThan(3)
    await expect(call('log_habit', { habit: 'Run' })).rejects.toThrow('no habit "Run"')
  })

  it('logs food, reads a day and fills in foods, in a space that tracks food', async () => {
    const { call, store } = await setup()
    await expect(call('log_food', { text: 'bread' })).rejects.toThrow('does not track food')
    setNutritionEnabled(store, 's', true, AT)
    const bread = await call('save_food', { food: 'White bread', per: 50, nutrients: { kcal: 125, protein: 4.5, carbs: 24, fat: 1.5 }, brand: 'Wickbold', portions: [{ name: 'slice', grams: 25 }] })
    expect(bread).toMatchObject({ title: 'White bread', type: 'Food', properties: { Calories: 250, Protein: 9, Carbs: 48, Fat: 3, Brand: 'Wickbold' }, nutrition: { per100g: { kcal: 250, protein: 9 }, portions: [{ name: 'slice', grams: 25 }] }, timesEaten: 0 })
    // 15:00 UTC is noon in São Paulo: lunch.
    const logged = await call('log_food', { text: '2 slices of white bread, tapioca 100g' })
    expect(logged.summary).toBe('Logged in Lunch: White bread 2 slices (125 kcal), Tapioca 100 g (needs nutrition data).\nToday 125 kcal.\nNew food without nutrition data: Tapioca. Fill it in in Vasta.')
    await call('log_food', { food: 'white bread', amount: '1 slice', meal: 'Dinner', day: '2026-10-18' })
    await expect(call('log_food', { food: 'white bread', amount: '1 cup' })).rejects.toThrow('not a portion')
    const day = await call('nutrition_day')
    expect(day).toMatchObject({ day: '2026-10-19', counted: true, totals: { kcal: 125 } })
    const lunch = day.meals.find((m: { meal: string }) => m.meal === 'Lunch')
    expect(lunch.entries.map((e: { name: string; amount: string; needsData?: boolean }) => [e.name, e.amount, !!e.needsData])).toEqual([['White bread', '2 slices', false], ['Tapioca', '100 g', true]])
    const after = await call('delete_food_entry', { entry: lunch.entries[1].id })
    expect(after.meals.find((m: { meal: string }) => m.meal === 'Lunch').entries).toHaveLength(1)
    expect((await call('nutrition_day', { day: '2026-10-18' })).totals.kcal).toBe(62.5)
    // A habit done from food fills from what was logged, and is not checked by hand.
    await call('create_object', { type: 'Habit', title: 'Protein', properties: { 'From food': 'Protein, at least', 'Daily goal': 100, Unit: 'g' } })
    expect((await call('list_habits', { recent: 0 })).find((h: { title: string }) => h.title === 'Protein')).toMatchObject({ fromFood: 'protein-min', day: { amount: 4.5, done: false } })
    await expect(call('log_habit', { habit: 'Protein' })).rejects.toThrow('done from what is logged in Food')
    // Filled in later from its label, the made food is a food like any other.
    expect((await call('save_food', { food: 'tapioca', nutrients: { kcal: 240 } })).nutrition.per100g.kcal).toBe(240)
  })

  it('queries objects by property names and option labels', async () => {
    const { call } = await setup()
    for (const [title, rating, genre] of [['B', 4, 'Sci-fi'], ['A', 5, 'Sci-fi'], ['C', 1, 'Drama']] as const) await call('create_object', { type: 'Book', title, properties: { rating, genre } })
    const result = await call('query', { types: ['Book'], where: [{ field: 'Genre', operator: 'is', value: 'Sci-fi' }], sort: [{ field: 'title' }] })
    expect(result.total).toBe(2)
    expect(result.objects.map((o: { title: string }) => o.title)).toEqual(['A', 'B'])
    const good = await call('query', { types: ['Book'], where: [{ field: 'rating', operator: 'gte', value: 4 }, { field: 'genre', operator: 'is', value: 'Drama' }], match: 'any' })
    expect(good.objects.map((o: { title: string }) => o.title).sort()).toEqual(['A', 'B', 'C'])
    await expect(call('query', { where: [{ field: 'pages', operator: 'is', value: 1 }] })).rejects.toThrow('unknown field "pages"')
  })

  it('keeps out objects of other spaces and tokens without the api scope', async () => {
    const { call, store, app, connect } = await setup()
    const other = store.putObject({ id: 'secret', spaceId: 'x', typeId: store.listTypes('x').find((t) => t.system === 'page')!.id, title: 'Secret', aliases: [], tagIds: [], collectionIds: [], props: {}, content: {}, createdAt: AT, updatedAt: AT })
    await expect(call('get_object', { id: other.id })).rejects.toThrow('no object secret')
    await expect(call('update_object', { id: other.id, title: 'mine now' })).rejects.toThrow('no object secret')
    const capture = asUser(app, store, { username: 'bot', scope: 'capture' })
    await expect(connect(capture.secret)).rejects.toThrow()
    await expect(connect()).rejects.toThrow()
    expect((await app.request('/mcp', { method: 'POST', body: '{}' })).status).toBe(401)
    // No sessions: nothing to stream on a GET.
    const { secret } = asUser(app, store, { username: 'reader' })
    expect((await app.request('/mcp', { headers: { authorization: `Bearer ${secret}`, accept: 'text/event-stream' } })).status).toBe(405)
  })

  it('reads and edits whiteboards: elements, arrows by ref, Mermaid, JSON Canvas', async () => {
    const { store, events, call } = await setup()
    const page = await call('create_object', { type: 'Page', title: 'Launch plan' })
    const board = await call('create_object', { type: 'Whiteboard', title: 'Roadmap' })
    expect((await call('get_object', { id: board.id })).board).toMatch(/^0 elements/)
    const edited = await call('edit_board', {
      id: board.id,
      add: [
        { ref: 'plan', kind: 'card', object: 'launch plan' },
        { ref: 'note', kind: 'sticky', text: 'Ask Ana', color: 'pink', x: 400, y: 0 },
        { kind: 'frame', title: 'Q1', x: -40, y: -40, w: 800, h: 400 },
      ],
      arrows: [{ from: 'plan', to: 'note', label: 'then' }],
    })
    expect(edited.refs).toEqual({ plan: expect.any(String), note: expect.any(String) })
    expect(edited.elements.map((e: { kind: string }) => e.kind)).toEqual(['frame', 'card', 'sticky'])
    expect(edited.elements[1]).toMatchObject({ object: { id: page.id, title: 'Launch plan' } })
    expect(edited.arrows).toEqual([{ id: expect.any(String), kind: 'arrow', from: edited.refs.plan, to: edited.refs.note, label: 'then' }])
    // The derived text: the card links the page to the board, the note is searchable.
    expect(store.backlinks(page.id).map((b) => b.object.id)).toContain(board.id)
    expect(store.search('s', 'Ana').map((o) => o.id)).toContain(board.id)
    expect(events.some((e) => e.kind === 'object' && e.id === board.id)).toBe(true)

    const styled = await call('edit_board', { id: board.id, update: [{ id: edited.arrows[0].id, path: 'curved', heads: 'both', dashed: true }] })
    expect(styled.arrows[0]).toMatchObject({ path: 'curved', heads: 'both', dashed: true })
    const plain = await call('edit_board', { id: board.id, update: [{ id: edited.arrows[0].id, path: 'straight', heads: 'end', dashed: false }] })
    expect(plain.arrows[0]).not.toHaveProperty('path')
    await expect(call('edit_board', { id: board.id, update: [{ id: edited.arrows[0].id, path: 'zigzag' }] })).rejects.toThrow()
    const viewed = await call('edit_board', { id: board.id, update: [{ id: edited.refs.plan, view: 'compact' }] })
    expect(viewed.elements.find((e: { id: string }) => e.id === edited.refs.plan).view).toBe('compact')
    await expect(call('edit_board', { id: board.id, update: [{ id: edited.refs.note, view: 'compact' }] })).resolves.toBeTruthy()
    // Styles: tips, sides and pattern on arrows; rotation, font size; a frame as the cover.
    const tipped = await call('edit_board', {
      id: board.id,
      update: [
        { id: edited.arrows[0].id, startTip: 'dot', fromSide: 'bottom', dash: 'dotted', width: 3 },
        { id: edited.refs.note, rotation: -10, fontSize: 'lg' },
        { id: edited.elements[0].id, cover: true },
      ],
    })
    expect(tipped.arrows[0]).toMatchObject({ startTip: 'dot', endTip: 'arrow', fromSide: 'bottom', dash: 'dotted', dashed: true, width: 3 })
    expect(tipped.elements.find((e: { id: string }) => e.id === edited.refs.note)).toMatchObject({ rotation: 350, fontSize: 'lg' })
    expect(tipped.elements[0]).toMatchObject({ kind: 'frame', cover: true })
    await expect(call('edit_board', { id: board.id, update: [{ id: edited.arrows[0].id, endTip: 'star' }] })).rejects.toThrow()
    const shaped = await call('edit_board', { id: board.id, add: [{ ref: 's', kind: 'shape', shape: 'ellipse', fill: 'none', border: 3, dash: 'dashed', x: 0, y: 600 }] })
    expect(shaped.elements.find((e: { id: string }) => e.id === shaped.refs.s)).toMatchObject({ fill: 'none', border: 3, dash: 'dashed' })
    await call('edit_board', { id: board.id, remove: [shaped.refs.s] })
    const changed = await call('edit_board', { id: board.id, update: [{ id: edited.refs.note, text: 'Ask Ana on Monday', x: 500 }], remove: [edited.refs.plan] })
    expect(changed.elements.map((e: { kind: string; text?: string }) => e.text ?? e.kind)).toEqual(['frame', 'Ask Ana on Monday'])
    expect(changed.elements[1].x).toBe(500)
    expect(changed.arrows).toEqual([])

    const flow = await call('edit_board', { id: board.id, mermaid: 'graph LR\n  A[Idea] --> B{Launch plan?}\n  B -->|yes| C[Launch plan]' })
    const kinds = flow.elements.map((e: { kind: string }) => e.kind)
    expect(kinds.filter((k: string) => k === 'shape')).toHaveLength(2)
    expect(flow.elements.find((e: { kind: string }) => e.kind === 'card').object.id).toBe(page.id)
    expect(flow.arrows.map((a: { label?: string }) => a.label ?? '')).toEqual(['', 'yes'])
    const mermaid = await call('get_board', { id: board.id, format: 'mermaid' })
    expect(mermaid.mermaid).toMatch(/^flowchart (LR|TD)/)
    expect(mermaid.mermaid).toContain('"Launch plan"')
    const laid = await call('edit_board', { id: board.id, layout: 'down' })
    const ys = ['Idea', 'Launch plan?'].map((t) => laid.elements.find((e: { text?: string }) => e.text === t).y)
    expect(ys[0]).toBeLessThan(ys[1])

    const canvas = await call('get_board', { id: board.id, format: 'canvas' })
    expect(canvas.nodes.find((n: { type: string }) => n.type === 'group').label).toBe('Q1')
    expect(canvas.nodes.some((n: { text?: string }) => n.text === `[Launch plan](https://notes.example/o/${page.id})`)).toBe(true)
    const copy = await call('create_object', { type: 'Whiteboard', title: 'Copy' })
    const imported = await call('edit_board', { id: copy.id, canvas })
    expect(imported.elements.length).toBe(canvas.nodes.length)
    expect(imported.elements.filter((e: { kind: string }) => e.kind === 'card')[0].object.id).toBe(page.id)
    expect(imported.arrows).toHaveLength(canvas.edges.length)

    await expect(call('edit_board', { id: page.id, add: [] })).rejects.toThrow('not a whiteboard')
    await expect(call('edit_board', { id: board.id, add: [{ kind: 'card', object: 'Nothing like this' }] })).rejects.toThrow('no object')
    await expect(call('edit_board', { id: board.id, arrows: [{ from: 'x', to: 'y' }] })).rejects.toThrow('no element')
    await expect(call('edit_board', { id: board.id, mermaid: 'pie title Pets' })).rejects.toThrow('flowcharts')
  })

  it('tags objects, and sets and clears their icon and color', async () => {
    const { store, call } = await setup()
    const existing = await call('create_object', { type: 'Tag', title: 'Books' })
    const tagCount = () => store.listObjects('tag:s').length
    const before = tagCount()

    // A tag the space has is reused, whatever the case.
    const book = await call('create_object', { type: 'Book', title: 'Dune', tags: ['books'] })
    expect(book.tags).toEqual(['Books'])
    expect(store.getObject(book.id)!.tagIds).toEqual([existing.id])
    expect(tagCount()).toBe(before)

    // New tags are made, nested ones level by level; adding keeps the tags it had.
    await call('update_object', { id: book.id, tags: ['sci-fi', 'reading/2026'] })
    expect((await call('get_object', { id: book.id })).tags).toEqual(['Books', 'sci-fi', 'reading/2026'])
    expect(tagCount()).toBe(before + 3)

    // Removing takes off only those; a nested tag by path or by its own title.
    await call('update_object', { id: book.id, tags: ['Books', '2026'], tagsMode: 'remove' })
    expect((await call('get_object', { id: book.id })).tags).toEqual(['sci-fi'])
    await call('update_object', { id: book.id, tags: ['Books', 'reading/2026'], tagsMode: 'replace' })
    expect((await call('get_object', { id: book.id })).tags).toEqual(['Books', 'reading/2026'])
    expect(tagCount()).toBe(before + 3)

    // Icon and color, on a tag and on any object; null clears the color.
    await call('update_object', { id: existing.id, icon: 'ph:book-open', color: 'emerald' })
    let tag = await call('get_object', { id: existing.id })
    expect([tag.icon, tag.color]).toEqual(['ph:book-open', 'emerald'])
    await call('update_object', { id: existing.id, color: null })
    tag = await call('get_object', { id: existing.id })
    expect([tag.icon, tag.color]).toEqual(['ph:book-open', null])
    const emoji = await call('update_object', { id: book.id, icon: '📚', color: 'rose' })
    expect([emoji.icon, emoji.color]).toEqual(['📚', 'rose'])
    expect(store.getObject(book.id)!.icon).toEqual({ kind: 'emoji', value: '📚' })

    await expect(call('update_object', { id: book.id, icon: 'ph:not-an-icon' })).rejects.toThrow(/unknown icon "ph:not-an-icon".*phosphoricons\.com/)
    await expect(call('update_object', { id: book.id, icon: 'bookz' })).rejects.toThrow(/unknown icon/)
    await expect(call('update_object', { id: book.id, icon: 'My books' })).rejects.toThrow(/is not an icon/)
    await expect(call('update_object', { id: book.id, color: 'mauve' })).rejects.toThrow(/color/)
  })

  it('sends each space’s instructions on connect, and recall gives them with the context objects', async () => {
    const { store, connect, call, app } = await setup()
    const space = store.getSpace('s')!
    const about = await call('create_object', { type: 'Page', title: 'About me', markdown: 'I read sci-fi in Portuguese.' })
    await call('create_object', { type: 'Book', title: 'Dune', markdown: 'Spice and sand.' })
    // Instructions are set by owners over HTTP; marking context is open to members.
    const owner = asUser(app, store, { username: 'owner', spaces: ['s'] })
    const put = await owner.request('/api/spaces/s/agents', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instructions: 'Save quotes as Echo.' }) })
    expect(put.status).toBe(200)
    expect(store.getSpace('s')!.agents).toEqual({ instructions: 'Save quotes as Echo.' })
    await call('set_agent_context', { id: about.id, on: true })
    expect(store.getSpace('s')!.agents).toEqual({ instructions: 'Save quotes as Echo.', context: [about.id] })
    expect(store.getSpace('s')!.sidebar).toEqual(space.sidebar)

    const fresh = await connect((asUser(app, store, { username: 'later', spaces: ['s'] })).secret)
    expect(fresh.getInstructions()).toMatch(/## Notes \(the default space\)\nSave quotes as Echo\./)
    const recall = await call('recall', { topic: 'spice' })
    expect(recall).toMatchObject({ space: 'Notes', instructions: 'Save quotes as Echo.', context: [{ id: about.id, title: 'About me', preview: 'I read sci-fi in Portuguese.' }], related: [{ title: 'Dune' }] })
    expect((await call('get_object', { id: about.id })).agentContext).toBe(true)
    // Settings sent again keep the context unless they name it.
    await owner.request('/api/spaces/s/agents', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instructions: '' }) })
    expect(store.getSpace('s')!.agents).toEqual({ context: [about.id] })
  })

  it('recalls context objects as previews with a topic, and whole without one or when asked', async () => {
    const { call } = await setup()
    const long = `**Goals** for the year. ${'Read more books. '.repeat(400)}`
    const about = await call('create_object', { type: 'Page', title: 'About me', markdown: long, tags: ['me'] })
    await call('set_agent_context', { id: about.id, on: true })
    const brief = await call('recall', { topic: 'books' })
    expect(Object.keys(brief)).toEqual(['space', 'related', 'context'])
    expect(brief.context).toEqual([{ id: about.id, title: 'About me', type: 'Page', url: about.url, preview: expect.stringMatching(/^Goals for the year\. Read more/) }])
    expect(brief.context[0].preview.length).toBeLessThanOrEqual(280)
    // The context object matches the topic too, but is not repeated.
    expect(brief.related).toEqual([])

    const whole = { id: about.id, tags: ['me'], text: `${long.slice(0, 4000)}… (get_object has the rest)` }
    const plain = await call('recall')
    expect(plain).toMatchObject({ context: [whole] })
    expect(plain.related).toBeUndefined()
    expect(await call('recall', { topic: '  ' })).toEqual(plain)
    expect(await call('recall', { topic: 'books', full: true })).toMatchObject({ context: [whole], related: [] })
    expect((await call('recall', { full: false })).context).toEqual(brief.context)
  })

  it('recalls what has only some of a topic’s words, after what has them all', async () => {
    const { store, call, app } = await setup()
    const page = (title: string, markdown: string, more = {}) => call('create_object', { type: 'Page', title, markdown, ...more })
    await page('Week menu', 'Nutrição, dieta e proteína em cada refeição.')
    await page('Nutrição', 'Comer melhor.')
    await page('Shopping', 'Whey protein, proteína de soja para a dieta.')
    await page('Trip', 'Mala de mão e passagens, de trem.')
    await page('Aim', 'The air in the mountains.')
    // Words are rare or common by how many notes have them, so there are some others.
    for (let i = 0; i < 20; i++) await page(`Note ${i}`, 'Nothing to see here.')
    const secret = await page('Dieta secreta', 'Nutrição, dieta e proteína.', { tags: ['private'] })
    const titles = async (args: Record<string, unknown>) => (await call('recall', args)).related.map((o: { title: string }) => o.title)

    expect(await titles({ topic: 'nutrição dieta proteína' })).toContain('Dieta secreta')
    const tag = store.listObjects(store.listTypes('s').find((t) => t.system === 'tag')!.id).find((t) => t.title === 'private')!
    const owner = asUser(app, store, { username: 'owner', spaces: ['s'] })
    await owner.request('/api/spaces/s/agents', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hiddenTagIds: [tag.id] }) })

    // The one with every word first, then those with some, a title counting more; nothing twice or hidden.
    expect(await titles({ topic: 'nutrição dieta proteína' })).toEqual(['Week menu', 'Nutrição', 'Shopping'])
    expect(await titles({ topic: 'nutrição dieta proteína', limit: 2 })).toEqual(['Week menu', 'Nutrição'])
    expect(await titles({ topic: 'nutrição dieta metas proteína' })).toHaveLength(3)
    // A chance match, far below the best one, is left out.
    await page('Sobrancelha: design', 'Design de sobrancelha em casa: sobrancelha, pinça e design.')
    await page('Furniture', `${'Wood and nails. '.repeat(40)} A design.`)
    expect(await titles({ topic: 'sobrancelha design curso' })).toEqual(['Sobrancelha: design'])
    // A hidden object marked as context stays hidden too.
    store.putSpace({ ...store.getSpace('s')!, agents: { ...store.getSpace('s')!.agents, context: [secret.id] } })
    expect((await call('recall', { topic: 'dieta' })).context).toEqual([])
    expect((await call('recall')).context).toEqual([])
    // Common words match nothing by themselves, and short ones only whole ("ai" is not "air").
    expect(await titles({ topic: 'plano de e the dentista' })).toEqual([])
    expect(await titles({ topic: 'ai dentista' })).toEqual([])
    expect(await titles({ topic: 'air dentista' })).toEqual(['Aim'])
    // search still asks for every word.
    expect(await call('search', { query: 'nutrição dieta metas proteína' })).toEqual([])
  })

  it('records the agent behind each write, and queries find what agents wrote', async () => {
    const { store, call, app } = await setup()
    const made = await call('create_object', { type: 'Page', title: 'Agent notes' })
    expect(made).toMatchObject({ createdBy: 'arie (arie)', createdVia: 'test', updatedVia: 'test' })
    expect(store.objectActivity(made.id)).toEqual([expect.objectContaining({ kind: 'created', via: 'test' })])
    // The user editing it in the app clears updatedVia; createdVia stays.
    const arie = store.listUsers().find((u) => u.username === 'arie')!
    const { runAs } = await import('../src/actor.ts')
    runAs(arie.id, () => store.putObject({ ...store.getObject(made.id)!, title: 'My notes' }))
    expect(store.getObject(made.id)).toMatchObject({ createdVia: 'test', updatedBy: arie.id })
    expect(store.getObject(made.id)!.updatedVia).toBeUndefined()
    const page = store.listTypes('s').find((t) => t.system === 'page')!
    runAs(arie.id, () => store.putObject(newObject(page, { title: 'By hand' }, 'by-hand', AT)))
    const byAgents = await call('query', { types: ['Page'], where: [{ field: 'createdVia', operator: 'is-not-empty' }] })
    expect(byAgents.objects.map((o: { title: string }) => o.title)).toEqual(['My notes'])
    void app
  })

  it('moves objects to the trash and back, never deleting them', async () => {
    const { store, call } = await setup()
    const made = await call('create_object', { type: 'Page', title: 'Echo' })
    expect(await call('trash_object', { id: made.id })).toMatchObject({ trashed: true })
    expect(store.getObject(made.id)!.deletedAt).toBe(AT)
    await expect(call('get_object', { id: made.id })).rejects.toThrow('no object')
    expect(store.objectActivity(made.id)[0]).toMatchObject({ kind: 'trashed', via: 'test' })
    expect(await call('restore_object', { id: made.id })).toMatchObject({ title: 'Echo' })
    expect(store.getObject(made.id)!.deletedAt).toBeUndefined()
  })

  it('creates and changes types: description, properties, rules', async () => {
    const { call } = await setup()
    const made = await call('create_type', {
      name: 'Craft',
      plural: 'Crafts',
      description: 'Practical how-tos.',
      icon: 'ph:magic-wand',
      color: 'purple',
      rules: { tags: true },
      properties: [
        { name: 'Time', kind: 'select', options: ['1 min', '5 min', '1 min'] },
        { name: 'Source', kind: 'url' },
        { name: 'Inspired by', kind: 'relation', to: ['Book'], multiple: true },
        { name: 'Steps', kind: 'text', required: true },
      ],
    })
    expect(made).toMatchObject({ name: 'Craft', plural: 'Crafts', description: 'Practical how-tos.', rules: { tags: true }, objects: 0 })
    expect(made.properties.map((p: { name: string; kind: string }) => `${p.name}:${p.kind}`)).toEqual(['Notes:rich-text', 'Time:select', 'Source:url', 'Inspired by:relation', 'Steps:text'])
    expect(made.properties.find((p: { name: string }) => p.name === 'Time').options).toEqual(['1 min', '5 min'])
    expect(made.properties.find((p: { name: string }) => p.name === 'Steps').required).toBe(true)
    await expect(call('create_object', { type: 'Craft', title: 'No tag', properties: { Steps: 'x' } })).rejects.toThrow('Craft rules')
    expect(await call('create_object', { type: 'Craft', title: 'Glamour', tags: ['spell'], properties: { Steps: 'x', Time: '1 min' } })).toMatchObject({ properties: { Time: '1 min' } })
    await expect(call('create_type', { name: 'craft' })).rejects.toThrow('already has a type')
    await expect(call('create_type', { name: 'X', properties: [{ name: 'Y', kind: 'relation', to: ['Nope'] }] })).rejects.toThrow('unknown type')
    const changed = await call('update_type', { type: 'Craft', description: 'How-tos.', rules: { tags: false, cover: true }, properties: [{ name: 'Level', kind: 'number' }] })
    expect(changed).toMatchObject({ description: 'How-tos.', rules: { cover: true } })
    expect(changed.properties.map((p: { name: string }) => p.name)).toContain('Level')
    await expect(call('update_type', { type: 'Craft', properties: [{ name: 'level', kind: 'text' }] })).rejects.toThrow('already has a property')
  })

  it('enforces type rules on agent writes, with what is missing', async () => {
    const { store, call, app } = await setup()
    const book = store.listTypes('s').find((t) => t.name === 'Book')!
    const owner = asUser(app, store, { username: 'owner', spaces: ['s'] })
    await owner.request(`/api/types/${book.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...book, description: 'Always with a cover.', properties: book.properties.map((p) => (p.id === 'author' ? { ...p, required: true } : p)), rules: { cover: true, tags: true, nope: true } }) })
    expect(store.getType(book.id)!.rules).toEqual({ cover: true, tags: true })
    const types = await call('list_types', { full: true })
    expect(types.find((t: { name: string }) => t.name === 'Book')).toMatchObject({ description: 'Always with a cover.', rules: { cover: true, tags: true } })
    expect(types.find((t: { name: string }) => t.name === 'Book').properties.find((p: { name: string }) => p.name === 'Author')).toMatchObject({ required: true })
    await expect(call('create_object', { type: 'Book', title: 'Dune' })).rejects.toThrow('Book rules: Author is required; a cover is required; at least one tag is required')
    expect(store.listObjects(book.id)).toEqual([])
    const dune = await call('create_object', { type: 'Book', title: 'Dune', properties: { Author: 'Frank Herbert' }, coverUrl: 'https://example.com/dune.jpg', tags: ['sci-fi'] })
    expect(dune.typeDescription).toBe('Always with a cover.')
    await expect(call('update_object', { id: dune.id, coverUrl: null })).rejects.toThrow('a cover is required')
    // A token's HTTP write is held to them too; the app (a session) is not.
    const bad = await owner.request('/api/objects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ typeId: book.id, title: 'Nope' }) })
    expect(bad.status).toBe(422)
  })

  it('hides spaces and tagged objects from agents, and keeps read-only spaces unchanged', async () => {
    const { store, call, app, connect } = await setup()
    const owner = asUser(app, store, { username: 'owner', spaces: ['s', 'x'] })
    const agent = await connect(owner.secret)
    const callAs = async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await agent.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
      if (result.isError) throw new Error(result.content[0]!.text)
      return JSON.parse(result.content[0]!.text)
    }
    const health = await call('create_object', { type: 'Page', title: 'Blood test', tags: ['health/exams'] })
    const plain = await call('create_object', { type: 'Page', title: 'Blood moon', markdown: `See [@Blood test](vasta://o/${health.id})` })
    const healthTag = store.listObjects(store.listTypes('s').find((t) => t.system === 'tag')!.id).find((t) => t.title === 'health')!
    const settings = (body: unknown, space = 's') => owner.request(`/api/spaces/${space}/agents`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await settings({ hiddenTagIds: [healthTag.id] })).status).toBe(200)
    // The tag hides what carries it, and its nested tags'.
    expect((await call('search', { query: 'blood' })).map((o: { title: string }) => o.title)).toEqual(['Blood moon'])
    await expect(call('get_object', { id: health.id })).rejects.toThrow('no object')
    await expect(call('get_object', { id: healthTag.id })).rejects.toThrow('no object')
    expect((await call('query', { types: ['Page'] })).objects.map((o: { title: string }) => o.title)).toEqual(['Blood moon'])
    expect((await call('get_object', { id: plain.id })).backlinks).toBeUndefined()
    await expect(call('update_object', { id: health.id, title: 'x' })).rejects.toThrow('no object')

    // Read-only: reads work, writes are refused.
    await settings({ readOnly: true })
    expect(await call('list_spaces')).toEqual([{ id: 's', name: 'Notes', default: true, readOnly: true }])
    await expect(call('create_object', { type: 'Page', title: 'No' })).rejects.toThrow('read-only for agents')
    await expect(call('update_object', { id: plain.id, title: 'No' })).rejects.toThrow('read-only for agents')
    await expect(call('trash_object', { id: plain.id })).rejects.toThrow('read-only for agents')
    expect((await call('get_object', { id: plain.id })).title).toBe('Blood moon')

    // A hidden space is gone for agents; the default falls to another space.
    await settings({ hidden: true }, 's')
    expect(await callAs('list_spaces')).toEqual([{ id: 'x', name: 'Not mine', default: true }])
    await expect(callAs('get_object', { id: plain.id })).rejects.toThrow('no object')
    await expect(callAs('search', { query: 'blood', space: 'Notes' })).rejects.toThrow('unknown space')
    // Only owners change these.
    const member = asUser(app, store, { username: 'member', spaces: [] })
    store.putMember({ spaceId: 's', userId: member.user.id, role: 'editor', createdAt: AT })
    expect((await member.request('/api/spaces/s/agents', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403)
  })
})
