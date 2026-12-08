// One request that doesn't make it (here: the Trash's) (a dropped connection, the server restarting) doesn't flash Offline:
// the app asks the server first, and a read is tried once more. A real outage still says Offline.
import { cdpOnly, ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  if (cdpOnly('offline-blip')) return;
  const srv = await startServer({
    notes: { 'One.md': '# One\n\nfirst\n', 'Two.md': '# Two\n\nsecond\n' },
    config: { accounts: [{ id: 'a1', name: 'Test', url: 'http://127.0.0.1:9/', calendarUrl: 'http://127.0.0.1:9/c/', itemTags: ['task'], sectionTags: ['sync'] }] },
  });
  const br = await startBrowser();
  let drop = 0, dropped = 0;
  const t = await tab(br, { mobile: true, width: 390, height: 844, onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = d.params;
    if (process.env.LOGREQ) console.log('req', request.method, request.url.replace(/^https?:\/\/[^/]+/, ''));
    if (drop > 0 && /\/api\/trash$/.test(request.url)) { drop--; dropped++; return api.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' }); }
    api.send('Fetch.continueRequest', { requestId });
  } });
  const { ev } = t;
  try {
    await t.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
    await t.goto(srv.url + '/');
    await t.openNote('One');
    await ev(`window.__off = 0; new MutationObserver(() => { if (document.documentElement.classList.contains('offline')) window.__off++; }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      window.__toasts = []; new MutationObserver(() => { const x = document.querySelector('#toast'); if (x.classList.contains('show')) window.__toasts.push(x.innerText); }).observe(document.querySelector('#toast'), { childList: true, attributes: true })`);
    drop = 1;
    await ev(`document.querySelector('#btn-trash').click()`); await sleep(2500);
    ok('a request was dropped', dropped === 1, `dropped ${dropped}`);
    ok('the Trash opened anyway (the read was tried again)', await ev(`!document.querySelector('#trash-list .err') && !document.querySelector('#trash-empty').hidden`));
    await ev(`document.querySelector('#dlg-trash').close()`);
    ok('Offline never showed', (await ev('window.__off')) === 0);
    ok('no offline notice', !(await ev('window.__toasts')).some((x) => /offline/i.test(x)), JSON.stringify(await ev('window.__toasts')));
    // A real outage still shows.
    await srv.pause();
    await ev(`document.querySelector('#btn-sync').click()`);
    await waitFor(() => ev(`document.documentElement.classList.contains('offline')`), 10000).catch(() => {});
    ok('the server stops: Offline shows', await ev(`document.documentElement.classList.contains('offline')`));
    await srv.resume();
    await ev(`document.querySelector('#offline-check').click()`);
    await waitFor(() => ev(`!document.documentElement.classList.contains('offline')`), 15000).catch(() => {});
    ok('back: Offline clears', !(await ev(`document.documentElement.classList.contains('offline')`)));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
