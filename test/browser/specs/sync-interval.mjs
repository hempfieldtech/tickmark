// TICKMARK_SYNC_MINUTES: one background sync interval for everyone. Settings → CalDAV accounts shows it
// greyed out with a line saying so, saving the page leaves the person's own value alone, and without
// the variable the field works as before.
import fs from 'node:fs';
import path from 'node:path';
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const br = await startBrowser();
  const look = `(() => { const i = document.querySelector('#settings-form [name="serverSyncMinutes"]'), n = document.querySelector('#sync-global'); return { value: i.value, off: i.disabled, note: n.hidden ? '' : n.textContent }; })()`;
  const visit = async (env, fn) => {
    const srv = await startServer({ notes: { 'A.md': '# A\n' }, config: { accounts: [], serverSyncMinutes: 3 }, env });
    const t = await tab(br);
    try {
      await t.goto(srv.url + '/'); await sleep(1000);
      await t.ev(`document.querySelector('#btn-settings').click()`); await sleep(400);
      await t.ev(`document.querySelector('#set-nav [data-sec="caldav"]').click()`); await sleep(300);
      await fn(srv, t, await t.ev(look));
      ok('no page errors', !t.errors.length, t.errors.join('\n'));
    } finally { await t.close(); await srv.stop(); }
  };
  try {
    await visit({ TICKMARK_SYNC_MINUTES: '7' }, async (srv, t, s) => {
      ok('set globally: greyed out at the global interval', s.off && s.value === '7', JSON.stringify(s));
      ok('…with a line saying what it is and that it is global', /set globally.*every 7 min.*TICKMARK_SYNC_MINUTES/.test(s.note), s.note);
      await t.ev(`document.querySelector('#settings-form .set-foot .primary').click()`); await sleep(900);
      ok('saving the page keeps the own interval for later', JSON.parse(fs.readFileSync(path.join(srv.dir, 'data', 'config.json'), 'utf8')).serverSyncMinutes === 3);
    });
    await visit({ TICKMARK_SYNC_MINUTES: '0' }, async (srv, t, s) => ok('0: off for everyone, and it says so', s.off && s.value === '0' && /: off\./.test(s.note), JSON.stringify(s)));
    await visit({}, async (srv, t, s) => ok('not set: the own interval, which can be changed', !s.off && s.value === '3' && !s.note, JSON.stringify(s)));
  } finally { await br.stop(); }
}
