// Habits → ⋯ → Edit habit…: a plain (tick) habit gets the same dialog as New habit, with every option:
// name, rule, Repeat from, due date and time, priority, description, CalDAV account and note. Saving
// changes the line in place, or moves the item (with its description and sub-items) to another note,
// and its days and streak follow it even without a ^id. Also: Settings → Features → where Habits
// looks for repeating tasks, and Done on an overdue habit jumping to its next date after today.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const T = day(0);
  const srv = await startServer({
    notes: {
      'Routine.md': `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${T}\n    Ten minutes\n    - [ ] Neck\n- [ ] Floss 🔁 every day 📅 ${day(-3)}\n`,
      'Journal.md': '# Journal\n\n- [ ] Read 🔁 every week 📅 ' + T + '\n',
      'Inbox (Test).md': '# Inbox\n',
      'Work/Plan.md': `- [ ] Standup 🔁 every weekday 📅 ${T}\n`,
    },
    config: { features: { habits: true }, accounts: [{ id: 'a1', name: 'Test', url: 'http://127.0.0.1:9/', calendarUrl: 'http://127.0.0.1:9/c/', itemTags: ['task'], sectionTags: ['sync'], inboxFile: 'Inbox (Test).md' }] },
  });
  const br = await startBrowser();
  try {
    const key = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').key;
    for (const n of [-2, -1]) await srv.api('POST', '/api/habits/mark', { key, day: day(n), done: true });
    const t = await tab(br, { width: 1300, height: 850 });
    const { ev } = t;
    const set = (sel, v) => ev(`(() => { const e = document.querySelector('${sel}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const row = (name) => `[...document.querySelectorAll('#habit-grid [data-hi]')].find(r => r.querySelector('.hb-title').textContent === '${name}')`;
    const titles = () => ev(`[...document.querySelectorAll('#habit-grid [data-hi] .hb-title')].map(a=>a.textContent).sort().join(',')`);
    const edit = async (name) => {
      await ev(`${row(name)}.querySelector('.hb-more').click()`); await sleep(150);
      await ev(`[...document.querySelectorAll('#menu button')].find(b => /Edit habit/.test(b.textContent)).click()`); await sleep(400);
    };
    const save = async () => {
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
    };
    try {
      await t.goto(srv.url + '/');
      await ev(`document.querySelector('#btn-habits').click()`);
      await waitFor(() => ev(`document.querySelectorAll('#habit-grid [data-hi]').length === 4`));

      // 1. Edit habit… is filled in, description included.
      await edit('Stretch');
      ok('the dialog opens as Edit habit', (await ev(`document.querySelector('#hb-new-h').textContent`)) === 'Edit habit' && (await ev(`document.querySelector('#dlg-habit-new').dataset.kind`)) === 'tick');
      await waitFor(() => ev(`document.querySelector('#hb-new-desc').value === 'Ten minutes'`), 3000).catch(() => {});
      ok('filled in: name, rule, Repeat from, due, note and description', (await ev(`['#hb-new-name','#hb-new-repeat','#hb-new-whendone','#hb-new-date','#hb-new-note','#hb-new-desc'].map(s => document.querySelector(s).value).join('|')`)) === `Stretch|every day|due|${T}|Routine.md|Ten minutes`);
      ok('the date is called Due, not First due', (await ev(`document.querySelector('#hb-new-date-l').textContent`)) === 'Due');

      // 2. Change rule, Repeat from, time, priority and description, in place.
      await set('#hb-new-repeat', 'custom'); await set('#hb-new-rule', 'every 2 days');
      await set('#hb-new-whendone', 'done');
      ok('the hint says when done', /every 2 days when done/.test(await ev(`document.querySelector('#hb-new-hint').textContent`)));
      await set('#hb-new-time', '07:30');
      await set('#hb-new-prio', '🔼');
      await set('#hb-new-desc', 'Ten minutes\nAfter coffee');
      await save();
      let r = srv.read('Routine.md');
      ok('the line changes in place, description replaced, sub-item kept', r.includes(`- [ ] Stretch 🔼 🔁 every 2 days when done 📅 ${T} 07:30\n    Ten minutes\n    After coffee\n    - [ ] Neck\n- [ ] Floss`), r);

      // 3. Move it to another note: the item, its description and sub-item go; its streak follows (no ^id).
      await waitFor(() => ev(`!!${row('Stretch')}`), 4000).catch(() => {});
      const before = await ev(`${row('Stretch')}?.querySelector('.hb-streak b')?.textContent || ''`);
      await edit('Stretch');
      await set('#hb-new-note', 'Journal.md');
      await save();
      r = srv.read('Routine.md');
      const j = srv.read('Journal.md');
      ok('it leaves its old note', !r.includes('Stretch') && !r.includes('After coffee') && !r.includes('Neck') && r.includes('Floss'), r);
      ok('and lands in the new one with its description and sub-item', j.includes(`- [ ] Stretch 🔼 🔁 every 2 days when done 📅 ${T} 07:30\n    Ten minutes\n    After coffee\n    - [ ] Neck`), j);
      await waitFor(async () => (await ev(`${row('Stretch')}?.querySelector('.hb-streak b')?.textContent || ''`)) === before, 5000).catch(() => {});
      ok('its streak carried over', (await ev(`${row('Stretch')}?.querySelector('.hb-streak b')?.textContent || ''`)) === before && before !== '0', before);
      const log = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').log;
      ok('its log moved with it', log.length === 2, JSON.stringify(log));

      // 4. Sync with an account: it gets the tag and moves to the account's inbox note.
      await edit('Read');
      await set('#hb-new-sync', 'a1');
      ok('it says where it moves', /Moves to Inbox \(Test\)/.test(await ev(`document.querySelector('#hb-new-where').textContent`)));
      await save();
      ok('tagged and moved to the inbox note', srv.read('Inbox (Test).md').includes(`- [ ] Read #task 🔁 every week 📅 ${T}`) && !srv.read('Journal.md').includes('Read'), srv.read('Inbox (Test).md'));
      await waitFor(() => ev(`!!${row('Read')}`), 4000).catch(() => {});
      await edit('Read');
      ok('reopened: the account is picked', (await ev(`document.querySelector('#hb-new-sync').value`)) === 'a1');
      await set('#hb-new-sync', '');
      ok('unpicking it warns that it stops syncing', /Stops syncing/.test(await ev(`document.querySelector('#hb-new-where').textContent`)));
      await ev(`document.querySelector('#dlg-habit-new').close()`);

      // 5. Turn a tick habit into a goal.
      await edit('Floss');
      await ev(`document.querySelector('#hb-new-kind [data-k="goal"]').click()`); await sleep(100);
      await set('#hb-goal-metric', 'tasks'); await set('#hb-goal-n', '1');
      await save();
      ok('Tick → Goal writes the 🎯', srv.read('Routine.md').includes(`- [ ] Floss 🎯 1 task 🔁 every day`), srv.read('Routine.md'));
    } finally { await t.close(); }

    // 6. Done on an overdue habit lands on its next date after today (Floss is a goal now: use Standup's copy).
    await srv.api('PUT', '/api/file?path=Work%2FPlan.md', { content: `- [ ] Standup 🔁 every day 📅 ${day(-4)}\n` }).catch(() => {});
    const t2 = await tab(br, { width: 1300, height: 850 });
    try {
      await t2.goto(srv.url + '/');
      await t2.ev(`location.hash = ':habits'`);
      const row2 = `[...document.querySelectorAll('.hv-tile')].find(r => r.querySelector('.hb-title').textContent === 'Standup')`;
      await waitFor(() => t2.ev(`!!${row2}?.querySelector('.hb-done')`), 6000).catch(() => {});
      await t2.ev(`${row2}.querySelector('.hb-done').click()`);
      const moved = await waitFor(() => srv.read('Work/Plan.md').includes(`📅 ${day(1)}`), 6000).then(() => true, () => false);
      ok('Done on a four-days-late daily habit: next one tomorrow', moved, srv.read('Work/Plan.md'));

      // 7. Settings → Features: Habits looks only in the picked folder.
      await t2.ev(`document.querySelector('#btn-settings').click()`); await sleep(300);
      await t2.ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(300);
      ok('the Habits switch has a where-to-look picker under it', await t2.ev(`!!document.querySelector('#habit-scope-where') && document.querySelector('#habit-scope-pick').hidden`));
      await t2.ev(`(() => { const e = document.querySelector('#habit-scope-where'); e.value = 'some'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(200);
      ok('picking shows folders and notes', await t2.ev(`!document.querySelector('#habit-scope-pick').hidden && !!document.querySelector('#habit-scope-pick input[value="Work/"]')`));
      await t2.ev(`(() => { const i = document.querySelector('#habit-scope-pick input[value="Work/"]'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(async () => JSON.stringify((await srv.api('GET', '/api/config')).habitScope) === '["Work/"]', 4000).catch(() => {});
      ok('saved', JSON.stringify((await srv.api('GET', '/api/config')).habitScope) === '["Work/"]');
      const names = (await srv.api('GET', '/api/habits')).habits.map((h) => h.title).sort().join(',');
      ok('Habits lists the folder\'s habits, and goal habits from anywhere', names === 'Floss,Standup', names);
      await t2.ev(`(() => { const i = document.querySelector('#features-list input[data-feature="habits"]'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
      ok('Habits off: the picker is gone', await t2.ev(`!document.querySelector('#habit-scope')`));
      await t2.ev(`(() => { const i = document.querySelector('#features-list input[data-feature="habits"]'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
      ok('back on: it shows the saved pick', await t2.ev(`document.querySelector('#habit-scope-where').value === 'some' && document.querySelector('#habit-scope-pick input[value="Work/"]').checked`));
      await t2.ev(`(() => { const e = document.querySelector('#habit-scope-where'); e.value = 'all'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(async () => (await srv.api('GET', '/api/config')).habitScope?.length === 0, 4000).catch(() => {});
      ok('All notes again', (await srv.api('GET', '/api/habits')).habits.length === 4);
      ok('no page errors', !t2.errors.length, t2.errors.join('\n'));
    } finally { await t2.close(); }
  } finally { await br.stop(); await srv.stop(); }
}
