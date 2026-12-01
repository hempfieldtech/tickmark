// Browser checks for Tickmark, driven over the Chrome DevTools Protocol with Node's own WebSocket.
// Run by hand (not in CI): node test/browser/run.mjs [spec…]. See test/browser/README.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
export function ok(name, cond, extra = '') {
  results.push(!!cond);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra && !cond ? ' — ' + extra : ''}`);
}
export const failures = () => results.filter((x) => !x).length;

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) throw new Error('timed out'); await sleep(200); }
}
const freePort = () => new Promise((res) => { import('node:net').then(({ createServer }) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); });

/** A throwaway Tickmark server (single user, no sign-in) with its own vault and data in a temp dir. */
export async function startServer({ notes = {}, config = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-browser-'));
  const vault = path.join(dir, 'vault'), data = path.join(dir, 'data');
  fs.mkdirSync(vault, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  for (const [p, text] of Object.entries(notes)) { fs.mkdirSync(path.dirname(path.join(vault, p)), { recursive: true }); fs.writeFileSync(path.join(vault, p), text); }
  if (config) fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify(config));
  const port = await freePort();
  const root = path.resolve(import.meta.dirname, '../..');
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), TICKMARK_DATA: data, TICKMARK_VAULT: vault, TICKMARK_UPDATE_CHECK: 'off', TICKMARK_FEATURES: 'all', TICKMARK_ALLOW_PRIVATE_CALDAV: '1' } });
  let log = ''; proc.stdout.on('data', (d) => (log += d)); proc.stderr.on('data', (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetch(url + '/api/version')).ok);
  return {
    url, dir, vault,
    read: (p) => fs.readFileSync(path.join(vault, p), 'utf8'),
    write: (p, t) => fs.writeFileSync(path.join(vault, p), t),
    api: (method, p, body) => fetch(url + p, { method, headers: { 'Content-Type': 'application/json', Origin: url }, body: body && JSON.stringify(body) }).then((r) => r.json()),
    log: () => log,
    stop: async () => { proc.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** Headless Chromium-family browser: TICKMARK_BROWSER, else the first of a few usual names on PATH. */
export async function startBrowser() {
  const candidates = [process.env.TICKMARK_BROWSER, 'chromium', 'chromium-browser', 'google-chrome', 'brave-origin', 'brave', 'brave-browser'].filter(Boolean);
  const { execFileSync } = await import('node:child_process');
  const bin = candidates.find((c) => { try { execFileSync('which', [c], { stdio: 'ignore' }); return true; } catch { return fs.existsSync(c); } });
  if (!bin) throw new Error('No Chromium-family browser found: set TICKMARK_BROWSER');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-browser-profile-'));
  const port = await freePort();
  const proc = spawn(bin, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore', detached: true });
  const cdp = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetch(cdp + '/json/version')).ok);
  return {
    cdp,
    stop: async () => { try { process.kill(-proc.pid); } catch { proc.kill(); } await sleep(300); fs.rmSync(profile, { recursive: true, force: true }); },
  };
}

/** A new tab: send (CDP), ev (evaluate an expression in the page), click at a point, openNote by name. */
export async function tab(browser, { width = 1300, height = 850, onEvent } = {}) {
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
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  api = {
    send, ev, errors,
    goto: async (url) => { await send('Page.navigate', { url }); await waitFor(() => ev('!!window.tickmarkStarted'), 20000); await sleep(500); },
    click: async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); },
    openNote: async (name) => { await ev(`[...document.querySelectorAll('#tree *')].find(e=>e.textContent.trim()===${JSON.stringify(name)})?.click()`); await sleep(1000); },
    view: async (v) => { await ev(`[...document.querySelectorAll('#topbar .seg button')].find(b=>b.dataset.view===${JSON.stringify(v)})?.click()`); await sleep(400); },
    close: async () => { ws.close(); await fetch(`${browser.cdp}/json/close/${t.id}`); },
  };
  return api;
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
