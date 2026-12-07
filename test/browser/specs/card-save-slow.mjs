// Save in the card editor on a board embedded from another note closes at once, even when the server
// is slow to answer: the change shows straight away and uploads behind it. A second press while it's
// going doesn't apply the change twice. (Save used to wait for the upload with nothing to show.)
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const SLOW = `(() => { if (window.__slow) return; window.__slow = 1; window.__delay = 0;
  const f = window.fetch.bind(window);
  window.fetch = (u, o = {}) => { const d = (o.method || 'GET') !== 'GET' ? window.__delay : 0; return d ? new Promise((r) => setTimeout(r, d)).then(() => f(u, o)) : f(u, o); };
})()`;

export default async function () {
  const srv = await startServer({ notes: { 'Board.md': '- [ ] Buy milk\n- [ ] Call Jo\n', 'Home.md': '# Home\n\n![[Board|kanban]]\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await t.openNote('Home'); await t.view('read'); await sleep(800);
    await ev(SLOW); await ev(`window.__delay = 2500`);
    await ev(`[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith('Buy milk')).click()`); await sleep(500);
    await ev(`document.querySelector('#card-title').value='Buy oat milk'`);
    const t0 = Date.now();
    await ev(`(()=>{const f=document.querySelector('#card-form');f.requestSubmit();f.requestSubmit()})()`);
    await waitFor(() => ev(`!document.querySelector('#dlg-card').open`), 5000).catch(() => {});
    const ms = Date.now() - t0;
    ok('Save closes the editor at once with a slow server', ms < 1500, `${ms} ms`);
    ok('the card shows the new name straight away', await ev(`[...document.querySelectorAll('#preview .kb-title')].some(x=>x.textContent==='Buy oat milk')`));
    await waitFor(() => srv.read('Board.md').includes('Buy oat milk'), 10000).catch(() => {});
    ok('…and the note is saved once the server answers', srv.read('Board.md') === '- [ ] Buy oat milk\n- [ ] Call Jo\n', JSON.stringify(srv.read('Board.md')));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
