// Browser checks for Tickmark. Chromium-family browsers are driven over the Chrome DevTools Protocol
// with Node's own WebSocket; Firefox and WebKit (TICKMARK_ENGINE) through Playwright, which isn't a
// dependency: point TICKMARK_PLAYWRIGHT at an installed copy. Run by hand (not in CI):
// node test/browser/run.mjs [spec…]. See test/browser/README.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FAKE_DATE_JS } from './fake-date.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
export function ok(name, cond, extra = '') {
  results.push(!!cond);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra && !cond ? ' — ' + extra : ''}`);
}
export const failures = () => results.filter((x) => !x).length;

/** chromium (default), firefox or webkit. */
export const engine = (process.env.TICKMARK_ENGINE || 'chromium').toLowerCase();
/** For checks that need raw CDP (request interception, screenshots of a navigation): true, with a
 *  SKIP line, when this run isn't on a Chromium-family browser. */
export function cdpOnly(name) {
  if (engine === 'chromium') return false;
  console.log(`SKIP ${name} (needs a Chromium-family browser)`);
  return true;
}
const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowDown: 40, ArrowUp: 38 };

/** Resolves with fn()'s first truthy value, polling every 200 ms; throws after `ms`. */
export async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) throw new Error('timed out'); await sleep(200); }
}
const freePort = () => new Promise((res) => { import('node:net').then(({ createServer }) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); });

/** A throwaway Tickmark server (single user, no sign-in) with its own vault and data in a temp dir. */
export async function startServer({ notes = {}, config = null, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-browser-'));
  const vault = path.join(dir, 'vault'), data = path.join(dir, 'data');
  fs.mkdirSync(vault, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  for (const [p, text] of Object.entries(notes)) { fs.mkdirSync(path.dirname(path.join(vault, p)), { recursive: true }); fs.writeFileSync(path.join(vault, p), text); }
  if (config) fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify(config));
  const port = await freePort();
  const root = path.resolve(import.meta.dirname, '../..');
  let log = '', proc;
  const url = `http://127.0.0.1:${port}`;
  const launch = async () => {
    proc = spawn(process.execPath, ['server/index.js'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(port), TICKMARK_DATA: data, TICKMARK_VAULT: vault, TICKMARK_UPDATE_CHECK: 'off', TICKMARK_FEATURES: 'all', TICKMARK_ALLOW_PRIVATE_CALDAV: '1',
        ...(process.env.TICKMARK_FAKE_DAYS ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${path.join(import.meta.dirname, 'fake-date.mjs')}`.trim() } : {}), ...env } });
    proc.stdout.on('data', (d) => (log += d)); proc.stderr.on('data', (d) => (log += d));
    await waitFor(async () => (await fetch(url + '/api/version')).ok);
  };
  await launch();
  return {
    url, dir, vault,
    read: (p) => fs.readFileSync(path.join(vault, p), 'utf8'),
    write: (p, t) => fs.writeFileSync(path.join(vault, p), t),
    api: (method, p, body) => fetch(url + p, { method, headers: { 'Content-Type': 'application/json', Origin: url }, body: body && JSON.stringify(body) }).then((r) => r.json()),
    log: () => log,
    /** Stop the server but keep its notes and data, so `resume()` brings the same one back (going offline and back). */
    pause: async () => { proc.kill(); await sleep(200); },
    resume: launch,
    stop: async () => { proc.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** Headless Chromium-family browser: TICKMARK_BROWSER, else the first of a few usual names on PATH.
 *  With TICKMARK_ENGINE=firefox|webkit, that engine through Playwright instead (TICKMARK_BROWSER, if
 *  set, is its executable; otherwise Playwright's own download). */
export async function startBrowser() {
  if (engine !== 'chromium') {
    const from = process.env.TICKMARK_PLAYWRIGHT;
    if (!from) throw new Error(`TICKMARK_ENGINE=${engine} needs TICKMARK_PLAYWRIGHT: the path of an installed playwright package`);
    const { createRequire } = await import('node:module');
    const pw = createRequire(path.join(path.resolve(from), 'package.json'))(path.resolve(from));
    if (!pw[engine]) throw new Error(`Unknown TICKMARK_ENGINE ${engine}: use chromium, firefox or webkit`);
    const b = await pw[engine].launch({ headless: true, executablePath: process.env.TICKMARK_BROWSER || undefined });
    return { pw: b, stop: () => b.close() };
  }
  const candidates = [process.env.TICKMARK_BROWSER, 'chromium', 'chromium-browser', 'google-chrome', 'brave-origin', 'brave', 'brave-browser'].filter(Boolean);
  const { execFileSync } = await import('node:child_process');
  const bin = candidates.find((c) => { try { execFileSync('which', [c], { stdio: 'ignore' }); return true; } catch { return fs.existsSync(c); } });
  if (!bin) throw new Error('No Chromium-family browser found: set TICKMARK_BROWSER');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-browser-profile-'));
  const port = await freePort();
  const proc = spawn(bin, ['--headless=new', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore', detached: true });
  const cdp = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetch(cdp + '/json/version')).ok);
  return {
    cdp,
    stop: async () => { try { process.kill(-proc.pid); } catch { proc.kill(); } await sleep(300); fs.rmSync(profile, { recursive: true, force: true }); },
  };
}

/** A new tab: ev (evaluate an expression in the page), click / mouse at a point, type and key on the
 *  focused element, openNote by name, view, and send (raw CDP: Chromium only). `mobile` gives a phone:
 *  touch, and a mobile viewport where the engine has one. */
export async function tab(browser, opts = {}) {
  return browser.pw ? pwTab(browser.pw, opts) : cdpTab(browser, opts);
}

async function pwTab(b, { width = 1300, height = 850, mobile = false } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, hasTouch: mobile, ...(mobile && b.browserType().name() !== 'firefox' ? { isMobile: true } : {}) });
  if (process.env.TICKMARK_FAKE_DAYS) await ctx.addInitScript(FAKE_DATE_JS(process.env.TICKMARK_FAKE_DAYS));
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack || e.message));
  const ev = (expr) => page.evaluate(expr);
  return {
    page, ev, errors, engine,
    send: () => { throw new Error('raw CDP needs a Chromium-family browser (use cdpOnly to skip)'); },
    // The same address again loads the page anew, as it does over CDP (Firefox would only move to the
    // #hash); via a blank page, as WebKit's test browser crashed on page.reload() there.
    goto: async (url) => { if (page.url() === url) await page.goto('about:blank'); await page.goto(url); await waitFor(() => ev('!!window.tickmarkStarted'), 20000); await sleep(500); },
    click: (x, y) => page.mouse.click(x, y),
    tap: (x, y) => (mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)),
    mouse: async (type, x, y) => { await page.mouse.move(x, y); if (type === 'down') await page.mouse.down(); if (type === 'up') await page.mouse.up(); },
    type: (text) => (text ? page.keyboard.insertText(text) : Promise.resolve()), // Firefox refuses an empty insert
    key: (name, { shift = false, ctrl = false } = {}) => page.keyboard.press((ctrl ? 'Control+' : '') + (shift ? 'Shift+' : '') + name),
    openNote: async (name) => { await ev(`[...document.querySelectorAll('#tree *')].find(e=>e.textContent.trim()===${JSON.stringify(name)})?.click()`); await sleep(1000); },
    view: async (v) => { await ev(`[...document.querySelectorAll('#topbar .seg button')].find(b=>b.dataset.view===${JSON.stringify(v)})?.click()`); await sleep(400); },
    close: () => ctx.close(),
  };
}

async function cdpTab(browser, { width = 1300, height = 850, onEvent, mobile = false } = {}) {
  const t = await (await fetch(`${browser.cdp}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0; const pend = new Map(); const errors = []; let api = null;
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description);
    if (d.method && api) onEvent?.(d, api);
    pend.get(d.id)?.(d);
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
    return r.result.result?.value;
  };
  await send('Runtime.enable');
  if (process.env.TICKMARK_FAKE_DAYS) { await send('Page.enable'); await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_DATE_JS(process.env.TICKMARK_FAKE_DAYS) }); }
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  api = {
    send, ev, errors, engine,
    goto: async (url) => { await send('Page.navigate', { url }); await waitFor(() => ev('!!window.tickmarkStarted'), 20000); await sleep(500); },
    click: async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); },
    tap: async (x, y) => {
      if (!mobile) return api.click(x, y);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    mouse: (type, x, y) => send('Input.dispatchMouseEvent', { type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], x, y, button: 'left', clickCount: 1 }),
    type: (text) => send('Input.insertText', { text }),
    key: async (name, { shift = false, ctrl = false } = {}) => {
      const k = { key: name, code: name, windowsVirtualKeyCode: KEYS[name] || 0, modifiers: (shift ? 8 : 0) | (ctrl ? 2 : 0) };
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k, ...(name === 'Enter' ? { text: '\r' } : {}) });
      if (name === 'Enter') await send('Input.dispatchKeyEvent', { type: 'char', ...k, text: '\r' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    },
    openNote: async (name) => { await ev(`[...document.querySelectorAll('#tree *')].find(e=>e.textContent.trim()===${JSON.stringify(name)})?.click()`); await sleep(1000); },
    view: async (v) => { await ev(`[...document.querySelectorAll('#topbar .seg button')].find(b=>b.dataset.view===${JSON.stringify(v)})?.click()`); await sleep(400); },
    close: async () => { ws.close(); await fetch(`${browser.cdp}/json/close/${t.id}`); },
  };
  return api;
}

