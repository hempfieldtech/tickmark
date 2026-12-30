# Changelog

What changed in each release, newest first. Development happens on feature branches merged into
`develop` (published as the `:dev` image for testing); a release merges `develop` into `master` and
tags it, which publishes `:latest` and the version tags.

## Unreleased

### Accounts and Settings

- **Profiles** (Settings → Account): a display name, an email and a picture, shown in the Share dialog, beside cursors and in the admins' user list. Signing in, sharing and managing users still go by the user name. With single sign-on, the name, user name and email from the provider are shown read-only and refreshed at each sign-in; an own display name and picture go first.
- **Each writing tool has its own switch** in Settings → Features (Outline, Word goals, Writing stats, Daily note, Unlinked mentions). If Writing tools was on, all five are.
- **One background sync interval for the whole server**: `TICKMARK_SYNC_MINUTES`. While it's set, the option in Settings → CalDAV accounts is greyed out and says what the interval is.
- **Editor and Templates moved into Settings → Features**, each under its own heading. Offline, Features opens for the Editor options.
- **Features has four groups of add-ons**: Task management, Writing, Sharing and API. Themes and custom CSS are no longer an add-on: they're always there.
- **The arrows in Settings' left pane unfold a section without opening it**; a click on a heading goes there and lights it up for a moment.
- **The changelog in the app**: Settings → About → Changelog…, or the command palette.
- The README is reorganised, so every heading holds only what belongs to it, with a contents list and the settings that were missing.

### Task lists
- **A `tasks` code block lists tasks from all your notes** in the preview, so a Today or This week page is just a note. Readable filter lines (overdue, due …, tag, folder, note, heading, text, priority, state, `not`, `or`), `sort by`, `group by` and `limit`, close to Obsidian's Tasks plugin; a line it can't read says so. Tasks tick in place by their own note's rules, with Undo, right-click for other states, and the note's name opens it at the task. Follows changes live. ⋯ → Insert task list… or the palette adds a ready-made one. Public links leave lists out. New: `GET /api/tasks/list`, `public/task-lists.js`, `public/shared/task-list-query.js`.

### Repeating tasks

- **Places in the month and year**, in words: `every month on the 1st and 3rd Monday`, `on the last weekday`, `on the 15th and last day`, `every year on the 4th Thursday of November`, `on the last Friday of the year`, and said the other way round (`every last Friday`, `every 2nd Tuesday of the month`). `every second Tuesday` and `every other Tuesday` are every 2 weeks; the README's Recurring tasks section says which wording means which. The Repeats menus offer the picked date's place in the month, the last weekday and the last day.
- **Rules with `BYSETPOS` no longer stop after one completion** ("the last weekday of the month" from tasks.org and other apps). Only week numbers, days of the year and hourly rules still can't be worked out.
- **Right dates for combined rules**: Friday the 13th, every day in January, monthly rules limited to some months, and 2-week rules in calendars whose week starts on Sunday used to ignore part of the rule.
- Habits uses the same dates as the task itself (one calculation now), and a rule written by another app is never reworded into a slightly different one.

### Calendar

- **Tapping a day's number on a phone no longer makes a daily note**; it picks the day, like the rest of the cell. With a mouse on a computer, a click on the number opens or makes that day's note. The day's list has a button for it everywhere.
- **Meeting notes** (Settings → Features → Calendar → Meeting notes, off until you switch it on): click an event to make its note or open it. Named by the event's day and title, from a template and in a folder picked the first time; one note per occurrence of a repeating event. The link is a `calendar-event` line in the note's frontmatter, so it lasts through renames, moves and a retitled event, and nothing is written to the calendar. An event's own text goes in as plain text.
- **Outlook and Exchange invitations show at the right time**: they name time zones their own way ("Pacific Standard Time"), which Tickmark didn't know, so an event from another time zone showed at the organiser's clock time. The zone's rules in the invitation are used now.
- Hovering an event shows its description as readable text, without HTML tags, rulers and doubled links.
- Google Meet and Teams details in a meeting note keep their lines and lose the rulers and doubled links around them.

### Appearance

- **A theme for light and one for dark, and a button to switch**: the sun or moon at the bottom of the sidebar, or *Theme: Switch light/dark* in the palette. Any two themes pair up, your own included, and Follow device now works with any pair. The pair follows you between devices; Light, Dark or Follow device is set per device. The theme you have stays, with a partner filled in. Saved as `prefs.themes` (`prefs.theme` is only read).

