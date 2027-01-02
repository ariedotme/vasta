# Agents: the MCP server and the CLI

Agents (Claude Code, Codex, scripts) read and write Vasta through **an MCP endpoint on the server**
and **the `vasta` command**, which calls the same tools. There is no AI inside the app and no model
key to configure: the agents you already run do the work, as you, in your spaces.

## Tokens

Both need a token with the **Whole API** scope: Settings › Capture tokens, "Whole API (scripts,
agents)", one per agent so each can be revoked alone (or on the server:
`docker exec vasta vasta token add arie claude-code --scope api`). A token acts as its user: it
reaches the spaces the user is a member of and nothing else. Settings › Capture tokens › "Use with
agents" shows the commands below with the server's address (and the token, right after creating
one).

## The MCP endpoint

`POST <server>/mcp`, Streamable HTTP, `Authorization: Bearer <token>`. It keeps no sessions: every
request gets its own server (`packages/server/src/mcp.ts`), so GET and DELETE answer 405. Caddy
needs nothing for it (the answers are plain JSON, not streams).

```sh
# Claude Code
claude mcp add --transport http vasta https://vasta.example.org/mcp --header "Authorization: Bearer <token>"
```

```toml
# Codex: ~/.codex/config.toml, with VASTA_TOKEN set in the environment
[mcp_servers.vasta]
url = "https://vasta.example.org/mcp"
bearer_token_env_var = "VASTA_TOKEN"
```

The Claude app (claude.ai and the desktop app) adds remote MCP servers as connectors, which sign in
with OAuth; Vasta has no OAuth server and will not get one (Arie, 2026-10-19: MCP is for Claude
Code and Codex).

### Tools

