// When the server can't be reached, the bottom bar says Offline (red) and the notices that only repeat
// that stay quiet; edits are kept on the device; when the server is back, the indicator clears and the
// kept edits upload.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({
    notes: { 'Away.md': '# Away\n- [ ] pack\n- [ ] go\n' },
    // A CalDAV account nobody answers, so the sync button is in play (sync itself just fails).
    config: { accounts: [{ id: 'a1', name: 'Test', url: 'http://127.0.0.1:9/', calendarUrl: 'http://127.0.0.1:9/c/', itemTags: ['task'], sectionTags: ['sync'] }] },
  });
  const br = await startBrowser();
  const t = await tab(br, { mobile: true, width: 390, height: 844 });
  const { ev } = t;
  let paused = false;
  try {
    await t.goto(srv.url + '/');
    await waitFor(() => ev('!!navigator.serviceWorker?.controller'), 15000).catch(() => {});
    await t.goto(srv.url + '/');
    await t.openNote('Away');
    ok('online: no Offline indicator', !(await ev(`document.querySelector('#wc-sync').classList.contains('offline')`)));
    await srv.pause(); paused = true;
    await ev(`window.__toasts = []; new MutationObserver(() => { const x = document.querySelector('#toast'); if (x.classList.contains('show')) window.__toasts.push(x.innerText); }).observe(document.querySelector('#toast'), { childList: true, attributes: true })`);
    await waitFor(() => ev(`document.querySelector('#wc-sync').classList.contains('offline')`), 10000).catch(() => {});
    const bar = await ev(`(() => { const b = document.querySelector('#wc-sync'), l = b.querySelector('.label'), d = b.querySelector('.dot');
      return { shown: getComputedStyle(b).display !== 'none', text: l.textContent, labelLeft: l.getBoundingClientRect().right <= d.getBoundingClientRect().left + 1, red: getComputedStyle(d).backgroundColor }; })()`);
    ok('the server stops: the bottom bar says Offline', bar.shown && bar.text === 'Offline', JSON.stringify(bar));
    ok('"Offline" sits to the left of the dot', bar.labelLeft, JSON.stringify(bar));
    ok('the sidebar shows the offline notice, and the sync button has no tooltip', await ev(`!document.querySelector('#offline-banner').hidden && !document.querySelector('#btn-sync').title`));
    await t.view('preview');
    await ev(`document.querySelector('#preview input[type=checkbox]').click()`); await sleep(1200);
    await ev(`document.querySelector('#btn-sync').click()`); await sleep(800);
    ok('the tick is kept on the device', await ev(`Object.keys(localStorage).some((k) => k.includes('pending:'))`));
    ok('no notices that only say it is offline', (await ev('window.__toasts.length')) === 0, JSON.stringify(await ev('window.__toasts')));
    await srv.resume(); paused = false;
    await ev(`document.querySelector('#btn-sync').click()`); // check now
    await waitFor(() => ev(`!document.querySelector('#wc-sync').classList.contains('offline')`), 20000).catch(() => {});
    ok('the server is back: the indicator clears', !(await ev(`document.querySelector('#wc-sync').classList.contains('offline')`)));
    ok('…and the offline notice goes', await ev(`document.querySelector('#offline-banner').hidden`));
    await waitFor(() => srv.read('Away.md').includes('[x]'), 20000).catch(() => {});
    ok('the kept tick uploads', srv.read('Away.md').includes('[x]'), srv.read('Away.md'));
  } finally { await t.close(); await br.stop(); if (paused) await srv.resume().catch(() => {}); await srv.stop(); }
}