/** Tap the middle of the first element matching `sel` (throws if there's none or it has no size). */
export async function tapOn(t, sel) {
  const r = await t.ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getBoundingClientRect();return b.width&&b.height?[b.x+b.width/2,b.y+b.height/2]:null})()`);
  if (!r) throw new Error(`nothing to tap at ${sel}`);
  await t.tap(r[0], r[1]);
}

/** A fresh CalDAV task list for a spec, when CALDAV_TEST_URL points at a test server (e.g. Radicale, auth=none). */
export async function testCalendar() {
  const base = process.env.CALDAV_TEST_URL;
  if (!base) return null;
  const user = process.env.CALDAV_TEST_USER || 'test';
  await fetch(new URL(`/${user}/`, base), { method: 'MKCOL' }).catch(() => {});
  const cal = new URL(`/${user}/browser-${Date.now()}/`, base).href;
  await fetch(cal, { method: 'MKCALENDAR', headers: { 'Content-Type': 'application/xml' },
    body: '<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Browser test</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>' });
  return { url: base, user, calendarUrl: cal,
    account: { id: 'a1', name: 'Test', url: base, username: user, calendarUrl: cal, calendarName: 'Browser test', itemTags: ['task'], sectionTags: ['sync'], inboxFile: 'Inbox.md' } };
}
