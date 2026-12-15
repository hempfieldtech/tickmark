// Places in the month in the Repeats menus: New / Edit habit and the card editor offer the picked date's
// place ("2nd Tuesday", "last Friday"), the last weekday and the last day; a pick stays when the date
// changes and is picked again when the dialog is reopened; typed rules say how they were read, and
// completing a "last weekday" task moves it on.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Home.md': '# Home\n\n- [ ] Close books 🔁 every month on the last weekday 📅 2090-11-30\n- [ ] Call mum 🔁 every second Tuesday 📅 2090-12-12\n',
    'Board.md': '---\nkanban: true\n---\n- [ ] Report 📅 2090-12-29\n',
  }, config: { features: { habits: true, kanban: true } } });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const set = (sel, v) => ev(`(() => { const e = document.querySelector('${sel}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return e.value; })()`);
  const offered = (sel) => ev(`[...document.querySelectorAll('${sel} [data-monthly] option')].map(o => o.textContent).join('|')`);
  const val = (sel) => ev(`document.querySelector('${sel}').value`);
  try {
    await t.goto(srv.url + '/#:habits');
    await waitFor(() => ev(`document.querySelectorAll('#habit-grid [data-hi]').length >= 2`));
    await ev(`[...document.querySelectorAll('button')].find(b => /New habit/.test(b.textContent) && b.offsetParent).click()`); await sleep(300);
    await set('#hb-new-date', '2090-12-12'); // a 2nd Tuesday
    ok('a date offers its place in the month', (await offered('#hb-new-repeat')) === 'Every month on the 2nd Tuesday|Every month on the last weekday|Every month on the last day', await offered('#hb-new-repeat'));
    await set('#hb-new-repeat', 'every month on the 2nd Tuesday');
    await set('#hb-new-date', '2090-12-29'); // the last Friday
    ok('another date: the pick stays, its own place is offered too', (await val('#hb-new-repeat')) === 'every month on the 2nd Tuesday' && /last Friday/.test(await offered('#hb-new-repeat')), await offered('#hb-new-repeat'));
    await set('#hb-new-repeat', 'custom'); await set('#hb-new-rule', 'every second tuesday');
    ok('a typed rule says how it was read', (await ev(`document.querySelector('#hb-new-hint').textContent`)) === 'Repeats every 2 weeks on Tuesday');
    await set('#hb-new-rule', 'every 2nd tuesday of the month');
    ok('and the other reading', (await ev(`document.querySelector('#hb-new-hint').textContent`)) === 'Repeats every month on the 2nd Tuesday');
    await set('#hb-new-repeat', 'every month on the last Friday');
    await set('#hb-new-name', 'Team lunch');
    await ev(`(() => { const n = document.querySelector('#hb-new-note'); n.value = 'Home.md'; n.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#hb-new-ok').click(); })()`);
    await waitFor(() => /Team lunch/.test(srv.read('Home.md')));
    ok('New habit writes the rule in words', /Team lunch 🔁 every month on the last Friday 📅 2090-12-29/.test(srv.read('Home.md')), srv.read('Home.md'));
    await sleep(600);
    const card = (name) => `[...document.querySelectorAll('#habit-grid [data-hi]')].find(r => r.querySelector('.hb-title').textContent === '${name}')`;
    await waitFor(() => ev(`!!(${card('Team lunch')})`));
    await ev(`${card('Team lunch')}.querySelector('.hb-more').click()`); await sleep(200);
    await ev(`[...document.querySelectorAll('#menu button')].find(b => /Edit habit/.test(b.textContent)).click()`); await sleep(400);
    ok('Edit habit picks it again, not Custom', (await val('#hb-new-repeat')) === 'every month on the last Friday', await val('#hb-new-repeat'));
    await ev(`document.querySelector('#dlg-habit-new').close()`);

    // Ticking "the last weekday" in the preview moves it to the next one.
    await t.openNote('Home'); await t.view('preview');
    ok('the preview says how a typed rule was read', /every 2 weeks on Tuesday/.test(await ev(`document.querySelector('#preview').textContent`)));
    await ev(`[...document.querySelectorAll('#preview li')].find(l => /Close books/.test(l.textContent)).querySelector('input').click()`);
    await waitFor(() => /Close books.*2090-12-29/.test(srv.read('Home.md')), 5000).catch(() => {});
    ok('the last weekday of November done: next is 29 December', /- \[ \] Close books 🔁 every month on the last weekday 📅 2090-12-29/.test(srv.read('Home.md')), srv.read('Home.md'));

    // The card editor offers the same.
    await t.openNote('Board'); await sleep(400);
    await ev(`document.querySelector('.kb-card .t, .kb-card').click()`); await waitFor(() => ev(`document.querySelector('#dlg-card').open`));
    ok('card editor: the due date\'s place in the month', /Every month on the last Friday/.test(await offered('#card-repeat')), await offered('#card-repeat'));
    await set('#card-repeat', 'every month on the last weekday');
    await ev(`document.querySelector('#card-form').requestSubmit()`);
    await waitFor(() => /last weekday/.test(srv.read('Board.md')), 5000).catch(() => {});
    ok('card editor: saved in words', /Report 🔁 every month on the last weekday 📅 2090-12-29/.test(srv.read('Board.md')), srv.read('Board.md'));
    await ev(`document.querySelector('.kb-card .t, .kb-card').click()`); await sleep(600);
    ok('card editor: picked again on reopening', (await val('#card-repeat')) === 'every month on the last weekday', await val('#card-repeat'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
