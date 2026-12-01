// Changes made while the app's live connection was down (a phone app in the background, a server restart)
// still show: when the connection comes back, the app catches up on the open note and the note list.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Away.md': '# Away\n- [ ] pack\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  let paused = false;
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Away');
    await srv.pause(); paused = true;
    await sleep(1500); // the live connection notices
    srv.write('Away.md', '# Away\n- [ ] pack\n- [ ] changed while away\n');
    srv.write('New one.md', '# New one\n');
    await srv.resume(); paused = false;
    await waitFor(() => ev(`document.querySelector('#editor').value.includes('changed while away')`), 25000).catch(() => {});
    ok('the open note shows a change made while the connection was down', await ev(`document.querySelector('#editor').value.includes('changed while away')`));
    await waitFor(() => ev(`(document.querySelector('#tree')?.innerText || '').includes('New one')`), 10000).catch(() => {});
    ok('the note list shows a note made meanwhile', await ev(`(document.querySelector('#tree')?.innerText || '').includes('New one')`));
    // Back from the background after a while (a phone): the app starts a fresh connection, and it works.
    const vis = (v) => ev(`Object.defineProperty(document, 'visibilityState', { value: '${v}', configurable: true }); document.dispatchEvent(new Event('visibilitychange'))`);
    await vis('hidden'); await sleep(21000); await vis('visible'); await sleep(1500);
    srv.write('Away.md', '# Away\n- [ ] pack\n- [ ] changed while away\n- [ ] after coming back\n');
    await waitFor(() => ev(`document.querySelector('#editor').value.includes('after coming back')`), 10000).catch(() => {});
    ok('back after a while: live changes still arrive', await ev(`document.querySelector('#editor').value.includes('after coming back')`));
  } finally { await t.close(); await br.stop(); if (paused) await srv.resume().catch(() => {}); await srv.stop(); }
}
