// Habits → + New habit: a dialog that writes a repeating checklist item into a note: one you pick, a
// new one, or (with a CalDAV account picked) that account's inbox note with its tag. The View
// dropdown stands on its own (no "View" word). Goal habits (🎯 words or tasks a day, in all notes or
// picked notes/folders) are ticked by the server when reached. Fits a phone (the button is just +).
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const T = day(0);
  const srv = await startServer({
    notes: { 'Routine.md': `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${T}\n`, 'Inbox (Test).md': '# Inbox\n', 'Writing/Old.md': 'Seven words that were here from the start\n' },
    config: { features: { habits: true, calendar: true, kanban: true }, accounts: [{ id: 'a1', name: 'Test', url: 'http://127.0.0.1:9/', calendarUrl: 'http://127.0.0.1:9/c/', itemTags: ['task'], sectionTags: ['sync'], inboxFile: 'Inbox (Test).md' }] },
  });
  const br = await startBrowser();
  try {
    const t = await tab(br, { width: 1300, height: 850 });
    const { ev } = t;
    const set = (sel, v) => ev(`(() => { const e = document.querySelector('${sel}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const titles = () => ev(`[...document.querySelectorAll('#habit-grid [data-hi] .hb-title')].map(a=>a.textContent).sort().join(',')`);
    try {
      await t.goto(srv.url + '/');
      await ev(`document.querySelector('#btn-habits').click()`);
      await waitFor(() => ev(`document.querySelectorAll('#habit-grid [data-hi]').length === 1`));
      ok('the view dropdown has no "View" word next to it', !/\bView\b/.test(await ev(`document.querySelector('.habit-head .cal-tools').textContent`)));
      ok('the view dropdown keeps its label for screen readers', (await ev(`document.querySelector('#habit-view-pick').getAttribute('aria-label')`)) === 'How Habits looks');
      ok('there is a New habit button', await ev(`!!document.querySelector('#habit-new') && document.querySelector('#habit-new').offsetWidth > 0`));

      // 1. Into an existing note, with a description, a time and a priority.
      await ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      ok('the dialog opens', await ev(`document.querySelector('#dlg-habit-new').open`));
      ok('the first due day starts on today', (await ev(`document.querySelector('#hb-new-date').value`)) === T);
      ok('the note list offers New note…', await ev(`[...document.querySelectorAll('#hb-new-note option')].some(o=>o.textContent==='New note…')`));
      ok('the sync picker lists the account', await ev(`[...document.querySelectorAll('#hb-new-sync option')].some(o=>o.value==='a1')`));
      await set('#hb-new-name', 'Read');
      await set('#hb-new-repeat', 'every weekday');
      await set('#hb-new-prio', '⏫');
      await set('#hb-new-time', '21:00');
      await set('#hb-new-desc', 'Twenty pages at least');
      await set('#hb-new-note', 'Routine.md');
      ok('the hint says how it repeats', /Repeats every weekday/.test(await ev(`document.querySelector('#hb-new-hint').textContent`)));
      ok('no new-note name field for an existing note', await ev(`document.querySelector('#hb-new-name-row').hidden`));
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
      ok('the dialog closes', !(await ev(`document.querySelector('#dlg-habit-new').open`)));
      const routine = srv.read('Routine.md');
      ok('the item goes in the note, after its open items', routine.includes(`- [ ] Stretch 🔁 every day 📅 ${T}\n- [ ] Read ⏫ 🔁 every weekday 📅 ${T} 21:00\n    Twenty pages at least`), routine);
      await waitFor(async () => (await titles()) === 'Read,Stretch', 5000).catch(() => {});
      ok('the new habit shows in Habits', (await titles()) === 'Read,Stretch', await titles());

      // 2. A custom rule that isn't understood is refused; then a new note.
      await ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      ok('the note picked last time is picked again', (await ev(`document.querySelector('#hb-new-note').value`)) === 'Routine.md');
      await set('#hb-new-name', 'Water the plants');
      await set('#hb-new-repeat', 'custom');
      await set('#hb-new-rule', 'now and then');
      ok('a rule it can\'t read says so', await ev(`document.querySelector('#hb-new-hint').classList.contains('err')`));
      await ev(`document.querySelector('#hb-new-ok').click()`); await sleep(300);
      ok('and it isn\'t added', (await ev(`document.querySelector('#dlg-habit-new').open`)) && /repeats/.test(await ev(`document.querySelector('#hb-new-msg').textContent`)));
      await set('#hb-new-rule', 'every 3 days');
      await set('#hb-new-note', '');
      ok('New note… asks for a name', !(await ev(`document.querySelector('#hb-new-name-row').hidden`)));
      await set('#hb-new-notename', 'Garden/Plants');
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
      let plants = ''; try { plants = srv.read('Garden/Plants.md'); } catch {}
      ok('a new note is made with the habit in it', plants === `- [ ] Water the plants 🔁 every 3 days 📅 ${T}\n`, plants);
      ok('the new note\'s folder is in the file tree', await waitFor(() => ev(`/Garden/.test(document.querySelector('#tree').textContent)`), 5000).catch(() => false));

      // 3. With a CalDAV account: the account's inbox note and its tag; no note picker.
      await ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      await set('#hb-new-name', 'Meditate');
      await set('#hb-new-sync', 'a1');
      ok('picking an account hides the note picker', await ev(`document.querySelector('#hb-new-note-row').hidden`));
      ok('and says where it goes', /Inbox \(Test\)/.test(await ev(`document.querySelector('#hb-new-where').textContent`)));
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
      const inbox = srv.read('Inbox (Test).md');
      ok('it goes in the account\'s inbox note with the account\'s tag', inbox.includes(`- [ ] Meditate #task 🔁 every day 📅 ${T}`), inbox);

      // 4. A goal: words written in a picked folder, ticked by the server when reached.
      await ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      ok('a new dialog starts as a plain habit', (await ev(`document.querySelector('#dlg-habit-new').dataset.kind`)) === 'tick');
      await ev(`document.querySelector('#hb-new-kind [data-k="goal"]').click()`); await sleep(100);
      ok('Goal shows the measure fields', await ev(`document.querySelector('#hb-goal-metric').offsetWidth > 0 && document.querySelector('#hb-goal-n').offsetWidth > 0`));
      ok('a goal has no sync picker and no "when done"', await ev(`document.querySelector('#hb-new-sync').offsetWidth === 0 && document.querySelector('#hb-new-whendone').offsetWidth === 0`));
      ok('the note picker stays', await ev(`document.querySelector('#hb-new-note').offsetWidth > 0`));
      await set('#hb-goal-n', '5');
      ok('the name suggests itself from the goal', (await ev(`document.querySelector('#hb-new-name').placeholder`)) === 'Write 5 words');
      await set('#hb-goal-where', 'some');
      ok('picking notes shows folders and notes to tick', await ev(`!document.querySelector('#hb-goal-pick').hidden && !!document.querySelector('#hb-goal-pick input[value="Writing/"]') && !!document.querySelector('#hb-goal-pick input[value="Routine.md"]')`));
      await ev(`document.querySelector('#hb-new-ok').click()`); await sleep(300);
      ok('with nothing picked it asks', (await ev(`document.querySelector('#dlg-habit-new').open`)) && /Pick the notes/.test(await ev(`document.querySelector('#hb-new-msg').textContent`)));
      await ev(`(() => { const i = document.querySelector('#hb-goal-pick input[value="Writing/"]'); i.checked = true; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await set('#hb-new-note', 'Routine.md');
      await ev(`document.querySelector('#hb-new-ok').click()`);
      await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
      ok('the goal habit is written with its 🎯', srv.read('Routine.md').includes(`- [ ] Write 5 words 🎯 5 words in Writing/ 🔁 every day 📅 ${T}`), srv.read('Routine.md'));
      const goalRow = `[...document.querySelectorAll('#habit-grid [data-hi]')].find(r => r.querySelector('.hb-title').textContent === 'Write 5 words')`;
      await waitFor(() => ev(`!!${goalRow}`), 5000).catch(() => {});
      ok('Habits shows it without the 🎯 in its name, with today\'s progress', /🎯 0\/5 words today/.test(await ev(`${goalRow}?.textContent || ''`)), await ev(`${goalRow}?.textContent || ''`));
      await ev(`fetch('/api/file', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'Elsewhere.md', content: 'ten words outside the folder do not count for this goal at all\\n' }) })`);
      await ev(`fetch('/api/file', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'Writing/Draft.md', content: 'three new words\\n' }) })`);
      await sleep(2500);
      ok('short of the goal it stays due', srv.read('Routine.md').includes(`🎯 5 words in Writing/ 🔁 every day 📅 ${T}`));
      await ev(`fetch('/api/file', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'Writing/Second.md', content: 'two more\\n' }) })`);
      const N = day(1);
      const ticked = await waitFor(() => srv.read('Routine.md').includes(`🎯 5 words in Writing/ 🔁 every day 📅 ${N}`), 8000).then(() => true, () => false);
      ok('reaching it ticks the habit (next one tomorrow)', ticked, srv.read('Routine.md'));
      await waitFor(() => ev(`/Done today/.test(${goalRow}?.textContent || '')`), 6000).catch(() => {});
      ok('Habits shows it done today', /Done today/.test(await ev(`${goalRow}?.textContent || ''`)) && /🎯 5\/5 words today/.test(await ev(`${goalRow}?.textContent || ''`)), await ev(`${goalRow}?.textContent || ''`));
    } finally { await t.close(); }

    // A phone: the button is a plain + and the header fits.
    const p = await tab(br, { mobile: true, width: 390, height: 844 });
    try {
      await p.goto(srv.url + '/');
      await sleep(800);
      await p.ev(`location.hash = ':habits'`);
      await waitFor(() => p.ev(`document.querySelectorAll('#habit-grid [data-hi]').length > 0`));
      ok('phone: the button says just +', (await p.ev(`document.querySelector('#habit-new').innerText.trim()`)) === '+');
      ok('phone: the header doesn\'t overflow', await p.ev(`document.querySelector('.habit-head').scrollWidth <= document.querySelector('.habit-head').clientWidth + 1`));
      await p.ev(`document.querySelector('#habit-new').click()`); await sleep(300);
      await p.ev(`document.querySelector('#hb-new-kind [data-k="goal"]').click()`);
      await p.ev(`(() => { const e = document.querySelector('#hb-goal-where'); e.value = 'some'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(150);
      ok('phone: the goal dialog fits the screen', await p.ev(`(() => { const d = document.querySelector('#dlg-habit-new'), r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && d.scrollWidth <= d.clientWidth + 1; })()`));
      ok('phone: the measure fields sit side by side', await p.ev(`Math.abs(document.querySelector('#hb-goal-metric').getBoundingClientRect().top - document.querySelector('#hb-goal-n').getBoundingClientRect().top) < 4`));
    } finally { await p.close(); }
  } finally { await br.stop(); await srv.stop(); }
}
