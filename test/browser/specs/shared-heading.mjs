// "Shared with me" in the sidebar: its heading stays in view while a long list scrolls under it.
import fs from 'node:fs';
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer();
  const br = await startBrowser();
  const call = (method, p, body, Cookie = '') => fetch(srv.url + p, { method, headers: { 'Content-Type': 'application/json', Cookie }, body: JSON.stringify(body) });
  const signIn = async (username) => (await call('POST', '/api/auth/login', { username, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  const t = await tab(br, { width: 1200, height: 800 });
  const { ev } = t;
  try {
    await call('POST', '/api/setup/admin', { name: 'alex', password: 'correct horse' });
    const ca = await signIn('alex');
    await call('POST', '/api/users', { name: 'sam', password: 'correct horse' }, ca);
    const cs = await signIn('sam');
    await Promise.all(Array.from({ length: 40 }, (_, i) => call('POST', '/api/file', { path: `Work/Note ${i + 10}.md`, content: 'x\n' }, ca)));
    for (const c of [ca, cs]) await call('PUT', '/api/config', { features: { folderShare: true } }, c);
    await call('POST', '/api/folder-shares', { path: 'Work', to: 'sam', edit: true }, ca);
    await t.goto(srv.url + '/');
    await ev(`(()=>{const f=document.querySelector('#login-form');f.username.value='sam';f.password.value='correct horse';f.requestSubmit()})()`);
    await waitFor(() => ev(`!!document.querySelector('#shared-tree .t-row.folder')`)); await sleep(800);
    await ev(`document.querySelector('#shared-tree .t-row.folder').click()`); await sleep(500);
    ok('the list is long enough to scroll', await ev(`(() => { const b = document.querySelector('#shared-tree'); return b.scrollHeight > b.clientHeight + 200; })()`));
    await ev(`document.querySelector('#shared-tree').scrollTop = 300`); await sleep(300);
    const at = JSON.parse(await ev(`(() => { const b = document.querySelector('#shared-tree').getBoundingClientRect(), h = document.querySelector('.shared-head'), r = h.getBoundingClientRect(); return JSON.stringify({ off: r.top - b.top, top: h.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), bg: getComputedStyle(h).backgroundColor }); })()`));
    ok('scrolled, the heading is still at the top of it', at.off >= 0 && at.off <= 2, JSON.stringify(at));
    ok('…over the rows, not see-through', at.top && !/, 0\)$|transparent/.test(at.bg), JSON.stringify(at));
    if (process.env.TICKMARK_SHOTS && !t.page) fs.writeFileSync(`${process.env.TICKMARK_SHOTS}/shared-heading.png`, Buffer.from((await t.send('Page.captureScreenshot')).result.data, 'base64'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