### Editing

- **No "Saved" while the Save button is there**: typing is still saved by itself, but only the button shows until you press it. Then it says Saved. Offline still shows at once, and so does a failed save, which used to vanish the moment it appeared.
- The preview no longer shows a note's frontmatter; ⋯ → Properties… and Source do.
- Saving a board card says just "Saved", unless a field you see had really changed elsewhere meanwhile: then it names it.
- **The Save button shows only while there's something to save**: it appears when you type and goes once it's saved, in Preview too. Ctrl+S works as before.
- **Diagrams and maths** (Settings → Editor, off until you switch it on): ` ```mermaid ` blocks show as diagrams and `$x^2$`, `$$ … $$` or ` ```math ` as formulas, the way Obsidian and GitHub write them, in the preview, embeds, descriptions, public links, print and the HTML export (Word keeps the source). Amounts like $5 stay text. Mermaid 12.4.1 and KaTeX 0.19.1 are part of Tickmark, load only for a note that uses them, and are kept for offline use after that. Diagrams are drawn in a separate hidden page with its own strict policy and shown as pictures, so nothing in one can run, load anything or restyle the app.

### Sharing

- **Live collaboration belongs to public links now**: its switch is under Public links and only decides whether a link can be set to Can edit. Between people here, Can edit always works, live cursors included, with no switch.
- **Create public link showed nothing with Brave Shields or a social blocklist on**: their rules hide anything with the class `share-head`, which the dialog used.
- **Share a folder or a note with someone else on the same server**, to read or to edit together. A new add-on in Settings → Features (Shared folders and notes), off until you switch it on, and both people need it on. The other person sees it under **Shared with me** in the sidebar and works in the owner's own files: there's one copy, changes and (with Live collaboration) cursors show live, its tasks sync with the owner's task list only, and what's deleted in a shared folder goes to the owner's trash. A note shared by itself is only its owner's to rename, move or delete. Stopping, or leaving, ends it at once. `/api/folder-shares`, `<data>/folder-shares.json`.
- **One Share… dialog** for folders and notes: the people who sign in here first, then a public link for anyone. Share or Create public link starts it, a menu sets Read only or Can edit, and Remove ends it. A link's Can edit is only offered while Live collaboration is on; with it off, a line under Public link says so. Public links are now listed under Shared folders and notes in Settings → Features (they still work without it), and Settings → Public links is now **Sharing**, with everything you share.

### Habits

