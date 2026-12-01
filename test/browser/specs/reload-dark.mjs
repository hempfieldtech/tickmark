// Reloading with a dark theme doesn't flash white: until the stylesheet loads, the page is painted
// in the theme's background (remembered on the device).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cdpOnly, ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  if (cdpOnly('reload-dark')) return;
  const srv = await startServer({ notes: { 'Hello.md': '# Hello\n' } });
  const br = await startBrowser();
  let slowCss = false;
  const t = await tab(br, { onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    if (slowCss && /\/style\.css/.test(d.params.request.url)) await sleep(2500);
    api.send('Fetch.continueRequest', { requestId: d.params.requestId });
  } });
  const { ev, send } = t;
  try {
    await t.goto(srv.url + '/');
    await ev(`window.tickmarkTheme.set('dark')`); await sleep(500);
    const darkBg = await ev(`getComputedStyle(document.body).backgroundColor`);
    // Reload with the stylesheet held back, and look at the page while it waits.
    await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true }); await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*style.css*' }] });
    slowCss = true;
    await send('Page.navigate', { url: srv.url + '/?again' });
    await sleep(1200);
    const during = await ev(`[getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.documentElement).colorScheme, !!document.querySelector('link[rel=stylesheet]')?.sheet]`);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(os.tmpdir(), 'tickmark-reload-dark.png'), Buffer.from(shot.result.data, 'base64'));
    ok('while the stylesheet loads, the page is the dark theme\'s colour, not white', during[0] === darkBg && during[1] === 'dark' && !during[2], JSON.stringify({ during, darkBg }));
    await sleep(3000);
    ok('once loaded, the stylesheet takes over (nothing left on the page root)', (await ev(`document.documentElement.style.backgroundColor === '' && !!window.tickmarkStarted`)));
    slowCss = false;
    // The installed app's splash screen: the manifest (same address as always) comes back in the theme's colour.
    ok('the manifest link keeps its address', (await ev(`document.querySelector('link[rel=manifest]').getAttribute('href')`)) === '/manifest.webmanifest');
    const man = await ev(`fetch('/manifest.webmanifest', { credentials: 'include', cache: 'no-store' }).then((r) => r.json())`);
    ok('the manifest has the dark background', man.background_color === '#1b1d21', JSON.stringify(man.background_color));
    await ev(`window.tickmarkTheme.set('light')`); await sleep(500);
    ok('switching back to a light theme is remembered too', JSON.parse(await ev(`localStorage.getItem('tickmark:paint')`)).dark === false);
    // Reloads the app does by itself are noted and listed in Settings → About.
    await ev(`localStorage.setItem('tickmark:reloads', JSON.stringify([{ at: new Date().toISOString(), reason: 'test reason', build: 'x' }]))`);
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(500);
    await ev(`document.querySelector('.set-nav [data-sec="about"]').click()`); await sleep(1200);
    ok('diagnostics are off by default', await ev(`document.querySelector('#about-diag').hidden`));
    await ev(`document.querySelector('#about-diag-on').click()`); await sleep(800);
    const diag = await ev(`document.querySelector('#about-diag-list').textContent`);
    ok('Settings → About → diagnostics lists the reloads', diag.includes('Reloaded itself') && diag.includes('test reason'), diag);
    ok('the reload list scrolls instead of growing', await ev(`(() => { const dd = [...document.querySelectorAll('#about-diag-list dd')][0]; return dd.classList.contains('scroll') && getComputedStyle(dd).overflowY === 'auto'; })()`));
    ok('diagnostics also show the live connection', diag.includes('Live connection') && diag.includes('connected'), diag);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
