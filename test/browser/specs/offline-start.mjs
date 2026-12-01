// Starting the app while the server can't be reached (the phone is online, the server isn't: away from
// home, VPN off) opens the saved copy instead of the browser's "can't connect" page. Firefox used to fail
// this: with navigation preload on, a failed preload failed the whole page load there.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Away.md': '# Away\n- [ ] pack\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  let stopped = false;
  try {
    await t.goto(srv.url + '/');
    await waitFor(() => ev('!!navigator.serviceWorker?.controller'), 15000).catch(() => {});
    await t.goto(srv.url + '/'); // now through the service worker, which keeps what it serves
    await t.openNote('Away');
    ok('the service worker is in charge', await ev('!!navigator.serviceWorker?.controller'));
    await srv.stop(); stopped = true;
    let started = true;
    try { await t.goto(srv.url + '/'); } catch { started = false; }
    ok('with the server gone, the app still starts', started);
    await sleep(5000); // it waits a few seconds for the server before using what it saved
    ok('the sidebar shows the saved notes', (await ev(`document.querySelector('#tree')?.innerText || ''`)).includes('Away'));
    await t.openNote('Away');
    ok('a note opened before opens again', (await ev(`document.querySelector('#editor')?.value || ''`)).includes('- [ ] pack'));
    // A repair (the app's "didn't start" reload, or a build mismatch) must not drop the offline copy while
    // the server can't be reached: the reload would end on the browser's error page, and so would every
    // offline start after it.
    ok('a repair while the server is gone does nothing', (await ev('window.tickmarkHeal(true, "test")')) === false);
    ok('the offline copy is still there after that', await ev('navigator.serviceWorker.getRegistrations().then((r) => r.length > 0)'));
  } finally { await t.close(); await br.stop(); if (!stopped) await srv.stop(); }
}
