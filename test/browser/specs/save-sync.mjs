// Save syncs the note being typed in at once, even when the hold release is slow (0.26.0's race).
// Needs CALDAV_TEST_URL (a test CalDAV server such as Radicale with auth=none); skipped otherwise.
import { cdpOnly, ok, sleep, startServer, startBrowser, tab, testCalendar } from '../lib.mjs';

export default async function () {
  if (cdpOnly('save-sync')) return;
  const cal = await testCalendar();
  if (!cal) return console.log('SKIP save-sync: set CALDAV_TEST_URL');
  const srv = await startServer({ notes: { 'Inbox.md': '# Inbox\n' }, config: { accounts: [cal.account], serverSyncMinutes: 0, clientSyncMinutes: 5, moveCompleted: true } });
  const br = await startBrowser();
  const t = await tab(br, { onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    await sleep(500); // a slow hold request
    api.send('Fetch.continueRequest', { requestId: d.params.requestId });
  } });
  try {
    await t.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/hold*' }] });
    await t.goto(srv.url + '/'); await t.openNote('Inbox'); await t.view('edit');
    for (let i = 1; i <= 2; i++) {
      await t.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`);
      await t.send('Input.insertText', { text: `\n- [ ] Typed item ${i} #task` });
      await sleep(9500); // autosaved, still held
      await t.ev(`document.querySelector('#btn-save').click()`); await sleep(1500);
      const toast = await t.ev(`document.querySelector('#toast').textContent`);
      ok(`Save ${i}: synced at once, and the item has its id`, /Synced: 1 sent/.test(toast) && new RegExp(`Typed item ${i} #task \\^\\w+`).test(srv.read('Inbox.md')), toast);
      await sleep(3500);
    }
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
