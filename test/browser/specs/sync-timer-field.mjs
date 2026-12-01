// Settings: "Sync while open" only shows while server background sync is off (the app's timer only runs then).
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ config: { serverSyncMinutes: 5 } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const shown = () => ev(`!document.querySelector('#client-sync-label').hidden`);
  try {
    await t.goto(srv.url + '/');
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(500);
    ok('server sync on: the app timer field is hidden', !(await shown()));
    await ev(`(() => { const i = document.querySelector('[name=serverSyncMinutes]'); i.value = '0'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    ok('server sync set to 0: the field shows', await shown());
    await ev(`(() => { const i = document.querySelector('[name=serverSyncMinutes]'); i.value = '10'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    ok('back on: hidden again', !(await shown()));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
