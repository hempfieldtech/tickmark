// Changes show before the server answers: a date change in the Calendar, a tick or a card move in an
// embedded note or board, a new note, search by note name. And a tab doesn't download what it just saved.
// Every request the page makes is slowed down here (a slow phone connection), so anything that waited
// for the server would show late.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Installed in the page: every fetch waits window.__delay ms first, and is logged as "METHOD url".
const SLOW = `(() => { if (window.__slow) return; window.__slow = 1; window.__log = []; window.__delay = 0;
  const f = window.fetch.bind(window);
  window.fetch = (u, o = {}) => { window.__log.push((o.method || 'GET') + ' ' + String(u)); const d = window.__delay; return d ? new Promise((r) => setTimeout(r, d)).then(() => f(u, o)) : f(u, o); };
})()`;
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`;

export default async function () {
  const now = new Date(), tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  const today = ymd(now), tmw = ymd(tomorrow);
  const srv = await startServer({ notes: {
    'Holder.md': '# Holder\n\n![[Tasks]]\n\n![[Board|kanban]]\n',
    'Tasks.md': '# Tasks\n\n- [ ] Buy milk\n- [ ] Call mum\n',
    'Board.md': '# Board\n\n- [ ] Card one\n- [ ] Card two\n',
    'Dated.md': `# Dated\n\n- [ ] Pay rent 📅 ${today}\n- [ ] Old thing 📅 ${today}\n`,
    'Searchable.md': '# Searchable\n\nsome words about a zebra\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  const requests = (re) => ev(`window.__log.filter((l) => ${re}.test(l)).length`);
  try {
    await t.goto(srv.url + '/');
    await ev(SLOW);

    // ---- an embedded note: the tick shows at once, no download before or after
    await t.openNote('Holder');
    await t.view('read');
    await waitFor(() => ev(`!!document.querySelector('.kb-card') && !!document.querySelector('#preview input.embed-task')`), 8000);
    await ev(`window.__log.length = 0; window.__delay = 500`);
    const ticked = await ev(`(async () => {
      const cb = [...document.querySelectorAll('#preview input.embed-task')].find((x) => /Buy milk/.test(x.closest('li').textContent));
      cb.click(); await ${frames};
      const now = [...document.querySelectorAll('#preview input.embed-task')].find((x) => /Buy milk/.test(x.closest('li').textContent));
      return now && now.checked;
    })()`);
    ok('embedded tick shows before the server answers', ticked === true);
    await waitFor(() => /\[x\] Buy milk/.test(srv.read('Tasks.md')), 8000).catch(() => {});
    ok('...and is saved', /\[x\] Buy milk/.test(srv.read('Tasks.md')));
    await sleep(1500);
    ok('...without downloading the embedded note', (await requests(`/GET \\/api\\/file\\?path=Tasks/`)) === 0, JSON.stringify(await ev('window.__log')));
    ok('...or the note list', (await requests(`/GET \\/api\\/tree/`)) === 0, JSON.stringify(await ev('window.__log')));
    ok('...and the embed was not redrawn again after the save', await ev(`!!document.querySelector('#preview span.embed[data-path="Tasks.md"]')`));

    // ---- an embedded board: a move shows at once
    await ev(`window.__log.length = 0`);
    await ev(`[...document.querySelectorAll('.kb-card')].find((c) => /Card one/.test(c.textContent)).querySelector('.kb-more').click()`);
    await sleep(200);
    const moved = await ev(`(async () => {
      const b = [...document.querySelectorAll('#menu button')].find((x) => /done/i.test(x.textContent));
      if (!b) return 'no menu item: ' + [...document.querySelectorAll('#menu button')].map((x) => x.textContent).join('|');
      b.click(); await ${frames};
      const c = [...document.querySelectorAll('.kb-card')].find((x) => /Card one/.test(x.textContent));
      return c?.closest('.kb-col')?.dataset.state;
    })()`);
    ok('embedded board move shows before the server answers', moved === 'x', String(moved));
    await waitFor(() => /\[x\] Card one/.test(srv.read('Board.md')), 8000).catch(() => {});
    ok('...and is saved', /\[x\] Card one/.test(srv.read('Board.md')));
    await sleep(1200);
    ok('...without downloading the board note', (await requests(`/GET \\/api\\/file\\?path=Board/`)) === 0, JSON.stringify(await ev('window.__log')));

    // ---- a change made elsewhere still shows (it's not this tab's own)
    await ev(`window.__delay = 0`);
    srv.write('Tasks.md', '# Tasks\n\n- [x] Buy milk\n- [ ] Call mum\n- [ ] Water plants\n');
    await waitFor(() => ev(`/Water plants/.test(document.querySelector('#preview').textContent)`), 10000).catch(() => {});
    ok('a change from elsewhere still shows in the embed', await ev(`/Water plants/.test(document.querySelector('#preview').textContent)`));

    // ---- own saves of the open note: no download of the note list or the note
    await t.view('edit');
    await ev(`window.__log.length = 0`);
    await ev(`(() => { const e = document.querySelector('#editor'); e.focus(); e.setSelectionRange(e.value.length, e.value.length); })()`);
    await t.type('\nTyped line');
    await waitFor(() => /Typed line/.test(srv.read('Holder.md')), 10000).catch(() => {});
    await sleep(1200);
    ok('typing saves', /Typed line/.test(srv.read('Holder.md')));
    ok('...without downloading the note list again', (await requests(`/GET \\/api\\/tree/`)) === 0, JSON.stringify(await ev('window.__log')));
    ok('...or the note', (await requests(`/GET \\/api\\/file\\?path=Holder/`)) === 0, JSON.stringify(await ev('window.__log')));
    await ev(`document.querySelector('#btn-save').click()`); await sleep(800); // saved: leaving doesn't ask Save / Discard

    // ---- search: name matches at once, text matches after
    await ev(`window.__delay = 600`);
    const names = await ev(`(async () => {
      const s = document.querySelector('#search'); s.value = 'searcha'; s.dispatchEvent(new Event('input')); await ${frames};
      return document.querySelector('#search-results').textContent;
    })()`);
    ok('search shows matching note names at once', /Searchable/.test(names), names);
    const words = await ev(`(async () => {
      const s = document.querySelector('#search'); s.value = 'zebra'; s.dispatchEvent(new Event('input')); await ${frames};
      const early = document.querySelector('#search-results').textContent;
      await new Promise((r) => setTimeout(r, 1500));
      return [early, document.querySelector('#search-results').textContent];
    })()`);
    ok('...text matches join after the server answers', !/Searchable/.test(words[0]) && /Searchable/.test(words[1]), JSON.stringify(words));
    await ev(`(() => { const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input')); })()`);

    // ---- a new note opens at once
    await ev(`window.__delay = 600; window.__log.length = 0`);
    await ev(`document.querySelector('#btn-new').click()`);
    await sleep(200);
    const opened = await ev(`(async () => {
      const i = document.querySelector('#prompt-input'); i.value = 'Fresh note';
      const t0 = performance.now(); document.querySelector('#dlg-prompt').close('ok'); await ${frames};
      return { title: document.querySelector('#title').value, ms: performance.now() - t0, active: document.activeElement?.id };
    })()`);
    ok('a new note opens before the server answers', opened.title === 'Fresh note', JSON.stringify(opened));
    await t.type('First words');
    await waitFor(() => { try { return /First words/.test(srv.read('Fresh note.md')); } catch { return false; } }, 12000).catch(() => {});
    let fresh = ''; try { fresh = srv.read('Fresh note.md'); } catch {}
    ok('...and what you type in it is saved', /First words/.test(fresh), fresh);
    ok('...listed once in the tree', (await ev(`[...document.querySelectorAll('#tree .t-row.file')].filter((r) => r.dataset.path === 'Fresh note.md').length`)) === 1);
    ok('...not marked as not uploaded', !(await ev(`!!document.querySelector('#tree .t-row.offline')`)));

    // ---- the Calendar: a date change moves at once
    await ev(`window.__delay = 0`);
    await ev(`document.querySelector('#btn-save').click()`); await sleep(800); // saved: leaving doesn't ask Save / Discard
    await t.goto(srv.url + '/#:calendar');
    await ev(SLOW);
    await waitFor(() => ev(`[...document.querySelectorAll('#cal-grid .cal-task')].some((c) => /Pay rent/.test(c.textContent))`), 8000);
    await ev(`window.__delay = 700`);
    await ev(`(() => { const c = [...document.querySelectorAll('#cal-grid .cal-task')].find((x) => /Pay rent/.test(x.textContent)); const r = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 })); })()`);
    await sleep(150);
    const moveDay = await ev(`(async () => {
      const b = [...document.querySelectorAll('#menu button')].find((x) => x.textContent === 'Due tomorrow'); b.click(); await ${frames};
      return [...document.querySelectorAll('#cal-grid .cal-task')].find((x) => /Pay rent/.test(x.textContent))?.closest('.cal-cell')?.dataset.day;
    })()`);
    ok('Calendar: Due tomorrow moves the chip at once', moveDay === tmw, `${moveDay} vs ${tmw}`);
    await waitFor(() => srv.read('Dated.md').includes(`Pay rent 📅 ${tmw}`), 8000).catch(() => {});
    ok('...and the note is changed', srv.read('Dated.md').includes(`Pay rent 📅 ${tmw}`));
    await sleep(1500);
    ok('...and it stays there after the reload', (await ev(`[...document.querySelectorAll('#cal-grid .cal-task')].find((x) => /Pay rent/.test(x.textContent))?.closest('.cal-cell')?.dataset.day`)) === tmw);

    // Remove shows at once too.
    await ev(`(() => { const c = [...document.querySelectorAll('#cal-grid .cal-task')].find((x) => /Old thing/.test(x.textContent)); const r = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 })); })()`);
    await sleep(150);
    const gone = await ev(`(async () => {
      [...document.querySelectorAll('#menu button')].find((x) => x.textContent === 'Remove').click(); await ${frames};
      return ![...document.querySelectorAll('#cal-grid .cal-task')].some((x) => /Old thing/.test(x.textContent));
    })()`);
    ok('Calendar: Remove takes the chip away at once', gone);
    await waitFor(() => !/Old thing/.test(srv.read('Dated.md')), 8000).catch(() => {});
    ok('...and from the note', !/Old thing/.test(srv.read('Dated.md')));

    // A new task from the Calendar shows on its day before it's written.
    await ev(`document.querySelector('#cal-new').click()`);
    await sleep(200);
    const added = await ev(`(async () => {
      document.querySelector('#cal-new-name').value = 'Quick one';
      document.querySelector('#cal-new-date').value = ${JSON.stringify(tmw)};
      document.querySelector('#cal-new-note').value = 'Dated';
      document.querySelector('#cal-new-form').requestSubmit(); await ${frames};
      return { open: document.querySelector('#dlg-cal-new, dialog[open] #cal-new-form') ? !!document.querySelector('dialog[open] #cal-new-form') : null,
        day: [...document.querySelectorAll('#cal-grid .cal-task')].find((x) => /Quick one/.test(x.textContent))?.closest('.cal-cell')?.dataset.day };
    })()`);
    ok('Calendar: a new task shows on its day at once', added.day === tmw && !added.open, JSON.stringify(added));
    await waitFor(() => /Quick one/.test(srv.read('Dated.md')), 8000).catch(() => {});
    ok('...and is written to its note', /Quick one 📅/.test(srv.read('Dated.md')));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
