# Repository map

Where everything is in this repository, and what each part does. The diagram shows the folders and how
the parts talk to each other; the tables below list every file with a one-line role.

```mermaid
flowchart LR
  subgraph repo["tickmark/"]
    direction LR
    subgraph server["server/ — Node, no dependencies"]
      direction TB
      index["index.js<br/>HTTP server, JSON API, SSE"]
      workspace["workspace.js<br/>one person's vault + index + sync"]
      vault["vault.js<br/>flat .md files"]
      db["db.js<br/>SQLite index"]
      sync["sync.js<br/>tasks ⇄ CalDAV"]
      caldav["caldav.js + ical.js<br/>CalDAV client, iCalendar"]
      more_s["config, users, oidc, api, shares,<br/>events, history, backup, demo…"]
    end
    subgraph public["public/ — the PWA, plain ES modules"]
      direction TB
      html["index.html + style.css"]
      app["app.js<br/>editor, preview, saving, sync button"]
      parts["calendar.js, habits.js, boards.js,<br/>file-tree.js, palette.js, vim.js…<br/>one initX(ctx) each"]
      sw["sw.js<br/>offline copy"]
      sharejs["share.html + share.js<br/>public links"]
      subgraph shared["public/shared/ — used by server and browser"]
        tasks["tasks.js<br/>checklist parser"]
        more_sh["recur, habits, kanban, html,<br/>folds, words, url…"]
      end
    end
    subgraph test["test/"]
      unit["*.test.js<br/>node --test"]
      subgraph browser["test/browser/"]
        run["run.mjs + lib.mjs"]
        specs["specs/*.mjs<br/>one per feature"]
      end
    end
    demo["demo/<br/>notes for demo mode"]
    gh[".github/workflows/<br/>docker.yml: test, build, publish"]
    docker["Dockerfile, compose.yaml,<br/>contrib/tickmark.service"]
  end
  app --> index
  parts --> app
  sharejs --> index
  index --> workspace --> vault & db & sync
  sync --> caldav
  workspace -. imports .-> shared
  app -. imports .-> shared
  unit -.-> server
  specs -.-> public
  gh -.-> unit & docker
```

## Top level

| Path | What it is |
| --- | --- |
| `README.md` | What Tickmark is, setup, every feature and setting |
| `CHANGELOG.md` | What changed in each release |
| `package.json` | Name, version and scripts (there are no dependencies) |
| `Dockerfile`, `.dockerignore` | The container image |
| `compose.yaml`, `compose.example.yaml`, `.env.example` | Running it with Docker Compose |
| `contrib/tickmark.service` | Running it with systemd instead of Docker |
| `.github/workflows/docker.yml` | CI: runs the tests, then builds and publishes the image (`:latest` from master, `:dev` from develop, version tags) |
| `docs/REPO_MAP.md` | This page |

## `server/`

| File | Role |
| --- | --- |
| `index.js` | The HTTP server: serves the app, the JSON API, sign-in, live updates (SSE) |
| `workspace.js` | One person's Tickmark: vault, search index, settings, sync engine, live streams |
| `vault.js` | The notes as plain `.md` files; atomic writes |
| `db.js` | SQLite index over the vault (search, tasks, backlinks) and sync state |
| `sync.js` | Two-way sync between tagged checklist items and CalDAV tasks |
| `caldav.js` | Small CalDAV client: discovery, listing, conditional writes |
| `ical.js` | iCalendar reader/writer for tasks |
| `events.js` | Calendar events for the Calendar view |
| `merge.js` | Three-way merge when a note changed in two places |
| `links.js` | Keeps `[[links]]` pointing at notes that are renamed or moved |
| `history.js` | Note history, kept with git |
| `config.js` | Each person's settings: CalDAV accounts, add-ons, preferences |
| `users.js`, `oidc.js` | Users, sessions, and single sign-on |
| `profiles.js` | Display names, emails and pictures; what the sign-in provider says |
| `secrets.js` | Encrypts saved passwords at rest |
| `server-settings.js` | Server-wide settings (single sign-on) |
| `api.js`, `tokens.js` | The REST API (`/api/v1`) and personal API tokens |
| `shares.js` | Public share links |
| `folder-shares.js` | Folders and notes shared between two users: who may do what, and passing live changes on |
| `attachments.js` | Files pasted or dropped into notes |
| `backup.js` | Backups as a zip |
| `branding.js` | The app's name, logo and favicon |
| `demo.js` | Demo mode: a private sandbox per visitor |
| `update-check.js` | Tells admins when a newer version is published |

