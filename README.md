# Tickmark

A self-hosted markdown notes PWA in the spirit of Obsidian, where tagged checklist items sync **both ways** with CalDAV task lists (Nextcloud, Radicale, Baïkal, Fastmail, iCloud, …).

- Notes are plain `.md` files in a folder (the vault). Edit them here or with any other tool.
- A SQLite index (`data/index.sqlite`) handles search, backlinks and sync state. You can delete it at any time and it will be rebuilt.
- Several CalDAV accounts at once, each fed by its own tags. Several users, each with their own notes, signing in with a password or SSO (OpenID Connect).
- No dependencies: Node ≥ 22.13 (uses the built-in `node:sqlite`). `marked` is vendored in `public/vendor/`.

## Contents

- [Getting started](#getting-started): run it, first steps, environment variables
- [Features (add-ons)](#features-add-ons): what can be switched on and off
- [Notes](#notes): the sidebar, links, search, templates, attachments, history
- [Writing](#writing): the editor, saving, formatting, writing tools, export
- [Tasks](#tasks): checklists, dates and repeats, boards, the Calendar, Habits
- [CalDAV sync](#caldav-sync): what syncs, accounts, timers, conflicts
- [Sharing](#sharing): people here, public links, live collaboration
- [Appearance](#appearance): themes, custom CSS, branding
- [The app](#the-app): Settings, shortcuts, installing it, working offline
- [Users and sign-in](#users-and-sign-in): accounts, profiles, single sign-on, security
- [Running a server](#running-a-server): updates, backup and restore, demo mode
- [REST API](#rest-api)
- [Development](#development)
- [Known limits](#known-limits)

## Getting started

### With Node

```sh
node server/index.js                      # http://127.0.0.1:8087, vault in ./vault
TICKMARK_VAULT=~/Documents/Notes PORT=8087 node server/index.js
```

To run it as a service, see `contrib/tickmark.service`.

### With Docker

```sh
mkdir -p vault data                 # create these yourself first, or Docker makes them owned by root
docker compose up -d --build        # http://127.0.0.1:8087, notes in ./vault, settings in ./data
```

A ready-made image is published as `ghcr.io/hempfieldtech/tickmark:latest`, with each release also tagged by version (for example `:0.4.0`). `compose.example.yaml` runs it instead of building (`docker compose -f compose.example.yaml up -d`, or copy it next to your own `vault/` and `data/`); pin a version tag if you want to choose when to upgrade. The image is built for amd64 and arm64 by GitHub Actions (`.github/workflows/docker.yml`): every push to `master` updates `:latest`, every push to `develop` updates `:dev` (the next release, for trying it out before it's released; not for everyday use), and pushing a `v1.2.3` tag publishes `:1.2.3` and `:1.2`, after the tests pass (including sync against a throwaway Radicale). In a fork it pushes to your own `ghcr.io/<you>/tickmark` with the built-in `GITHUB_TOKEN`; the comments at the top of the workflow say what to do if the push is denied.

Edit `compose.yaml` to point `./vault` at an existing notes folder or set your timezone (`TZ`). The container runs as uid 1000 by default; set `UID`/`GID` if your files belong to someone else.

Local settings go in a `.env` file next to `compose.yaml` (git ignores it). Compose reads it, and so does the container. `.env.example` lists every setting with a short explanation; copy it to `.env` and uncomment what you need:

```sh
TICKMARK_BIND=0.0.0.0            # reachable from your network, not just this machine; turn on sign-in first
TICKMARK_OIDC_ISSUER=…           # single sign-on
```

Without compose:

```sh
docker build -t tickmark .
docker run -d --name tickmark -p 127.0.0.1:8087:8087 -e TZ=Etc/UTC \
  -v "$PWD/vault:/vault" -v "$PWD/data:/data" tickmark
```

### First steps

Open **Settings** (gear icon), enter the server URL and credentials, click **Find calendars**, pick a task list and save.

Then put `#task` on a checklist item, or `#sync` on a heading, and it shows up in your task app: see [What syncs](#what-syncs).

Browsers only allow installing a PWA from `localhost` or over HTTPS. To use it from other devices, put it behind HTTPS, e.g. `tailscale serve --bg 8087` or a reverse proxy.

### Environment variables

| Env var | Default | |
|---|---|---|
| `TICKMARK_VAULT` | `./vault` | folder of `.md` files |
| `TICKMARK_DATA` | `./data` | settings (`config.json`, holds CalDAV passwords, mode 600, encrypted when SSO is on), `index.sqlite`, users and sessions |
| `PORT` / `HOST` | `8087` / `127.0.0.1` | |
| `TICKMARK_BIND` | `127.0.0.1` | Docker Compose only: the address the port is opened on; `0.0.0.0` for your whole network |
| `TICKMARK_PUBLIC_URL` | unset | the address people open Tickmark at, e.g. `https://notes.example.com`; needed for [public links](#public-links) and single sign-on |
| `TICKMARK_USER` / `TICKMARK_PASS` | unset | HTTP Basic auth for single-user mode (the app's static scripts and styles stay public, so public links load). Ignored once you add users. |
| `TICKMARK_FEATURES` | `calendar,kanban` | the add-ons a **new** setup or user starts with: `all`, `none`, or names like `calendar,api` (see [Features](#features-add-ons)). Existing setups aren't affected. |
| `TICKMARK_UPDATE_CHECK` | on | `off` stops the server asking GitHub whether a newer version is out (see [Update check](#update-check)) |
| `TICKMARK_ALLOWED_HOSTS` | unset | more names to answer to when there's no sign-in, comma-separated (see [Security notes](#security-notes)) |
| `TICKMARK_TRUST_PROXY` | `false` | `true` behind a reverse proxy, so the visitor's address is used rather than the proxy's |
| `TICKMARK_ALLOW_PRIVATE_CALDAV` | `false` | with several users, `true` lets everyone (not only admins) connect to a CalDAV server inside your network |
| `TICKMARK_ATTACHMENT_MAX_MB` | `10` | the largest file that can be attached to a note |
| `TICKMARK_SYNC_MINUTES` | unset | one background sync interval for everyone on this server, in minutes; `0` = off. Replaces each person's own setting (see [The two sync timers](#the-two-sync-timers)) |
| `TICKMARK_CALDAV_PING_SECONDS` | `60` | how often to check that the CalDAV servers answer while an app is open; `0` = never |
| `TICKMARK_EXTERNAL_SYNC_MS` | `3000` | how long after a note changes outside Tickmark to sync it |
| `TICKMARK_HISTORY_DELAY_MS` | `30000` | how long after the last edit to record a version in the note's history |

Single sign-on has its own, under [Single sign-on](#single-sign-on-openid-connect), and so does [Demo mode](#demo-mode). `.env.example` explains most of them.

## Features (add-ons)

Notes, checklists that sync both ways with your CalDAV task apps, signing in, themes and custom CSS are always there. Everything else is an add-on that each person switches on or off in **Settings → Features**. The editor's options and your templates are on the same page, under **Editor** and **Templates**. An add-on with settings of its own shows them under its switch while it's on.

| Add-on | What it adds |
|---|---|
| **Task management** | |
| Calendar | the month grid of dated tasks and events (sidebar → Calendar, see [Calendar](#calendar)) |
| Meeting notes (under Calendar) | a note for each event (see [Meeting notes](#meeting-notes)) |
| Habits | your repeating tasks as habits, with streaks (sidebar → Habits, see [Habits](#habits)); its options say where it looks |
| Kanban boards | `![[Note\|kanban]]` embeds and `kanban: true` notes; off, they show as ordinary lists (see [Kanban boards](#kanban-boards)) |
| **Writing** | each of the [writing tools](#writing-tools) by itself |
| Outline | the open note's headings beside it |
| Word goals | a word goal per note, with an optional deadline |
| Writing stats | words per day, streaks and your busiest notes |
| Daily note | a note for each day; its options hold the folder, name and template |
| Unlinked mentions | places where other notes name a note without linking to it |
| **Sharing** | |
| Shared folders and notes | sharing a folder or a note with someone else who signs in here, to read or to edit together (**Share…** in its menu, see [Shared folders and notes](#shared-folders-and-notes)) |
| Public links (under Shared folders and notes; works without it too) | sharing them with anyone, at a public address (see [Public links](#public-links)); off, every link stops working |
| Live collaboration (under Public links) | letting people with a public link edit, with everyone's cursors showing; off, every public link is read-only. People you share with here don't need it |
| **API** | |
| REST API | personal tokens and `/api/v1` (see [REST API](#rest-api)) |

Vim mode is an editor option: Settings → Features → Editor.

An add-on that can't work on this server yet is greyed out with what it needs (Public links need `TICKMARK_PUBLIC_URL` with a domain, and Live collaboration needs Public links), and becomes selectable once that's set up. Switching one off hides it, and the server refuses its endpoints too; what you made with it (tokens, links, board notes, word counts) is kept for when it's back on. A new setup starts with Calendar and Kanban on and the rest off, unless `TICKMARK_FEATURES` says otherwise; a setup from before add-ons existed keeps them all on, so an upgrade takes nothing away. An add-on added later (Habits, Shared folders) starts off on a setup that already has its switches, so nothing appears unasked. If you had Writing tools on when it was one switch, each of its five parts is on. The demo has every add-on on.

## Notes

### The sidebar

Right-click a note in the tree to open, copy a link to, duplicate, move, rename, share or trash it, a folder for new notes and folders in it, and empty space below the tree for a new note or folder and expanding or collapsing every folder. Drag a note or folder onto a folder to move it. Drag the sidebar's edge to make it wider or narrower (double-click the edge to reset).

The **pin** button on a row (shown on hover, beside the New note / New folder buttons and ⋯) keeps a note or folder above everything else in its folder, so a note like Inbox can sit above your folders; a pinned row keeps a filled pin, and clicking it again puts the row back in name order. With touch (no hover), **Pin to top** and **Unpin** are in the row's ⋯ menu instead. Pins follow you to your other devices and stay put when you rename or move what's pinned.

To work on several notes or folders at once, Ctrl+click (Cmd+click) them (the open note counts as already picked), or Shift+click to take a run of rows; on a phone, pick **Select** from a row's ⋯ menu and tap the rest. A line above the tree then shows how many are selected, with buttons to move them to a folder, trash them or clear the selection; right-clicking a selected row gives the same, and dragging one moves them all. Esc or **Done** clears the selection.

### Links and embeds

Notes link to each other with `[[wikilinks]]` (clicking a missing one creates the note; renaming or moving a note or folder updates links to it), backlinks, embedded notes (`![[Other note]]` shows it inline, `![[Other note#Heading]]` just that section; its checkboxes work and change the other note, and its headings fold), and `[[` suggestions while typing (and `[[Note#` suggests that note's headings, `[[#` this note's; a heading link opens the note at that heading).

### Finding notes

The sidebar search looks in note names and text. Opening a result goes to the first place the search appears: selected in the editor and marked in the preview.

### Command palette

Ctrl+Shift+P (or F1) lists everything Tickmark can do by name: note actions, views, settings sections, themes, sync, Vim, line numbers and zen mode, and the notes matching what you type. Commands you used last come first.

### Templates

Notes in a `Templates` folder are templates. Settings → Features → **Templates** lists them and creates, edits, renames and deletes them; the folder itself is hidden from the sidebar, search and the switcher. The **⋯** menu → **Apply template…** shows just a search box and the templates, and puts the chosen one into the open note (an empty note takes it whole, otherwise it goes in at the cursor), and Settings → Features → Templates → **+ From “note”** saves the open note as one. `{{date}}`, `{{time}}`, `{{datetime}}` and `{{title}}` are filled in when it's applied (see [Template variables](#template-variables) for date formats); the template editor's **Preview** shows them as they'd be filled in now. In any note, a variable inside a wikilink stands for its value: `[[{{date}}]]` links to today's note (named like 2026-11-28), and clicking it creates the note if it's missing. Checklist items in templates never sync, so a template can hold `#task` items safely.

#### Template variables

| Variable | Becomes |
| --- | --- |
| `{{date}}` | today's date, `2026-12-08` (in a daily note, that note's day) |
| `{{time}}` | the time, `14:05` |
| `{{datetime}}` | both, `2026-12-08 14:05` |
| `{{title}}` | the note's name |
| `{{event}}`, `{{start}}`, `{{end}}`, `{{location}}`, `{{calendar}}`, `{{description}}` | in a meeting note, the event's own (see Meeting notes under Calendar) |

A format after a colon picks how a date or time looks: `{{date:DD.MM.YYYY}}` is `08.12.2026`, `{{date:dddd, D MMMM}}` is `Tuesday, 8 December`, `{{time:h:mm A}}` is `2:05 PM`. The letters (as in Obsidian):

| Letters | Gives | Letters | Gives |
| --- | --- | --- | --- |
| `YYYY` / `YY` | 2026 / 26 | `HH` / `H` | 14 / 14 (24-hour) |
| `MMMM` / `MMM` | December / Dec | `hh` / `h` | 02 / 2 (12-hour) |
| `MM` / `M` | 12 / 12 | `mm` | minutes, 05 |
| `DD` / `D` | 08 / 8 | `ss` | seconds |
| `dddd` / `ddd` | Tuesday / Tue | `A` / `a` | PM / pm |

Text in `[brackets]` is kept as written (`{{date:[Week of] D MMM}}`). `yyyy` and `dd` work too, and in a format without hours, `mm` is the month, so `{{date:yyyy-mm-dd}}` is the plain date. Month and day names are in English, so a daily note's name is the same on every device.

### Attachments

Paste a screenshot or any file into the editor, drop files onto it, or use the **⋯** menu → **Attach file…**: each is saved in the vault's hidden `.attachments` folder and linked where the cursor is, as `![name](/attachments/name.png)`. Images show in the preview, audio and video play in place, and other files (a PDF, say) become a 📎 link. Attachments are only served to you (signed in, or with your API token); a public link serves just the files that were pasted into the notes it shares and are still linked there (so someone who can edit a shared note can't link in your other files). **⋯ → Attachments…** lists the open note's files with thumbnails (and which other notes use each one), and copies, downloads, renames (links in notes follow) or deletes them. Settings → **Attachments** lists the orphaned ones, files no note links to any more (left behind when a link was deleted or a note trashed), to tidy up one by one or all at once. Files can be up to 10 MB (`TICKMARK_ATTACHMENT_MAX_MB`).

### Properties

The **⋯** menu → **Properties…** opens the note's frontmatter as a form in a panel on the right: change values, add or remove properties, and nothing is written until **Save**. Lists (`tags: [a, b]` or one `- item` per line) are edited comma-separated and keep their style; anything more complicated (nested values) shows as YAML and is kept as written. See [Frontmatter](#frontmatter) for the properties Tickmark itself reads.

### Frontmatter

Tickmark keeps whatever frontmatter a note has (the `---` block at the top) and leaves it out of the preview; **⋯ → Properties…** shows it and edits it as a form: click a row's name to search the properties below (each with a hint and an example value), or type a name of your own. Changing `sort-tasks` or `due-headers` (here or in the editor) re-sorts the note when it's saved. These properties do something:

| Property | Does |
|---|---|
| `tags: [groceries, sync]` (or one `- tag` per line) | Tags for the whole note. If one is a section tag (`sync` by default, Settings → CalDAV accounts), every checklist in the note syncs, to the account that owns that tag. |
| `kanban: true` | Shows the note's own checklist as a kanban board in the preview (the editor still shows the text); see Kanban boards. ⋯ → Show as board sets it. |
| `kanban-columns:` (one `- name \| state \| tag \| colour` per line) | The columns of this note's boards: names, colours, and extra columns (a state plus a tag); see Board columns. Clicking a column's name on the board sets it. |
| `sort-tasks: due, priority` | Keeps the note's checklist items sorted (`due`, `priority`, `state`, `name`); see Sorting tasks. ⋯ → Sort tasks… → Keep sorted by… sets it. |
| `word-goal: 1500`, `word-goal-due: 2026-12-31` | A word goal for the note, with an optional deadline: progress in the bar under it and a ring in the sidebar (with Word goals on). |
| `due-headers: today=Due today, tomorrow` | Keeps open, dated tasks under headings by due date (`overdue`, `today`, `tomorrow`, `week`, `later`; `=` renames a heading); see Due-date headings. ⋯ → Sort tasks… → Keep tasks filed by due date sets it. |

Templates can hold frontmatter too, and `{{date}}`, `{{time}}`, `{{datetime}}` and `{{title}}` in it are filled in when the template is applied. Anything else (`aliases`, `created`, your own keys) is kept as written for other apps.

### History

Every note's past versions are kept with git: the **⋯** menu → **History…** lists them, shows what changed between a version and the note now, and can restore it (the current text stays in the history too). Changes are recorded about 30 seconds after you stop editing, including edits made outside Tickmark. The repository lives in the data folder (`history.git`, per user), not in the vault, so a vault that's already a git repo is left alone. It needs `git` on the server; the Docker image includes it.

### Trash

Moving a note or folder to the trash puts it in the vault's `.trash` folder. The **Trash** button at the bottom of the sidebar (with a count) lists what's there, puts an item back where it was (beside it, numbered, if that name is taken now), and deletes items, or everything, for good.

### The ⋯ menu

It holds only things to do with the open note, A to Z: Apply template, Attach file, Attachments, Calendar (this note's tasks), Deleted tasks, History, Properties, Share, Show as board / Show as text, Sort tasks, and Move to trash last. Rename a note by clicking its name; sync by clicking the sync status; themes and templates are in Settings.

## Writing

### Source, split and preview

Source / split / preview (Ctrl+E cycles). The preview leaves out the frontmatter (the `---` block at the top); **⋯ → Properties…** shows it.

### Saving

What you type is saved by itself whenever you pause, on the server, so closing the app loses nothing. **Save** is about the rest: it says you're done, so the note's tasks may go to your task app, and what you typed can no longer be discarded in one go. The button shows only while something typed waits for it, and the corner stays quiet meanwhile, unless saving fails or you're offline. After Save it says *Saved*.

A note you're typing in doesn't sync while you type: the server holds it back from every sync, so you can stop mid-item for as long as you like without a half-written task reaching your task app. **Save** (a button beside the saved time, on a phone a round one, there only while something you typed waits for it, in every view), **Ctrl+S** or Vim's `:w` saves and syncs at once, and leaving the note, opening the Calendar or closing the app lets it sync too. Clicks (a checkbox in the preview, a board card, a menu) sync straight away as before. A hold the app stops renewing (a closed laptop) runs out after ten minutes.

**Leaving a note you typed in** (another note, the Calendar, Habits) asks **Save**, **Discard** or **Keep editing**. What you typed is already saved as you paused, so nothing is lost if the page closes; Discard puts the note back as it was before you started typing since you opened it or last pressed Save (a change made elsewhere meanwhile stays). Ticks, board moves and other clicks aren't typing and never ask.

### Tabs

Tabs (Settings → Features → Editor → **Tabs**, per device; not on phones) keep several notes open in a row above the note. Opening a note replaces the current tab, unless you've typed in it (then the note opens in a new tab, so nothing is in the way); a middle-click on a note in the sidebar, or **Open in new tab** in its menu, always opens a new one. Switching tabs never asks: each tab keeps its place, its cursor and what you typed (a dot marks a tab with typed changes). Closing a tab (its ×, or a middle-click) with typed changes asks Save, Discard or Keep editing. Drag a tab left or right to put it elsewhere in the row (a line shows where it will land). The tabs, in your order, come back when you reopen the app on that device and follow renames; the Calendar and Habits stay outside them.

### Start page

Settings → Features → Editor → **Start on this device** picks what the app shows when it starts: the note open last (the default), nothing, a note you choose, the Calendar or Habits. Each phone or computer has its own choice (saved on the server under a random id for that browser), so a phone can start on Habits and the computer on a note; a chosen note that's renamed or moved stays chosen. A device that hasn't picked yet uses the choice from before it was per device. A link to a note or view still opens that.

### Formatting keys

In Source and Split: **Ctrl+B** bold, **Ctrl+I** italic, **Ctrl+Shift+X** strikethrough, **Ctrl+K** a link (`[selection](…)` with the cursor where the address goes; a selected address goes the other way round) and **Ctrl+1 … 6** a heading of that level (**Ctrl+Alt+1 … 6** too, for browsers that keep Ctrl+1 for their tabs). Each wraps the selection, or the word under the cursor, and pressing it again takes the formatting off. On a phone, a thin bar above the keyboard has the same plus list, checklist, indent and outdent. Vim mode keeps its own keys: outside insert mode these do nothing.

### Find and replace

**Ctrl+H** (or the command palette) opens a find bar at the top right of the text: every match is highlighted, Enter and Shift+Enter go to the next and previous one, and **Replace** / **All** replace one or all (all is a single undo step). Match case, whole word and pattern (a regular expression, with `$1` in the replacement) are switches beside the box, remembered on the device.

### Tables

With the cursor in a Markdown table, **Tab** and **Shift+Tab** go to the next and previous cell and line the columns up as you go (Tab in the last cell adds a row), and **Enter** starts a new row under the cursor's row. The command palette has **Table: Tidy the table at the cursor**, **Add a row below** and **Add a column after this one**.

### Pasting

A link pasted over selected words makes a Markdown link of them. Rich text copied from a web page or a document (headings, bold, italic, links, lists, quotes, code, tables and images with a web address) is pasted as Markdown; it goes through the same cleaning as HTML in notes first, so nothing from the clipboard runs. **Ctrl+Shift+V** pastes plain text, and inside a code block pastes are always plain.

### Task shortcuts

Typing `:` and a few letters in the editor offers the task markers: `:calendar:` (or `:due:`) puts in `📅` with today's date selected so you can type over it, `:tomorrow:` and `:nextweek:` other dates, `:recur:` `🔁 every `, `:high:` `:medium:` `:low:` (and `:highest:` `:lowest:`) the priorities, `:done:` `✅` with today. Pick one with ↑/↓ and Enter, or type the closing colon.

### Code blocks

A fenced block with a language (` ```js `, ` ```python `, ` ```bash `, ` ```json `, ` ```css `, ` ```html `, ` ```sql `, ` ```yaml `, ` ```go `, ` ```rust `, ` ```diff ` and about twenty more) gets syntax colours, the language's name on its top edge and an accent colour for that language. Other languages show their name, uncoloured.

### Footnotes and callouts

Write `text[^1]` and, anywhere in the note, `[^1]: the note` (lines indented under it belong to it): the preview shows a small number, and the notes gather in a numbered list at the end, numbered in the order they're first referred to. Click a number to jump to its note and ↩ to go back. A quote whose first line is `> [!note]`, `> [!tip]`, `> [!warning]`, `> [!danger]`, `> [!example]`, `> [!question]` or `> [!quote]` (and the other Obsidian and GitHub names, such as `[!info]`, `[!important]`, `[!caution]`, `[!bug]`) is a coloured box with an icon, in the theme's colours; text after the type is its title. `[!tip]-` starts folded and `[!tip]+` can be folded. Same syntax as Obsidian and GitHub, so notes stay portable; public links show both too.

```markdown
> [!warning] Before you start
> Back up the database first.
```

### Diagrams and maths

(Settings → Features → Editor → Diagrams and maths, off until you switch it on; it follows your account). Same syntax as Obsidian and GitHub:

- A code block marked `mermaid` shows as a [Mermaid](https://mermaid.js.org) diagram (flowcharts, sequence, class, state, Gantt, pie, mind maps and more), in your theme's colours.
- `$x^2$` in a line, `$$ … $$` on its own (or a block marked `math`) show as formulas, written in LaTeX and drawn by [KaTeX](https://katex.org).

Amounts like $5 and $10 stay as they are: the opening `$` needs text right after it, the closing one right before it and no letter or digit after it; `\$` is always a plain dollar sign. Code isn't touched, and a checklist item's own line shows as typed (its description draws formulas). With a mistake in it, a piece shows its source and what's wrong. Notes shown in others and your public links draw both too. Both libraries come with Tickmark (nothing is fetched from elsewhere) and load only for a note that uses them; from then on they work offline, each kind of diagram once you've seen one. Diagrams are shown as pictures, so links and clicks inside them do nothing. Printing includes both. **Export as HTML** puts the pictures and formulas in the file; **Export as Word** keeps their source text. A diagram can have up to 20,000 characters and 300 connections.

### HTML and CSS in notes

A note can hold HTML and its own CSS alongside the markdown. They render in the preview, in embeds and on public pages; the editor still shows the source.

#### Markdown inside HTML

A block that starts with an HTML tag runs until the next blank line, and markdown inside it isn't parsed (that's standard markdown). Leave a blank line after the opening tag and before the closing one to use markdown inside:

```html
<div class="callout">

**Markdown** works here, and so do [[wikilinks]].

</div>
```

Inline tags (`<kbd>`, `<mark>`, `<span style="…">`, `<sub>`, `<sup>`, `<u>`…) work in the middle of a markdown line.

#### What renders

Any ordinary HTML element: `<div>`, `<span>`, `<p>`, headings, `<details>`/`<summary>`, `<table>` and its parts, `<kbd>`, `<mark>`, `<abbr>`, `<figure>`/`<figcaption>`, `<img>`, `<video>`/`<audio>` (with `controls`), `<svg>` drawings, `<br>`, `<hr>`, `<center>`, and so on. Attributes are kept (`class`, `id`, `style`, `title`, `width`, `open`, `colspan`, `data-…`, `aria-…`), apart from the ones listed below.

#### What's removed

So nothing in a note can run code, send data or cover the app, these are taken out:

| Removed | Why |
|---|---|
| `<script>`, `<noscript>`, `<template>` | code |
| `<iframe>`, `<frame>`, `<object>`, `<embed>`, `<portal>` | other pages inside the note (use `![[Note]]` to embed a note) |
| `<form>`, `<input>`, `<button>`, `<select>`, `<textarea>` | forms could post your data elsewhere; use `- [ ]` for checkboxes |
| `<link>`, `<meta>`, `<base>`, `<title>`, `<dialog>` | would change the page itself |
| SVG `<script>`, `<foreignObject>`, `<use>`, `<animate>`, `<set>` | code, or content pulled in from elsewhere |
| `on…` attributes (`onclick`, `onerror`…) | code |
| `href`/`src` (and similar) with a scheme other than `http`, `https`, `mailto`, `tel`, `obsidian` or `tickmark` | `javascript:` and `data:` links; relative links are fine |
| `srcset`, `name`, `formtarget` | can load other images, or confuse the app |
| `for`, `form`, `popovertarget`, `commandfor`, `command`, `accesskey`, `autofocus`, `loading` | could press or focus the app's own controls, or load an image only when CSS shows it |
| an `id` the app itself uses (`editor`, `preview`…) | would confuse the app; any other `id` is kept |

If the cleaned HTML would come out differently when the browser reads it again (a trick some sanitizer bypasses rely on), the note shows as plain text instead. The page's Content-Security-Policy also blocks scripts, as a second wall.

#### CSS in a note

Use `style="…"` on an element, or a `<style>` block anywhere in the note:

```html
<style>
h1 { color: tomato; }
.callout { border-left: 4px solid var(--accent); background: var(--accent-soft); padding: 8px 14px; border-radius: 6px; }
</style>
```

- A `<style>` block styles only its own note: Tickmark wraps it in `@scope (#preview)`, so `body`, `:root` and the app's own parts (sidebar, top bar, settings) are out of reach. `:scope` is the note's container, e.g. `:scope { font-family: Georgia, serif; }`.
- An embedded note (`![[Note]]`) keeps its own CSS: its `<style>` applies only inside the embed, the embedding note's CSS stops at the embed, and the embed doesn't inherit the surrounding paragraph's colour or font.
- `:scope` and `&` work at the start of a selector (`:scope > p`, `& .x`). Rules that put something before them (`body:has(…) :scope`), check the container's neighbours (`:scope:has(+ …)`), or open their own `@scope` are dropped: they could test the app around the note and report it through a `url()`.
- `@media`, `@supports`, `@container` and nested rules work. `@keyframes`, `@font-face` and `@property` work too and apply by name. `@import` is ignored.
- Fixed-position elements (`position: fixed`) stay inside the preview, so a note can't pin something over the app.
- The theme variables ([listed under Custom CSS](#custom-css), `var(--accent)`, `var(--muted)`, `var(--surface)`…) work, so a note's styles can follow the theme.
- Malformed CSS is dropped rule by rule; a stray `}` can't escape the scope.
- [Custom CSS](#example-css) in Settings is different: it styles the whole app, on every note.

Example: a two-column note with a highlighted box.

```html
<style>
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.box { background: var(--accent-soft); border-radius: 8px; padding: 10px 14px; }
</style>

<div class="cols">
<div class="box">Left column</div>
<div class="box">Right column</div>
</div>
```

### Folding in the editor

An arrow beside each heading that has something under it folds its section: the heading stays and the rest becomes one `⋯ 12 lines` line. Ctrl+Shift+[ folds the section the cursor is in and Ctrl+Shift+] opens it; the command palette can fold or open them all, and Vim mode has `za` `zc` `zo` `zM` `zR` (`j`/`k` step over a fold as one line). Clicking the `⋯` line, typing on it, or deleting into it opens the fold rather than changing hidden text, and so does jumping into it (a search result). Folding only changes what the editor shows: the note, saving, sync and collaborators always get the full text, copying a fold copies its lines, and a sync that changes a folded line keeps it folded. Folds are remembered per note on each device.

### Vim mode, line numbers and zen mode

Settings → Features → **Editor** turns on **Vim mode** (normal, insert, visual and replace modes; motions, operators, text objects, counts, registers including the clipboard, marks, `/` search, `.` repeat and `:w` (save and sync) `:q :s :%s :sort :{line} :e note` — the bottom bar shows the mode and takes `:` commands; Keybindings has the full list), **line numbers** (beside the text, matching wrapped lines, plus the note's line count in the bottom bar) and **zen mode** (just the text: the sidebar and bottom bar go away and the top bar hides until you point at the top edge; Ctrl+Shift+Enter, Esc when Vim mode is off, the top bar's exit button or the palette's "Editor: Leave zen mode" turn it off).

**Focus and typewriter.** Two extras for Zen mode, each with its own switch in Settings → Features → Editor (and the command palette), kept per device: **Focus** dims everything but the paragraph you're in, and **Typewriter** keeps the line you type on in the middle of the screen.

### Writing tools

Reading time and the counts of a selection are always there; the five tools under them each have a switch of their own in Settings → Features → Writing.

**Word count and reading time.** The bar under the note shows its words and characters (Markdown, task dates and ids left out) and how long it takes to read (230 words a minute; not on phones). Select text, in the editor or the preview, and it shows the words selected. Click the word count for more: sentences, paragraphs, the average sentence length and the reading time.

- **Outline.** ⋯ → **Outline** (or Ctrl+Shift+O) opens the note's headings beside it (a drawer on a phone). Click one to go there; the section you're in is highlighted as you scroll or type. Drag a heading onto another to move its whole section (its text and sub-headings) before it, or below the last one to move it to the end; the arrows beside each heading move it one step up or down, which also works on a phone. A move is one change in the editor, so Ctrl+Z puts it back. Open or closed is remembered on each device.
- **Word goal per note.** `word-goal: 1500` in a note's frontmatter (Properties, or the word count's box → **Set a word goal…**) shows *820 of 1,500 words* with a small bar under the note, and a ring beside the note in the sidebar that fills up (and turns solid when reached). Add `word-goal-due: 2026-12-31` for a deadline: the bar then says how many words a day are left to make it.
- **Writing stats.** The word count's box → **Writing stats…** (or the command palette): words written per day as a heatmap (a year, or this month as a calendar), totals for today, the last 7 days, this month and the last 30 days, your streak of days with writing and your best day, and the notes and folders you wrote most in the last 30 days. Words written are what each note grew by that day, the same count as a words-written goal in Habits; it's counted from 2026-12-04, when Tickmark started keeping it, and kept for about 400 days.
- **Daily note.** **Today's note** in the sidebar (or Alt+Shift+D, or the command palette) opens the note for today, named by its date (`Journal/2026-12-06.md`). The first time it asks which folder (an existing one, the top of your notes, or a new folder it makes; never Templates), what the notes are called and which template (Settings → Features → Templates; `{{date}}` in it becomes the day's date and `{{title}}` the note's name). The name may hold the [template variables](#template-variables), like `{{date:dddd D MMMM YYYY}}`; a name with no date in it gets the date added (`Journal` makes `Journal 2026-12-06`), as each day needs a note of its own; Settings → Features → Daily note changes that later. A daily note has ‹ **Today** › beside its name, to the nearest daily notes before and after it, and the Calendar has a button for the picked day's note (**+ Daily note**, or **Open the daily note**); days with one are underlined. Its checklists sync like any note's.
- **Unlinked mentions.** Under a note's backlinks in the preview, **Unlinked mentions** lists the places where other notes name this note in plain text without linking to it, each with its sentence. **Link** turns that mention into a link (`[[Name]]`, or `[[Name|text as written]]`); the note's name has to be at least 3 characters long.

### Print and export

**⋯ → Print or save as PDF…** (or the browser's own print while a note is open) prints just the note: no sidebar or buttons, on white whatever the theme, a new page before each top heading after the first, and a link's address written after it. Choose *Save as PDF* in the print dialog for a PDF. **⋯ → Export as HTML** saves the note as one web page (its own HTML and CSS included, no scripts), and **Export as Word** as a `.docx` with headings, lists, checklists (☐ ☑ ◐ ☒), quotes, callouts, code, tables, links and real Word footnotes; raw HTML in a note is left out of the Word file, and pictures appear as their description. Right-click a folder → **Export as one HTML file** / **Export as one Word document** joins its notes in name order into one document, each starting on a new page under its name (unless it starts with its own heading), for a longer piece written as chapters. Exports are made in the browser from your notes; nothing new is sent to or stored on the server.

## Tasks

### Checklists

Preview checkboxes are clickable and edit the source line; checking an item stamps `✅ date` and moves it, with its sub-items, under a **Complete** heading at the end of its section, and a cancelled item goes under a **Cancelled** heading after that (reopening moves it back up; Settings → CalDAV accounts turns this off). That happens for items checked in a task app too. Besides `[ ]` and `[x]`, items can be in progress `[/]` (synced as IN-PROCESS) or cancelled `[-]` (synced as CANCELLED; it counts as finished). An item with unchecked sub-items can't be completed until they are (synced or not); cancelling it cancels its unfinished sub-items too, here, on an editable public link, or in a task app.

Tasks live in your notes: there is no separate task list (a [kanban board](#kanban-boards) is a view of a note's checklist).

### Dates, priorities and tags

These work on any checklist item, synced or not (compatible with the Obsidian Tasks plugin). The right column is what a synced one becomes in CalDAV:

| | maps to |
|---|---|
| `📅 2026-11-25`, `due:2026-11-25`, `📅 2026-11-25 14:30` | `DUE` (date, or floating local time) |
| `⏫` / `🔼` / `🔽` (`🔺`, `⏬` also accepted) | `PRIORITY` 1 / 5 / 9 |
| `🔁 every week` and friends, see [Recurring tasks](#recurring-tasks) | `RRULE` (with `DTSTART` on the due date) |
| `[x]` + `✅ 2026-11-21` | `STATUS:COMPLETED` + `COMPLETED` |
| the rest of the line (other `#tags` included) | `SUMMARY` |

Inline `code` is plain text: a 📅 date, 🔁 rule, priority or `#task` inside backticks doesn't count.

### Recurring tasks

```markdown
- [ ] Water plants #task 🔁 every week 📅 2026-11-24
```

Checking it off moves its date on to the next one (`📅 2026-12-01`) and leaves it open where it is, the way task apps do: no completed copy piles up in the note (the note's History still has every version). It stays linked to the same CalDAV todo. Completing it in another app does the same: Tickmark moves the todo and the line on. Only the last one of a series that ends (`until …`) is checked off and filed under Complete. That works whether the app ticks the whole todo off, advances the date itself, or completes just that occurrence as an exception.

| Write | Means |
|---|---|
| `every day`, `every 3 days`, `every other week`, `every 2 months`, `every year` | a fixed interval |
| `every weekday`, `every weekend`, `every Monday and Thursday`, `every 2 weeks on Saturday` | particular days of the week |
| `every second Tuesday`, `every other Tuesday`, `every 2 weeks on Tuesday` | one Tuesday in two (all three are the same rule) |
| `every month on the 15th`, `on the 1st and 15th`, `on the last day`, `on the 15th and last day`, `on the 2nd-to-last day` | particular dates in the month |
| `every month on the 2nd Tuesday`, `on the last Friday`, `on the 1st and 3rd Monday`, `on the 1st Monday and 3rd Friday` | particular weekdays of the month |
| `every month on the last weekday`, `on the 1st weekday`, `on the last weekend day` | the last (first…) working day, Monday to Friday, or weekend day of the month |
| `every 3 months on the 1st Monday` | the same, every few months |
| `every year on March 3`, `every year on the 1st of March and September` | yearly dates |
| `every year on the 4th Thursday of November`, `on the last weekday of December`, `on the last Friday of the year` | a weekday's place in a month or the year |
| `… until 2027-06-01` | stop after that date |
| `… when done` | count from the day you complete it, not from the due date (**Repeat from: When it's done** in the card editor and the habit dialogs) |
| `FREQ=MONTHLY;BYDAY=-1FR` | any raw `RRULE`, e.g. one written by another app |

**"Every second Tuesday" or "the second Tuesday".** With a number straight after *every*, it's an interval: `every second Tuesday` and `every 2nd Tuesday` mean every 2 weeks, and `every third Tuesday` every 3 weeks. For a place in the month, say the month: `every month on the 2nd Tuesday`, or `every 2nd Tuesday of the month`. First and last can only be places, so `every last Friday` and `every 1st and 3rd Monday` work without it. The preview shows each rule the way Tickmark read it (`every 2 weeks on Tuesday`), and so does the line under **Repeats** in the card editor and the habit dialogs. Their **Repeats** menu also offers the date's own place in the month, the last weekday and the last day, without typing.

A 5th Friday only comes in months that have one; the others are passed over. Rules from other apps work the same way, also the ones with no words for them, such as `FREQ=MONTHLY;BYMONTHDAY=13;BYDAY=FR` (Friday the 13th) or every day in January: they show as the raw rule and move on to the right date.

Each task picks for itself whether it repeats from its due date (the default) or from when it's done, so both kinds can live side by side: a plant watered every 3 days after the last time (`every 3 days when done`) next to bins every 2 days by the calendar (`every 2 days`).

**Done late.** A task that repeats from its due date and is checked off when overdue lands on its first date after today, like tasks.org does: a daily task three days late is next due tomorrow, a Monday task two weeks late the coming Monday (not one step from the old date, which would still be overdue). Done early or on the day, it moves one step from its due date as usual. A task app that sends its own next date when you complete a task there keeps that date.

A rule Tickmark doesn't understand stays in the task's text and isn't treated as recurring. "Every month" from the 31st lands on the last day of shorter months. Without a due date, the next one is set from the day you complete it. When a series ends (`until`, or a `COUNT` that runs out), the task simply stays completed.

### Sorting tasks

The **⋯** menu → **Sort tasks…** orders each list of checklist items in the note by due date (undated last), priority (highest first), state (in progress, to do, done, cancelled) or name; sub-items move with their item, and code blocks are left alone. **Keep sorted by…** writes `sort-tasks: due` (any of `due`, `priority`, `state`, `name`, comma-separated for ties) into the note's frontmatter, and from then on the note re-sorts itself whenever an item changes: clicked here or on a public link, changed through the API, or by sync. With `due` in it, a changed due date re-sorts the note too, wherever the date was changed: Habits, the Calendar, a board card, the API, a task app, or typed in the editor (then on Save or when you leave the note, so lines don't move while you type). Settings → About → Tasks can list every task across your notes by due date or priority instead of by note.

### Due-date headings

A note can keep its tasks under headings by due date: `due-headers: today` in its frontmatter moves every open, dated top-level item due today (or overdue) under a **Today** heading, which is created if it's missing (before Complete / Cancelled, or at the end). Groups are `overdue`, `today`, `tomorrow`, `week` (the next 7 days) and `later`, comma-separated, and `=` renames a heading: `due-headers: overdue=Late, today=Due today, tomorrow, week=This week`. An existing heading with that name is reused wherever it is and whatever its level. Without `overdue`, overdue items count as today; without `tomorrow`, tomorrow counts as `week`. Undated items, finished items and items outside the enabled groups stay where they are; an item whose date no longer fits any group (you moved it out to next month) goes back above the first due-date heading. Sub-items move with their item. It runs whenever the note changes (here, on public links, through the API or by sync, alongside `sort-tasks:`), and the server re-files these notes when the date changes, so "Today" never holds yesterday's tasks. The **⋯** menu → **Sort tasks…** → **Keep tasks filed by due date** adds `due-headers: today`; **File tasks due today under "Today"** does it once without the setting.

### Filtering by state

The bar under the note counts its checklist items by state (to do, in progress, done, cancelled). Click a count to show only those items in the preview; click more counts to add their states, click a pressed one again (or **Show all** in the banner) to show everything. Text, headings and other content stay visible, and an item stays when one of its sub-items matches, so you keep the context. The filter is per visit: opening another note clears it. "To do" and "in progress" always show, even at 0, so you can filter on them; Settings → Features → Editor → **Zero task counts** off shows only the states a note has.

### Task lists

A `tasks` code block in any note shows tasks from all your notes, right there in the preview, so a *Today* or *This week* page is just a note:

````markdown
```tasks
overdue or due this week
not folder Archive
group by due
```
````

⋯ → **Insert task list…** (or the command palette) adds a ready-made one: Today, This week, or all open tasks. Tick a task in the list, or right-click (hold, on a phone) its box for another state: it changes in its own note by the same rules as clicking it there (filed under Complete, a repeating one moves to its next date, open sub-items first, synced), and a notice offers Undo. The note's name opens it at that task. The list follows changes from anywhere: another note, a sync, another device, a new day.

One filter per line, and a task has to match every line. Without any lines it's every open task, soonest first. Upper or lower case doesn't matter.

| Line | Shows tasks that are |
| --- | --- |
| `overdue` | open with a due date before today |
| `due today` | due then; also `tomorrow`, `yesterday`, `this week`, `next week`, `last week`, `this month`, `next month`, `last month`, `in 3 days`, `in 2 weeks`, `3 days ago`, `in the next 10 days`, `2026-12-31` |
| `due before next week`, `due after 2026-12-31` | due before or after it; `due on or before …`, `due on or after …`, `due today or earlier`, `due tomorrow or later` include it |
| `no due date`, `has due date` | without or with a date |
| `tag #work`, `no tag #work`, `no tags` | tagged (`#work/client` counts as `#work`), or not |
| `folder Projects`, `note Inbox`, `path Projects/La`, `heading Next` | in that folder (and its subfolders), in a note whose name contains it, whose path does, or under such a heading |
| `text milk` | with that text in their name |
| `priority high` | `high`, `medium`, `low` or `none`; `priority above none`, `priority below medium`. No priority counts as between medium and low |
| `repeating` | repeating |
| `to do`, `in progress`, `done`, `cancelled`, `any state` | in that state; without such a line a list shows open tasks (to do and in progress), as `not done` does |
| `done this week` | ticked off then (the same days and words as for `due`) |
| `not …` | anything but that: `not tag #waiting`, `not in progress` |
| `… or …` | either: `overdue or tag #urgent`. Use `OR` in capitals after a `text` filter, as *or* can be part of the text |
| `sort by priority, due` | in that order: `due`, `priority`, `state`, `note` or `text`, each with `reverse` if you like |
| `group by due` | under a small heading each: `due`, `note`, `folder`, `heading`, `priority`, `state` or `tag` |
| `limit 20` | at most that many (100 without it, 500 at most) |
| `# a comment` | nothing: the line is ignored |

Much of it reads like Obsidian's Tasks plugin, so simple blocks from there work as they are. A line Tickmark can't read shows a message in the block instead of a list that leaves something out. The week starts on the day your browser's language says. Tasks in `Templates/` are never listed. Offline, a list shows what it did last time. Public links leave task lists out, since they show your other notes, and exports say *(a list of tasks)*; printing prints the list.

### Kanban boards

`![[Projects/Launch|kanban]]` (or `![[Launch#This week|kanban]]` for one heading's section) shows that note's checklist as a board with **To do**, **In progress**, **Done** and **Cancelled** columns. Drag a card to another column to change its state, by the same rules as clicking it: an item with unfinished sub-items can't be done (a notice says so), cancelling it cancels them too, and finished items are filed under Complete / Cancelled in the note. Drop a card on another card in To do or In progress to put it there in the note. Each card shows its due date (red when overdue), priority, 🔁 and how many of its sub-items are done; the sub-items are listed on it and can be ticked there. Click a card (or press Enter on it) to edit its name, description (the lines under it, which your task app shows as the task's description), due date and time, how it repeats (a few common rules, or **Custom…** in words like `every 2 weeks on monday, friday`, plus **Repeat from**: the due date or when it's done) and its state (by the rules of a click: sub-items first, finished items filed under Complete) in a dialog. If the note changes while the dialog is open (a sync, another device, even that same line), **Save** finds the item again (by its id, else its text) and puts in only what you changed, keeping their changes to the rest; if the item is gone meanwhile, it says so and keeps the dialog open; nothing changes until **Save** (Esc, Cancel or a click outside the dialog asks whether to save, discard or keep editing when something changed), and **Open in note** goes to its line. Its ⋯ button (or a right-click) moves it without dragging, which works on any phone, and **Remove** takes the item (with its sub-items) out of the note, with Undo; a synced one is deleted from the task list at the next sync and can be brought back from Deleted tasks. Cards linked to a CalDAV task show the 📅 mark. **+ Add** at the bottom of To do or In progress writes a new item into the note, after the board's last open item (it gets `#task` too when the item above it has it). Drag a column's edge to resize it (remembered per board on that device; double-click the edge, or **Reset widths**, to go back). **Archive finished** moves every done and cancelled card under an **Archive** heading at the end of its section (after Complete and Cancelled), so the board only shows what's current; a card's ⋯ menu archives one card, and **Show archived** adds an Archived column whose cards can be unarchived (or dragged onto it to archive them). Reopening an archived item moves it back up like any finished item.

#### Board columns

Click a column's name to rename it or give it a colour, add a column after it, move it left or right, or (for an added column) remove it. Or drag a column by its heading onto another column: dropped on its left half it goes before it, on its right half after. Your task app only knows four states, so an added column is a state plus a tag: a **Review** column that holds in-progress cards with `#review`, say. Moving a card there (or **+ Add** in it) sets that state and adds the tag; moving it to another column takes the tag off again, and a card that's finished goes to Done whatever its tags. The tag is part of the item's text, so your task app shows it in the task's name. Removing an added column moves its cards back to their state's own column (they keep the tag). Columns are kept in the board note's frontmatter, one line each as `name | state | tag | colour`, so every device and every embed of that note shows the same columns; **Reset all columns** goes back to the four plain ones:

```yaml
kanban-columns:
  - Backlog | todo
  - In progress | doing
  - "Review | doing | review | #c9a227"
  - Done | done
  - Cancelled | cancelled
```

A note can also be its own board: ⋯ → **Show as board** (or `kanban: true` in its frontmatter) shows its checklist as a board in the preview, while the editor still shows the text. Inline `code` on a card (or any checklist line) is just text: a 📅 date or 🔁 rule inside backticks isn't read as one. Boards sit in the note's reading column and scroll sideways when the columns don't fit; Settings → Features → Editor → **Wide notes** lets notes (and so boards) use the whole width of the window. Public links show boards too (read-only): a shared board note, and `![[Note|kanban]]` for the note itself or another note of a shared folder.

#### Dragging on a phone

Firefox for Android can't drag anything by touch on its own, so there Tickmark does it for cards, board columns, Calendar tasks and sidebar notes: hold the item for a moment, then move it. Dragging to the edge of a board scrolls it.

### Calendar

**Calendar** in the sidebar (above Trash, with a count of overdue tasks), or Calendar… in the command palette, opens a month grid in the editor area (click it again to go back to the note you were on) with every open checklist item that has a due date, across all your notes: overdue ones in red, in-progress ones in amber, a time of day before the title, and the 📅 mark on ones linked to a CalDAV task. The note's **⋯** menu → **Calendar…** opens it on just that note's tasks. Like a board, it's a way to manage tasks: click a task to open its note at that line; drag it to another day to change its 📅 date in the note (a time of day stays, and a synced task syncs the new date); right-click it (long-press on a phone) to mark it to do, in progress, done or cancelled (by the same rules as a board), set it due today, tomorrow, next week or another day, clear its date, open it or remove it. Click a day (its number too) to list everything due then on the right (on a phone the grid shows dots and the list goes under it; arrow keys move between days). The filters above the grid show one note (searchable), one CalDAV connection's tasks or only the ones that don't sync; **Finished** adds done and cancelled items. Recurring tasks show at their next date. **+ New** (or double-clicking a day, or right-clicking it) adds a task with a due date and optional time to a note you pick (a new note is created if needed), optionally tagged to sync with one of your CalDAV connections. **Events**: give a CalDAV account an **Events calendar** (Settings → CalDAV accounts, listed after Find calendars) and its events show on the grid too (repeating ones at each occurrence), and + New can add an event to it (all day, or with start and end times, and an optional description). Give each events calendar its own **Event colour** (Settings → CalDAV accounts) to tell them apart on the grid. Drag an event to move it, or right-click it to move, rename or delete it; repeating events are changed in your calendar app. Events live in that calendar, not in a note: Tickmark keeps a copy of them (a year back and two ahead; other months are read live), pulled in when you pick the calendar and refreshed every few minutes while the Calendar is open (and on the server sync timer), so every event, past and future, shows without waiting on the server. **Only show new events** (under the Events calendar) leaves out the events already there when you turn it on.

### Meeting notes

Settings → Features → Calendar → **Meeting notes** (off until you switch it on, and only there while the Calendar is on) gives each event in the Calendar a note of its own. Click an event: **Make a note**, or **Open note** once it has one (the right-click menu has it too, and a small note mark on the event shows which have one).

- **The first one asks** which folder these notes go in and which template they're made from; **Change…** under the switch changes it later. **Make a note from…** uses another template just once.
- **The name** is the event's day and title, `2026-12-15 Team meeting`. Characters a note name can't hold become `-`, and a second event with the same title on the same day gets `(2)`. If you already have a note by that name, Tickmark asks whether to use it.
- **In a template**, `{{event}}`, `{{start}}`, `{{end}}`, `{{location}}`, `{{calendar}}` and `{{description}}` become the event's own, and `{{date}}` and `{{time}}` are its day and start. Without a template the note has the title, when and where, the description and a Notes heading. Afterwards it's an ordinary note: changes to the event don't change its text.
- **A repeating event has a note per occurrence.** Moving one occurrence, or the whole series to another time of day, keeps them; moving the series to another weekday leaves the old notes with their old dates.
- **The link is in the note**, as a `calendar-event` line in its frontmatter (a short code for the event, and which occurrence). So you can rename or move the note, here or in another app, and the event can be retitled or moved, and they still belong together. Remove the line to unlink them. Nothing is written to your calendar, and deleting the event leaves the note.
- An event's text comes from whoever sent the invitation, so it goes in as plain text: tags, checkboxes, `[[links]]`, images and HTML in it do nothing. Web addresses stay clickable.

### Habits

With the Habits add-on on (Settings → Features), **sidebar → Habits** shows every open repeating task as a habit, with its current streak, soonest due first. **View** (top right, remembered per device) picks how:

- **Overview** (the default): a heatmap of the last year for all your habits together (darker is more of that day's habits done; a skipped one counts as not done, and the hover text says it was skipped; a phone shows the last 20 weeks), a Done tile for each habit still due today (a habit leaves them once it's done; with none left it says All done for today), then this week as one row per habit.
- **List**: one quiet row per habit, with a round check for Done and the last 7 days as dots.
- **Week**: this week as a table, like a paper tracker.
- **Today**: big tiles for what's due now, then a short Coming up list.

In every view:

- **Done** checks the task in its note, exactly as clicking its checkbox does: it moves on to its next date. A task checked anywhere else counts too: in its note, on a board, in the Calendar, or in your task app (after the next sync).
- **The days**: filled ones are days it was done, red-tinted ones are days it was due and wasn't, outlined is today when it's due. Click a day to tick or untick it by hand, for a day it was done but never checked off.
- **Streaks** count the task's own days: an `every weekday` habit isn't broken by a weekend, and doing it a day late (before the next one is due) still keeps that day. Today never breaks a streak until it's over. `… when done` tasks have no fixed days: their streak counts completions that come within one round of each other.
- **⋯ → Hide from Habits** for repeating tasks that aren't habits (rent, say). **Hidden** at the top shows them again.
- **+ New habit** writes a repeating item into a note (or, with a CalDAV account picked, into that account's note with its tag, so it syncs). **⋯ → Edit habit…** (Edit goal… for a goal habit) opens the same dialog with every option filled in: name, Habits or Goal, how often and Repeat from, due date and time, priority, description, CalDAV account and note. Saving changes the line in place; picking another note (or another account, whose note it then goes in) moves the item there with its description and sub-items. Unpicking an account removes its tag, so the task app's copy goes to Deleted tasks at the next sync. Its days and streak stay with it.

**Where Habits looks.** Settings → Features, under Habits: **Look for habits in** All notes (the default) or Notes and folders I pick. Repeating tasks outside the pick don't show in Habits (they still repeat and sync as usual); goal habits always show, wherever they are, since their goal says what they count. Renaming or moving a picked note or folder keeps it picked.

Tickmark starts counting from the day it first sees a repeating task: days before that are left blank, never counted as missed. The log of completions is kept in the server's data folder (in `index.sqlite`, which backups include), since a repeating task leaves no completed copy in the note. Moving a repeating task's date on by exactly one step counts as doing it, and so does moving an overdue one to its first date after today (that's what checking it does, and what task apps do); moving it anywhere else is a postponement. If a date change was counted by mistake, untick that day.

## CalDAV sync

### What syncs

```markdown
- [ ] Call dentist #task 📅 2026-11-25      ← item tag
- [ ] Not synced

## Groceries #sync                         ← section tag: every checklist under this heading
- [ ] Oat milk
  - [ ] nested items too
```

A note whose frontmatter `tags:` includes a section tag syncs all of its checklists. You can change the tag names in Settings.

In the preview, a 📅 mark follows each item that's linked to a CalDAV task (it has its `^id`, written at its first sync), so a new item gets the mark once it has synced. A heading with a section tag carries the mark itself.

On first sync each synced line gets a block id such as `^t3k9x2ab`. That id links the line to its todo, so you can move the line around or into another note. The preview hides the ids.

### Several CalDAV accounts

Settings → **+ Add account** connects another server or task list. Each account has its own tags and its own inbox note, and every synced item goes to exactly one account:

1. an item tag on the line (`- [ ] Expense report #work`) decides first;
2. otherwise the innermost heading with a section tag (`## Sprint #job`);
3. otherwise a section tag in the note's frontmatter.

Each tag belongs to one account, and two accounts can't share a task list. Retagging a line moves its todo from one account's list to the other's. If one server is unreachable, the others still sync.

### When it syncs

Sync runs on the server, since the server holds the files. The editor saves when you pause typing for 8 seconds (or leave the note), and sync runs right after that save, so a task is never sent half-written. The app also syncs when it starts, when you come back to it, and from the sync button. Notes changed outside Tickmark (another editor, a file sync tool) are synced a few seconds after the change. On top of that, one of two timers syncs regularly:

#### The two sync timers

Settings → CalDAV accounts → Sync has two settings, and only one of them is ever in use:

- **Server background sync** (minutes, 0 = off; off by default). The server syncs on its own every *N* minutes, whether or not any app is open, so changes made in a task app reach your notes even when nobody has Tickmark open. Open apps hear about each sync as it happens and show the changes straight away.
- **Sync while open** (minutes, 5 by default). Only used while server background sync is **off**: then each open app (a browser tab or the installed app) asks for a sync every *N* minutes while it's visible. With server background sync on, this setting does nothing, because the server's timer already covers open apps.

So: with server background sync on, set its interval and ignore *Sync while open*. With it off, *Sync while open* is the only regular sync, and changes made in a task app only come in while an app is open (or on the next edit, Save or sync button).

`TICKMARK_SYNC_MINUTES` sets the server background sync for everyone on the server. The setting is then greyed out in Settings, with a line saying what the interval is and that it was set globally. Each person's own value is kept and used again if the variable is removed.

To sync every user's notes right now from the host (scripts, cron), send the server `SIGUSR2`: `kill -USR2 <pid>`, or `docker exec tickmark kill -USR2 1`. It logs a `sync on signal: …` line per user and `sync on signal: finished` at the end.

### How changes are merged

- **Three-way, per field.** The last synced state of each task is stored. If a field changed on only one side, that change wins. If the same field changed on both sides, the note wins. Different fields merge, e.g. you rename the task in the note while your phone marks it done.
- **Already done before it ever synced**: stays in the note, isn't uploaded.
- **Created elsewhere → the account's inbox note** (`Inbox.md` by default), tagged so it keeps syncing. Old completed todos are not imported. A todo whose description says `From note: Work/Plan.md` (as Tickmark writes them) goes back to that note instead. If the note doesn't exist it's created, along with its folders; a folder or note whose name differs only in case (`work/plan.md`) is the existing one.
- **Notes ↔ description.** The plain lines indented under a synced item (up to a blank line, or its first sub-item) are that task's description in your task app, so the app shows a short title with the details behind it. Edit them on either side and the other follows; a todo made in the task app with a description comes in with those lines under it. The `From note:` line Tickmark keeps in the description isn't part of them.
- **Only sync new tasks** (a checkbox on each account): todos already on the server when you turn it on are left out of your notes; ones created after that import as usual, and your own tagged items still go out. Turning it off imports the old ones on the next sync. Picking a different task list starts over with that list's existing todos.
- **Deletes propagate** both ways, but only when the other side hasn't changed since the last sync. If it has, the surviving copy is recreated so nothing is lost. Removing the tag from a line counts as deleting it.

- **Remote edits are patched, not replaced.** Properties other clients add (alarms, descriptions, timezones, X- props) are kept.

- **Cancelling a recurring task ends the series.** Its `🔁` rule is dropped (here, or when it's cancelled in a task app), so it doesn't move on to a next date like a completed one does.

- **Editor vs. sync.** Saves send the version the editor started from. If the file changed on disk meanwhile (sync, another device, another editor), the server does a line-level three-way merge. Items with a block id (^abc123) are matched by that id, so both sides can change the same item as long as one changed its checkbox state (with its ✅/❌ date) and the other its words, and lines added under an item stay under it. Real clashes get git-style conflict markers (`<<<<<<< this device`, `=======`, `>>>>>>> on disk`) in the note; until they're gone, that note's tasks don't sync (sync says so), so the two copies of a clashing item never become two tasks. The preview shows a banner, and the source view a bar at the bottom, with **Resolve…**: a dialog lists each conflict with both versions side by side, to keep one, keep both (this device's first), or **Edit by hand** (selects the block in the editor). Choices apply like any edit, so the note saves and syncs; a conflict you don't pick keeps its markers for later, and deleting the markers yourself still works too.

### Deleted tasks

- **Deleted tasks can be restored for 30 days.** The **⋯** menu (top right) → **Deleted tasks…** lists the open note's synced tasks that sync deleted (Settings → **Deleted tasks** lists every note's), whether the line was removed from a note or the todo was deleted in a task app, and after any sync that deletes something a notice offers **Review**. Each entry shows the note and the heading it was under, so two tasks with the same name are easy to tell apart. *Restore* puts the line back in its note, under that heading if it still exists (at the end of the heading's own lines, before its subheadings and any closing `---`) (otherwise under a **Restored tasks** heading, in the inbox if the note is gone), and the todo back on the server, the exact copy where Tickmark kept one, so details other apps added survive. A line whose tag you removed, or that moved to another account, isn't counted as deleted and brings no notice. The list lives in the search index, so deleting `index.sqlite` empties it.

- **Mass-deletion guard.** If more than half the tasks seem to have disappeared on one side (a server hiccup, or most of a list deleted in a task app), sync stops and asks you to confirm with "Sync anyway". Choosing a different task list in Settings doesn't trigger it: that starts afresh and copies every task to the new list.

### When something looks wrong

- **Unreachable server.** While the app is open, the server checks every minute (`TICKMARK_CALDAV_PING_SECONDS`) that each account's CalDAV server answers. If one doesn't, the sync status turns amber and says **CalDAV unreachable** (its tooltip says which and why) until it answers again; notes keep saving as usual, and the tasks catch up at the next sync. A wrong password isn't "unreachable": it shows as a sync problem.

- **Sync history.** Each account's **Sync history** button (Settings → CalDAV accounts) shows its last 30 syncs: when, whether it worked, and every task sent or received with what changed (e.g. `done: not done → done`).

- **Light on the CalDAV server.** Each sync first asks the task list's change marker (its ctag or sync-token, one small request). If nothing changed there since the list was last downloaded, the copy from then is used and only your own changes go out, so ticking a box sends that one task instead of downloading the whole list. The whole list is downloaded again after any sync that wrote to it, at least every 30 minutes, and on **Sync anyway**. With the server's background sync on (Settings → CalDAV accounts), open apps don't run timers of their own: the server's timer covers them and they show its changes as they happen (the app's "sync while open" timer is only used when the server's is off). Background requests from an app (opening it, coming back to it) within 30 seconds of the last sync, with nothing changed in your notes since, get that sync's result instead of a new one; anything you do (Save, a click, the sync button) always syncs. The reachability check above is skipped for two minutes after a sync that worked.

## Sharing

### Shared folders and notes

**Share…** in a folder's menu in the sidebar, or in a note's **⋯** menu, lists the people who sign in to the same Tickmark, and under them a [public link](#public-links) for anyone else. **Share** beside a name gives that person access to read; a menu then sets **Read only** or **Can edit**, and **Remove** ends it. What you pick applies at once. Settings → **Sharing** lists everything you share. It's an add-on (Settings → Features, off until you switch it on), and both of you need it on; you can only pick people who have it on themselves.

- **A note by itself** shows under **Shared with me** with your name, without the folder it's in. Someone who can edit it changes its text and tasks; only you can rename, move or delete it. A note in a folder you already share with someone is shared with the folder.

- **There is one copy: the owner's.** The other person sees the folder under **Shared with me**, below their own notes, with the owner's name. Say alex shares `Projects` with sam: sam opens and edits alex's own files, changes show for both as they're saved, and while sam can edit, so do cursors. Notes you add to the folder later are shared too; nothing else of yours is.
- **Tasks sync with the owner's task list only.** If sam ticks or adds a task, it goes to alex's CalDAV list at alex's next sync (which sam's change brings on), never to sam's, so no task is ever in two lists or gets two ids. Which tags sync, and whether done items move under Complete, are alex's settings there too. History, Habits and Deleted tasks are the owner's as well.
- **Someone who can edit** can change, add, rename and delete notes in the folder and attach files. What they delete goes to the **owner's** trash, where only the owner can restore it or delete it for good. They can't share it further, make public links to it, see its history, or move notes between it and their own.
- **Stopping.** The owner can stop sharing or change it to read-only in the same dialog, and the other person can **Leave this folder** (or note) from its menu. It ends at once, also in an app that's open; something they had typed but not saved is kept as a note of their own. Sharing also ends when the folder or note goes to the trash or either account is removed (a new account by the same name gets nothing), and follows when it's renamed or moved. One switching the add-on off pauses it.
- **Not yet:** shared notes aren't in the other person's search, quick switcher, Calendar, Habits or API, can't be pinned or embedded in their own notes, and need a connection (no offline copy is kept). `[[Links]]` in a shared note find notes in the same shared folder. Making or renaming subfolders is for the owner (naming a new note's folder in a link makes it).

### Public links

In the same **Share…** dialog, **Create public link** makes a link anyone can open without signing in (a folder link shows every note in it, including ones added later, and `[[links]]` between them work). It starts as **Read only**: they can't change anything. **Can edit** (only offered while Live collaboration is on in Settings → Features; the dialog says so when it's off) lets them change what's shared too: checkboxes work on the page (by the same rules as the app: sub-items first, and finished items move under **Complete**), and **Edit** opens the note's markdown, saved as they type and merged with your edits (they can't create, rename or delete notes). Embedded notes are left out of public pages without a trace; boards show when their note is part of the share (see Kanban boards), and are left out the same way when it isn't. Links follow renames, stop when the note goes to the trash, and are listed under Settings → **Sharing**, where you can stop sharing; **Remove public link** at the bottom of the dialog does the same. Admins also see **Everyone's links** there, grouped by user, and can stop any of them (so an admin can open, and for editable links change, what each user shares). Someone with an editable link can add checklist items with your sync tags, and your next sync sends them to your task list. They're only offered when `TICKMARK_PUBLIC_URL` is a domain name (not an IP address or localhost), and links are built from it. Shared notes show their HTML and CSS like the preview does (cleaned the same way).

### Live collaboration

When a note is open in more than one place, round badges in the top bar show who's there, on which device and which line, and their cursor shows in the editor as a coloured caret with their name (an arrow at the top or bottom edge when it's out of view). Edits then save within about a second instead of waiting for a pause, and theirs merge into yours as they arrive (line by line, so two people changing the same line at once still get conflict markers).

- **Between people who sign in here** it's automatic: share a note or folder as **Can edit** and you see each other, with nothing to switch on.
- **Between your own devices and tabs**, and **through a public link**, it's the **Live collaboration** switch under Public links (Settings → Features). On, a link can be set to **Can edit**, and someone editing through it shows up as a **Guest** with their own caret, and sees yours. Off, every public link is read-only.
- **Public link pages** update as you type, and a 👁 badge counts their viewers.

## Appearance

### Light and dark

Settings → Appearance has a **Light theme** and a **Dark theme**, each any of the built-in ones of that kind or one of your own (Sepia by day and Dracula at night, say), and a switch: **Light**, **Dark** or **Follow device**. The sun or moon at the bottom of the sidebar, or *Theme: Switch light/dark* in the command palette, goes to the other one; if it was following the device, it stops until you pick Follow device again. The two themes follow you between devices; which of them shows is each device's own. Picking a theme in the command palette shows it at once. If you had one theme before this, it stays, with a partner for the other side.

### Custom themes

Settings → **Appearance** has **Custom theme** for making your own without any CSS, and [custom CSS](#custom-css). Custom theme opens a dialog: pick a theme to start from, light or dark, and a colour for the page, sidebar, text, accent and so on (with a colour picker or a hex code); the whole app shows the result as you go, and a readability check warns when text gets hard to read. Cancel puts everything back. Your themes are saved with your settings, so they follow you to every device; they show in the theme list with a ✎ button to edit or delete them. **Make a theme from it…** under Custom CSS (available once your CSS sets theme colours) turns the theme colours your CSS sets (`--accent`, `--bg` and the rest, on `:root`) into a theme, and then offers to take them out of the CSS so they stop overriding every other theme.

### Custom CSS

Settings → Appearance → **Custom CSS** is per user, on every device; open Tickmark with `?nocss` to load it without.

Custom CSS can restyle anything, but the theme colours and fonts all come from these variables on `:root`, so overriding them is usually enough (e.g. `:root { --accent: hotpink; }`). Each theme sets them under `[data-theme="…"]`; to change one theme only, use that selector (`:root[data-theme="dark"] { … }`).

| Variable | What it colours / sets |
|---|---|
| `--bg` | page background, editor and preview |
| `--panel` | sidebar, settings navigation, top bar of shared pages |
| `--surface` | dialogs, menus, cards, checkboxes |
| `--line` | borders and dividers |
| `--text` | main text |
| `--muted` | secondary text: hints, dates, completed items |
| `--accent` | links, buttons, checked boxes, the active item |
| `--accent-soft` | background behind the active item, selected tags |
| `--danger` | delete buttons, errors, overdue dates |
| `--warn` | warnings, "offline" save status |
| `--mark` | search highlights (`<mark>`) |
| `--code-bg` | code blocks and inline code |
| `--hl-kw` `--hl-str` `--hl-num` `--hl-fn` `--hl-type` `--hl-attr` `--hl-com` | code block colours: keywords, strings, numbers and literals, functions, types and decorators, keys/attributes/variables, comments |
| `--radius` | corner rounding (`8px`; Terminal uses `0`) |
| `--sans` | interface and preview font |
| `--mono` | editor and code font |

Useful selectors: `#editor` (the source editor), `.codeblock[data-family="py"]` (code blocks by language), `#preview` / `.md` (rendered notes), `#sidebar`, `#tree`, `.tag`, `.task-cb` (checkboxes), `.done-item`, `.cancelled-item`, `.progress-item`, `.due.overdue`.

#### Example CSS

Paste any of these into Settings → Appearance → Custom CSS. They can be combined.

A pink accent, rounder corners, a tinted sidebar, a serif preview and accent-coloured headings:

```css
:root {
  --accent: #d6336c;
  --accent-soft: color-mix(in srgb, #d6336c 15%, transparent);
  --radius: 14px;
}
:root[data-theme="dark"] { --accent: #ff8fb8; }

#sidebar { background: color-mix(in srgb, var(--accent) 6%, var(--panel)); }
#editor  { font-size: 15.5px; line-height: 1.8; }
.md      { font-family: Georgia, "Iowan Old Style", serif; }
.md h1, .md h2 { color: var(--accent); letter-spacing: -0.01em; }
.md blockquote { border-left: 4px solid var(--accent); background: var(--accent-soft); border-radius: 0 var(--radius) var(--radius) 0; }
.md li.done-item { opacity: .55; }
.tag { border-radius: 999px; }
```

A bigger, more spaced-out editor for long writing:

```css
#editor { font-size: 17px; line-height: 1.9; }
.md { font-size: 17px; line-height: 1.75; max-width: 46rem; }
```

Make overdue and finished items stand out more:

```css
.due.overdue { font-weight: 700; text-decoration: underline wavy; }
.md li.done-item { opacity: .45; text-decoration: line-through; }
.md li.cancelled-item { opacity: .35; }
```

A different font everywhere (it must be installed on the device):

```css
:root {
  --sans: "Inter", system-ui, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, monospace;
}
```

Change only the dark theme, leaving the others alone:

```css
:root[data-theme="dark"] {
  --bg: #11141a;
  --panel: #0c0f14;
  --accent: #7cc4ff;
}
```

Square, flat look:

```css
:root { --radius: 0; }
.tag, .btn { border-radius: 0; }
```

### Branding and the sign-in screen

Settings → Appearance → **Branding** sets the name, logo and favicon everyone sees, including on the sign-in screen and as the installed app (admins only once sign-in is on). **Sign-in screen** (admins) gives the sign-in page its own look for everyone: one of the built-in themes (or each visitor's own), an accent colour, a background colour or picture (up to 3 MB, optionally darkened so the form stands out) and a short message above the form. A small preview follows your changes, and **Full-screen preview** shows the real thing before you save.

### What follows you

Your light and dark themes and the Editor options (Vim mode, line numbers, zen mode) are saved on the server with your account, so they survive clearing the browser's cache and follow you between devices; a change on one open device shows on the others straight away.

Each device remembers the theme's background colour and paints the page with it before anything else loads, so a reload (after an update, say) doesn't flash white on a dark theme. The installed app's splash screen follows it too, from its next manifest check (the colour rides in a cookie, so the manifest keeps its address).

## The app

### Settings

**Settings** lists its sections on the left. The arrow beside one unfolds its headings (Appearance → Theme, Custom CSS, Branding, Sign-in screen; CalDAV accounts → each account and Sync) without leaving the page you're on; a click on a heading goes there and lights it up for a moment. The section you open unfolds by itself, and the heading you've scrolled to is marked.

### About, changelog and diagnostics

**Settings → About** shows the versions of the server and of the app you have open, what the server runs on, and which optional features (public links, note history, sign-in) are available. At the bottom, **Show diagnostics on this device** (off by default, remembered per device) adds what helps with a bug report: when and why the app reloaded itself, whether the offline copy is installed, edits waiting to upload, the live connection, storage used and the browser. **Copy diagnostics** puts all of About on the clipboard. **Changelog…** (also in the command palette) shows what changed in each version. Diagnostics also list, under **Reloaded itself**, each reload the app did on its own on that device in the last day and why.

### All your tasks in one list

**Settings → Tasks** lists every checklist item in your notes (templates aside), grouped by note, with its state: filter by to do, in progress, done or cancelled, or type to search; due dates show, overdue ones in red, and ⇅ marks the ones that sync. Click one to open its note at that line.

### The bottom bar

Shows the note's words and characters (and, on a desktop with the sidebar hidden, the sync status at its far right; on a phone, a sync dot pinned at its right edge: green when up to date, blinking yellow while syncing, red when there's a problem, tap it to sync), its checklist items by state (to do, in progress, done, cancelled), and **Public link** when the note (or its folder) is shared; click that to manage the link.

### Help

The **?** button (top right) → **Help** shows this README with its sections as a tree on the left (with a filter), and **Keybindings** lists every shortcut, grouped, with a search (Ctrl+/ opens it too).

### Keyboard shortcuts

| Key | |
|---|---|
| Ctrl+P / Ctrl+O | quick switcher (type a new name to create a note) |
| Ctrl+Shift+P / F1 | command palette |
| Ctrl+/ | keybindings |
| Ctrl+L | make the line a checklist item; again turns it back into a plain line |
| right-click a checkbox (preview) | set it to to do `[ ]`, in progress `[/]`, done `[x]` or cancelled `[-]` |
| Enter / Tab / Shift+Tab | continue, indent, or outdent lists |
| Ctrl+S, Ctrl+E, Ctrl+\\, Ctrl+Shift+F | save, cycle view, toggle sidebar, search |
| Ctrl+Shift+Enter | zen mode on or off (Esc also leaves it while Vim mode is off) |

### Installing it (PWA)

Tickmark installs as an app from the browser (Add to Home Screen, or the install button in the address bar). Every app file is cached when it installs, so it opens offline with the notes you've opened before, and on a slow connection it shows the cached app after a few seconds instead of a blank screen. Its title bar and splash screen take your theme's colours. Long-press the app's icon for **New note**, **Search notes** and **Command palette**, and share text or a link to it from another app (Android) to save it as a new note.

### Updates

The server fingerprints the app's files when it starts. An open app (an installed one on a phone especially) checks the fingerprint whenever you come back to it, and reloads into the new version after saving your note, so it never keeps running old code or styles.

### Working offline

The app works offline. Notes you've opened are cached, and edits are queued on the device and merged when the server is reachable again (checked every 15 seconds, and as soon as the device says it's back online). That covers:

- typing in a note, ticking its tasks, and changes to the board of the note you have open;
- ticking a task, or moving a card, in an embedded note or embedded board: it shows at once and that other note is updated when you're back;
- new notes (the new note button, or a `[[link]]` to a note that doesn't exist yet). Until it's uploaded the note is marked **not uploaded** in the sidebar. If a note with the same name was made on another device meanwhile, both are kept: yours is saved as "Name (offline copy)" and a message says so.

Renaming, moving and trashing notes need the server (a note made offline can be trashed, which just removes it from the device). Offline changes wait in that browser's storage on that device, so clearing its site data before it reconnects loses them; your task app only sees them once they're uploaded and synced.

When the server can't be reached, the sync button and the bar under the note say **Offline** in red, and the note shows **Saved on this device**. Something that needs the server says so at most once a minute instead of a notice for every change. In Settings, **About**, **Appearance** and the **Editor** options in **Features** keep working: About shows what the server said last time, and a theme or editor option changed offline is saved to your account once the server answers. The other sections are greyed out until then.

Browsers only allow offline use over HTTPS, or on the computer Tickmark runs on. On a plain `http://` address, like a home network IP, the app works online only, and **Settings → About** says why. For HTTPS on a home network, put Tickmark behind a reverse proxy with a certificate, or use something like `tailscale serve`.

The saved copy belongs to the browser, not to an account. Signing out drops the saved notes, but if your sign-in simply runs out, someone else using that browser could still read your notes offline from it, so sign out on a shared device.

## Users and sign-in

### Turning it on

With no users, Tickmark is single-user, and anyone who can reach it can open it. To require sign-in, open Settings → **Users** → *Create admin and turn on sign-in*. It takes effect right away, with no restart, and takes you to the sign-in screen, like everyone else. From then on everyone signs in, and each person gets their own notes (`<vault>/<name>/`), settings and CalDAV accounts (`<data>/users/<name>/`). The first admin takes over the existing notes and settings, which are moved into their folders.

The same from the command line:

```sh
node server/users.js add alex                         # prompts for a password; restart Tickmark afterwards
docker exec -it tickmark node server/users.js add alex   # the same, in Docker (then: docker compose restart)
node server/users.js passwd|remove <name>, or list
node server/users.js sso-off                          # escape hatch: turn off SSO set up in Settings
```

After that, admins add and remove people in Settings → **Users**, and everyone can change their own password in Settings → **Account** (**Sign out** is at the bottom of the Settings list). Removing a user keeps their files on disk but moves them aside (to `.removed-<name>-<time>` beside where they were), so someone added later with the same name starts with empty notes and settings. Sessions last 30 days; changing a password signs out the user's other devices. Ten wrong passwords from one address lock it out for 15 minutes; the same goes for wrong current passwords when changing one (per address and user), and for Basic auth (`TICKMARK_USER`/`TICKMARK_PASS`). Behind a reverse proxy, set `TICKMARK_TRUST_PROXY=true` so that address is the visitor's, not the proxy's; only then are the proxy's `X-Forwarded-For` and `X-Forwarded-Host` headers believed.

`--vault /path` on `users.js add` puts a user's notes somewhere other than `<vault>/<name>`, e.g. an existing Obsidian folder. Vault folders must not overlap.

### Profiles

Settings → **Account** has your profile: a **display name**, an **email** and a **picture**. They're how others here see you: in the Share dialog, beside your cursor, and in the admins' user list (which shows the email too; nobody else sees it). Signing in, sharing and managing users always go by the user name, which stays the same.

With single sign-on, what your provider says about you (name, user name, email) is shown read-only and updated each time you sign in: change it at the provider. Your own display name and picture here go before the provider's. A picture is cropped to a square and made small in your browser before it's sent.

### Single sign-on (OpenID Connect)

Works with any OIDC provider: Authelia, Authentik, Keycloak, Pocket ID, Zitadel, Google, Entra ID, …. Register Tickmark as a confidential client with the redirect URI `<public URL>/auth/oidc/callback`.

**From Settings → Single sign-on** (admins, once sign-in is on): the pane shows the redirect URI to register. Enter the issuer URL (*Test* checks it), client ID, client secret and who may sign in, then save. It applies immediately. To store the client secret there, first put a master key in `.env`; the secret is kept encrypted with it in `<data>/tickmark.sqlite`, so a copy of the data folder alone can't reveal it:

```sh
echo "TICKMARK_SECRET_KEY=$(openssl rand -base64 32)" >> .env && docker compose up -d
```

The pane won't let you lock yourself out: password sign-in can only be turned off by an admin who has signed in with SSO, and SSO can only be turned off by an admin with a password. Changing the secret in the pane keeps the old one, so encrypted settings are re-keyed instead of lost.

**Or with environment variables**, which take priority over the pane (fields set here show as locked there):

| Env var | |
|---|---|
| `TICKMARK_OIDC_ISSUER` | the provider's issuer URL (its `/.well-known/openid-configuration` must exist) |
| `TICKMARK_OIDC_CLIENT_ID` / `_CLIENT_SECRET` | from the provider (leave the secret out for a public client). The secret also encrypts saved settings (further down). |
| `TICKMARK_OIDC_PREVIOUS_CLIENT_SECRET` | the old secret, while rotating it |
| `TICKMARK_PUBLIC_URL` | the URL people open Tickmark at, e.g. `https://notes.example.com` |
| `TICKMARK_OIDC_ALLOWED_GROUPS` | comma list; only members may sign in |
| `TICKMARK_OIDC_ADMIN_GROUPS` | comma list; admin rights follow membership at each sign-in |
| `TICKMARK_OIDC_SCOPES` | default `openid profile email`; add `groups` if your provider needs it for the groups claim |
| `TICKMARK_OIDC_USERNAME_CLAIM` / `_GROUPS_CLAIM` | default `preferred_username` / `groups` |
| `TICKMARK_OIDC_AUTO_CREATE` | default `true`: the first SSO sign-in creates the user |
| `TICKMARK_OIDC_MATCH_USERNAME` | default `false`; `true` links a first SSO sign-in to an existing password user of the same name. Only turn this on if you control user names at the provider. |
| `TICKMARK_OIDC_LABEL` | button text, default "Sign in with SSO" |
| `TICKMARK_LOCAL_LOGIN` | `false` hides password sign-in, so SSO is the only way in |
| `TICKMARK_SECRET_KEY` | master key for the client secret saved in Settings (not needed if the secret is in `.env`) |

Setting the issuer turns on multi-user mode even with no users. **If neither group setting is set, the first person to sign in becomes admin**, so set `TICKMARK_OIDC_ALLOWED_GROUPS` or `TICKMARK_OIDC_ADMIN_GROUPS` before exposing it. SSO users are matched by the provider's subject ID, never by name, unless you turn on `TICKMARK_OIDC_MATCH_USERNAME`.

**Pairing a user with an SSO account by hand.** Settings → **Users** → a user's ⋯ → **Pair with SSO account…** (admins). Pick either the SSO account another user already signs in with (say SSO made a fresh `alex-2` when you meant `alex`): the link moves over, so that sign-in opens this user's notes from then on, and the other user is signed out. Or pick **An SSO account that hasn't signed in yet** and give its username or (verified) email: its first SSO sign-in is paired with this user instead of making a new one; the user shows a dashed `SSO: name?` badge until then. **Unlink SSO identity** undoes a pairing. The SSO badge's tooltip shows which account a user signs in as.

**With SSO configured, each user's CalDAV accounts are encrypted on disk** (AES-256-GCM, with a key derived from `TICKMARK_OIDC_CLIENT_SECRET`): server URLs, user names, passwords, task lists and tags. Without SSO they're stored as before, in plain JSON readable only by the Tickmark user. The search index never stores server URLs or user names either way. This protects the data folder on its own (backups, a copied folder, another container mounting it). It doesn't protect against someone who can also read the `.env` on the same machine, since the key comes from there.

- **Rotating the client secret:** set the new one, and put the old one in `TICKMARK_OIDC_PREVIOUS_CLIENT_SECRET` until everyone has signed in once. Each user's settings are re-encrypted with the new secret when their workspace opens. If the old secret is lost, the CalDAV accounts have to be entered again; notes aren't affected.
- **Turning SSO off:** leave `TICKMARK_OIDC_CLIENT_SECRET` set for one start, and settings are decrypted back to plain JSON.
- A public client (no client secret) means no encryption; Tickmark warns about this at startup.

Tickmark uses the authorization-code flow with PKCE and checks the ID token's signature, issuer, audience, expiry and nonce. Signing out ends the Tickmark session, not your session at the provider.

### Security notes

The app's pages only run Tickmark's own scripts (a Content-Security-Policy), links in notes can't run code, and requests that change anything must be JSON from Tickmark's own pages, so other websites can't act for you. With no sign-in at all, Tickmark answers only to IP addresses and local names (set `TICKMARK_ALLOWED_HOSTS` for others), so a web page can't reach it through a name of its own. With several users, only admins can connect a CalDAV account to an address inside the network, unless `TICKMARK_ALLOW_PRIVATE_CALDAV=true`; the address is checked when connecting, whichever way it's written (IPv4 inside IPv6 included). A saved CalDAV password is only ever sent to that account's own server: pointing an account at a different server needs the password typed again. Sync intervals are 0 (off) or at least a minute. Public links allow 30 open pages each (and 4 from any one address); removing a link or making it read-only closes the ones open. The data folder (settings, the search index with every note's text, history, users) is made private to the user Tickmark runs as (mode 700); the vault keeps the permissions you give it, since other tools may need to read your notes. A symlink inside the vault can't be used to read or write files outside it. Settings → About shows what the server runs on (Node, OS) only to admins.

## Running a server

### Update check

**Settings → About** tells everyone when a newer Tickmark is published (admins, or without sign-in the only user, also get how to update), and has a Check now button. To know, the server contacts GitHub: shortly after it starts, and then at most every 12 hours, it asks GitHub's public API for this project's version tags (`https://api.github.com/repos/hempfieldtech/tickmark/tags`). The request carries nothing about your server, your users or your notes, just a generic user agent, though GitHub of course sees the server's IP address. Set `TICKMARK_UPDATE_CHECK=off` to turn it off; the demo never checks.

The `:dev` image (built from the `develop` branch, the next release as it's being made) says so in **Settings → About**, and follows `develop` instead of releases: it asks GitHub how many commits `develop` has beyond the one it was built from (`https://api.github.com/repos/hempfieldtech/tickmark/compare/<commit>...develop`). The image knows which it is from `TICKMARK_CHANNEL` (`dev` or `stable`) and `TICKMARK_COMMIT`, set when it's built; to build a develop checkout yourself the same way: `TICKMARK_CHANNEL=dev TICKMARK_COMMIT=$(git rev-parse HEAD) docker compose up -d --build`.

### Backup and restore

**Settings → Backup** downloads a `.zip`, made on the spot:

| Button | Who | In the zip |
|---|---|---|
| **Download my notes** | everyone | `notes/`: your whole vault as plain `.md` files in their folders, with `.attachments` (pasted images and files), `.trash` and any other hidden folders in it; `settings/config.json`: your settings (CalDAV accounts, themes, preferences); `settings/index.sqlite`: your sync state, sync history and Deleted tasks |
| **Download server backup** | admins, or the only user without sign-in | `data/`: the whole data folder (users and sessions, every user's settings and sync state, API tokens, public links, branding); `vault/`: every user's notes. Tick **Include note history** to add each user's `history.git` too (every saved version, so it can be large) |

Databases (`.sqlite`) are copied through SQLite, so a backup taken while the server runs is consistent. Symbolic links are skipped, never followed. A zip holds at most 65,535 files and 4 GB; a bigger server is refused with a message, and should be backed up by copying its folders instead. Backups aren't offered in the demo.

The server backup holds password hashes, session and API token hashes, and CalDAV settings, so keep it as safe as the server itself. With single sign-on on, the CalDAV settings in it are encrypted with a key derived from `TICKMARK_OIDC_CLIENT_SECRET`: keep a copy of your `.env` with the backup, or after a restore you'll have to enter the CalDAV passwords again.

To restore, stop the server (`docker compose down`), then:

- **Your notes:** unzip and copy what's in `notes/` into your vault folder (in multi-user mode, `vault/<your name>/`), and `settings/config.json` and `settings/index.sqlite` into your data folder (`data/users/<your name>/`, or `data/` without sign-in; delete any `index.sqlite-wal` and `index.sqlite-shm` there first). Notes already there with the same names are replaced; others are kept.
- **The whole server:** start from empty `data/` and `vault/` folders (move the old ones aside), and unzip so that `data/` and `vault/` from the zip become them. Put your `.env` back next to `compose.yaml`.

Then start it again (`docker compose up -d`). Synced items keep their `^id`, so the next sync links them to the same tasks in your task app instead of making new ones (even if you only restored the notes: Tickmark marks each task it sends with that id). Files in the zip are owned by whoever unzips them: in Docker, the container runs as uid 1000 unless you set `UID`/`GID`, so make sure that user can read and write the restored folders.

### Demo mode

`TICKMARK_DEMO=true` makes a public try-it-out instance. There's no sign-in: each visitor gets a private sandbox, a copy of the sample notes in `demo/` (or of `TICKMARK_DEMO_SEED`), kept under `TICKMARK_DATA/demo/` and wiped after `TICKMARK_DEMO_IDLE_MINUTES` (default 60) unused. `TICKMARK_DEMO_MAX_SESSIONS` (default 50) caps how many exist at once (the longest-unused one makes room for a new one) and `TICKMARK_DEMO_MAX_MB` (default 5) how much each can hold. CalDAV sync, users, profiles, SSO, branding and public links are off, and sandboxes start fresh when the server restarts. Dates in the sample notes can be written `{{today}}`, `{{today+3}}` or `{{today-1}}`; they're filled in when a sandbox is made, so its Calendar and due-date headings have something to show. Your own vault isn't touched.

## REST API

Scripts, shortcuts and other apps can read and change notes and checklist items at `/api/v1`. Make a token in Settings → **API** (it's shown once; it can be read-only, and can expire) and send it as `Authorization: Bearer tm_…`. Bodies and replies are JSON; a note is named by its vault path in `?path=` (`.md` may be left off). `GET /api/v1` lists every endpoint with its parameters, and Settings → API → **Try it** runs any of them against your notes (using your session) and shows the matching `curl` command.

| Endpoint | Does |
|---|---|
| `GET /api/v1/notes?folder=` | list notes (path, size, modified) |
| `GET /api/v1/note?path=` | a note's text and hash |
| `PUT /api/v1/note?path=` `{content, baseContent?}` | create or replace a note; with `baseContent`, changes made meanwhile are merged in |
| `POST /api/v1/note/append?path=` `{text, heading?}` | add text at the end, or at the end of a heading's section (made if missing) |
| `DELETE /api/v1/note?path=` | move a note to the trash |
| `GET /api/v1/tasks?path=&state=&q=&due_before=&due_after=` | checklist items: note, line, state (`todo` `doing` `done` `cancelled`), text (as written), title (without tags and fields), tags, heading, due, priority, recur + rrule, doneDate, notes, blockId |
| `POST /api/v1/tasks?path=` `{text, heading?, state?, due?, priority?, recur?, notes?}` | add an item (put `#task` in the text to sync it) |
| `PUT /api/v1/task?path=` `{blockId \| line+expect \| match, state?, text?, due?, priority?, recur?, notes?}` | change an item's state (the same rules as clicking it: sub-items first, filed under Complete), text or fields |
| `DELETE /api/v1/task?path=&blockId=\|line=\|match=` | remove an item and its sub-items |
| `GET /api/v1/search?q=` | full-text search |
| `POST /api/v1/sync` | sync with CalDAV now |

```sh
export TICKMARK_TOKEN=tm_…
curl -H "Authorization: Bearer $TICKMARK_TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"Buy milk #task","heading":"Groceries","due":"2026-12-01"}' 'https://notes.example.com/api/v1/tasks?path=Home'
curl -H "Authorization: Bearer $TICKMARK_TOKEN" 'https://notes.example.com/api/v1/tasks?state=todo&due_before=2026-12-31'
```

Task fields, when adding or changing an item:

| Field | Values | In the note |
|---|---|---|
| `state` | `todo`, `doing`, `done`, `cancelled` | `[ ]` `[/]` `[x]` `[-]`; done adds `✅` and today's date |
| `due` | `YYYY-MM-DD` or `YYYY-MM-DD HH:MM` | `📅 2026-12-01` |
| `priority` | `highest`, `high`, `medium`, `low`, `lowest` | `🔺` `⏫` `🔼` `🔽` `⏬` |
| `recur` | a rule in words (`every day`, `every 2 weeks on monday, friday`, `every month on the last day`, `every second tuesday` (every 2 weeks), `every month on the second tuesday`, `every month on the last weekday`, `every year on march 3`, `every weekday`, with `when done` or `until YYYY-MM-DD` at the end) or an RRULE (`FREQ=WEEKLY;BYDAY=MO`) | `🔁 every week on Monday` |
| `notes` | text, several lines allowed | indented lines under the item (they sync as the task's description) |

On `PUT`, each field you send changes only its own part of the line (the rest stays as written), and `null` or `""` removes it (`"notes": ""` removes the notes). A rule that isn't understood answers 400 with examples. Setting `state` to `done` on a repeating item moves it on to its next date and keeps it open, as clicking it does; `GET` shows the rule both in words (`recur`) and as an RRULE (`rrule`).

Items are named by their `^blockId` (synced items have one), by `line` (from the task list; add `expect` with some of its text so a note that changed meanwhile is refused with 409 instead of changing the wrong line), or by `match` (text only that item contains). Finishing an item with open sub-items answers 409 `Finish its 1 sub-item first`. Changes sync to CalDAV a few seconds later, like edits made outside Tickmark. Tokens belong to their user (deleting the user deletes them) and see only that user's notes; with sign-in off, a token isn't needed, but the TICKMARK_USER/PASS password is if you set one. The API is off in demo mode.

## Development

### Tests

```sh
node --test 'test/*.test.js'                                         # unit, server, sign-in and SSO (mock provider) tests
CALDAV_TEST_URL=http://127.0.0.1:5232/ CALDAV_TEST_USER=test node --test 'test/*.test.js'  # + end-to-end sync against a CalDAV server (e.g. Radicale, auth=none)
```

Click-through checks in a headless browser (boards, dialogs, Save and sync) live in `test/browser/` and are run by hand before a release: `node test/browser/run.mjs` (see its README).

### Where everything is

Where everything is in the repository, with a diagram: [docs/REPO_MAP.md](docs/REPO_MAP.md).

## Known limits

- Recurring rules using `BYWEEKNO` (week numbers) or `BYYEARDAY` (day 100 of the year) sync, and show as the raw rule, but Tickmark can't work out their next date, so completing one ends the series. Rules that repeat within a day (hourly) stay in the task app and aren't shown. Every other rule, `BYSETPOS` ("the last weekday") included, moves on as it should. Calendar events (VEVENT) aren't synced into notes, only todos; the Calendar shows and adds events in an account's events calendar.
- CalDAV auth is Basic or Digest (MD5/SHA-256, `qop=auth`), whichever the server asks for. Basic is sent up front only over HTTPS or to localhost. No OAuth; for iCloud or Fastmail, use an app password.
- Shared notes aren't in the other person's search, Calendar or Habits (see [Shared folders and notes](#shared-folders-and-notes)).
- Renaming updates `[[wikilinks]]`, not relative markdown links like `[text](Other.md)`.
