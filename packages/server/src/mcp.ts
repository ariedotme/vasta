// The MCP endpoint (POST /mcp, Streamable HTTP without sessions): the AgentTools of the token's
// user as MCP tools. Each request gets its own server and transport, so nothing is kept between
// requests and any number of agents can call at once. See docs/agents.md.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { COLOR_NAMES, WriteRefused } from '@vasta/core'
import { AGENT_PROPERTY_KINDS, AgentError, type AgentReminderInput, type AgentTools } from './agent.ts'
import { NAG_CHANNELS } from './insistent.ts'
import { ICON_HELP } from './icons.ts'

const INSTRUCTIONS = `Vasta is a notes app: everything is an object (a page, a daily note, a task, a book…) of a type,
with properties and rich text, in spaces. Text comes and goes as Markdown; [@Title](vasta://o/<id>)
mentions an object, ![Title](vasta://o/<id>) embeds one. Without "space", tools use the user's
default space. Find objects with search or query, read them with get_object, and prefer
update_object with mode "append" over "replace" (replacing rewrites the whole text, and loses what
Markdown cannot hold: captured items' details, toggles, colors). Formula properties (kind
"formula") are computed from other fields: get_object shows their values and query can filter
and sort by them, but they can't be set. A space that tracks food has Foods and Recipes: log what
was eaten with log_food (a line like "2 slices of bread, coffee 200 ml at breakfast"), read a day
with nutrition_day, and fill in a food (from its label: nutrients per its base amount, portions)
with save_food. Person properties (kind "person", e.g. a task's Assignee) hold members of the
space: set them by username or name, "me" for the user; get_object shows who made an object
and who changed it last (createdBy, updatedBy). A space with sprints has a Sprint type (dates,
goal) and tasks a Sprint field: set it by the sprint's title, or "current" for the one under way.
Types may have templates (list_templates): create_object starts from a type's default template,
or the one named by "template", with its questions answered by "answers". Whiteboards (type
"Whiteboard") hold cards of objects, text, sticky notes, shapes, frames and arrows: read one with
get_board, change it with edit_board (a Mermaid flowchart becomes a board there too).
Types may have a description the user wrote (list_types; typeDescription in get_object): follow it
when writing objects of that type. create_type and update_type make and change types (ask first). list_types names
each type's properties; with "type" it gives one's in full. Properties may be required, and types may ask for a cover or a tag
(every object must have them): a write without them is refused with what is missing. Call recall
only when a task depends on the user's life, preferences or notes, never for code, infrastructure
or general technical questions, and at most once a session: it gives the objects they marked as
agent context and what matches a topic. After it, use search. Objects are never deleted for good:
trash_object moves one to the trash, where
the user can restore it. What an agent writes is recorded as made through its token
(createdVia, updatedVia: query "createdVia is-not-empty" finds what agents wrote).`

const REMINDER_INSTRUCTIONS = `Reminders ask until answered, in a style: a desktop pop-up, the whole screen, notifications, or
escalating through channels: list_reminders, set_reminder (ask the user before making or loosening
one), start_reminder to try one now.`

const space = z.string().optional().describe('Space id or name; the default space when omitted')
const properties = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]))
  .optional()
  .describe('Values by property name: text, numbers, true/false, dates ("2026-10-25", "2026-10-25T15:00:00Z", "friday 15h"), option labels, related objects by title, people by username or name ("me": the user) (a list for several). null clears one.')

const tags = z.array(z.string()).optional().describe('Tag titles; a path like "recipe/breakfast" names a nested tag. Tags the space does not have yet are created.')
const icon = z.string().nullable().optional().describe(`Its icon: ${ICON_HELP}. null removes it.`)
const color = z.enum(COLOR_NAMES).nullable().optional().describe(`Its color (a tag's chips): ${COLOR_NAMES.join(', ')}. null goes back to the default.`)

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }

/** A tool's answer as JSON, without indentation: in a long list it was a third of what agents read. */
async function run(work: () => unknown): Promise<Result> {
  try {
    const value = await work()
    return { content: [{ type: 'text', text: JSON.stringify(value) }] }
  } catch (error) {
    // WriteRefused: the store's refusal (another's comment, a contributor's write, contributors.ts).
    if (error instanceof AgentError || error instanceof WriteRefused) return { content: [{ type: 'text', text: error.message }], isError: true }
    throw error
  }
}

