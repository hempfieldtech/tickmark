# Changelog

What changed in each release, newest first. Development happens on feature branches merged into
`develop` (published as the `:dev` image for testing); a release merges `develop` into `master` and
tags it, which publishes `:latest` and the version tags.

## 0.28.0

- **Card editor: State.** Set a card's state in its editor, by the same rules as clicking it.
- **Card editor: Save doesn't lose your changes** when the note changed while the dialog was open (a sync, another device, even that line): only the fields you changed are put in, and the item is found again by its id or text.
- **No white flash on reload** with a dark theme: each device remembers the theme's background and paints it before the stylesheet loads. The installed app's splash screen follows the theme too, and Settings → About lists the reloads the app did by itself, with why.
- **Drag board columns** by their heading to reorder them.
- **Drag with a finger in Firefox for Android.** It can't drag anything by touch itself, so boards, the Calendar and the sidebar now do it there: hold an item for a moment, then move it. Dragging to the edge of a board scrolls it.
- **Lists carry on with phone keyboards.** Enter in a list item starts the next one even when the keyboard sends Enter without a normal key press (Android keyboards often do, in Firefox above all).
- Browser checks run in Firefox and WebKit (Safari's engine) as well as Chromium (`TICKMARK_ENGINE`, see `test/browser/README.md`), with new phone-size checks.
- **`:dev` image.** Pushes to `develop` publish `ghcr.io/…/tickmark:dev`, the next release, for testing.
- **The `:dev` image follows `develop`.** Settings → About says the server runs the `:dev` image, not a stable release, and its update check counts the commits on `develop` since the image was built, with a link to what changed. Images now know their channel and commit (`TICKMARK_CHANNEL`, `TICKMARK_COMMIT`, set at build time).
- **About explains "online only" on plain http.** Browsers only allow offline use over HTTPS, so a device using an `http://` address other than localhost is told why it can't work offline.
- **Board view from the command palette.** Note: Show as board (or Show as text, on a board note) does what the note's ⋯ menu item does.
- **Firefox opens the app when the server can't be reached.** With the phone online but the server out of reach (away from home, VPN off), Firefox showed its own "can't connect" page instead of the saved copy. The service worker no longer uses navigation preload, which made Firefox fail the whole page load there. A new browser check covers it in every engine.
- **The offline copy survives a repair attempt while offline.** When the app thought its saved copy was broken (it didn't start, or its files came from two versions), it dropped that copy and reloaded even with the server out of reach, which ended on the browser's error page and left nothing to start offline next time. It now repairs only once the server answers.
- **Offline is one quiet indicator.** When the server can't be reached, the sync button and the bottom bar (phones too) say Offline in red, instead of a notice for every change kept on the device. Something that needs the server says so at most once a minute, Settings → About explains that changes are kept on the device and sync once the connection is back, and when the server answers again the indicator clears and what waited uploads.
- **Settings offline.** About, Appearance and Editor keep working: About shows the offline notice on top (beside the :dev notice) and what the server said last time, dated; a theme or editor option changed offline is saved to your account once the server answers. The sections that need the server are greyed out until then.
- **Notes stay current after time in the background.** Changes made while the app's live connection was down (a phone app in the background, Firefox for Android above all, or a server restart) were never shown, since nothing is replayed when it reconnects. Now the app catches up on the open note and the note list whenever the connection comes back, and starts a fresh connection when you return after a while.
- **Diagnostics are opt-in.** Settings → About → *Show diagnostics on this device* (off by default) shows *Reloaded itself* in a box that scrolls, plus the offline copy, edits waiting to upload, the live connection, storage and the browser, and *Copy diagnostics* for a bug report.
- **Side-by-side fields line up.** In Settings on a wide phone, a field whose label fits on one line next to one that wraps grew taller; both now keep the same height and line up.
- **The bar under the note wraps upwards on phones.** When it needs two rows, the word and character counts stay on the bottom row and the task states go on the row above.
- README: **The two sync timers** explains server background sync and *Sync while open* (only one is ever in use).
- **More of the app in its own files.** Accounts and sign-in, branding, the Trash, Deleted tasks and sync history, public links, templates, note history, Properties, Help and Keybindings, About and Tasks, the API page, attachments, the command palette and the file tree each moved out of `app.js` (now about half its size) into a file of their own. Nothing changes in use. A new browser check runs every command in the palette once.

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
