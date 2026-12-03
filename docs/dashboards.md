# Dashboards and Home

A dashboard is an object of the built-in type **Dashboard**: it has a title, tags, properties,
comments and backlinks like any other object, and its page holds **tabs**, each a **grid of tiles**:
text of its own, pages and other objects, live queries, today's note, today's agenda, habits and the inbox.
**Home** is the page a space opens with; a dashboard fits it best. Read with
[data-model.md](data-model.md), [sync.md](sync.md) and [whiteboards.md](whiteboards.md), which
dashboards follow closely.

## Using a dashboard

- **Add** (top right): **Text** (a rich-text tile, with `/` blocks, `@` mentions and checklists, kept
  in the dashboard itself), **Page or object…** (picked or made), **New query** (a Query object shown
  with its live results; its settings open until it selects something), **Today's note** (the daily
  note, edited in place, or a button that starts it), **On today** (the calendar's day as a list:
  tasks check off in place) and **Habits** (today's habits to check off). Dragging a link to an
  object (from the sidebar, a list, another page) onto the grid adds its tile where it is dropped.
- **The grid** has 12 columns when there is room (wider than 640 px) and stacks the tiles in one
  column when not (a phone, the side pane), in reading order. Tiles **fall up** until they meet
  another, so there are no holes: a bento grid. A tile set to **Fit height to contents** (text and
  the day's panels start that way) is as tall as what it holds, measured where it is shown, so the
  tiles under it move like a masonry grid's.
- **Move** a tile by the handle on its top edge (hover; on a touch screen it is always shown): the
  others make room, and the dashed box shows where it goes. **Resize** it by its bottom right corner,
  in columns and rows; changing its height stops it fitting its contents. Moving and resizing are off
  while the tiles are stacked in one column.
- **A tile's menu** (the `⋯` on its top edge): **Show as** for objects (a card, one line, its
  contents, or its title and properties; switching resets the tile to that view's usual size),
  **Open**, **Fit height to contents**, **No frame** (a heading over the grid), a **color** for its
  background, **Duplicate**, **Move to tab**, **Remove from dashboard** (the object itself stays).
- **Contents** of an object: a query's live results (with its settings), a picture, a whiteboard, or
  the editable text of anything else.
- **Tabs**: **+** adds one, a double-click (or the menu on a right click) renames it, the menu moves
  it left or right or deletes it with its tiles. Each device remembers the tab it had open.
- **Undo**: ⌘Z and ⇧⌘Z (or ⌘Y) outside a text undo this device's changes to the grid; text tiles undo
  in their own editor.
- On its own page the dashboard fills the page under a thin bar with its title, the **Home** button
  (makes it the space's Home, or stops it being) and **Details**, which opens the tags, properties,
  comments and backlinks beside it, as a whiteboard does. In the side pane it sits under the title.

## Home

**Settings › Home** turns it on for the open space: **New Home dashboard** makes a dashboard called
Home and uses it, **Choose a page…** uses any object. The Home button on a dashboard's bar, and
**Use as Home** in any object's `⋯` menu, do the same. With a Home:

- **Home** is the sidebar's first row, above Calendar;
- **⌘`** (Ctrl+` elsewhere) or **G H** opens it. In the desktop app on macOS it is **Go › Home** in
  the menu bar, which takes ⌘` before macOS spends it cycling windows; in a browser on macOS the
  browser may keep ⌘` for itself, and G H still works;
- the app's start page (`/`) opens it instead of the first pinned item.

Home is kept on the account (`User.home`, by space id), so every device has it, and it is each
person's own: members of a shared space choose their own. The server does not check the object
against the space (one made on a device may not have synced yet); a Home whose object is gone opens
as a missing page.

## How it is stored

Like a whiteboard's elements, the tabs and tiles live in the object's **Y.Doc**, in a `Y.Map` named
`dashboard` (`DASHBOARD_FIELD`): one entry per id, each a `Y.Map` of its fields.
[`packages/core/src/dashboard.ts`](../packages/core/src/dashboard.ts) reads and writes it.

| kind     | fields |
|----------|--------|
| `tab`    | `rank` (its order, [`rank.ts`](../packages/core/src/rank.ts)), `title` and `icon` (optional) |
| `object` | `objectId`, `view` (optional: `compact`, `embed`, `properties`; a card when left out), `fields` (optional: the property ids a `properties` tile lists) |
| `text`   | nothing more: its rich text is the fragment `dashboard:<tile id>` of the same Y.Doc |
| `daily`, `agenda`, `habits`, `inbox` | nothing more |

Every tile also has `tab` (its tab's id), `x`, `y` (column and row), `w`, `h` (columns and rows of
10 px) and, all optional, `auto` (fit height to contents), `color` and `bare` (no frame).

A dashboard without tabs of its own has one, `main`, untitled ("Main"); it is written the first time
it is renamed or another tab is added, so tiles made before keep their tab. A tile whose tab is gone
(deleted on another device meanwhile) shows in the first tab. A field of the wrong shape is
dropped and a kind this version does not know is skipped, so newer devices can add kinds.

**Layout** (`layoutTiles`): tiles in order of their stored row, then column, each placed at its
column as high as it fits under the ones already placed. The stored places only order the tiles;
after a move or a resize the device writes every tile's place as it then shows, so stored and shown
agree. Heights of tiles that fit their contents are measured on each device and never written, so
two devices of different widths do not fight over them.

The text helpers leave the map and the text tiles' fragments out (`textFields`, `writeContent` in
`packages/editor-schema/src/yjs.ts`). Instead `content.dashboard` is **derived** from them
(`dashboardContent`, called by `contentOfText`): each tab's title as a heading, then its tiles in
reading order, object tiles as object embeds and text tiles as their text. So a dashboard's objects
get a backlink, its text is in full-text search, and agents read it through `get_object` as Markdown
(with a `dashboard` line saying its tabs and tiles). Agents cannot rearrange a dashboard yet.

The page is [`DashboardGrid.vue`](../packages/web/src/components/dashboard/DashboardGrid.vue) (tabs,
layout, dragging, menus) and [`DashboardTile.vue`](../packages/web/src/components/dashboard/DashboardTile.vue)
(one tile). It opens the Y.Doc as a whiteboard does: the replica's copy, or one over the sync routes
without it ([`lib/remote-text.ts`](../packages/web/src/lib/remote-text.ts)).
