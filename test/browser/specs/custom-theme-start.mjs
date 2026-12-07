// A custom theme is there from the first frame: while the page is still loading (app.js held back,
// so DOMContentLoaded hasn't fired), the page already has the custom theme's colours, not the
// stylesheet's light defaults (the white flash a friend saw with a dark custom theme).
import { cdpOnly, ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  if (cdpOnly('custom-theme-start')) return;
  const theme = { id: 'my-night', name: 'Night', dark: true, colors: { bg: '#101820', panel: '#16202a', surface: '#1b2733', text: '#e8eef4' } };
  const srv = await startServer({ notes: { 'Hello.md': '# Hello\n' }, config: { customThemes: [theme], prefs: { theme: 'my-night' }, features: { themes: true } } });
  const br = await startBrowser();
  let slowApp = false;
  const t = await tab(br, { onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    if (slowApp && /\/app\.js/.test(d.params.request.url)) await sleep(2500);
    api.send('Fetch.continueRequest', { requestId: d.params.requestId });
  } });
  const { ev, send } = t;
  try {
    await t.goto(srv.url + '/'); await sleep(1000);
    await ev(`localStorage.setItem('tickmark:customThemes', JSON.stringify([${JSON.stringify(theme)}])); localStorage.setItem('tickmark:theme', JSON.stringify('my-night'))`);
    await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true }); await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*app.js*' }] });
    slowApp = true;
    await send('Page.navigate', { url: srv.url + '/?again' });
    await sleep(1200);
    const during = JSON.parse(await ev(`JSON.stringify({ ready: document.readyState, theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(), body: getComputedStyle(document.body).backgroundColor, sheet: !!document.querySelector('link[rel=stylesheet]').sheet })`));
    ok('while the page loads, the custom theme already applies (not the light defaults)', during.ready !== 'complete' && during.sheet && during.theme === 'my-night' && during.bg === '#101820' && during.body === 'rgb(16, 24, 32)', JSON.stringify(during));
    slowApp = false;
    await sleep(3000);
    ok('once loaded it still applies', (await ev(`getComputedStyle(document.body).backgroundColor`)) === 'rgb(16, 24, 32)');
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
