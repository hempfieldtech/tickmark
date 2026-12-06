// Fewer downloads and redraws: notes opened recently open from memory; a save elsewhere doesn't rebuild
// the note list; an embed keeps showing while it updates (one download per change); coming back to the
// app downloads only what changed; the Calendar follows changes made elsewhere; Habits doesn't download
// twice after Done.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Every request the app makes is logged (window.__log), and can be slowed (window.__delay ms, or
// window.__slowOnly: only URLs containing that text).
const SLOW = `(() => { if (window.__slow) return; window.__slow = 1; window.__log = []; window.__delay = 0; window.__slowOnly = '';
  const f = window.fetch.bind(window);
  window.fetch = (u, o = {}) => { window.__log.push((o.method || 'GET') + ' ' + String(u)); const d = window.__delay && (!window.__slowOnly || String(u).includes(window.__slowOnly)) ? window.__delay : 0;
    return d ? new Promise((r) => setTimeout(r, d)).then(() => f(u, o)) : f(u, o); };
})()`;
const since = (re) => `window.__log.filter((l) => ${re}.test(l)).length`;

export default async function () {
  const today = ymd(new Date()), later = ymd(new Date(Date.now() + 3 * 864e5));
  const srv = await startServer({ notes: {
    'Alpha.md': '# Alpha\n\nalpha text\n',
    'Beta.md': '# Beta\n\nbeta text\n',
    'Holder.md': '# Holder\n\n![[Tasks]]\n\nbelow the embed\n',
    'Tasks.md': '# Tasks\n\n- [ ] Buy milk\n- [ ] Call mum\n',
    'Dated.md': `# Dated\n\n- [ ] Pay rent 📅 ${today}\n`,
    'Routine.md': `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${today}\n`,
  } });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  let paused = false;
  try {
    await t.goto(srv.url + '/');
    await ev(SLOW);

    // ---- notes opened recently open from memory
    await t.openNote('Alpha');
    await t.openNote('Beta');
    await ev(`window.__delay = 1500; window.__slowOnly = '/api/file'`);
    await ev(`[...document.querySelectorAll('#tree .t-row.file')].find((r) => r.dataset.path === 'Alpha.md').click()`);
    await sleep(200);
    ok('a note opened before shows at once, before the server answers', await ev(`document.querySelector('#editor').value.includes('alpha text') && document.querySelector('#title').value === 'Alpha'`));
    await sleep(1800);
    // Changed elsewhere while it isn't open: the notice drops the remembered copy, so it isn't shown stale.
    await ev(`window.__delay = 0`);
    srv.write('Beta.md', '# Beta\n\nbeta changed\n');
    await sleep(1500);
    await ev(`[...document.querySelectorAll('#tree .t-row.file')].find((r) => r.dataset.path === 'Beta.md').click()`);
    await waitFor(() => ev(`document.querySelector('#editor').value.includes('beta changed')`), 5000).catch(() => {});
    ok('a note changed elsewhere opens with the new text', await ev(`document.querySelector('#editor').value.includes('beta changed')`));
    // Remembered copy that went stale without a notice (missed while away): the check after opening fixes it.
    await t.openNote('Alpha');
    await srv.pause(); paused = true;
    srv.write('Beta.md', '# Beta\n\nbeta while away\n');
    await srv.resume(); paused = false;
    await sleep(3000);
    await ev(`[...document.querySelectorAll('#tree .t-row.file')].find((r) => r.dataset.path === 'Beta.md').click()`);
    await waitFor(() => ev(`document.querySelector('#editor').value.includes('beta while away')`), 5000).catch(() => {});
    ok('a copy that went stale while away is replaced', await ev(`document.querySelector('#editor').value.includes('beta while away')`));

    // ---- a save elsewhere doesn't rebuild the note list
    await t.openNote('Alpha');
    await ev(`window.__log = []; document.querySelector('#tree .t-row.file').dataset.mark = 'kept'`);
    srv.write('Beta.md', '# Beta\n\nbeta saved elsewhere\n');
    await sleep(1500);
    ok('no note-list download for a changed note', (await ev(since('/api\\/tree/'))) === 0, await ev(`JSON.stringify(window.__log)`));
    ok('the sidebar rows were not rebuilt', (await ev(`document.querySelector('#tree .t-row.file').dataset.mark`)) === 'kept');
    srv.write('Gamma.md', '# Gamma\n');
    await waitFor(() => ev(`!!document.querySelector('#tree .t-row.file[data-path="Gamma.md"]')`), 5000).catch(() => {});
    ok('a note added elsewhere still shows up', await ev(`!!document.querySelector('#tree .t-row.file[data-path="Gamma.md"]')`));

    // ---- an embed keeps showing while it updates
    await t.openNote('Holder');
    await t.view('read');
    await waitFor(() => ev(`/Buy milk/.test(document.querySelector('#preview .embed')?.textContent || '')`), 5000);
    await ev(`window.__log = []; window.__delay = 400; window.__slowOnly = '/api/file';
      window.__minH = 1e9; window.__watch = setInterval(() => { const b = document.querySelector('#preview .embed .embed-body'); window.__minH = Math.min(window.__minH, b ? b.getBoundingClientRect().height : 0); }, 10)`);
    srv.write('Tasks.md', '# Tasks\n\n- [x] Buy milk\n- [ ] Call mum\n- [ ] Water plants\n');
    await waitFor(() => ev(`/Water plants/.test(document.querySelector('#preview .embed')?.textContent || '')`), 6000).catch(() => {});
    await sleep(1200);
    await ev(`clearInterval(window.__watch)`);
    ok('the embed shows the change', await ev(`/Water plants/.test(document.querySelector('#preview .embed')?.textContent || '')`));
    ok('...without going empty meanwhile', (await ev(`window.__minH`)) > 20, String(await ev(`window.__minH`)));
    ok('...after one download', (await ev(since('/Tasks\\.md/'))) === 1, await ev(`JSON.stringify(window.__log)`));
    await ev(`window.__delay = 0`);

    // ---- coming back: only what changed
    await srv.pause(); paused = true;
    await sleep(1500);
    await ev(`window.__log = []; document.querySelector('#preview .embed').dataset.mark = 'kept'`);
    await srv.resume(); paused = false;
    await waitFor(() => ev(since('/api\\/versions/')), 10000).catch(() => {});
    await sleep(1000);
    ok('back with nothing changed: one versions request', (await ev(since('/api\\/versions/'))) === 1, await ev(`JSON.stringify(window.__log)`));
    ok('...no note, embed or list downloads', (await ev(since('/api\\/(file|tree)/'))) === 0, await ev(`JSON.stringify(window.__log)`));
    ok('...and the embed was left alone', (await ev(`document.querySelector('#preview .embed')?.dataset.mark`)) === 'kept');
    await srv.pause(); paused = true;
    await sleep(1500);
    srv.write('Tasks.md', '# Tasks\n\n- [x] Buy milk\n- [ ] Call mum\n- [ ] Water plants\n- [ ] Changed while away\n');
    await srv.resume(); paused = false;
    await waitFor(() => ev(`/Changed while away/.test(document.querySelector('#preview .embed')?.textContent || '')`), 10000).catch(() => {});
    ok('back with a change: the embed shows it', await ev(`/Changed while away/.test(document.querySelector('#preview .embed')?.textContent || '')`));

    // ---- the Calendar follows changes made elsewhere
    await ev(`document.querySelector('#btn-calendar')?.click() || (location.hash = '#:calendar')`);
    await waitFor(() => ev(`[...document.querySelectorAll('#cal-grid .cal-task')].some((c) => /Pay rent/.test(c.textContent))`), 8000);
    const dayOf = `[...document.querySelectorAll('#cal-grid .cal-task')].find((x) => /Pay rent/.test(x.textContent))?.closest('.cal-cell')?.dataset.day`;
    ok('the task is on today', (await ev(dayOf)) === today, await ev(dayOf));
    srv.write('Dated.md', `# Dated\n\n- [ ] Pay rent 📅 ${later}\n`);
    await waitFor(async () => (await ev(dayOf)) === later, 6000).catch(() => {});
    ok('a date changed elsewhere moves the task without reopening', (await ev(dayOf)) === later, await ev(dayOf));
    await ev(`window.__chip = document.querySelector('#cal-grid .cal-task'); window.__log = []`);
    srv.write('Alpha.md', '# Alpha\n\nno tasks here\n');
    await sleep(1500);
    ok('a change elsewhere: the Calendar checks', (await ev(since('/api\\/tasks\\/all/'))) === 1, await ev(`JSON.stringify(window.__log)`));
    ok('...and redraws nothing when its tasks are the same', await ev(`window.__chip.isConnected`));

    // ---- Habits: one download after Done
    await ev(`document.querySelector('#btn-habits').click()`); await sleep(1200);
    await ev(`window.__log = []`);
    await ev(`[...document.querySelectorAll('.hv-tile')].find((c) => c.querySelector('.hb-title').textContent === 'Stretch').querySelector('.hb-done').click()`);
    await sleep(2000);
    ok('Done: Habits downloads its list once', (await ev(since('/GET \\/api\\/habits/'))) === 1, await ev(`JSON.stringify(window.__log)`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); if (paused) await srv.resume().catch(() => {}); await srv.stop(); }
}