- Skipping an overdue habit (yesterday's, after midnight) now skips that day only: the skip shows on the day it was for, and today's stays due instead of the task jumping past today.
- The Overview heat map counts a skipped habit as not done on the day it was due, and its hover text says so ("0 of 1 done, 1 skipped"); before, a skipped day read "0 of 0 done".

## 0.29.0

### Editing
- **Tabs** (Settings → Editor, per device, not on phones): open notes in a row above the note. Opening a note replaces the current tab unless it has typed changes (then a new tab); middle-click or Open in new tab opens another. Switching keeps each tab's place, cursor and typed changes without asking; closing one with typed changes asks Save / Discard / Keep editing. Restored on reopen (`openTabs`), follow renames; Calendar and Habits stay outside. Drag a tab to reorder the row (a line shows where it lands; the order is kept).
- **Leaving a note you typed in asks Save, Discard or Keep editing** (another note, the Calendar, Habits). Typing still saves as you pause; Discard puts back the note as it was before the typing (merged on the server, so a change made elsewhere meanwhile stays). Clicks never ask. The three-way merge moved to `public/shared/merge.js` so the app can carry other changes into the copy Discard restores.
- **Notes kept in due-date order re-sort when a due date changes anywhere**: Habits, the Calendar, board cards (one place: `editBoard`), `PUT /api/v1/task`, and typed dates on Save or leaving the note (`sortAfterDueChange` in shared/tasks.js). Sync already did.
- **Zen mode is a button now**: Settings → Editor → Zen mode makes Zen available (`prefs.zenAvail`) with a button at the top right ("Enter Zen Mode (Ctrl+Shift+Enter)" / "Exit Zen Mode (Esc)"); turning the setting on no longer enters Zen. Off, there's no button, Ctrl+Shift+Enter and the palette command do nothing, and Focus and Typewriter are greyed out. Devices that were in Zen start with it on. Being in Zen stays on the device you're using (only the Zen mode setting follows your account), so entering Zen on one device doesn't on the others.
- **Edit / Preview for descriptions.** The card editor's description and a new event's description have a switch to see the Markdown drawn. It opens on Preview when there is a description and on Edit when there's none; a click on the preview edits it.
- **Start page** (Settings → Editor → Start on this device): the note open last (as before, the default), nothing, a chosen note, the Calendar or Habits. Each device has its own choice, so a phone can start on Habits and the computer on a note (saved on the server per browser; a device that hasn't picked uses the first, shared choice). A chosen note that's renamed or moved stays chosen, and one that's gone falls back to the note open last.
- **Save shows where you type.** In Preview a tick or a new task saves at once, so the Save button only shows in Source and Split view (and in Preview only while typed changes are still waiting to go out).
- **No task counts on notes without tasks.** The bar under the note showed "0 to do · 0 in progress" on every note; it now shows the task states only on notes that have checklist items.

### Writing
- **Formatting keys**: Ctrl+B bold, Ctrl+I italic, Ctrl+Shift+X strikethrough, Ctrl+K link, Ctrl+1 … 6 headings (Ctrl+Alt+1 … 6 too); each wraps the selection or the word under the cursor, and again takes it off. Vim mode keeps its own keys.
- **A formatting bar on phones**, above the keyboard while you type in Source: bold, italic, strikethrough, heading, link, list, checklist, outdent, indent.
- **Find and replace** (Ctrl+H): matches highlighted in the text, next/previous, replace one or all (one undo step), match case, whole word and pattern options.
- **Tables**: Tab / Shift+Tab move between cells and line the columns up, Tab in the last cell adds a row, Enter starts a new row; palette commands to tidy a table, add a row or a column.
- **Smarter paste**: a link over selected words makes a Markdown link; rich text from a web page or document becomes Markdown (cleaned by the note sanitiser first); Ctrl+Shift+V pastes plain text.
- **Focus and typewriter modes** for Zen (Settings → Editor, per device): dim all but the current paragraph; keep the typing line in the middle.
- **Footnotes** (`text[^1]` and `[^1]: the note`): numbered in reading order in the preview, gathered at the end with a link back; in embeds and public links too.
- **Callouts**: a quote starting with `[!note]`, `[!tip]`, `[!warning]`, `[!danger]` and the other Obsidian and GitHub types is a coloured box with an icon and title, in the theme's colours; `[!type]-` starts folded, `[!type]+` can fold.
- **Print or save as PDF** (⋯ menu, palette, or the browser's own print with a note open): only the note, on white, a new page before each later top heading, links' addresses written out, folded callouts open.
- **Export as HTML or Word** (⋯ menu, palette): a standalone page (no scripts can run in it) or a `.docx` with Word headings, lists, checklists, callouts, code, tables, links and real footnotes. A folder's menu exports all its notes as one document, in name order, each from a new page. All made in the browser: no new server endpoint.
- **Writing tools, a new add-on** (Settings → Features, off until you switch it on):
  - **Outline** (⋯ → Outline, Ctrl+Shift+O): the note's headings beside it (a drawer on phones); click to go there, the current section is highlighted as you scroll or type, and dragging a heading (or its up and down arrows) moves its whole section. One Ctrl+Z undoes a move.
  - **Word goal per note**: `word-goal` (and optionally `word-goal-due`) in the frontmatter shows progress in the bar under the note, words a day still needed for a deadline, and a ring beside the note in the sidebar.
  - **Writing stats**: words written per day as a heatmap (year or month), totals, streaks, best day, and the notes and folders written most, from the word counts Habits' goals already keep.
  - **Daily note** (sidebar → Today's note, Alt+Shift+D): one note per date in a folder, made from a template picked the first time; ‹ Today › arrows beside its name, and the Calendar's day numbers open each day's note.
  - **Unlinked mentions** under the backlinks: other notes that name this one without linking it, with a Link button.
- **Reading time and selection count** in the bar under the note (for everyone): the reading time, the words in a selection (editor or preview), and a click on the word count shows sentences, paragraphs and the average sentence length.
- Ctrl+Shift+O no longer opens the quick switcher (Ctrl+O still does).

### Templates and daily notes
- **Date formats in template variables**: `{{date:DD.MM.YYYY}}`, `{{date:dddd, D MMMM}}`, `{{time:h:mm A}}` (tokens as in Obsidian; plain `{{date}}` stays YYYY-MM-DD). Works in templates, `[[{{date:…}}]]` links and daily note names (`public/shared/template-vars.js`; README → Template variables).
- **⋯ → Apply template… is just a search box and the templates**, in place of the ⋯ menu, instead of opening inside it.
- **Daily note dialog**: the folder is a dropdown of your folders (not Templates or hidden ones) with New folder… first, which makes the folder on Save; a **note name** with variables (a name without a date gets the date added: `Journal` → `Journal 2026-12-08`); the dialog shows today's name as you type. `{{title}}` in the daily template is the note's name. Saved as `prefs.daily.name`; the ‹ › arrows and Calendar day numbers read names back with the same pattern.

### Habits
- **Habits, a new add-on** (Settings → Features, off until you switch it on): every repeating task as a habit with its streak and its days. Done checks the task in its note; ticking it anywhere else (its note, a board, the Calendar, a task app) counts too. Days can be ticked or unticked by hand, and repeating tasks that aren't habits can be hidden from any view (⋯ → Hide from Habits). The server keeps a log of completions, since a repeating task leaves no completed copy behind.
- **Four views**, picked from the View dropdown in the header (kept per device): Overview (the default: a year-long heatmap of all habits across the top, today's Done tiles, then this week as quiet rows), List (one row per habit with the last 7 days), Week (a table of this week's days, like a paper tracker) and Today (big tiles for what's due now, then what's coming up). Habits are in due-date order, soonest first, so one moves the same way whether it was ticked in Tickmark or in a task app. Empty day boxes are coloured from the theme's text colour, so they show on every theme, and a due time shows with the rule: "every day @ 15:30".
- **Skip** (⋯ → Skip this one, every view): moves the task on to its next date, in its note and the task app, without counting it as done. A skipped day shows striped and counts against the streak like a missed one (it starts again), and as not kept.
- **Done habits leave Overview's tiles**: a habit done today no longer stays among today's tiles with a green circle; when none are left it says All done for today. Its row in This week still shows Done today.
- **Done and Skip show at once**: Habits shows the tick, the next date and the new order before the save is back, then checks with the server right after it (it used to wait almost a second, then reload).
- **Year or Month heatmap.** Overview's heatmap has a range picker: a year of weeks (the default) or this month as a calendar with the day numbers. Kept per device.
- **Only real habits and days in reach** can be marked, skipped or hidden (security pass 0.29.0): the server took any name and any date, so a demo visitor could keep growing their sandbox's database.
- **The View dropdown follows the theme** instead of the browser's own white box.
- **New habit** (+ New habit in the header; just + on a phone): name, how often (or a custom rule), first due day and time, priority and an optional description, like a task. With a CalDAV account picked it goes in that account's note from Settings with its tag, so it syncs; otherwise in a note you pick, or a new one.
- **Goal habits** (New habit → Goal): ticked for you when a measure from your notes reaches a goal on a day it's due: words written that day, or checklist items finished that day, across all notes or in notes and folders you pick. Written in the note as `🎯 500 words in Writing/` before the 🔁 rule; Habits shows today's progress ("🎯 312/500 words today"). A due day that ends short of the goal counts as missed and moves on. Words count as you add them (a note's growth that day; deleting text takes none off, a note copied in from outside doesn't count). No sync option for these yet.
- **The view dropdown stands on its own**, without the word "View" next to it.
- **Edit habit… has every option New habit has**, for plain habits too (it was Edit goal…, for goal habits only, with name, goal and rule): Tick or Goal, how often and Repeat from, due date and time, priority, description, CalDAV account and note. Another note or account moves the item there with its description and sub-items; its days and streak follow it.
- **Where Habits looks** (Settings → Features, under Habits): all notes, or the notes and folders you pick. Goal habits show wherever they are. Picked notes and folders follow renames.
- **New add-ons start off on existing setups.** A setup that already has its Settings → Features switches gets later add-ons switched off, so nothing new appears unasked.

### Repeating tasks
- **Done late lands after today.** A repeating task checked off when overdue moves to its first date after today, like tasks.org, instead of one step from its old date (a daily task three days late is due tomorrow, not still overdue). Habits counts both that and a task app's single step as done.
- **Repeat from: The due date / When it's done**, a clear choice in the card editor and the habit dialogs, instead of the "Count from when it's done" box. Each task picks its own.

### Sidebar
- **Pin to top**: the pin button on a note's or folder's row in the file tree (shown on hover, beside New note / New folder and ⋯) keeps it above everything else in its folder, folders included, so Inbox can sit at the top. A pinned row keeps a filled pin; clicking it again puts the row back in name order. Used by touch (no hover), Pin to top / Unpin are in the row's ⋯ menu instead, and only pinned rows show the pin. Pins are saved with your settings (`prefs.pinned`), so they show on your other devices at once, and follow renames and moves.

### Calendar
- **Picking one note keeps the events.** With Show events on, choosing a note in the Calendar's note filter hid every event; events belong to no note, so the filter now narrows only the tasks.

### Embeds
- **Embedded notes and boards follow their note.** When a note shown as an embed (text or `|kanban`) changed on the server, from a CalDAV sync, another device or another editor, the note holding it kept showing the old copy until it was reopened. It now redraws as soon as the change arrives (after a drag in progress finishes), and catches up after time in the background.

### Preview
- **A task's notes go on their own lines.** Lines indented under a checklist item (its description in the task app) ran on after the item's title in the preview; they now sit under it, in embeds and public pages too.
- **Wrapped tasks line up.** When a task's title, tags, rule and date wrap (on a phone), the next line starts under the title instead of under the checkbox, where it looked like another item. Sub-items and notes start under the title too.
- **A blank line between tasks no longer turns titles into notes.** With a blank line anywhere in a list, every task's title moved onto a greyed line under its checkbox, looking like a sub-item.

### Public links
- **Embedded notes leave no trace on public pages**: no "isn't shown here" notice; a board of a note outside the share (or of a missing heading) is left out the same way, with the paragraph it leaves empty.

### Settings
- **Settings → Features laid out like the other pages**: add-ons are in three groups (Task management, Writing, Customising and sharing), each a heading with a line under it, and the left pane lists the groups under Features like CalDAV's headings; no folds. An add-on's options (Habits: where it looks; Writing tools: the daily note setup) show under its switch while it's on. Live collaboration is its own switch in Writing. Vim mode is only in Settings → Editor now. The file tree's Vault name has no tooltip any more.
- **Single sign-on set up in the environment is read-only in Settings**: when `TICKMARK_OIDC_ISSUER` comes from the environment, a banner at the top of Single sign-on says so and every field is greyed out (no Save or Turn off); Copy on the redirect URI and Test on the issuer still work. The server refuses changes then too (409). Without it, the page works as before; a single field set in the environment is just greyed out, with one note at the bottom instead of a ".env" tag on each.
- **The left pane's arrow only on sections that list something**: Single sign-on (single-user), Public links (admins) and Backup (non-admins) showed an arrow with nothing under it.

### Tooltips
- From the tooltip review (Features/Tooltips): tooltips that only repeated a button's label or icon are gone (Calendar, Habits, Trash, Settings, sidebar edge, sidebar toggle, Source, Save, Help, Note actions, Set up CalDAV sync, the demo's sync button). Offline is now a notice at the top of the sidebar with Check now, instead of the sync button's tooltip. A synced item's mark names its account ("Syncs with Work"); the checkbox itself has no tooltip. Live collaboration's people row just says Also editing this note.
- Second round: no tooltips on due and repeat chips, a checkbox in an embedded note, a task description's preview, a board column's header and edge, or Reset widths. A board column's name says "<name> Settings"; a card's sync mark names its account like the one in a note does; each state count in the bottom bar says "Click to filter by <state>".
- Third round: no tooltips on the bottom bar's checklist counts as a whole, a card's repeat mark, the Calendar's note and account filters and + New, the Habits view picker, + New habit, ⋯ and goal line, the New habit kinds, the phone Settings menu button, every dialog's close button, offline-greyed Settings sections (About says why), the template Preview button or a Sync history entry's time. The sync timers say "0 is off"; a task's sync mark in Settings → Tasks names its account. The Calendar's account filter starts at All accounts, and the New habit kinds are Habits and Goal. A card's ⋯ says Options and its menu lists the columns by name (no "Move to").
- Fourth round: no tooltip on a user's SSO mark in Settings → Users, and no ".env" tag with a tooltip on every Single sign-on field (see Settings).

### Speed
- **The app's files go out compressed** (Brotli or gzip, whichever the browser takes): a first start or the first after an update downloads about 280 KB instead of 920 KB, about 0.4 s faster on a phone. Only the app's own files: API answers stay uncompressed, since compressing private data next to text others can influence can leak it.
- **The Calendar link's overdue number** comes from a count-only request instead of every dated task (40 KB and growing) at start and every 5 minutes in each tab.
- **The preview redraws only what changed.** Each draw is built off screen and only the top-level blocks whose HTML changed replace the old ones, so typing in a long note is about three to four times faster, and images, embeds and boards elsewhere in the note no longer flicker. An embed is still redrawn when its own note changes.
- **Slow notes wait for a pause in typing.** When a note's preview took over 40 ms to draw on that device, typing redraws it after a fifth of a second without keys instead of on every key.
- **Long notes show their first part at once.** A note of 600 lines or more draws up to a heading past line 150 first and the rest in the next moment.
- **Dates in notes draw faster**: one date formatter is kept instead of a new one per date, the slowest part of drawing a note with many dated items.
- **Calendar date changes show at once.** Due today, tomorrow, next week, Due on, No due date, a drag to another day and Remove move the chip straight away; the tasks reload right after the save instead of after a fixed 0.7 s wait. A new task added from the Calendar closes the dialog and shows on its day at once (it waited 0.5 s plus the save).
- **Ticks and moves in embedded notes and boards show at once.** The change starts from the copy already on screen instead of downloading the note first, and the upload carries that copy so the server merges it with anything changed meanwhile, as it does for the open note. With 100 ms of network delay an embedded tick went from about 0.2 s to instant.
- **New notes open at once.** New note (and a link to a note that doesn't exist yet) opens the empty note straight away and makes the file behind it, instead of three round trips first. What you type meanwhile is saved once the file exists; if the name turns out to be taken, the existing note opens.
- **Search shows matching note names as you type.** Notes whose name matches show at once; matches inside notes join them when the server answers.
- **No re-download of your own changes.** Each tab tells the server who it is, and the change notices of its own saves say so, so the tab that saved no longer downloads the note list and the embed it just changed (one or two requests fewer per change, one redraw fewer after a tick in an embed). Other tabs and devices update as before.
- **Notes opened recently open from memory.** The app keeps the last 20 notes it showed and draws one at once when you open it again, then checks with the server and redraws only if it changed. With 100 ms of network delay a note opens in about 15 ms instead of 130 ms.
- **A save elsewhere no longer rebuilds the note list.** The server sends its note list notice only when a note is added, renamed, moved or removed; a changed note's own notice carries its new modified time. Before, every save anywhere (a sync, another device) made every open app download the list, the trash count and the shared links and rebuild the sidebar.
- **Embeds keep showing while they update.** When an embedded note changes, its new copy is downloaded first and swapped in in one step, once per change; the embed used to go empty for a moment (the text below jumped) and download twice.
- **Coming back to the app downloads only what changed.** After time in the background, offline or a dropped connection, one small request (`POST /api/versions`) says which of the open note, its embeds and the note list changed; only those are downloaded and redrawn (it was 6 requests and a rebuilt sidebar even when nothing changed).
- **The Calendar follows changes made elsewhere** (a sync, another device): it reloads its tasks after a burst of change notices, waits while you drag, and redraws only if they differ.
- **Habits downloads once after Done or Skip**, ignoring the notice from its own save.

### Fixes
- **A word goal's ring follows the frontmatter at once**: taking `word-goal` out of a note left its ring in the sidebar until a reload, and a goal added, changed or removed in a note that isn't open (another device, another editor) only showed after one. A note's change notice now carries its goal (`Index.goalOf`), and the ring follows it.
- **Habits → Overview: This week's circles sit under their days**: each row was its own grid, so the streak and menu at its end moved its circles (by a different amount per row on phones, 70 px on computers). The heading and rows are now subgrids of one grid.
- **No Offline flash from one dropped request**: a single request that didn't make it (a dropped connection, the server restarting) turned the app Offline for a moment, with its notice. The app now asks the server (`/api/version`) before saying Offline, and tries a read once more; a real outage still shows within a second or two.
- **Trash and the other view-only dialogs close on a click outside** (Deleted tasks, Help, Keybindings, Sync history, Attachments, Note history, the switcher), like Settings already did. Dialogs with a form to fill in stay open.
- **Habits → Edit habit… finds the habit after a sync gave it its ^id** (or changed it) while the dialog was open, instead of "changed in its note meanwhile". The same lookup is used by Done and Skip.
- **Don't sync on a synced habit keeps it in its note**: the note picker showed the last note used for a new habit, so turning syncing off moved the habit there.
- **The app page and manifest use quick compression**: they differ per request (theme colour), so anyone could make the server compress a new copy at the highest level on every request (security pass, Low).
- **The card editor on an embedded board closes as soon as Save is pressed**: it waited for the upload with nothing to show, so a first press looked like it did nothing and a second ran the save again. A second press while saving is ignored.
- **Two quick changes to one note no longer lose the first** (Calendar date changes, ticks in embeds, board moves): a second change made before the first was saved started from the same old copy and replaced it, with a false Offline notice. Changes to a note now apply one after another; only the uploads overlap.
- **Remove checks it's still the same item**: in the Calendar and on boards, Remove starts from the server's current copy and refuses ("That item changed meanwhile") if that line was changed elsewhere, instead of deleting the changed item.
- **Theme at start** in Settings → About → diagnostics: the system scheme the browser reported, the theme picked and any change in the first seconds of the last few opens, to track down a white flash on open.
- **Custom themes from the first frame**: a custom theme's colours lost to the stylesheet's light defaults until the page had finished loading, so a dark custom theme flashed the app in light on every open (Firefox on Android and installed desktop apps showed it most). Its rules now win from the start.
- **No white flash when the installed app opens on a dark theme**: the server paints the page in the theme's background (from the `tm_bg` cookie the manifest already uses) from its first frame, before any script has run.

### Small fixes
- **A checkbox's state menu works in Safari and on touch screens.** Safari on a Mac sends a click after a Control-click's menu, which ticked the box under the menu; that click is now ignored. iPhone and iPad Safari never open a menu on a held checkbox, so holding one for half a second now opens it (on any touch screen).
- **Calendar: just + on phones.** The New button is a bare + on phones, so it stays on the row with the filters.
- **Board Add box lets go on a tap outside it.** On phones (iOS above all) a tap on the board kept the focus and the keyboard in the box. Now an empty box closes; one with text keeps it, keyboard down.
- **Settings' Save bar sits flush at the bottom.** It stopped 18 px above it, so fields scrolling past showed underneath, as if the bar floated over them.
- **Calendar and Habits tooltips** no longer say "(click again to close)".
- **New note and New folder follow the pointer in the file tree.** Over a folder, or a note inside one, the two buttons sit on that folder's row and create inside it; over a note at the top of the vault they stay on the Vault row as before. With a finger (no hover) the Vault row's buttons and each folder's ⋯ menu (New note here, New folder here) do it.
- **A repository map** with a diagram, in docs/REPO_MAP.md (linked from the README).

- **Dropdowns line up with the boxes beside them** in the New task, New event and New habit dialogs (a dropdown was 3 px short in Chrome and 5 px in Firefox, so its top sat lower).

### Build and tests
- **GitHub build steps on Node 24**: setup-qemu v4, setup-buildx v4, login v4, metadata v6 and build-push v7 (none of the inputs used here changed).
- **Browser checks run again on Firefox and WebKit** (Playwright): a same-address goto reloads, Ctrl works in key presses, and the few Chromium-only checks (a held finger, a slowed CPU, two tabs sharing one profile) are skipped there.
- **Browser checks on any weekday**: `TICKMARK_FAKE_DAYS=<n>` moves the clock n days in the spec, the server and every page (test/browser/fake-date.mjs), for checks that depend on the day of the week.

## 0.28.0

### Offline
- **One quiet indicator.** When the server can't be reached, the sync button and the bar under the note (phones too) say Offline in red, instead of a notice for every change kept on the device. Something that needs the server says so at most once a minute; when the server answers again the indicator clears and what waited uploads.
- **Settings offline.** About, Appearance and Editor keep working: About shows what the server said last time, dated, and a theme or editor option changed offline is saved to your account once the server answers. The other sections are greyed out until then.
- **Firefox opens the app when the server can't be reached** (phone online, server out of reach). Firefox showed its own "can't connect" page because of the service worker's navigation preload, which is no longer used.
- **The offline copy survives a repair attempt while offline.** The app's self-repair (for a copy that didn't start, or mixed files from two versions) dropped the saved copy even with the server out of reach, leaving nothing to start offline. It now repairs only once the server answers.
- **Notes stay current after time in the background.** Changes made while the live connection was down (a phone app in the background, Firefox for Android above all, or a server restart) were never shown. The app now catches up on the open note and the note list when the connection comes back, and starts a fresh connection when you return after a while.
- **No more repair reload on every start (Firefox).** The offline copy fetched its files through the browser's HTTP cache, and Firefox kept answering `/app.js` with a build from days before, so every start mixed a new page with an old app and repaired itself with a reload (a flash on each open). The offline copy now fetches straight from the server and keeps scripts and styles under their build address, and a repair also refreshes the browser's cache.
- **About explains "online only" on plain http**: browsers only allow offline use over HTTPS.

### Phones and Firefox
- **Drag with a finger in Firefox for Android**, which can't drag by touch itself: hold an item on a board, the Calendar or the sidebar for a moment, then move it. Dragging to the edge of a board scrolls it.
- **Lists carry on with phone keyboards.** Enter in a list item starts the next one even when an Android keyboard sends Enter without a normal key press.
- **The bar under the note wraps upwards on phones**: the word and character counts stay on the bottom row, the task states go on the row above.
- **Side-by-side Settings fields line up** when one label wraps and its neighbour's doesn't.

### Boards
- **Card editor: State.** Set a card's state in its editor, by the same rules as clicking it.
- **Card editor: Save keeps everyone's changes** when the note changed while the dialog was open: only the fields you changed are put in, and the item is found again by its id or text.
- **Drag board columns** by their heading to reorder them.
- **Board view from the command palette**: Note: Show as board, or Show as text on a board note.

### Updates and the :dev image
- **`:dev` image.** Pushes to `develop` publish `ghcr.io/…/tickmark:dev`, the next release, for testing. Settings → About says a server runs it, and its update check counts the commits on `develop` since the image was built, with a link to what changed (`TICKMARK_CHANNEL`, `TICKMARK_COMMIT`, set at build time).
- **No white flash on reload** with a dark theme: each device remembers the theme's background and paints it before the stylesheet loads, and the installed app's splash screen follows the theme.

### About and diagnostics
- **Diagnostics, opt-in.** Settings → About → *Show diagnostics on this device* (off by default) shows when and why the app reloaded itself, the offline copy, edits waiting to upload, the live connection, storage and the browser; *Copy diagnostics* copies it all for a bug report.

### Security
- **Backups one at a time per person.** A second backup request while one is being made is refused, so nobody can tie up the server by starting many at once. Security pass: `Security test 0.28.0`.

### Docs and code
- README: **The two sync timers** (server background sync and *Sync while open*, only one ever in use), a new **Offline** section, diagnostics and dragging on phones.
- **More of the app in its own files**: accounts and sign-in, branding, Trash, Deleted tasks and sync history, public links, templates, note history, Properties, Help and Keybindings, About and Tasks, the API page, attachments, the command palette and the file tree. `app.js` is about half its old size. Nothing changes in use.
- Browser checks run in Firefox and WebKit (Safari's engine) as well as Chromium (`TICKMARK_ENGINE`, see `test/browser/README.md`), with new phone-size checks and one that runs every palette command.

## 0.27.0

- **Backups.** Settings → Backup downloads a zip of your notes and settings; admins can also download the whole server (data and every vault, optionally with note history). README → Backup and restore says how to put one back.
- **Resolve conflicts in a dialog.** A note with merge conflict markers shows a Resolve… button: pick this device's version, the one on disk, or both, per conflict, or edit by hand. Unpicked conflicts keep their markers.
- **More works offline.** New notes, and ticks or card moves on boards and embedded notes, are kept on the device and upload when it's back online (a clash with a note made meanwhile keeps both).
- **Lighter sync.** Each sync asks the task list whether anything changed before downloading it, so ticking a box sends just that task. Open apps no longer run their own timer while the server's background sync is on, repeated background requests within 30 seconds reuse the last result, and Save sends the note it was holding in the same request as its sync.
- **Card editor** closes on a click outside; with unsaved changes it asks whether to save, discard or keep editing.
- **Settings → API → Try it** lists every field of an endpoint as a button that adds it to the request with an example.
- Browser checks are in the repo (`test/browser`), and the kanban code moved out of app.js into its own module.

## 0.26.0

- Save waits for the typing hold to be released before syncing (a new task could miss its sync and get its id only at the next one).
- REST API covers every task field: repeat rules (in words or as an RRULE), notes, due date and priority, set or cleared one at a time.
- Board columns: rename, colour, add (a state plus a tag), move and remove, saved in the note's frontmatter.
- The card editor has Repeats, and keeps a highest or lowest priority as it was.
