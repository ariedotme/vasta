# Browser checks

Playwright scripts that drive the web app in the isolated test env (`scripts/test-env.sh`: Vite on
5183 without a service worker, the server on 5184 serving `packages/web/dist` with it). They refuse
other addresses; never point them at the dev server on 5173/5174 or at production.

    scripts/test-env.sh &            # restart it after server edits; `pnpm --filter @vasta/web build` for 5184
    cd scripts/browser-checks && npm install   # once (browsers: npx playwright install chromium webkit)
    VASTA_DATA=<the test env's dir> node ../../packages/server/src/cli.ts token add tester ui-test --scope capture
    CAPTURE_TOKEN=<token> node replica.mjs chromium http://127.0.0.1:5183
    CAPTURE_TOKEN=<token> node replica.mjs chromium http://127.0.0.1:5184   # + reload offline (service worker)
    CAPTURE_TOKEN=<token> node replica.mjs webkit http://127.0.0.1:5184     # iPhone 15 profile
    node views.mjs [base]        # every screen, search, trash + Undo, second tab, logout
    node editor.mjs [base]       # slash menu, mention, undo, moving a block, image upload
    node weblink.mjs             # a weblink created on the replica, fetched by the server
    node device.mjs; node update.mjs
    node page-width.mjs [chromium|webkit]   # Vite on 5183 only: Appearance choice, persistence, object/daily-note widths, columns, phones and panes (MODE=json too; SETTINGS=0 skips the headless WebKit Settings hang)
    node phone-keyboard.mjs [chromium|webkit] [base]   # a note on a phone with the keyboard up (faked by shrinking visualViewport): a short note's and a long note's line being typed stay above it; the room made for it goes with it
    node phone-sheets.mjs [chromium|webkit] [base]   # phone menus are a bottom sheet (grab handle, 44px rows, dimmed page): a tap on the dimmed area, a pull on the handle and Back close it and touch nothing under it; a long-press menu's submenu slides in with a Back row; desktop width and a narrow window with a mouse keep the pop-ups (ALL=1: go on after a failure; SHOTS=<dir>: screenshots)
    node phone-bar.mjs [chromium|webkit] [base]   # the phone's bottom bar (a touch phone; not a narrow window with a mouse): five places, the current one marked, each opens its page, Search opens ⌘K and leaves the top bar; New makes a Task on the Tasks page and asks for a type elsewhere, in a sheet that stays when the keyboard comes up; the last row of a long list and of the trash scrolls clear; no New on a whiteboard, the share page or a reminder's, and no bar over a board in full screen; the drawer and a sheet cover it; the keyboard hides it; tapping the current place scrolls to the top; no label is cut short in any language; desktop has none (ALL=1: go on after a failure; SHOTS=<dir>: screenshots)
    node desktop.mjs [base]      # Settings › This device: download links, the desktop app's version and shortcut
    node firstsync.mjs [chromium|webkit]   # LAST_OBJECT=<id>: also open it offline
    node refused.mjs             # a refused change: toast, Settings list, dismiss (PHONE=1, SHOTS=<dir>)
    node httpsave.mjs            # HTTP mode: a rename made elsewhere while typing is not undone
    node calendar.mjs [chromium|webkit] [base] [phone]   # repeating dates: drag, resize, the three choices, bars, a repeating task's checkbox; phone = long press (chromium)
    node calendar-view.mjs [chromium|webkit] [base]   # the calendar layout of a type's view: picked from the layout menu, a task dragged to another day, one without a date dragged from the side list, a click on an empty day makes a task due then, Week saved with the view, created dates shown and not movable
    node table.mjs [chromium|webkit] [base]   # Columns menu, resizing, filters through a relation (MODE=json too)
    node formula.mjs [chromium|webkit] [base]  # a formula column, writing one in Type settings, sort, filter, the object page (MODE=json too)
    node blocks.mjs [chromium|webkit] [base]   # block colors, copy link to block, opening it, ids of duplicates (MODE=json too)
    node quotes.mjs [chromium|webkit] [base]   # save a passage as a quote, open it from the highlight, delete it (MODE=json too)
    node handover.mjs [base]     # a second tab takes the replica over when the first closes
    node mail-links.mjs [base]   # link types: an Apple Mail message: link pasted into a captured item stays a link, is saved and shows in the Inbox, a bare message://… pasted is one link, Re:meeting typed stays text, a javascript: link (pasted or in a URL property) does not become a link (MODE=json too)
    node file-drop.mjs [base]   # a file on the text embeds there; below the text and in the gutter it embeds at the end; an empty note becomes the file; the sidebar does not embed and stays on the note. On 5183, Settings refuses a file drag while the editor module is blocked
    node palette.mjs [chromium|webkit] [base]   # ⌘K: typing after an arrow pick puts the highlight back on the first row (Enter acts on it); Esc on suggestions leaves the line highlighted; a suggestion picked stays picked when a slow search lands, and a new list that lands late starts on its first row (MODE=json); reopening starts on the first row
    node typelink.mjs [chromium|webkit] [base]   # a /t/ link to a type of another space opens that space (page load and in-app); a missing, trashed or unshared type stays not found; MODE=json also: no "not found" while a slow lookup runs, and leaving before it ends does not switch spaces
    node capture.mjs [base]      # /Type in quick capture (embedded in today's note), a relation's values, ⌘K, the panel's bridge (MODE=json too)
    node share-target.mjs [base] # Android PWA share target (needs built app on 5184 for the service worker): manifest share_target, multipart POST /share → 303 redirect → /share preview → captured into today's note with channel "share"
    node toggles.mjs [base]      # Tab nests under the line above (a toggle), ⇧Tab takes it out, /Toggle on a written line (MODE=json too)
    node todo.mjs [chromium|webkit] [base]   # to-do checkboxes sit level with their item's first line (one line, wrapped, nested)
    node icon-color.mjs [chromium|webkit] [base]   # an object's own icon color, picked next to the icon picker: the page, the type's list and ⌘K show it; Type's color takes it away
    node blockrefs.mjs [base]    # @Title#… mentions a block, @@ embeds one read-only; it follows edits; links open the block (MODE=json too)
    node channels.mjs [base]     # Settings › Capture channels and Telegram's chats (the bot's state faked)
    node inbox.mjs [base]        # Settings › Inbox: the word for reviewed items, fading, in the inbox and the daily note
    node diagram.mjs [base]      # Mermaid: /Diagram drawn, code hidden and shown, a mistake's line, ```mermaid typed (SHOTS=<dir>: light and dark)
    node import.mjs <export.zip> [base]   # Settings › Import: a Capacities full export into a new space, the report, a type and an object (SHOTS=<dir>)
    node nutrition.mjs [chromium|webkit] [base] [phone]   # food tracking: Settings, a weekly goal, the picker, editing, a recipe, portions, /food in ⌘K, the Nutrition page, kcal in the month (MODE=json too)
    node board.mjs [chromium|webkit] [base] [phone]   # drag between columns and within one (manual order), "+", WIP limit, folding, swimlanes, card fields, Blocked; phone = long press (chromium) (MODE=json too)
    node group-by-date.mjs [base]   # Due groups in a list and board, date columns and swimlanes cannot move or add cards (MODE=json too)
    node listrows.mjs [chromium|webkit] [base] # Fields: add Due, reorder, wrap titles, switch layouts, reset; an embedded query and narrow rows (MODE=json too)
    node pane.mjs [chromium|webkit] [base] [phone]    # the side pane: off by default, Type settings' switch, a view's Full page choice, list, table, board and query clicks, the calendar still opening the page, editing, back/forward, reload, Esc, Open full page, resizing, trash + Undo; phone = the page (MODE=json too)
    node phone-back.mjs [chromium|webkit] [base]   # phone Back closes a dialog, the palette or the drawer and stays; a list comes back scrolled; the edge swipe opens no drawer in a browser tab (ALL=1: go on after a failure)
    node sprints.mjs [chromium|webkit] [base]   # Settings › Sprints (on, named Rodada), Current rodada and Backlog, a sprint's panel, Finish, Next (MODE=json too)
    node metrics.mjs [chromium|webkit] [base]  # the Tasks page's Metrics: numbers, done per week, cumulative flow (hover), what waits longest (SHOTS=<dir>: light and dark)
    node viewpin.mjs [chromium|webkit] [base]  # a view pinned in the sidebar from Tasks' … menu or by dragging its tab: its row opens the view and is the raised one, another view drops the link, deleting the view removes the row; Tasks pinned shows in its section; only a picked view is remembered; a link to a deleted view opens the first one; deleting a type drops its views' pins, and Home opens something that exists
    node people.mjs [chromium|webkit] [base]   # a shared space: Assignee picked on a task, "Edited … by", Mine, a filter on Me, a board by assignee, assignee: in ⌘K, comments, the bell, activity (needs a second account: see the script; MODE=json too)
    node invites.mjs [base]      # Settings › Server accounts makes an invite link; someone new joins with it, once (seed data: tester is the first account)
    node oidc.mjs [chromium|webkit] [base]   # Settings › Single Sign-On against a stand-in identity provider the script runs itself (start the test env with the OIDC_* settings named in its header; build the web app, base 5184): the login button below the form, a refused sign-in, connecting with the password, signing in, another person's session ended, Disconnect, a password change disconnecting it, phone width (SHOTS=<dir>)
    node scale.mjs [base]        # times on a big space (pnpm load-test 50000 --keep): first login, full replica, a big type page, Today, ⌘K, reload
    node panel.mjs               # the desktop capture panel page with the app faked: list, pick, Esc, growing (no server)
    MODE=json node views.mjs     # the same with the replica turned off (HTTP mode)

Notes: WebKit has no OPFS in an ephemeral context, so the scripts use a persistent profile; and
Playwright's WebKit keeps OPFS across profiles, so a WebKit run reuses the replica of the last one
(firstsync.mjs empties OPFS first). device.mjs's banner step times out (its `context.route` of `/`
does not reach the app's fetch in WebKit, likely because the service worker answers it);
update.mjs checks the banner.
For timing with more data, build a copy with extra objects and start the env on it:
`VASTA_TEST_SOURCE=<dir with vasta.db> scripts/test-env.sh`. In
headless Chromium wait a moment between a click and Enter (ProseMirror reads the click's selection
on `selectionchange`). On macOS, Meta+ArrowRight goes to the end of a line. When hover controls are
involved, walk the pointer step by step (see the project's UI test notes).