| Tool | What it does |
| --- | --- |
| `recall` | What to know about the user before a task that depends on their life, preferences or notes (not for code or technical questions, and once a session at most): their instructions for agents, with `topic` the `related` objects, and the objects marked as agent `context`, as short previews with a `topic`, with properties and text without one or with `full: true` |
| `list_spaces` | The user's spaces; the default (capture) space is marked, and those read-only for agents; each with its instructions for agents |
| `add_comment` | A comment on an object, as the user (@username mentions a member) |
| `list_types` | A space's types with the user's description of each, its rules, the names of its properties (and of the `required` ones) and object counts; `type` gives one type with its properties in full (kinds, select options, relation targets, formulas), `full: true` all of them |
| `create_type` | A new type in a space: `name`, `plural`, `description` (how its objects are written, which agents follow), `icon`, `color`, `rules` (`cover`, `tags`) and `properties` to add, each described in words: `name`, `kind` (`text`, `rich-text`, `number`, `checkbox`, `url`, `date`, `select` with `options`, `person`, `relation` with `to`, type names), `required`, `multiple`, `withTime`. A name the space already has is refused |
| `update_type` | Change a type (`type` by name or id): name, plural, description, icon, color, rules, and properties to add. Properties are never removed or changed by agents: that is the user's, in the type's settings |
| `search` | Full-text search over titles and text |
| `get_object` | An object: type (and `typeDescription`), `aliases`, properties in words, tags (nested ones as paths), text fields as Markdown, backlinks (`id`, `title`, `kind`), `coverUrl`, `icon`, `color`, `pinned`, `agentContext`, who wrote it and through which agent, and what its type's rules say it lacks (`missing`) |
| `get_daily_note` | A day's note (today by default, in the user's time zone), or `id: null` when it does not exist |
| `write_daily_note` | Append Markdown to a day’s note, creating it with that text if needed |
| `query` | Objects of some types, filtered and sorted like a query in the app |
| `list_inbox` | Items captured lately (Telegram, quick capture, agents…) |
| `list_templates` | The space's templates (by type, the default marked) and snippets, with the questions they ask |
| `create_object` | A new object of a type, with properties and Markdown text; it starts from the type's default template, or `template` by name (`"blank"`: none), its questions answered by `answers`; `tags`, `icon` and `color` too |
| `update_object` | Title, aliases, properties (null clears one), tags (`tagsMode` add, remove or replace), icon, color and text: append (default), prepend or replace |
| `set_pinned` | Pin an object in the first sidebar section or unpin it from every section |
| `set_agent_context` | Mark an object as agent context (what `recall` returns every time) or unmark it |
| `trash_object` | Move an object to the trash, where the user can restore it for 30 days; agents never delete for good |
| `restore_object` | Take an object out of the trash |
| `list_reminders` | (These four only on a server that sends reminders.) The user's reminders ([reminders.md](reminders.md#insistent-reminders)), all or an `object`'s: when, content (a tag or saved query by title), answer, `style` (`custom` for steps of its own) and ladder, and the last 30 days' stats; `askingNow`: the ones going on |
| `set_reminder` | Make one (without `id`; on an `object`, or about nothing with a `title`) or change one: `when`, `content` (`target`, `tasks`, `tag` by title or path, `query` by title or id, with `count`), `ack`, a `style` (`popup`, `fullscreen`, `notification`, `escalating`, `relentless`) or `steps` and `repeat`, `snooze`, `climbAfter`, `escapeAfter`, `paused`, `openAfter` (a note the desktop app opens once it is answered; null: none). What is left out keeps its value, or the default that fits the object |
| `start_reminder` | Start one now, whatever its time (paused, or on a day its habit skips, too), to try it: the first step goes out at once, then it repeats and climbs until answered |
| `remove_reminder` | Remove one and its history (pausing keeps them) |
| `capture` | Add a capture to today’s daily note and the inbox (channel "agent") |
| `list_habits` | The habits: done on a day (today by default; the amount for daily goals), weekdays, streaks, rates, the last days |
| `log_habit` | Mark a habit done or not on a day, or set or add to its amount toward a daily goal |
| `log_food` | Log what was eaten (a space that tracks food): a line as after `/food` ([capture.md](capture.md#food); an item with kcal, "muffin ~350 kcal 12 g protein", is logged by its numbers, without a food, e.g. an estimate from a photo of a plate), or one `food` with an `amount` and `meal`; `day` for another day |
| `nutrition_day` | A day's meals with their entries (ids), totals against the goal, whether it counts, the week's budget |
| `delete_food_entry` | Take an entry off a day |
| `save_food` | Make or fill in a food: nutrients per `per` grams as on its label (kept per 100 g), brand, portions |
| `get_board` | A whiteboard's elements (cards with their object, text, sticky notes, shapes, frames, pen strokes without their ink) with boxes in board coordinates, and its arrows; `format: "canvas"` gives a JSON Canvas instead, `format: "mermaid"` a Mermaid flowchart (frames as subgraphs) |
| `edit_board` | Change a whiteboard in one step: `add` elements (`ref` names one for `arrows` in the same call; without `x`/`y` they are laid out in a grid to the right of the board), `arrows`, `update` (move, resize, recolor, retext, retitle, reshape, relabel; `rotation`; a shape's `fill`, `border`, `dash`; a sticky's `fontSize`; a card's `view` and `fields` (property names); a frame's `cover`, the default scene; an arrow's `path`, `heads`, `startTip`/`endTip`, `fromSide`/`toSide`, `dash`, `width`; arrows take those when added too, and new elements their styles), `remove`, `mermaid` (a flowchart laid out as shapes and arrows, nodes named like objects becoming their cards, subgraphs frames), `canvas` (a JSON Canvas to add), `layout` (`down`, `right`, `up`, `left` along the arrows, or `grid`: the whole board laid out after the edit) |

Without `space`, tools use the user's capture space; a space can be named by id or name. Types are
named by name, plural or built-in key (`page`, `task`…), properties by name, select values by
label, related objects by title (missing options and objects are created, like the captures do),
people (person properties such as a task's Assignee) by username or name, `me` for the user,
dates as `YYYY-MM-DD`, an ISO date-time, or words the captures read ("friday 15h"). Formula
properties are computed: `get_object` shows their values, `query` filters and sorts by them, and
setting one is refused. `get_object` also says who made the object and who changed it last
(`createdBy`, `updatedBy`, "Name (username)"); `query` filters on them and on person properties
("Assignee contains me"). In a space with sprints, a task's sprint is set by the sprint's title,
or "current" for the one whose dates hold today. Templates ([data-model.md](data-model.md#templates-and-snippets))
never show in `search`, `query` or the other listings, only in `list_templates`. `get_object` on a food adds `nutrition` (per 100 g, portions, brand), on a
recipe its ingredients and what it comes to; so an agent can log a plate from a photo with
`log_food`, or fill a food from its label with `save_food`, without the app holding LLM keys. Results are
JSON without indentation; objects carry a `url` to open them in the app (`VASTA_WEB_URL`, else the request's address).

`recall` with a `topic` looks wider than `search`: objects with all the words come first and, when
they are fewer than `limit` (10), objects with some of them follow, best first (rare words and words
in the title count more), down to 40% of the best one's score. Common words ("the", "de") are left
out there, and words of up to three letters match only whole. `search` still asks for every word.

A whiteboard is made with `create_object` (type "Whiteboard"); its elements are not in
`get_object`'s text but in `get_board` ([whiteboards.md](whiteboards.md)). A card names its
object by id, link or exact title in the board's space.

A dashboard (type "Dashboard") is read through `get_object`: its text lists what it shows, tab by
tab (a tab's title as a heading, pages as embeds, text tiles as their text), and a `dashboard` line
counts its tabs and tiles. Agents cannot rearrange one yet ([dashboards.md](dashboards.md)).

### What the user tells and keeps from agents

Settings › Agents (owners of the space change it) holds, per space:

- **Instructions for agents**: free text ("read the page About me first; save quotes as Echo
  with Author"). The endpoint sends each space's instructions with its own `instructions` when
  an agent connects (after Vasta's), so no CLAUDE.md or AGENTS.md is needed on each machine;
  `recall` and `list_spaces` return them too.
- **Agent context**: objects marked from their ⋯ menu ("Agent context") or with
  `set_agent_context`, like pinned objects. `recall` returns them every time: without a
  topic with their properties and text (up to 4,000 characters each), with one only as a title,
  type, link and short preview, so the answer stays small; `full: true` asks for the text anyway,
  `get_object` reads one.
- **Read-only**: agents read the space, and every write there is refused.
- **Hide this space**: agents do not see it at all (for every member's tokens).
- **Hidden tags**: objects with one of these tags, or a tag nested under one, never show up for
  agents: not in `search`, `query`, backlinks, the inbox, boards or `recall`, and `get_object` says
  there is no such object.

A type's **description** (its settings) is the user's own note on how its objects are written;
agents get it in `list_types` and as `typeDescription` in `get_object`. Any property, built-in
or custom, can be **required** (its settings in the type; `required` in `list_types`), and
a type can ask for a **cover** or **at least one tag** (`rules` in `list_types`): agent writes and API
writes with a token that leave them out are refused, saying what is missing (`Book rules:
Author is required; a cover is required`), so the agent can fix the object and retry. The app
only shows a warning on the object, so nobody typing is stopped mid-edit.

**Who wrote what.** A write through the MCP is recorded with the token's name as the agent
(`createdVia`, `updatedVia` on the object, `via` on its activity): the app shows "by arie via
Claude Code", and `query` (or a query in the app, "Created by agent") filters on it:
`createdVia is-not-empty` is what agents wrote. Name each agent's token after it (Settings ›
Capture tokens).

Writes go through the store like the app's own saves: the change feed tells open pages, and the
rich text is written to the object's Yjs document, so devices merge it with their own edits.

### Covers and pins

Pass an HTTP(S) image URL as `coverUrl` to `create_object` or `update_object`. Pass
`coverUrl: null` to `update_object` to clear it. Use `get_object` to inspect the current cover
and pin status.

| MCP tool | Example input |
| --- | --- |
| `create_object` | `{"type":"Page","title":"Trip","coverUrl":"https://example.com/trip.jpg"}` |
| `update_object` | `{"id":"page-id","coverUrl":"https://example.com/new.jpg"}` |
| `update_object` | `{"id":"page-id","coverUrl":null}` |
| `set_pinned` | `{"id":"page-id","pinned":true}` |
| `set_pinned` | `{"id":"page-id","pinned":false}` |
| `get_object` | `{"id":"page-id"}` |

The app uploads a local cover through the existing image upload flow. It stores the image as
a media object and sets the cover to its authenticated `/media/<key>` URL. CLI and MCP cover
writes currently accept remote URLs. Local-file support would need an authenticated upload
operation that receives the bytes. An MCP server cannot resolve paths on the client's device.

### Aliases

An object's **Aliases** row shows other names used in search and links. Add a name, select
one to rename it, or remove it with the × beside it. A comma can be part of a name.

`get_object` returns the list in `aliases`. To replace it, call `update_object` with
`{"id":"page-id","aliases":["NYC","New York, NY"]}`. Names are trimmed, blank names are
rejected and repeated names are kept only once. Omit the field to keep the existing names
or pass `"aliases": []` to clear them.

### Tags, icons and colors

`create_object` and `update_object` take `tags`, a list of tag titles. A path like
`recipe/breakfast` names a nested tag, level by level as the app does, and tags the space does not
have yet are made. On `update_object`, `tagsMode` says what the list does: `add` (the default, so
an update never drops tags unless asked), `remove`, or `replace`. Removing by a one-part name also
takes off a nested tag of that title. `get_object` lists tags by path.

`icon` is an emoji or a [Phosphor](https://phosphoricons.com) icon as `ph:<name>` (`ph:star`,
`ph:book-open`; weights as `ph:star-fill`, `-bold`, `-duotone`, `-light`, `-thin`), the set the
app's icon picker offers; unknown names are refused with a pointer to the list. `color` is one of
the app's palette: gray, red, orange, amber, yellow, lime, green, emerald, teal, cyan, sky, blue,
indigo, violet, purple, fuchsia, pink, rose. A tag's color colors its chips (and its sub-tags'
without one). `null` removes either.

| MCP tool | Example input |
| --- | --- |
| `create_object` | `{"type":"Book","title":"Dune","tags":["books","reading/2026"],"icon":"📚"}` |
| `update_object` | `{"id":"book-id","tags":["sci-fi"]}` |
| `update_object` | `{"id":"book-id","tags":["books"],"tagsMode":"remove"}` |
| `update_object` | `{"id":"tag-id","icon":"ph:book-open","color":"emerald"}` |
| `update_object` | `{"id":"tag-id","color":null}` |

Read a daily note with `get_daily_note` using `{"day":"2026-11-03"}`. To write the first
entry or append to an existing note, call `write_daily_note` with
`{"day":"2026-11-03","markdown":"## Morning\n\nA first entry."}`. Omit the date to use today.

### Markdown

Text goes in and out as Markdown (`packages/core/src/markdown.ts`): paragraphs, headings, lists,
to-dos (`- [ ]`, `- [x]`), quotes, code blocks, rules, tables, line breaks; bold, italic, strike,
code, `==highlight==` and links. Vasta's own pieces:

- a mention: `[Title](vasta://o/<id>)` or `[@Title](vasta://o/<id>)`, including in headings and table cells; of one block: `[@Title › its text](vasta://o/<id>#b-<block>)`
- an embedded object (a card, an image): `![Title](vasta://o/<id>)`; one block of it (read-only,
  following the original): `![Title](vasta://o/<id>#b-<block>)`
- a callout: a quote that starts with `[!NOTE]`
- a diagram: a code block in `mermaid` (```` ```mermaid ````), which the app draws

Toggles, groups and columns come out as their content; block colors and ids are not part of the
Markdown. So "replace" rewrites a text with what Markdown holds; "append" and "prepend" leave the
rest of the text alone (captured items in a daily note stay captured items).

## The CLI

`packages/cli` (`bin/vasta`, Node 24, no build). Link it into your `PATH` once, from the repository:

```sh
pnpm install
ln -s "$PWD/packages/cli/bin/vasta" ~/.local/bin/vasta
vasta login https://vasta.example.org <token>     # saved in ~/.config/vasta/cli.json (mode 600)
```

Or set `VASTA_URL` and `VASTA_TOKEN` instead of logging in.

```sh
vasta search dune
vasta show <id or link>                    # properties and text as Markdown
vasta today                                # today's note (vasta today 2026-10-18 for another day)
vasta new Book Dune --prop author="Frank Herbert" --prop rating=5 --text "Spice."
vasta new Task "Login breaks" --template Bug --answer "Who saw it?=Lena"
vasta templates                            # templates and snippets, with their questions
echo "- read chapter 3" | vasta append today
vasta set <id> status=done --title "Done it"
vasta new Page Trip --cover-url https://example.com/trip.jpg
vasta set page-id --cover-url https://example.com/new.jpg
vasta set page-id --remove-cover
vasta new Book Dune --tag books --tag reading/2026 --icon 📚
vasta set book-id --tag sci-fi --remove-tag books   # add and remove tags
vasta set book-id --set-tags books,sci-fi           # exactly these tags
vasta set tag-id --icon ph:book-open --color emerald
vasta set tag-id --color none                       # back to the default color
vasta pin page-id
vasta unpin page-id
vasta show page-id                         # current cover and pin status
vasta capture "call the dentist"
vasta inbox --days 3
vasta habits                               # ✓ done today, ○ not yet, – day off; streaks
vasta habit meditate                       # done today; "undo", "--day 2026-10-19"
vasta habit water +1                       # one more toward a daily goal ("5" sets it)
vasta food 2 slices of bread at breakfast  # log food; --day for another day
vasta nutrition                            # today's meals, totals against the goal, the week
vasta query --type Task --where "status is To do" --sort due
vasta board <id>                           # a whiteboard's elements and arrows
vasta board <id> --canvas > plan.canvas    # as a JSON Canvas file (Obsidian opens it)
echo 'graph LR; A[Idea] --> B[Plan]' | vasta board <id> --mermaid
vasta board <id> --import < plan.canvas    # add a JSON Canvas to a board
vasta board <id> --flowchart               # the board as a Mermaid flowchart
vasta board <id> --layout right            # lay it out left to right along its arrows
vasta tool get_object '{"id":"…"}'         # any tool, JSON in and out
```

`--json` prints the tools' answers as they are, for scripts. This is not the admin command of the
server machine (`pnpm vasta user add …`, `docker exec vasta vasta …`): that one manages accounts on
the server's database; this one talks to a server over HTTPS as a user.
