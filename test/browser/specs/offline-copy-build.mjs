// The offline copy holds this build's files under the addresses the page asks for (…?v=<build>),
// fetched past the browser's HTTP cache, so a start never mixes an old app with a new page (Firefox
// did: every start then repaired itself with a reload).
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Hello.md': '# Hello\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/');
    const build = await ev(`document.querySelector('meta[name="tickmark-build"]').content`);
    await waitFor(() => ev(`caches.keys().then((k) => k.includes('tickmark-${build}'))`), 15000);
    await waitFor(() => ev(`caches.open('tickmark-${build}').then((c) => c.keys()).then((k) => k.some((r) => r.url.endsWith('/app.js?v=${build}')))`), 15000);
    const keys = await ev(`caches.open('tickmark-${build}').then((c) => c.keys()).then((k) => k.map((r) => new URL(r.url).pathname + new URL(r.url).search))`);
    ok('scripts and styles are kept under their build address', ['/app.js', '/theme.js', '/style.css'].every((f) => keys.includes(`${f}?v=${build}`)), JSON.stringify(keys.slice(0, 8)));
    ok('no script is kept under a bare address', !keys.some((k) => /\.(js|css)$/.test(k)), JSON.stringify(keys.filter((k) => /\.(js|css)$/.test(k))));
    const self = await ev(`caches.open('tickmark-${build}').then((c) => c.match('/app.js?v=${build}')).then((r) => r.text()).then((s) => (s.match(/const SELF_BUILD = "([^"]+)"/) || [])[1])`);
    ok('the kept app is this build', self === build, `${self} vs ${build}`);
    // Two starts from the offline copy: neither repairs itself.
    for (const n of [1, 2]) { await t.goto(srv.url + '/?start' + n); await sleep(800); }
    const log = await ev(`JSON.stringify(JSON.parse(localStorage.getItem('tickmark:reloads') || '[]'))`);
    ok('starting from the offline copy needs no repair reload', !/Repaired/.test(log), log);
    ok('the app started', await ev('!!window.tickmarkStarted'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
