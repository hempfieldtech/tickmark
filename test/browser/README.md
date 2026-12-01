# Browser checks

Click-through checks of the app in a real (headless) browser, for things the unit and server tests
can't see: dialogs, boards, the editor. They're run by hand before a release, not in CI.

```sh
node test/browser/run.mjs              # every spec in specs/
node test/browser/run.mjs board        # specs whose file name contains "board"
CALDAV_TEST_URL=http://127.0.0.1:5232/ node test/browser/run.mjs   # + the specs that need CalDAV
```

Each spec starts its own throwaway Tickmark server (single user, a temp vault and data folder, a
free port) and a headless Chromium-family browser with a temp profile, and removes them afterwards.
The browser is the first of chromium, google-chrome, brave and friends on your PATH, or set
`TICKMARK_BROWSER` to its path. Specs that sync need `CALDAV_TEST_URL` (and `CALDAV_TEST_USER`,
default `test`) pointing at a test CalDAV server with no password, such as Radicale with
`auth=none`; each run makes a new task list there. Never point it at a real account.

Writing a spec: a file in `specs/` whose default export is an async function, using `ok(name, cond)`
from `lib.mjs`. Keep personal details (server addresses, accounts, paths on your machine) out of
specs: they're published with the repo.
