# Changelog

What changed in each release, for the people who use Vasta. New entries go under **Unreleased**;
`scripts/release.sh` names that section after the version, and the release workflow puts it on the
GitHub release page.

## Unreleased

### Added

- **A bar along the bottom of a phone.** Today, Tasks, Inbox, Calendar and Search are one tap away
  at the bottom of the screen, the place you are on marked; a tap on the one you are on takes you
  back to the top of its page (the calendar to today). A round New button above it on the right
  makes a new object of the type whose page is open, or asks which type, as New in the sidebar
  does. The bar goes while the keyboard is up, and the menu at the top left still opens the
  sidebar. Search moved from the top bar into it. On a whiteboard the New button stays away, so
  the board's zoom and undo buttons are free (in full screen the bar does too), and so it does
  where you answer a reminder or save something shared to Vasta. On a larger screen, and in a
  narrow window used with a mouse, nothing changes.
  ([#120](https://github.com/ariedotme/vasta/pull/120), @bokehsec)

## 0.17.0 (2026-12-25)

### Added

- **Calendar layout for type views and queries.** Next to List, Grid, Wall, Gallery, Table and
  Board, a view can now be a Calendar: its objects on the days of a date you pick (Tasks by Due,
  Content by Publication date, or when they were created or last edited), by month or by week.
  Drag an object to another day to change its date, or a timed one's end to change how long it
  lasts; click an empty day to make a new one with that date. Objects without the date wait in a
  side list, from which they drag onto a day. The view's filters still apply, and it reads only
  the days shown. ([#109](https://github.com/ariedotme/vasta/pull/109), @lugopt)
- **Telegram: send a group, or one of its topics, to a space.** In a group the bot listens in, an
  owner or editor of a space sends `/space Acme` to link the whole chat, or the forum topic it is
  sent in, to that space: what members of Acme send there is saved in Acme, not in their capture
  space. Anyone else who writes there gets a reply that they don't have access to that space, and
  nothing is saved. Links are made and changed by the space's owners and editors (a topic of a
  linked chat by those of the chat's space too), not by contributors. A topic's space wins over the
  chat's; `/space` alone says where messages go, `/space none` removes the link. Settings › Telegram
  shows the links under each chat, to rename or remove. Private chats keep going to your capture
  space, and the bot's replies stay in the topic.
  ([#111](https://github.com/ariedotme/vasta/pull/111), @lugopt)
- **Share to Vasta from Android** ([#26](https://github.com/ariedotme/vasta/issues/26)). Installing
  Vasta as a web app on Android now adds it to the system share sheet for links, text and files,
  opening a capture screen to review, pick a space and save them into today's note. (iOS Safari
  still uses the Shortcuts recipe in Settings › Capture tokens.)
  ([#117](https://github.com/ariedotme/vasta/pull/117), @radhofan)
- **Contributors: a role between editor and read-only.** Owners can add someone to a space as a
  contributor (Settings › Space › Members, or `vasta space share --role contributor`).
  Contributors see everything and comment, and change only the properties a type opens to them
  (`contributors` on the property, set over the API for now), on every object or only where they
  are the assignee. The server refuses everything else they try, from the app, a sync, the API,
  an agent, a capture or Telegram: making or trashing objects, editing titles and text, tags,
  covers, types, views, the space and its calendars, and uploads. The app does not yet hide what
  they cannot change. ([#108](https://github.com/ariedotme/vasta/pull/108), @lugopt)
- **Formulas: the other side of a relation, and project progress from its tasks.** A formula can
  read the objects pointing to this one, by the name that side shows: on a project, `{Tasks}` is
  the tasks whose Project relation points to it and `{Tasks.Estimate}` their estimates. A new
  built-in field, Done, is true when an object's status is in the done category, and `countif()`
  counts the values equal to one, so a project's progress reads
  `countif({Tasks.Done}, true) / count({Tasks})`. Sorting and filtering by such a formula work as
  with any other. ([#107](https://github.com/ariedotme/vasta/pull/107), @lugopt)

### Changed

- **Menus on a phone come up from the bottom.** The small pop-up menus and pickers (a page's More
  menu, Sort, Group, date and property pickers, right-click and long-press menus) are now a sheet
  along the bottom of the screen, within reach of your thumb: a grab handle, rows at least 44px
  high and a dimmed page behind it. Tap the dimmed area, pull the handle down, or press Back to
  close it; a submenu slides in with a Back row at its top. On a larger screen, and in a narrow window
  used with a mouse, nothing changes.
  ([#116](https://github.com/ariedotme/vasta/pull/116), @bokehsec)

## 0.16.0 (2026-12-14)

> **Check your scripts if they call the MCP tools** (directly, or with `vasta tool`). Agents read
> the tools' descriptions and need nothing.
>
> - `list_types`: `properties` is now a list of names (`["Author", "Rating"]`), not of objects, and
>   the required ones are named in `required`. Pass `full: true` for the answer as it was, or
>   `type: "Book"` for one type in full.
> - `recall` with a `topic`: context objects carry a `preview` instead of `text`, `properties` and
>   `tags`. Pass `full: true` for those.
>
> Update the `vasta` command together with the server: an older one lists types without their
> properties' names.

### Added

- **An icon color for each object** ([#92](https://github.com/ariedotme/vasta/issues/92)). Next to
  the icon picker, **Icon color** gives one object's icon a color of its own (a red client's
  folder, say); **Type’s color** goes back to its type's. It shows wherever the object's icon does:
  the sidebar, lists, cards, mentions, embeds, whiteboards, dashboards, the calendar, the breadcrumb
  and ⌘K. Objects an agent already colored through the MCP now show that color too.
  ([#110](https://github.com/ariedotme/vasta/pull/110), @lugopt)
- **Sign in with your identity provider.** A server can offer **Continue with …** on the login
  screen for an OpenID Connect provider (tested with Pocket ID), once its settings turn
  it on (`OIDC_*`, docs/deploy.md). Each person connects their own account in **Settings › Single
  Sign-On**, confirming with their password; nobody is connected by name or email, and signing in
  never creates an account. Changing a password disconnects it, and says so. Details and limits:
  docs/accounts.md. ([#112](https://github.com/ariedotme/vasta/pull/112), @bokehsec)

### Changed

- **Calendar: show or hide each type.** The calendar remembers which dated object types you hide
  on this device. ([#99](https://github.com/ariedotme/vasta/pull/99), @Tejaa11)
- **Links to other apps: one list of link types, everywhere.** Which links worked depended on
  where they were: a `tel:` link worked in a note but not in the Inbox, and a link to an email as
  Apple Mail copies it (`message://…`) lost its address. Notes, previews (Inbox, board cards,
  templates), saved web pages, URL properties and the desktop app now follow the same list: web,
  mail and phone links as before, plus Apple Mail's `message:` links, also when pasted on their
  own. Anything not on the list stays plain text; in a URL property too, where a value such as
  `javascript:…` used to show as a link. The desktop app asks before it opens a link in another
  app for the newly opened types ("Open", "Always Open" for that type, "Cancel"); web, mail and
  phone links open as before. ([#104](https://github.com/ariedotme/vasta/pull/104), @bokehsec)
- **Agents call `recall` less, and it answers with less.** The MCP no longer tells agents to start
  every session with `recall`: only when a task depends on your life, preferences or notes, once a
  session, and not for code or technical questions. With a topic, the related notes come first and
  each agent context page comes as a short preview instead of its whole text; without a topic, or
  with the new `full: true`, the text comes as before.
- **Shorter answers for agents.** `list_types` gives each type's properties by name, and in full
  (kinds, options) for one `type` or with `full: true`. Every MCP tool now answers in JSON without
  indentation, which is about a third smaller in a long list. Scripts that read these answers may
  need a change: see the note at the top.

### Fixed

- **`recall` finds notes about a topic of several words.** It only returned notes with every word
  of the topic, so "nutrition diet goals protein" often found nothing. Notes with some of the
  words now fill the rest of the list, the best matches first. Search in the app and the `search`
  tool are unchanged.
- **Quick capture with Ctrl+Enter puts the cursor where a template puts it.** An object made from a
  template with `{{cursor}}` now opens with the cursor at that place, as it does when made from the
  app. ([#113](https://github.com/ariedotme/vasta/pull/113), @jay23606)
- **A file dropped on a note is embedded.** Dropping a file on the text inserts it there. Dropping
  it on the rest of the note — the title, the margin, or the space under a short note — inserts it
  at the end. A note that is only an empty line becomes the file. The file is not opened in the tab,
  and the desktop app no longer keeps the drop to itself.
  ([#105](https://github.com/ariedotme/vasta/pull/105), @Axl-D)
- **Subscribed calendars: times without a zone follow the feed's zone.** A feed that names its
  zone (X-WR-TIMEZONE, as some calendar services write it) and gives times without one had them
  read in your zone instead, so a team's 9:00 practice in another zone showed at 9:00 yours. A
  repeating event in a zone the feed doesn't describe also keeps that zone for every occurrence
  and for its end, instead of only its first start.
  ([#94](https://github.com/ariedotme/vasta/pull/94), @bokehsec)
- **Enter in ⌘K takes the first row of what you just typed.** After a lower row was picked with
  the arrows, typing a new line kept the highlight on that row, so Enter right away did nothing
  (a `/food …` or `/Page …` line was not saved and the palette stayed open) or took another row.
  A suggestion picked with the arrows after typing `/` also stays picked when the search lands, a
  new list of suggestions starts on its first row, and after Esc puts suggestions away Enter takes
  the line. ([#95](https://github.com/ariedotme/vasta/pull/95), @bokehsec)
- **Copying works on a plain http address.** Opened over http at a server's LAN address, Copy
  link to page or to block, a block menu's Copy, invite links, API tokens, a weblink's address and
  a board's Mermaid failed with "Could not copy…" or did nothing: browsers offer the clipboard
  there only through the older copy command, which Vasta now uses when the clipboard is missing.
  ([#96](https://github.com/ariedotme/vasta/pull/96), @bokehsec)
- **A link to a type of another space** (its page, e.g. that space's Tasks) opens that space and
  shows the page, as a link to an object already does; it showed nothing before.
  ([#97](https://github.com/ariedotme/vasta/pull/97), @bokehsec)
- **To-do checkboxes line up with their text** ([#100](https://github.com/ariedotme/vasta/issues/100)).
  The checkbox sat a few pixels above or below an item's first line; it is now centred on that
  line, whatever the font.

## 0.15.0 (2026-12-03)

### Added

- **Dashboards.** A new built-in type: tabs, each a grid of tiles you drag and resize. Tiles hold
  text of their own, pages and other objects (as a card, one line, their title and properties, or
  their contents: a page's text you edit in place, a query's live results, a picture), new live
  queries, today's note, what is on today, today's habits, and the inbox (marked reviewed in
  place). Tiles fall into place with no gaps, and one set to fit its contents grows with them, so
  columns flow like a masonry grid; each can have a color or no frame. Like a whiteboard, a dashboard fills its page with the details beside
  it, and on a phone its tiles stack in one column.
- **Home.** Pick a page (a dashboard, ideally) in **Settings › Home**, with the house button on a
  dashboard, or with **Use as Home** in any page's menu: it becomes the first row of the sidebar,
  above Calendar, opens with **⌘`** (or **G H**) and is where the app starts. Each person chooses
  their own, per space. Off until you choose one.
- **Regional formats apart from the language** ([#88](https://github.com/ariedotme/vasta/issues/88)).
  **Settings › Appearance › Formats** chooses, on each device, the region dates, times and numbers
  follow (British English with an English interface, say), a 12- or 24-hour clock, and the day
  weeks start on: in the calendar, the mini month, date pickers, weekday choices and habit charts.
  Left alone, formats follow the browser's own variant of the language (en-GB rather than en-US).

## 0.14.0 (2026-11-24)

### Added

- **Customisable cards on Board, Gallery, Grid and Wall views.** Under **Cards**, each layout of a
  view can independently toggle cover images (with a **Fit image** option for book covers and
  vertical images), text previews, property names, card size (S/M/L), and choose and reorder which
  fields — including tags — appear on cards.
- **Board: collapse and reorder sections.** Swimlanes can now be collapsed individually (or all at
  once from a section's menu), keeping column headers visible at the top; holding a dragged card
  over a collapsed section opens it. Both swimlanes and columns can be reordered by dragging their
  handle or from their menu (and reset back to default order), saved per view.

### Fixed

- **Board: folded tag and relation columns now show their title** instead of `…`.
- **Back on a phone closes what is open first.** With a dialog, a menu, the search or the side menu
  open, Back (or the iPhone's edge swipe) now closes it and stays on the page, instead of changing the
  page underneath it. Back and Forward also return a list to where you scrolled it, instead of its top.
- **iPhone: the left-edge swipe no longer opens the side menu in Safari**, where it is the browser's
  Back. It still opens it in the Home Screen app.
- **iPhone: the line you are typing in a note stays above the keyboard.** Writing low in a note, or
  at the end of a long one, went on behind the keyboard and its toolbar.

## 0.13.0 (2026-11-23)

### Added

- **Manage object types in Settings & create types from templates.** **Settings › Object types**
  lists every custom and built-in type in a grid so you can edit or delete types from one place.
  Creating a new type (from Settings, the sidebar or ⌘K) opens a dialog with **Create your own**
  front and center — with icon and color pickers — alongside a growing template catalog (starting
  with **Books**). When a template includes relations to other template types (like *Author → Person
  → Organization*), you can import the referenced type too in a chain, link an existing type in your
  space, or ignore the property.
- **Schedule tasks from the calendar sidebar.** The calendar's right panel now switches between the
  mini month and a **Tasks** sidebar (available in Month, Week, Three-day and Day views). Drag open,
  overdue or all-day tasks straight onto an hour slot to timeblock them as a 1-hour resizable block
  (or onto the all-day row or a month cell for a day-only date), drag blocks back onto the sidebar
  to clear their date, add tasks inline, filter by saved views or "Mine", and opt in custom types
  that have a date property — shown with a colored type chip when multiple types are enabled.

## 0.12.0 (2026-11-21)

### Added

- **Agents can make types.** Through the MCP, Claude Code or Codex can create a type (its
  description, properties and rules) and change one: rename it, describe it, set its rules and add
  properties. Removing or changing properties stays yours.
- **Pin a view to the sidebar.** "Pin view to sidebar" in a type's "…" menu, a right-click on the
  view's tab, or the tab dragged into a sidebar section puts that one view, such as a "Today" view
  of Tasks, in the sidebar; its row opens the type on that view.
- **Group by a date.** Views and queries can group by a date field: Earlier, Today, Tomorrow,
  This week, Next week, Later and No date. Boards show the date groups as columns or swimlanes,
  without moving or adding cards between them.
- **Choose the fields on a list's rows.** In a list view or query (also one embedded in a page),
  the new **Fields** menu picks what follows each title, a due date, a status or any property, puts
  them in order by dragging, and can wrap long titles. Only fields with a value show; without a
  choice, rows keep their tags and last-edited time.
- **Page width, on this device.** Settings › Appearance offers **Standard**, **Wide** or **Full
  width** for object pages and daily notes. Standard keeps text at its usual width and gives
  notes built with columns more room; side panes and whiteboards keep their own layout.
- **Automatic reminders for tasks, events, habits and food are configured per space in Settings › Reminders**,
  with timed tasks separated from timed events and a style picker for each (simple notification,
  pop-up, full screen, repeating notification, escalating or relentless). Pausing a custom reminder
  on an object also silences the automatic reminder for it.
- **Skip empty reminders.** Reminders showing today's tasks now skip days with no due or overdue
  tasks by default (configurable per rule, and available for tag and query reminders too).
- **Five languages in the app.** Vasta is now available in **English**, **Português**,
  **Español**, **简体中文** and **日本語**. It follows your browser or system language by default
  (falling back to English), and you can pick one per device in **Settings › Appearance › Language**;
  dates, numbers, calendar week start and built-in types/properties follow the chosen language
  (keeping any built-ins you renamed untouched).

### Changed

- **Settings › Reminders is scoped to the current space.** Switching spaces now shows only that
  space's rules, ongoing alerts ("Going on now") and automatic reminders, and new reminders save to
  the open space. Delivery channels, quiet hours and others' work notifications stay account-wide in
  Settings › Reminder channels.

### Fixed

- **A type's rules (needs a cover, needs a tag) are saved on the server.** Set in a type's
  settings, they stayed on that device and Settings › This device said the server did not take
  them. Set them again once: turn the rule off and on.
- **A type opens on the view you last picked in it** only once you pick one: the view it opened
  on by default was remembered too, so reordering views later didn't change where it opened.

## 0.11.0 (2026-11-17)

### Added

- **Reminders have styles.** Pick how a reminder reaches you: **Pop-up** (a window of the desktop
  app floats over everything until you answer), **Full screen**, **Notification**, **Escalating**
  or **Relentless**, or set its steps yourself with **Custom**. The pop-up needs Vasta for desktop
  0.11; it has rounded corners like the rest of Vasta.
- **Once you answer a pop-up or full-screen reminder, Vasta gets out of the way**: the app you were
  in comes back. Or pick a note for it to open instead (**Once I answer › Open a note…**).
- **Agents can set up reminders.** Claude Code, Codex and other agents connected through the MCP
  can list your reminders with their stats, make and change them (by style or step by step,
  showing a tag or a saved query by name), remove them, and start one right now so you can see how
  it feels.

### Changed

- **Insistent reminders are now just Reminders**, in Settings › Reminders, with their editor in
  parts: when it starts, what it shows, how it reaches you, how you answer it. The channels they
  and the habit, event and food reminders go through are Settings › Reminder channels.

### Fixed

- **A reminder answered by typing waits for Enter.** It took the phrase as soon as most of it was
  typed, before you finished.
- **Edit** and **New reminder…** in Settings did nothing once a reminder had been opened for
  editing.
- **Desktop (macOS): clicking a reminder's notification opens it.** The app now sends
  notifications through macOS's current notification system, which reports the click; macOS may ask
  once to allow Vasta's notifications.

## 0.10.0 (2026-11-17)

### Added

- **Insistent reminders.** A reminder that keeps asking until it gets a real answer. Set one on
  any habit, task, event or note with **Remind me…** in its menu, or on its own in Settings ›
  Insistent reminders ("an affirmation every morning"). It starts at the object's own time, at a
  time of day, or the first time you are at the computer after an hour; it shows the object,
  random notes with a tag or from a query, or today's tasks; and it stops only when you answer:
  OK, doing the habit or task, typing its text, or saying it out loud (which also marks the habit
  done). Until then it repeats every few minutes and climbs a ladder of channels you choose:
  phone, desktop, ntfy (up to its highest priority), Telegram (with buttons, or reply with the
  text), and at the top the desktop app taking the whole screen, which always offers a way out
  after a few seconds. Snoozing works, but every few snoozes climb a step; "Not today" asks why.
  Quiet hours hold everything. Each reminder has honest stats: how often it was done, snoozed,
  skipped (with your reasons) or ignored, so you can tune it.

### Fixed

- **Updating the desktop app looked like it did nothing.** After Install and Restart, the update
  downloaded with no sign of it, which takes minutes when GitHub serves it slowly. The window now
  shows how far the download is, then that it is installing; clicking again while it downloads
  no longer starts a second download.

## 0.9.0 (2026-11-17)

### Added

- **Instructions for agents.** Settings › Agents has a text box per space ("read the page About
  me first; save quotes as Echo with an Author") that every agent connecting through the MCP
  receives, so you no longer set up a CLAUDE.md or AGENTS.md on each machine.
- **Agent context and recall.** Mark any object as agent context from its ⋯ menu (a profile, your
  preferences, a project page). The new MCP tool `recall` gives an agent, in one call, the space's
  instructions, those objects with their text, and what matches a topic (`vasta recall` in the CLI).
- **Keep things from agents.** Per space, in Settings › Agents: make the space read-only for
  agents, hide it from them entirely, or hide every object with certain tags (and the tags nested
  under them) from search, queries, backlinks and recall.
- **See what agents wrote.** What an agent creates or changes is marked with its token's name:
  "Edited by arie via Claude Code" on the object and in its activity. Queries can filter on
  "Created by agent" and "Last edited by agent".
- **Required properties, covers and tags.** Make any property of a type required (in its
  settings, next to "Hide when empty"), and ask for a cover or at least one tag in the type's
  Rules. Agents and API scripts can't save an object without them (the error says what is
  missing); in the app the object shows a warning instead, so you are never stopped mid-edit.
- **Agents can move objects to the trash** (`trash_object`, `restore_object`; `vasta trash` and
  `vasta restore`), never delete them for good: you can restore them for 30 days.
- **"Copy link to page" in object menus**: the right-click menu of an object in the sidebar, a
  type view or query results, and the ⋯ More menu of an object's page and side pane now have a
  "Copy link to page" action. It copies `<server>/o/<id>` in the browser and `vasta://o/<id>`
  in the desktop app, matching existing block-link behaviour.

### Changed

- **Type descriptions reach agents**: an agent reading or creating an object gets its type's
  description with it, and follows the conventions you wrote there.

### Fixed

- **"Pin to sidebar" on Tasks did nothing**: the sidebar left Tasks out of its sections, as they
  have their own row at the top. Pinned to a section, Tasks now show there too. New spaces no
  longer pin Tasks, since they have that row; in an older space, Tasks may show once under Pinned
  (Remove from Pinned takes it away).

## 0.8.0 (2026-11-08)

### Added

- **A type opens on the view you last picked in it**, per type, on this device (it opened on its
  first view before).

### Changed

- **A repeating task set to done is due next time**: it keeps its to-do status with its due date
  at the next occurrence, as in other reminder apps; done on the last occurrence of a series that
  ends, it stays done, and another status meaning done (a "Dropped") ends it. On the calendar,
  only the occurrence it is due next has a checkbox (the first one not cancelled), and every
  occurrence of a series that ended shows as done. Done from two devices at once completes one
  occurrence, not two. Before, done finished the whole series.

### Fixed

- **A query embedded in a page** keeps its settings open while you edit them; they closed after
  each change, in the middle of setting up a filter.
- **Daily note templates on the calendar.** When the Daily note type has a default template, a
  day without a note shows a Start the daily note button that makes it from the template; the box
  to write in hid the template until something was saved.
- **A link to an object of another space** opens that space and shows the object's text and
  properties; only its title showed before.
- **Whiteboards**: on touch screens, zooming with two fingers keeps its anchor under the fingers
  without sliding or flashing on an iPad; fingers pan and only move what is already selected, while
  tapping selects an element or arrow (or clears the selection on empty space).
- **A link or embed** no longer loses its title and preview when its object is saved while its
  summary is loading.

## 0.7.1 (2026-11-07)

A hotfix for [0.7.0](https://github.com/ariedotme/vasta/releases/tag/v0.7.0).

### Added

- **Loose arrows on whiteboards.** The arrow tool dragged from empty space draws an arrow
  between two points, not joined to elements (from an element it still connects two elements).
  It takes the arrow tool's look, changes like any arrow in the selection bar (course, ends,
  line, width, color), moves, scales and copies like other elements, and each end has a handle
  to drag it.

### Fixed

- The text tool did nothing: a click on the board opened a text that closed (and went away)
  at once.
- On an iPad once the Pencil had been used, a finger with the text, sticky note, shape, frame,
  arrow or lasso tool only moved the view; those tools work with a finger again (with select,
  hand, pen and eraser a finger still moves the view).

## 0.7.0 (2026-11-07)

### Added

- **Side pane.** Type settings have **Open in side pane** (off unless turned on): a click on one of
  the type's objects in a list, table, board, gallery or query opens it in a pane next to the page,
  where it can be edited without losing your place; another click switches it. A view's layout
  menu and a query's settings can choose otherwise (Side pane or Full page).
  The pane has Open full page and Close (Esc), is made wider or narrower by its left edge (kept on
  this device), and is part of the address, so back, forward, reload and copied links keep it.
  Comments and activity stay on the full page. Mentions in text still open the page, ⌘-click
  still opens a new tab, and phones open the page as before.
- **Whiteboard styles for agents.** `edit_board` sets an element's rotation, a shape's fill,
  border and dashes, a sticky note's text size, an arrow's tips (arrow, dot or none at each end),
  sides, dashes and width, a card's properties view, and the board's default scene (a frame as the
  cover); `get_board` returns them.
- **Better flowchart layouts.** Mermaid flowcharts turned into boards cross fewer arrows, size
  each node to what it is (a card or a shape), and turn `subgraph` blocks into frames; dotted
  (`-.->`) and two-way (`<-->`) links keep their look. Agents can lay a whole board out
  (`edit_board` with `layout`: down, right, up, left or grid) and read a board as a Mermaid
  flowchart (`get_board` with format `mermaid`).
- **Undo and redo buttons on whiteboards**, next to the zoom, for when there is no keyboard (the
  two- and three-finger taps still work).

### Changed

- **Apple Pencil on whiteboards.** Once a pen touches a board it draws whatever tool is picked,
  and fingers move the view: a tap selects, and a finger drags only what is already selected, so
  panning never drags a card along. A palm, or a touch just as the pen lifts, is ignored. **Pen and
  fingers** in the board menu sets this per device (Auto, Pen draws, Fingers draw).
- **A new whiteboard toolbar.** The pen, shapes, sticky notes and arrows show a row above the
  tools: four pen presets (each a pen or a highlighter with its color, width and, for pens, a
  dashed or dotted line), the shapes, the notes' colors, the arrows' courses, and settings for
  the rest (a shape's fill and outline, a note's text size, an arrow's ends, line and color). The
  highlighter now has colors and widths too. The settings are kept on each device.
- **Lasso, turning and scaling on whiteboards.** The lasso tool (**Q**) selects what a loop
  encloses; a knob above a selected element turns it (snapping upright and to 45°, Shift in steps
  of 15°); several selected elements scale together by the corner of their box.
- **Better connectors on whiteboards.** Arrows at right angles route around elements (a U when
  both ends leave the same way, around the boxes when they face away), and a handle moves their
  middle segment. Each end can have an arrowhead, a dot or nothing, in three sizes; lines can be
  dotted, thin or thick, and leave from or arrive at a chosen side (let go on a side's dot while
  connecting).
- **Shape and note styles on whiteboards.** Shapes can be filled (a tint, none, white or solid)
  with a thin, regular or thick, solid, dashed or dotted outline; sticky notes have four text
  sizes, and show their color while dragged out. Both from the selection bar or the tool's
  settings.
- **Cards with properties on whiteboards.** A card's view can be its title and the properties
  you pick (a task's status and due date, a book's author…), shown live.
- **A default scene for whiteboards.** The scenes list renames frames and stars one as the
  board's default scene: where it opens the first time on a device, and what embeds without a
  scene of their own show.
- **Export a whiteboard as a picture** (PNG or SVG) or copy it as a Mermaid flowchart, and **lay
  it out** (down or right along its arrows, or in a grid) from the board menu; both act on the
  selection when there is one. `vasta board <id> --flowchart` and `--layout` do the same in the
  terminal.
- **A whiteboard fills its page.** The title is in a thin bar above the board, and tags,
  properties, comments and backlinks are in a **Details** panel beside it (closed until opened).

### Fixed

- Whiteboard arrowheads were missing in older Safari (an arrow showed only a gap before the
  element); they are now drawn in the arrow's color everywhere.
- A whiteboard's dot grid no longer drifts away from the elements while zooming in Safari.

## 0.6.2 (2026-11-06)

### Added

- Reminders as notifications on your phone and in browsers (Web Push): turn them on in Settings › Reminders on each device, and pick what each one reminds you of. On iPhone and iPad, in Vasta added to the Home Screen (iOS 16.4 or later); on Android and computers, in the browser too. Nothing to set up on the server.

### Fixed

- A blank white window after an update (desktop app, Safari, the installed web app). The browser could keep opening the previous version's page, whose files the new version no longer has; now the page is always checked with the server, the files of the current version stay saved for offline use, and a page that still comes up broken reloads itself once.

## 0.6.1 (2026-11-06)

### Added

- Name the other side of a relation: in a type's settings, a relation's "Name on the other side" is what the objects it links to show, e.g. "Wrote" on a person instead of "Books · Author". Agents see it too.

### Fixed

- Reminders reach the desktop app again after it reconnects (after an update, a restart or a network hiccup). Before, the server could lose track of the new connection and say "no desktop app open".
- Desktop (macOS): reminders show as a banner while Vasta is the app in front, not only in Notification Center.

## 0.6.0 (2026-11-06)

### Added

- **Whiteboards** (first version): a new built-in type whose page is an endless canvas. Put
  objects on it as cards (drag them in, or press @), write text anywhere, and link elements with
  arrows that can have a label. Pan, zoom and pinch with a mouse, a trackpad or a touch screen;
  undo and redo; a full-screen mode. Boards sync and merge across devices, offline too, and cards
  show up in their objects' backlinks. [Whiteboards →](docs/whiteboards.md)
- **Drawing on whiteboards**: shapes, sticky notes, a pen with pressure and a highlighter, an
  eraser, and frames that carry what is inside them. A bar over the selection sets colors and
  shapes, brings things forward or back, duplicates and deletes; moving lines things up with
  their neighbors; copy and paste work across boards. With an Apple Pencil, fingers only move the
  view, a resting hand draws nothing, and two- and three-finger taps undo and redo.
- **Draw on a card, note or frame**: pick the pen in the selection bar and what you draw sticks to
  that element, moving and resizing with it.
- A whiteboard's page fits the board to the screen, so it opens without scrolling.
- **Flowcharts and JSON Canvas on whiteboards**: paste a Mermaid flowchart on a board, or turn a
  Mermaid diagram in a note into a whiteboard, and it becomes shapes and arrows you can move, with
  nodes named like your objects becoming their cards. Export a board as a JSON Canvas (Obsidian's
  `.canvas`) and import one, from the board's menu.
- **Whiteboards in notes, live cards, linking arrows**: embed a whiteboard in a note, whole or
  one of its frames; show a card as one line or with its contents (a query's live results, a
  page's text); turn an arrow between two cards into a relation, so it shows in backlinks and
  queries. The board menu lists its frames to jump to.
- **Scenes on whiteboards**: a menu at the board's top left goes to each frame, with ‹ › to step
  through them like slides; an embedded scene fades out what lies outside its frame. Letting an
  arrow go over empty space offers a new note, text, shape or object at its end, and cards
  showing their contents scroll with the wheel.
- **Arrow styles and mentions on whiteboards**: arrows can curve or turn at right angles, have
  heads at either end or none, and be dashed; an arrow between two cards can mention one object
  in the other's text. Resizing lines edges up with neighbors, and cards showing their contents
  scroll by touch.
- **Agents edit whiteboards**: `get_board` and `edit_board` over MCP, and `vasta board` in the
  terminal, read a board and add, move, change and connect its elements, flowcharts and canvases
  included.
- Tag objects and set their icon and color from MCP and the CLI: `tags` (with `tagsMode` add,
  remove or replace), `icon` (an emoji or `ph:<name>`) and `color` on `create_object` and
  `update_object`; `--tag`, `--remove-tag`, `--set-tags`, `--icon` and `--color` on `vasta new`
  and `vasta set`. Missing tags are created, nested ones by path (`recipe/breakfast`).
- **Edit in tables.** Click a property's cell in a table view, or in a query shown as a table (also
  one embedded in a page), to change it right there: pick from a select, a person or a related
  object, set a date, type a text, number or link, and a checkbox toggles with one click. With the
  keyboard, Tab moves between cells, Enter or Space opens one, Enter saves what you typed and
  Escape puts it back. Formulas and long text stay read-only; the title still opens the object.
  Thanks to @bokehsec (#50).
- **Export a space** (Settings › Space › Export…, or `pnpm vasta space export` on the server):
  a ZIP with a Markdown file per object (properties in front matter, links between objects as
  links between files, so Obsidian and other apps read it), whiteboards as JSON Canvas, the files
  objects use, and everything as JSON with nothing left out. [Export →](docs/export.md)

### Changed

- **A new logo**: a soft tile with a V cut from its top, Vasta's own mark instead of a planet icon.
  It is the app icon (installed web app, desktop app, browser extension), the favicon (light and
  dark tabs), and the logo on the login screen and in the README. The files, colours and usage
  are in `design/logo/`.

### Fixed

- **Files are only served to the spaces that use them.** A picture, PDF, cover or link preview
  opens for members of a space whose objects use it; before, anyone logged in who knew a file's
  name could fetch it (#2).
- **No blur over the top of the app on iOS and iPadOS 27** when it is installed on the home screen
  (#45). The fix works around a system effect and may need another look after iOS updates.

## 0.5.1 (2026-11-04)

### Fixed

- **Vasta at a plain-http address** (e.g. `http://192.168.1.10:3000` on your network) can add
  properties, select options, views and the other things that get a new id again; browsers only
  offer `crypto.randomUUID` over HTTPS or localhost. Thanks to @natedwhite for finding the cause
  (#43).
- **Mentions with Markdown characters in their title**, such as an underscore, no longer gain
  backslashes each time an agent rewrites the page. Thanks to @bokehsec (#46).

## 0.5.0 (2026-11-03)

### Added

- Set, inspect or remove object covers by URL and pin or unpin objects from MCP and the CLI.
- Choose editor block spacing in Appearance settings, with a roomier default.
- Independently opt into logging desktop quick captures in the daily note or showing them in the inbox.

### Fixed

- Opening a calendar day or reading it through MCP and the CLI no longer creates an empty daily note.
- Markdown object links open their targets from headings and table cells, and imported task lists
  can be checked as soon as the editor opens.
- Instagram Reel weblinks use short titles and skip automatic readable-text extraction.
- The Tags tree displays custom tag icons.

### Changed

- **The toggle's arrow** is bigger and sits centered on the title's line; the lines inside line up
  with the title.

## 0.4.1 (2026-10-27)

### Added

- **Quick capture asks a template's questions.** With Settings › Desktop app › "Ask a template’s
  questions in quick capture" (off by default), a `/Type …` line whose template asks something
  shows those questions before it saves, in the dialog and in the desktop app's floating panel
  (after updating the desktop app). Questions the line already answers (`body:yes`) are not asked.
- **Tab nests lines in toggles, as in Capacities.** Tab on a line puts it inside the toggle above
  it, or turns the line above into a toggle holding it; Shift+Tab takes it back out (a toggle left
  empty is a plain line again). Lists keep their own Tab.

### Fixed

- **/Toggle on a line you already wrote** makes that line the toggle's title, instead of an empty
  title with the line inside. "Turn into" in the block menu offers Toggle too.
- **Templates: a formula with `{{…}}` or braces inside it** no longer lands in the new object as raw
  text. It is read as one formula, and a formula that does not work leaves nothing.

## 0.4.0 (2026-10-26)

### Added

- **Mermaid diagrams.** `/Diagram` (or typing ```` ```mermaid ````) adds one; it is drawn on the
  page, in your colors and in dark mode, and its code shows when you click it. Agents read and
  write diagrams as Mermaid code blocks.
- **Import from Capacities in the app.** Settings › Import takes a Capacities full export (the ZIP
  of Markdown files), on Windows, Linux and macOS and without the Capacities app, into a new
  space or one you have. Types, properties, tags, links, daily notes and media come over, and a
  report says what did not (queries need their filters again). [Import →](https://github.com/ariedotme/vasta/blob/main/docs/import.md)

### Fixed

- **Inbox:** objects you moved to the trash or deleted for good no longer show up there, as
  empty items that could not be opened.

## 0.3.3 (2026-10-25)

### Added

- **Templates: `ask()` with answers.** `ask("Body", "Yes", "No")` in a condition or a formula
  asks with buttons to pick from, so a choice can decide what a template adds without printing
  anything.

### Fixed

- macOS: **On this computer** starts again. Its server stopped right away ("signal: 5
  (SIGTRAP)") because the bundled Node.js was not allowed the memory it compiles JavaScript into.

## 0.3.2 (2026-10-23)

### Added

- **Ctrl+Enter in Quick Capture** (on macOS too) saves and opens what it made: the new object
  for a `/Type …` line, else today's note. Both the desktop app's floating panel and the app's
  own Quick capture dialog say so under the text.

### Fixed

- macOS: Quick Capture from another app no longer brings Vasta's window to the front from its
  second use on.

## 0.3.1 (2026-10-23)

### Added

- **The desktop app works without a server.** On first start, choose **Start on this computer**:
  the app runs Vasta itself, with nothing to install or set up, and your notes stay on that
  computer. The start page says what you give up (your phone, Telegram captures, backups are
  yours to make). The menu-bar item's **Open Notes Folder** shows where the notes are.
- **Move to a server**, from Settings › Server in the desktop app: paste a server's setup code or
  an invite link, choose a username and password, and your notes, their history and your files
  move into a new account there. Then the app switches to that server.
- Servers take notes moved from another Vasta (needed for the above): update your server before
  moving notes to it.

### Changed

- On the desktop app's own server, the account menu has no Log out or Change password, and
  Settings › Server accounts explains why there are no other accounts.

## 0.3.0 (2026-10-22)

### Added

- **Templates**: start a type's objects or each day's note from a template, with placeholders
  (`{{date:+7d}}`, `{{ask:With whom?}}`) and blocks shown only when a condition holds.
- **Snippets**: save a piece of text and insert it with `/`.
- Agents can list and use templates and snippets.

### Changed

- Typed lines (`/Task Ask Lena due:fri`) take English words only.

## 0.2.0 (2026-10-22)

The first public version.