const READ = { readOnlyHint: true, openWorldHint: false }
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

export function mcpServer(tools: AgentTools, version: string): McpServer {
  // The user's own instructions (each space's, Settings › Agents) come after Vasta's.
  const own = tools.instructions()
  const base = tools.remindersOn ? `${INSTRUCTIONS}\n${REMINDER_INSTRUCTIONS}` : INSTRUCTIONS
  const server = new McpServer({ name: 'vasta', version }, { instructions: own ? `${base}\n\n${own}` : base })

  server.registerTool(
    'recall',
    {
      title: 'Recall',
      description:
        "What to know about the user before a task that depends on their life, preferences or notes: their instructions for agents, the objects related to a topic, and the objects they marked as agent context (a profile, goals…). Don't call it for code, infrastructure or general technical questions. Call it at most once a session, with a topic when there is one; after that, use search. With a topic, each context object comes as a short preview: read the ones that matter with get_object, or pass full: true for the text of all. Without a topic, they come with their properties and text.",
      inputSchema: {
        topic: z.string().optional().describe('A few words to find related objects by; those with all of them come first, then those with some'),
        full: z.boolean().optional().describe("Whether context objects come with their properties and text (long) instead of a short preview. Default: false with a topic, true without one"),
        space,
        limit: z.number().int().min(1).max(50).optional().describe('How many related objects (10 by default)'),
      },
      annotations: READ,
    },
    (input) => run(() => tools.recall(strip(input)))
  )

  server.registerTool(
    'set_agent_context',
    {
      title: 'Set agent context',
      description: 'Mark an object as agent context (recall returns it to agents every time: a profile, preferences, a project page), or unmark it. Ask the user before marking.',
      inputSchema: { id: z.string(), on: z.boolean() },
      annotations: WRITE,
    },
    ({ id, on }) => run(() => tools.setAgentContext(id, on))
  )

  server.registerTool(
    'trash_object',
    {
      title: 'Move to trash',
      description: 'Move an object to the trash (e.g. after turning it into another object). The user can restore it for 30 days; nothing is deleted for good.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id }) => run(() => tools.trash(id))
  )

  server.registerTool(
    'restore_object',
    {
      title: 'Restore from trash',
      description: 'Take an object out of the trash (its id from trash_object).',
      inputSchema: { id: z.string() },
      annotations: WRITE,
    },
    ({ id }) => run(() => tools.restore(id))
  )

  server.registerTool('list_spaces', { title: 'List spaces', description: "The user's spaces; the default one is marked, and those read-only for agents. Each space's instructions for agents come with it.", annotations: READ }, () => run(() => tools.spaces()))

  server.registerTool(
    'list_types',
    {
      title: 'List types',
      description: "The types of objects in a space: the user's description of each (how they want its objects written), whether its objects need a cover or a tag (rules), the names of its properties (and of the required ones) and how many objects each has. Before writing objects of a type or filtering by its properties, pass type to get its properties in full: kinds, select options, relation targets, formulas.",
      inputSchema: {
        space,
        type: z.string().optional().describe('Only this type (name or id), with its properties in full'),
        full: z.boolean().optional().describe('Whether properties come in full instead of by name. Default: true with a type, false without one (every type in full is long)'),
      },
      annotations: READ,
    },
    (input) => run(() => tools.types(strip(input)))
  )

  const propertyInput = z.object({
    name: z.string(),
    kind: z.enum(AGENT_PROPERTY_KINDS),
    description: z.string().optional(),
    required: z.boolean().optional().describe('Every object of the type must have a value (agent writes without one are refused)'),
    options: z.array(z.string()).optional().describe('A select’s options, by label'),
    multiple: z.boolean().optional().describe('A select, person or relation holding several'),
    to: z.array(z.string()).optional().describe('A relation’s target types by name; any type when omitted'),
    withTime: z.boolean().optional().describe('A date with a time of day'),
  })
  const typeShape = {
    plural: z.string().optional(),
    description: z.string().nullable().optional().describe('How the user wants its objects written: agents follow it (list_types, typeDescription in get_object). Write it the user’s way, in their language'),
    icon,
    color,
    rules: z.object({ cover: z.boolean().optional(), tags: z.boolean().optional() }).optional().describe('Every object needs a cover, at least one tag'),
    properties: z.array(propertyInput).optional().describe('Properties to add (a Notes text field comes with every type)'),
  }

  server.registerTool(
    'create_type',
    {
      title: 'Create a type',
      description: 'A new type of object in a space (like Capacities): its name, a description of how its objects are written, properties and rules. Ask the user before making one, and check list_types for one that already fits.',
      inputSchema: { name: z.string(), space, ...typeShape },
      annotations: WRITE,
    },
    (input) => run(() => tools.createType(strip(input) as never))
  )

  server.registerTool(
    'update_type',
    {
      title: 'Change a type',
      description: 'Change a type: its name, plural, description, icon, color, rules, and add properties (properties are never removed or changed here: that is the user’s, in the type’s settings). Ask the user first.',
      inputSchema: { type: z.string().describe('The type, by name or id'), space, name: z.string().optional(), ...typeShape },
      annotations: WRITE,
    },
    (input) => run(() => tools.updateType(strip(input) as never))
  )

  server.registerTool(
    'list_templates',
    {
      title: 'List templates',
      description: "The space's templates (each of a type, the default marked) and snippets, with the questions they ask. create_object uses a type's default template unless told otherwise.",
      inputSchema: { space },
      annotations: READ,
    },
    ({ space }) => run(() => tools.templates(space))
  )

  server.registerTool(
    'list_habits',
    {
      title: 'List habits',
      description:
        "The space's habits: whether each is done on a day (today by default; for habits with a daily goal, the amount), the weekdays it repeats on, streaks, this week's and the last 30 days' rates, and the last days (recent, 7 by default).",
      inputSchema: { space, day: z.string().optional().describe('YYYY-MM-DD; today by default'), recent: z.number().int().min(0).max(60).optional().describe('How many past days to list (0–60)') },
      annotations: READ,
    },
    ({ space, day, recent }) => run(() => tools.habits({ ...(space ? { space } : {}), ...(day ? { day } : {}), ...(recent !== undefined ? { recent } : {}) }))
  )

  server.registerTool(
    'log_habit',
    {
      title: 'Log a habit',
      description:
        'Mark a habit done (or not) on a day, today by default. For a habit with a daily goal ("8 glasses"), set the amount reached, or add to it ("add": 1 for one more glass); reaching the goal makes the day done.',
      inputSchema: {
        habit: z.string().describe('The habit, by id or title'),
        space,
        day: z.string().optional().describe('YYYY-MM-DD; today by default'),
        done: z.boolean().optional().describe('false to undo the day; true by default'),
        amount: z.number().min(0).optional().describe("The day's amount, for habits with a daily goal"),
        add: z.number().optional().describe("Added to the day's amount (negative takes away)"),
      },
      annotations: WRITE,
    },
    (input) => run(() => tools.logHabit(input))
  )

  server.registerTool(
    'log_food',
    {
      title: 'Log food',
      description:
        'Log what was eaten on a day (today by default), in a space that tracks food. Either "text", a line as after /food: items separated by commas, each a food or recipe with an amount before or after it ("2 slices of bread", "rice 150g", "2 eggs", "1 serving of lasagna"), a meal at the end ("at lunch") and "yesterday" for yesterday; foods it does not know are made without nutrition data. An item with kcal is logged by its numbers alone, without a food ("muffin ~350 kcal", "lunch plate 650 kcal 35 g protein 70 g carbs 20 g fat"): use it for an estimate, e.g. from a photo of a plate. Or one "food" (id or title) with an "amount" ("150 g", "2 slices") and an optional "meal".',
      inputSchema: {
        text: z.string().optional().describe('What was eaten, as after /food'),
        food: z.string().optional().describe('A food or recipe, by id or title (instead of text)'),
        amount: z.string().optional().describe('With food: "150 g", "2 slices", "1 serving"'),
        meal: z.string().optional().describe('With food: a meal by name'),
        day: z.string().optional().describe('YYYY-MM-DD; today by default'),
        space,
      },
      annotations: WRITE,
    },
    (input) => run(() => tools.logFood(input))
  )

  server.registerTool(
    'nutrition_day',
    {
      title: 'Nutrition of a day',
      description: "A day's food (today by default): each meal's entries (with ids) and totals, the day's kcal, protein, carbs and fat against its goal, whether the day counts, and the week's budget when the goal shares its week.",
      inputSchema: { day: z.string().optional().describe('YYYY-MM-DD; today by default'), space },
      annotations: READ,
    },
    ({ day, space }) => run(() => tools.nutritionDay({ ...(day ? { day } : {}), ...(space ? { space } : {}) }))
  )

  server.registerTool(
    'delete_food_entry',
    {
      title: 'Delete a food entry',
      description: 'Take something logged off a day (the entry id from nutrition_day).',
      inputSchema: { entry: z.string(), day: z.string().optional().describe('YYYY-MM-DD; today by default'), space },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    (input) => run(() => tools.deleteFoodEntry(input))
  )

  server.registerTool(
    'save_food',
    {
      title: 'Save a food',
      description:
        'Make a food or fill one in (by id or title), e.g. from a photo of its label: nutrients per "per" grams as the label gives them (kept per 100 g), its brand, and its portions ("slice" = 25 g), which replace the ones it had.',
      inputSchema: {
        food: z.string().describe('Id or title; a new food when no food has it'),
        per: z.number().positive().optional().describe('The grams the nutrients are for; 100 by default'),
        nutrients: z.object({ kcal: z.number().min(0).optional(), protein: z.number().min(0).optional(), carbs: z.number().min(0).optional(), fat: z.number().min(0).optional(), fiber: z.number().min(0).optional() }).optional(),
        brand: z.string().optional(),
        portions: z.array(z.object({ name: z.string(), grams: z.number().positive() })).optional(),
        space,
      },
      annotations: WRITE,
    },
    (input) => run(() => tools.saveFood(input))
  )

  server.registerTool(
    'search',
    {
      title: 'Search',
      description: 'Full-text search over titles and text in a space; newest matches first.',
      inputSchema: { query: z.string().describe('Words to find'), space, limit: z.number().int().min(1).max(100).optional() },
      annotations: READ,
    },
    ({ query, space, limit }) => run(() => tools.search(query, { ...(space ? { space } : {}), ...(limit ? { limit } : {}) }))
  )

  server.registerTool(
    'get_object',
    {
      title: 'Get object',
      description: "An object: type (and the user's description of it), aliases, icon, color, properties, tags (nested ones as paths, \"recipe/breakfast\"), its text fields as Markdown, what links to it (backlinks: id, title, kind), who wrote it and through which agent (createdVia, updatedVia), and what its type's rules say it lacks (missing). The id is in vasta://o/<id> links and in other tools' results.",
      inputSchema: { id: z.string() },
      annotations: READ,
    },
    ({ id }) => run(() => tools.getObject(id))
  )

  server.registerTool(
    'get_daily_note',
    {
      title: 'Get daily note',
      description: "A day's note (today by default, in the user's time zone), with id null when the note has not been started.",
      inputSchema: { day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD'), space },
      annotations: READ,
    },
    ({ day, space }) => run(() => tools.dailyNote({ ...(day ? { day } : {}), ...(space ? { space } : {}) }))
  )

  server.registerTool(
    'write_daily_note',
    {
      title: 'Write daily note',
      description: "Append Markdown to a day's note, creating it with that text if needed.",
      inputSchema: { markdown: z.string().min(1), day: z.string().optional(), space },
      annotations: WRITE,
    },
    ({ markdown, day, space }) => run(() => tools.writeDailyNote(markdown, space, day))
  )

  server.registerTool(
    'query',
    {
      title: 'Query objects',
      description:
        'Objects of some types, filtered and sorted, like a query in the app. Fields are property names, "Relation.Field" through a relation, or title, tags, createdAt, updatedAt, createdBy, updatedBy, createdVia, updatedVia (the agent an object was written through: "createdVia is-not-empty" finds what agents wrote), date, type. People by username or name, "me" for the user ("Assignee contains me"). Operators: is, is-not, contains, not-contains, starts-with, is-empty, is-not-empty, is-checked, is-not-checked, gt, gte, lt, lte, before, after. Dates as YYYY-MM-DD.',
      inputSchema: {
        space,
        types: z.array(z.string()).optional().describe('Type names or ids; all types when omitted'),
        where: z
          .array(
            z.object({
              field: z.string(),
              operator: z.enum(['is', 'is-not', 'contains', 'not-contains', 'starts-with', 'is-empty', 'is-not-empty', 'is-checked', 'is-not-checked', 'gt', 'gte', 'lt', 'lte', 'before', 'after']),
              value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
            })
          )
          .optional(),
        match: z.enum(['all', 'any']).optional().describe('Whether every condition must hold (default) or any'),
        sort: z.array(z.object({ field: z.string(), direction: z.enum(['asc', 'desc']).optional() })).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: READ,
    },
    (input) => run(() => tools.query(strip(input)))
  )

  server.registerTool(
    'list_inbox',
    {
      title: 'List inbox',
      description: 'Items captured in the last days (Telegram, quick capture, agents…), newest first, with the objects in each; done items only when asked.',
      inputSchema: { space, days: z.number().int().min(1).max(365).optional().describe('Default 7'), include_done: z.boolean().optional() },
      annotations: READ,
    },
    ({ space, days, include_done }) => run(() => tools.inbox({ ...(space ? { space } : {}), ...(days ? { days } : {}), ...(include_done ? { includeDone: true } : {}) }))
  )

  server.registerTool(
    'create_object',
    {
      title: 'Create object',
      description:
        'A new object of a type (name or id, e.g. "Page", "Task", "Book"), with a title, properties and text in Markdown. It starts from the type\'s default template, or the one "template" names ("blank" for none; list_templates lists them and their questions, answered by "answers"); what you give wins over the template (tags are added to the template\'s). Returns it like get_object.',
      inputSchema: {
        type: z.string(),
        coverUrl: z.string().optional().describe("HTTP(S) cover image URL"),
        title: z.string().optional(),
        space,
        properties,
        markdown: z.string().optional().describe('Its text, in Markdown (after the template\'s)'),
        template: z.string().optional().describe('A template of the type by name, or "blank"'),
        answers: z.record(z.string(), z.string()).optional().describe("Answers to the template's questions, by question"),
        tags,
        icon,
        color,
      },
      annotations: WRITE,
    },
    (input) => run(() => tools.createObject(strip(input)))
  )

  const boardColor = z.enum(COLOR_NAMES).optional()
  const arrowLook = {
    path: z.enum(['straight', 'curved', 'elbow']).optional().describe("An arrow's course"),
    heads: z.enum(['end', 'both', 'none']).optional().describe('Which ends have a head (none: a plain line)'),
    startTip: z.enum(['arrow', 'dot', 'none']).optional().describe('What the start has (wins over heads)'),
    endTip: z.enum(['arrow', 'dot', 'none']).optional().describe('What the end has (wins over heads)'),
    fromSide: z.enum(['auto', 'top', 'right', 'bottom', 'left']).optional().describe('The side the line leaves from (auto: the facing one)'),
    toSide: z.enum(['auto', 'top', 'right', 'bottom', 'left']).optional().describe('The side the line arrives at'),
    dash: z.enum(['solid', 'dashed', 'dotted']).optional(),
    dashed: z.boolean().optional(),
    width: z.number().optional().describe('Line width in board units (0: the usual)'),
  }
  const elementLook = {
    rotation: z.number().optional().describe('Degrees clockwise (0: upright); not frames'),
    fill: z.enum(['tint', 'none', 'white', 'solid']).optional().describe("A shape's inside (tint: the usual)"),
    border: z.number().optional().describe("A shape's outline width (0: the usual)"),
    dash: z.enum(['solid', 'dashed', 'dotted']).optional().describe("A shape's outline or a stroke"),
    fontSize: z.enum(['sm', 'md', 'lg', 'xl']).optional().describe("A sticky note's text size"),
  }
  server.registerTool(
    'get_board',
    {
      title: 'Get whiteboard',
      description:
        'A whiteboard\'s elements (cards of objects, text, sticky notes, shapes, frames, pen strokes without their ink) with their boxes in board coordinates (x right, y down), and its arrows. format "canvas" gives the board as a JSON Canvas (jsoncanvas.org, Obsidian\'s format) instead, "mermaid" as a Mermaid flowchart (frames as subgraphs).',
      inputSchema: { id: z.string(), format: z.enum(['elements', 'canvas', 'mermaid']).optional() },
      annotations: READ,
    },
    ({ id, format }) => run(() => tools.getBoard(id, format))
  )

  server.registerTool(
    'edit_board',
    {
      title: 'Edit whiteboard',
      description:
        'Change a whiteboard in one step (make one with create_object, type "Whiteboard"). "add": elements; a card shows an object ("object": its id or exact title), text, sticky and shape hold "text", a frame has a "title"; give x and y to place one, else new elements are laid out in a grid to the right of the board; "ref" names a new element so "arrows" can use it. "arrows": from and to are refs or ids from get_board. "update": move, resize, recolor, retext, retitle, reshape or restyle elements (rotation, fill, border, dash, fontSize), set a card\'s view and fields, make a frame the cover (default scene), or relabel and restyle arrows (tips, sides, dash, width). "remove": ids (an element\'s arrows and the strokes drawn on it go too). "mermaid": a Mermaid flowchart ("graph LR; A[Idea] --> B{Choose}"), laid out as shapes and arrows, nodes named like an object of the space becoming its card. "canvas": a JSON Canvas to add. Returns the board as get_board does, with the ids given to refs.',
      inputSchema: {
        id: z.string(),
        add: z
          .array(
            z.object({
              ref: z.string().optional(),
              kind: z.enum(['card', 'text', 'sticky', 'shape', 'frame']),
              object: z.string().optional(),
              text: z.string().optional(),
              shape: z.enum(['rectangle', 'ellipse', 'diamond', 'triangle', 'parallelogram', 'star', 'heart']).optional(),
              title: z.string().optional(),
              color: boardColor,
              x: z.number().optional(),
              y: z.number().optional(),
              w: z.number().optional(),
              h: z.number().optional(),
              ...elementLook,
            })
          )
          .optional(),
        arrows: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().optional(), color: boardColor, ...arrowLook })).optional(),
        update: z
          .array(
            z.object({
              id: z.string(),
              x: z.number().optional(),
              y: z.number().optional(),
              w: z.number().optional(),
              h: z.number().optional(),
              text: z.string().optional(),
              title: z.string().optional(),
              shape: z.enum(['rectangle', 'ellipse', 'diamond', 'triangle', 'parallelogram', 'star', 'heart']).optional(),
              label: z.string().optional(),
              color: z.enum(COLOR_NAMES).nullable().optional(),
              ...arrowLook,
              ...elementLook,
              view: z.enum(['card', 'compact', 'embed', 'properties']).optional().describe("A card's look: its card, one line, its contents (a query's live results, the text), or its title with the properties in fields"),
              fields: z.array(z.string()).optional().describe('A "properties" card: the property names to list, in order'),
              cover: z.boolean().optional().describe("A frame: make it the board's default scene (where it opens, what previews show)"),
            })
          )
          .optional(),
        remove: z.array(z.string()).optional(),
        mermaid: z.string().optional(),
        canvas: z.union([z.string(), z.record(z.string(), z.unknown())]).optional().describe('A JSON Canvas, as an object or its text'),
        layout: z.enum(['down', 'right', 'up', 'left', 'grid']).optional().describe('Lay the whole board out after the edit: in layers along its arrows (with fewer crossings), or in a grid; frames are refitted around what they hold'),
      },
      annotations: WRITE,
    },
    (input) => run(() => tools.editBoard(strip(input)))
  )

  server.registerTool(
    'add_comment',
    {
      title: 'Add comment',
      description: 'A comment on an object, written as the user, under its text in the app (get_object lists the comments). @username mentions a member of the space.',
      inputSchema: { id: z.string(), text: z.string() },
      annotations: WRITE,
    },
    (input) => run(() => tools.addComment(input))
  )

  server.registerTool(
    'update_object',
    {
      title: 'Update object',
      description:
        'Change an object: its title, aliases, icon, color, properties (null clears one), its tags (added by default; "tagsMode" "remove" takes them off, "replace" sets exactly these), and its text: Markdown appended (default), put before the text ("prepend"), or replacing it ("replace"). "field" picks a text field by name when the type has several.',
      inputSchema: {
        id: z.string(),
        coverUrl: z.string().nullable().optional().describe("HTTP(S) cover image URL, or null to remove it"),
        title: z.string().optional(),
        aliases: z.array(z.string().trim().min(1)).optional().describe('Replace the alternate names used in search and links. Omit to keep them or pass [] to clear them.'),
        properties,
        markdown: z.string().optional(),
        mode: z.enum(['append', 'prepend', 'replace']).optional(),
        field: z.string().optional(),
        tags,
        tagsMode: z.enum(['add', 'remove', 'replace']).optional().describe('What "tags" does: add them (default), remove them, or replace all the tags with them'),
        icon,
        color,
      },
      annotations: { ...WRITE, destructiveHint: true },
    },
    (input) => run(() => tools.updateObject(strip(input)))
  )

  server.registerTool(
    'set_pinned',
    {
      title: 'Set pinned',
      description: 'Pin an object in the first sidebar section, or unpin it from all sections.',
      inputSchema: { id: z.string(), pinned: z.boolean() },
      annotations: WRITE,
    },
    ({ id, pinned }) => run(() => tools.setPinned(id, pinned))
  )

  server.registerTool(
    'capture',
    {
      title: 'Capture',
      description: "A note into today's daily note as a captured item, like the quick capture or Telegram; links in it are saved as weblinks.",
      inputSchema: { text: z.string().min(1), space },
      annotations: WRITE,
    },
    ({ text, space }) => run(() => tools.capture({ text, ...(space ? { space } : {}) }))
  )

  // Reminders (docs/reminders.md), when the server sends reminders.
  if (tools.remindersOn) registerReminderTools(server, tools)

  return server
}

function registerReminderTools(server: McpServer, tools: AgentTools) {
  const clock = z.string().describe('HH:MM, 24 h')
  const weekdays = z.array(z.number().int().min(0).max(6)).optional().describe('0 Sunday … 6 Saturday; every day when omitted')
  const reminderShape = {
    title: z.string().optional().describe('Its own title (needed for a reminder about nothing); the object’s otherwise'),
    when: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('object'), before: z.number().int().min(0).optional().describe('Minutes before a task’s or event’s start') }).describe('The object’s own time: a habit’s "Remind at" on its days, a task’s or event’s start'),
        z.object({ kind: z.literal('daily'), at: clock, days: weekdays }).describe('A time of day'),
        z.object({ kind: z.literal('wake'), after: clock, latest: clock.optional().describe('Start then anyway, wherever the user is'), days: weekdays }).describe('The first time the user is at the computer (the desktop app) from `after` on'),
      ])
      .optional(),
    content: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('target') }).describe('The object itself'),
        z.object({ kind: z.literal('tasks') }).describe('Tasks due today or overdue'),
        z.object({ kind: z.literal('tag'), tag: z.string().describe('Tag title or path'), count: z.number().int().min(1).max(5).optional() }).describe('Random objects with the tag (or a sub-tag)'),
        z.object({ kind: z.literal('query'), query: z.string().describe('A saved query (Query object) by title or id'), count: z.number().int().min(1).max(5).optional() }).describe('Random objects the query finds'),
      ])
      .optional()
      .describe('What the reminder shows, so even an ignored notification gets read'),
    ack: z.enum(['ok', 'done', 'type', 'say']).optional().describe('How it is answered: OK, doing the habit or task, typing its text word for word, or saying it out loud (typing or saying it on a habit marks the habit done)'),
    style: z
      .enum(['popup', 'fullscreen', 'notification', 'escalating', 'relentless'])
      .optional()
      .describe('How it reaches the user: popup (a desktop window floating over everything until answered), fullscreen (the desktop app over the whole screen), notification (every 30 min, notifications only), escalating (every 15 min, louder at each step, the screen at 45), relentless (every 5 min, Telegram at 10, the screen at 15)'),
    repeat: z.number().int().nullable().optional().describe('Minutes between repeats (2, 5, 10, 15, 20, 30, 45, 60, 90 or 120); null: only at the ladder’s steps'),
    steps: z
      .array(z.object({ after: z.number().int().min(0).describe('Minutes after it starts; the first step is 0'), channels: z.array(z.enum(NAG_CHANNELS)).min(1), urgent: z.boolean().optional().describe('ntfy priority 5, Web Push that stays, Telegram with sound') }))
      .min(1)
      .max(6)
      .optional()
      .describe('A ladder of its own (wins over style). Channels: push (phones and browsers), desktop (the desktop app’s notification), ntfy, telegram, popup (a desktop window floating over everything), takeover (the desktop app over the whole screen)'),
    snooze: z.number().int().optional().describe('Minutes a snooze lasts (5, 10, 15, 30 or 60)'),
    climbAfter: z.number().int().min(1).nullable().optional().describe('Snoozes that climb one step; null: snoozing never climbs'),
    escapeAfter: z.number().int().min(0).optional().describe('Seconds before the takeover offers its way out'),
    paused: z.boolean().optional(),
    skipIfEmpty: z.boolean().optional().describe('For tasks, tag or query content: skip an occurrence when nothing matches (true by default for tasks)'),
    openAfter: z.string().nullable().optional().describe('An object (id) the desktop app opens once it is answered; null: none, the default (the app stays out of the way)'),
  }

  server.registerTool(
    'list_reminders',
    {
      title: 'List reminders',
      description: "The user's reminders (about one object, with object): when each starts, what it shows, how it is answered, its ladder, and honest stats of the last 30 days (answered how and how fast, snoozes, skips with reasons, ignored). askingNow: the ones going on.",
      inputSchema: { object: z.string().optional().describe('Only the reminders about this object') },
      annotations: READ,
    },
    (input) => run(() => tools.listReminders(strip(input)))
  )

  server.registerTool(
    'set_reminder',
    {
      title: 'Set a reminder',
      description:
        'Make a reminder (without id) or change one: it asks until it gets a real answer, in a style (a desktop pop-up, the whole screen, notifications, or escalating through channels). On an object (a habit, task, event, or any object to be reminded of) or about nothing (with a title). Unset fields get what fits the object: a habit at its "Remind at", answered by doing it. Ask the user before making or loosening one.',
      inputSchema: { id: z.string().optional().describe('The reminder to change'), object: z.string().optional().describe('What a new reminder is about'), space, ...reminderShape },
      annotations: WRITE,
    },
    (input) => run(() => tools.setReminder(strip(input) as unknown as AgentReminderInput))
  )

  server.registerTool(
    'start_reminder',
    {
      title: 'Start a reminder now',
      description: 'Start a reminder now, whatever its time, to try it out: its first step goes out at once, then it repeats and climbs until answered, snoozed or skipped. Only when the user asks to see one.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ id }) => run(() => tools.startReminder(id))
  )

  server.registerTool(
    'remove_reminder',
    {
      title: 'Remove a reminder',
      description: 'Remove a reminder and its history (pausing it with set_reminder keeps them). Ask the user first.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id }) => run(() => tools.removeReminder(id))
  )
}

/** Optional fields left out rather than undefined (the tools' options use exactOptionalPropertyTypes). */
function strip<T extends object>(input: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as never
}

/** Answer one MCP request (POST; GET and DELETE get 405, there are no sessions). */
export async function handleMcp(request: Request, tools: AgentTools, version: string): Promise<Response> {
  // Without sessions there is nothing to stream to a GET or to end with a DELETE.
  if (request.method !== 'POST') return Response.json({ error: 'POST MCP requests here' }, { status: 405, headers: { allow: 'POST' } })
  const server = mcpServer(tools, version)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request)
  } finally {
    void server.close()
  }
}
