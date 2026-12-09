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

`TICKMARK_FAKE_DAYS=<n>` runs everything as if it were n days later (negative: earlier), in the spec,
the server and the pages alike, for checks that depend on the day of the week (Habits streaks, say):
`TICKMARK_FAKE_DAYS=-2 node test/browser/run.mjs habit`.

### Firefox and WebKit (Safari's engine)

```sh
TICKMARK_ENGINE=firefox TICKMARK_PLAYWRIGHT=/path/to/node_modules/playwright node test/browser/run.mjs
TICKMARK_ENGINE=webkit  TICKMARK_PLAYWRIGHT=/path/to/node_modules/playwright node test/browser/run.mjs
```

These go through [Playwright](https://playwright.dev), which isn't a dependency of Tickmark: install it
anywhere (`npm i playwright && npx playwright install firefox webkit`) and point `TICKMARK_PLAYWRIGHT`
at the package. `TICKMARK_BROWSER` can name the engine's executable if it isn't in Playwright's own
download folder. Specs that need the Chrome DevTools Protocol (request interception) say SKIP there.
Run every engine before a release: Firefox for Android and Safari on iOS are real users' browsers.

Writing a spec: a file in `specs/` whose default export is an async function, using `ok(name, cond)`
from `lib.mjs`. `tab(br, { mobile: true, width: 390, height: 844 })` gives a phone (touch); use
`t.tap`/`tapOn`, `t.type`, `t.key` and `t.mouse` rather than raw CDP so the spec runs on every engine,
and wrap CDP-only parts in `cdpOnly(name)`. Keep personal details (server addresses, accounts, paths on your machine) out of
specs: they're published with the repo.