## `public/`

| File | Role |
| --- | --- |
| `index.html`, `style.css` | The app's page and styles |
| `app.js` | The core: editor, Markdown preview, opening and saving notes, sync, Settings dialog |
| `theme.js` | Applies the theme before the page paints: your light or dark one, by this device's mode |
| `sw.js` | Service worker: the offline copy |
| `manifest.webmanifest`, `icons/` | Installing as an app |
| `share.html`, `share.js` | Public link pages |
| `vendor/` | The third-party code, all of it vendored: marked (Markdown), Mermaid (diagrams), KaTeX (maths); versions and licences in its `README.md` |
| `diagrams.js` | Draws a note's diagrams and formulas, loading Mermaid and KaTeX when needed |
| `diagram-frame.html`, `diagram-frame.js` | The hidden page Mermaid runs in, with its own policy |
| `calendar.js`, `habits.js`, `boards.js` | Calendar, Habits and Kanban boards |
| `task-lists.js` | Task lists: a `tasks` code block shows tasks from every note in the preview |
| `file-tree.js`, `palette.js` | The sidebar's file tree; quick switcher and command palette |
| `editor-folds.js`, `vim.js`, `touch-drag.js` | Heading folds, Vim mode, drag with a finger |
| `presence.js` | Live collaboration: who's where |
| `properties.js`, `templates.js`, `note-history.js`, `attachments.js` | Note tools in the ⋯ menu |
| `shared-folders.js` | "Shared with me" in the sidebar, and who you share folders and notes with |
| `people.js` | How a person is shown: display name and picture |
| `share-dialog.js` | The Share… dialog: people here, then a public link |
| `themes.js`, `branding.js`, `accounts.js`, `recovery.js`, `api-panel.js`, `public-links.js`, `about.js`, `help.js` | Settings pages and dialogs |
| `meeting-note.js` | Meeting notes: an event's note, from the Calendar |
| `repeat-choices.js` | The monthly choices in the Repeats menus |
| `view-cache.js` | Calendar and Habits open with what they showed last |

Each part file exports one `initX(ctx)` that `app.js` calls with what it needs.

## `public/shared/`

Plain modules imported by both the server and the browser, so both read notes the same way.

| File | Role |
| --- | --- |
| `tasks.js` | The checklist parser: states, dates, priorities, tags, ids, sorting |
| `recur.js` | Repeat rules in plain English ⇄ iCalendar, next dates |
| `habits.js` | Habit streaks and completions |
| `kanban.js` | Board columns and cards |
| `task-list-query.js` | Task lists: reads the block's lines; picks, sorts and groups the tasks |
| `meeting-note.js` | A meeting note's name, text and link to its event |
| `item-notes.js` | A task's description lines in the preview |
| `html.js`, `url.js` | Making HTML, CSS and links from notes safe to show |
| `frontmatter.js` | Frontmatter as editable properties |
| `folds.js`, `caret.js` | Heading folds; carets in a textarea |
| `conflicts.js` | Reading and resolving merge conflicts |
| `highlight.js` | Code block highlighting |
| `math-md.js` | Finds `$maths$` and diagram blocks in Markdown (and leaves money alone) |
| `words.js` | Word counts |

## `test/`

| Path | Role |
| --- | --- |
| `*.test.js` | Unit and server tests: `node --test 'test/*.test.js'` (set `CALDAV_TEST_URL` for the sync tests) |
| `browser/run.mjs`, `browser/lib.mjs` | Browser checks in a headless browser: `node test/browser/run.mjs [name]` |
| `browser/specs/*.mjs` | One file per feature |
| `browser/README.md` | How to run the browser checks, also in Firefox and WebKit |

## `demo/`

The notes each demo visitor starts with (`TICKMARK_DEMO=true`).
