// Habits → ⋯ → Edit goal…: a goal habit's name, goal, measure, notes counted and rule change in place
// (its date, tags, priority and ^id stay), and its days and streak carry over even without a ^id
// (the server moves its log to the new key). Every view's menu has it; habits without a goal don't.
// Also: "Description (optional)" sits on one line in the New habit dialog.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const T = day(0);
  const srv = await startServer({
    notes: {
      'Routine.md': `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${T}\n- [ ] Write #writing 🎯 500 words in Writing/ ⏫ 🔁 every day 📅 ${day(1)}\n`,
      'Writing/Draft.md': 'Some text\n', 'Journal.md': '# Journal\n',
    },
    config: { features: { habits: true } },
  });
  const br = await startBrowser();
  try {
    const key = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Write').key;
    for (const n of [-3, -2, -1]) await srv.api('POST', '/api/habits/mark', { key, day: day(n), done: true });
    const t = await tab(br, { width: 1300, height: 850 });
    const { ev } = t;
    const set = (sel, v) => ev(`(() => { const e = document.querySelector('${sel}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const row = (name) => `[...document.querySelectorAll('#habit-grid [data-hi]')].find(r => r.querySelector('.hb-title').textContent === '${name}')`;
    const menuOf = async (name) => { await ev(`${row(name)}.querySelector('.hb-more').click()`); await sleep(150); return ev(`[...document.querySelectorAll('#menu button')].map(b => b.textContent.trim())`); };
    const shown = (sel) => ev(`(() => { const e = document.querySelector('${sel}'); return !!e && e.getClientRects().length > 0; })()`);
    try {
      await t.goto(srv.url + '/');
      await ev(`document.querySelector('#btn-habits').click()`);
      await waitFor(() => ev(`document.querySelectorAll('#habit-grid [data-hi]').length === 2`));

      // "(optional)" on the same line as "Description".
      await ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      ok('New habit: "(optional)" is on the Description line', await ev(`(() => { const l = document.querySelector('#hb-new-desc').closest('label'); const a = l.firstElementChild.firstChild, b = l.querySelector('.note'); const r = document.createRange(); r.selectNodeContents(a); return Math.abs(r.getBoundingClientRect().top - b.getBoundingClientRect().top) < 4; })()`));
      ok('New habit still has its own title and Add button', (await ev(`document.querySelector('#hb-new-h').textContent`)) === 'New habit' && (await ev(`document.querySelector('#hb-new-ok').textContent`)) === 'Add habit');
      await ev(`document.querySelector('#dlg-habit-new').close()`);

      // Every view: the goal habit's menu has Edit goal…, the plain one's doesn't.
      for (const v of ['list', 'week', 'today', 'overview']) {
        await ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`); await sleep(150);
        if (v === 'today') { ok('today view: the goal habit (Coming up) has Edit goal…', (await menuOf('Write')).includes('Edit goal…')); await ev(`document.body.click()`); continue; }
        ok(`${v} view: the goal habit has Edit goal…`, (await menuOf('Write')).includes('Edit goal…'));
        await ev(`document.body.click()`); await sleep(100);
        ok(`${v} view: a plain habit has Edit habit… instead`, (m => m.includes('Edit habit…') && !m.includes('Edit goal…'))(await menuOf('Stretch')));
        await ev(`document.body.click()`); await sleep(100);
      }
      const streak = () => ev(`${row('Write')}?.querySelector('.hb-streak b')?.textContent || ''`);
      ok('the goal habit has a three-day streak to start with', (await streak()) === '3', await streak());

      // Open it: filled in from the habit.
      await menuOf('Write');
      await ev(`[...document.querySelectorAll('#menu button')].find(b => /Edit goal/.test(b.textContent)).click()`); await sleep(300);
      ok('the dialog opens as Edit goal', (await ev(`document.querySelector('#dlg-habit-new').open`)) && (await ev(`document.querySelector('#hb-new-h').textContent`)) === 'Edit goal');
      ok('its fields are filled in', (await ev(`[document.querySelector('#hb-new-name').value, document.querySelector('#hb-goal-n').value, document.querySelector('#hb-goal-metric').value, document.querySelector('#hb-goal-where').value, document.querySelector('#hb-new-repeat').value].join('|')`)) === 'Write|500|words|some|every day');
      ok('the folder it counts is ticked', await ev(`document.querySelector('#hb-goal-pick input[value="Writing/"]').checked`));
      ok('every New habit option is there too', (await shown('#hb-new-kind')) && (await shown('#hb-new-date')) && (await shown('#hb-new-time')) && (await shown('#hb-new-desc')) && (await shown('#hb-new-note')) && (await shown('#hb-new-prio')));
      ok('filled in: due date, priority and its note', (await ev(`[document.querySelector('#hb-new-date').value, document.querySelector('#hb-new-prio').value, document.querySelector('#hb-new-note').value].join('|')`)) === `${day(1)}|⏫|Routine.md`);
      ok('the button says Save', (await ev(`document.querySelector('#hb-new-ok').textContent`)) === 'Save');

      // Change everything it offers: name, number, measure stays, add Journal, rule.
      await set('#hb-new-name', 'Write daily');
      await set('#hb-goal-n', '800');
      await ev(`(() => { const i = document.querySelector('#hb-goal-pick input[value="Journal.md"]'); i.checked = true; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await set('#hb-new-repeat', 'every weekday');
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
      ok('the dialog closes', !(await ev(`document.querySelector('#dlg-habit-new').open`)), await ev(`document.querySelector('#hb-new-msg').textContent`));
      const note = srv.read('Routine.md');
      ok('the line changes in place, the rest kept', note.includes(`- [ ] Write daily #writing 🎯 800 words in Writing/, Journal.md ⏫ 🔁 every weekday 📅 ${day(1)}\n`), note);
      ok('the other habit is untouched', note.includes(`- [ ] Stretch 🔁 every day 📅 ${T}\n`));
      await waitFor(() => ev(`!!${row('Write daily')}`), 5000).catch(() => {});
      ok('Habits shows the new name and goal', /🎯 \d+\/800 words today/.test(await ev(`${row('Write daily')}?.textContent || ''`)), await ev(`${row('Write daily')}?.textContent || ''`));
      const after = await ev(`${row('Write daily')}?.querySelector('.hb-streak b')?.textContent || ''`);
      // Weekdays only now: the logged days are the three before today, and weekend ones no longer count, so
      // the streak is the weekdays among them, back from yesterday (Sat and Sun skipped), until one isn't logged.
      let want = 0;
      for (let n = -1; ; n--) {
        const d = new Date(); d.setDate(d.getDate() + n);
        if (d.getDay() === 0 || d.getDay() === 6) continue;
        if (n < -3) break;
        want++;
      }
      ok('its days and streak carried over (no ^id, new name)', after === String(want), `${after}, expected ${want}`);
      const log = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Write daily').log;
      ok('the log moved to the new key', log.length === 3, JSON.stringify(log));

      // A goal of 0 is refused; the dialog stays open.
      await menuOf('Write daily');
      await ev(`[...document.querySelectorAll('#menu button')].find(b => /Edit goal/.test(b.textContent)).click()`); await sleep(300);
      ok('it opens with the new values', (await ev(`document.querySelector('#hb-goal-n').value`)) === '800' && await ev(`document.querySelector('#hb-goal-pick input[value="Journal.md"]').checked`));
      await set('#hb-goal-n', '0');
      await ev(`document.querySelector('#hb-new-ok').click()`); await sleep(300);
      // (the number field's own min stops it first; our message backs it up)
      ok('a goal of 0 is refused', (await ev(`document.querySelector('#dlg-habit-new').open`)) && srv.read('Routine.md').includes('🎯 800 words'));
      // Back to all notes, tasks: switching measure keeps the number typed.
      await set('#hb-goal-n', '2');
      await set('#hb-goal-metric', 'tasks');
      await set('#hb-goal-where', 'all');
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
      ok('measure and scope change', srv.read('Routine.md').includes(`- [ ] Write daily #writing 🎯 2 tasks ⏫ 🔁 every weekday 📅 ${day(1)}\n`), srv.read('Routine.md'));

      // New habit afterwards is a New habit again.
      await ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      ok('New habit after an edit is back to normal', (await ev(`document.querySelector('#hb-new-h').textContent`)) === 'New habit' && (await shown('#hb-new-kind')) && (await shown('#hb-new-date')) && !(await ev(`document.querySelector('#dlg-habit-new').dataset.edit`)));
      await ev(`document.querySelector('#dlg-habit-new').close()`);
    } finally { await t.close(); }

    // Phone: the edit dialog fits.
    const p = await tab(br, { mobile: true, width: 390, height: 844 });
    try {
      await p.goto(srv.url + '/');
      await sleep(800);
      await p.ev(`location.hash = ':habits'`);
      await waitFor(() => p.ev(`document.querySelectorAll('#habit-grid [data-hi]').length > 0`));
      await p.ev(`[...document.querySelectorAll('#habit-grid [data-hi]')].find(r => r.querySelector('.hb-title').textContent === 'Write daily').querySelector('.hb-more').click()`); await sleep(150);
      await p.ev(`[...document.querySelectorAll('#menu button')].find(b => /Edit goal/.test(b.textContent)).click()`); await sleep(300);
      ok('phone: the edit dialog fits the screen', await p.ev(`(() => { const d = document.querySelector('#dlg-habit-new'), r = d.getBoundingClientRect(); return d.open && r.left >= 0 && r.right <= innerWidth + 1 && d.scrollWidth <= d.clientWidth + 1; })()`));
      await p.ev(`document.querySelector('#dlg-habit-new').close()`);
      await p.ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      ok('phone: "(optional)" is on the Description line', await p.ev(`(() => { const l = document.querySelector('#hb-new-desc').closest('label'); const a = l.firstElementChild.firstChild, b = l.querySelector('.note'); const r = document.createRange(); r.selectNodeContents(a); return Math.abs(r.getBoundingClientRect().top - b.getBoundingClientRect().top) < 4; })()`));
    } finally { await p.close(); }
  } finally { await br.stop(); await srv.stop(); }
}
