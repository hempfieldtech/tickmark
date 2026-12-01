// Fields side by side in Settings (a wide phone): when one label wraps to more lines than its neighbour,
// both fields keep the same height and line up, instead of the shorter label's field stretching.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'A.md': '# A\n' } });
  const br = await startBrowser();
  const t = await tab(br, { width: 430, height: 932, mobile: true });
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await sleep(1200);
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(600);
    await ev(`document.querySelector('#set-nav [data-sec="caldav"]').click()`); await sleep(400);
    const box = (n) => ev(`(()=>{const b=document.querySelector('[name=${n}]').getBoundingClientRect();return {y:Math.round(b.y),h:Math.round(b.height)}})()`);
    const a = await box('clientSyncMinutes'), b = await box('serverSyncMinutes');
    ok('the two sync timer fields are the same height', a.h === b.h, JSON.stringify({ a, b }));
    ok('and line up', a.y === b.y, JSON.stringify({ a, b }));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
