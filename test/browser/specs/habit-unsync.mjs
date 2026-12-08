// Habits → Edit habit… on a synced habit: Sync with → Don't sync saves even when a sync gave the line
// its ^id while the dialog was open (it used to say "changed in its note meanwhile"), the habit stays
// in its own note without the account's tag, and the next sync takes it out of the task list.
import { ok, sleep, startServer, startBrowser, tab, testCalendar, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const cal = await testCalendar();
  if (!cal) return console.log('SKIP habit-unsync: set CALDAV_TEST_URL');
  const T = day(0);
  const srv = await startServer({
    notes: { 'Inbox.md': '# Inbox\n', 'Routine.md': `# Routine\n\n- [ ] Water 🔁 every day 📅 ${T}\n    Drink it\n`, 'Habits.md': '# Habits\n' },
    config: { features: { habits: true }, accounts: [cal.account] },
  });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const set = (sel, v) => ev(`(() => { const e = document.querySelector('${sel}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const edit = async () => {
    await ev(`[...document.querySelectorAll('#habit-grid [data-hi]')].find(r => r.querySelector('.hb-title').textContent === 'Water').querySelector('.hb-more').click()`); await sleep(200);
    await ev(`[...document.querySelectorAll('#menu button')].find(b => /Edit habit/.test(b.textContent)).click()`); await sleep(600);
  };
  const tasksInList = async () => ((await (await fetch(cal.calendarUrl, { method: 'PROPFIND', headers: { Depth: '1' } })).text()).match(/\.ics</g) || []).length;
  try {
    await t.goto(srv.url + '/');
    await ev(`document.querySelector('#btn-habits').click()`); await sleep(1200);
    await edit();
    await set('#hb-new-sync', 'a1');
    await ev(`document.querySelector('#hb-new-ok').click()`); await sleep(900);
    // Open it again straight away: the sync that gives it its ^id lands while the dialog is open.
    await edit();
    await waitFor(() => /\^t\w+/.test(srv.read('Inbox.md')), 15000).catch(() => {});
    ok('the sync linked it while the dialog was open', /Water #task .*\^t\w+/.test(srv.read('Inbox.md')), srv.read('Inbox.md'));
    ok('one task in the task list', (await tasksInList()) === 1);
    ok('the note picker shows its own note', (await ev(`document.querySelector('#hb-new-note').value`)) === 'Inbox.md');
    await set('#hb-new-sync', '');
    ok('turning syncing off warns', /Stops syncing/.test(await ev(`document.querySelector('#hb-new-where').textContent`)));
    await ev(`document.querySelector('#hb-new-ok').click()`);
    await waitFor(() => ev(`!document.querySelector('#dlg-habit-new').open`), 5000).catch(() => {});
    ok('Save works (no "changed meanwhile")', !(await ev(`document.querySelector('#dlg-habit-new').open`)), await ev(`document.querySelector('#hb-new-msg').textContent`));
    ok('it stays in its note, without the tag, with its description', /- \[ \] Water 🔁 every day.*\n    Drink it/.test(srv.read('Inbox.md')) && !/#task/.test(srv.read('Inbox.md')), srv.read('Inbox.md'));
    ok('…not moved to another note', !/Water/.test(srv.read('Habits.md')) && !/Water/.test(srv.read('Routine.md')));
    await srv.api('POST', '/api/sync', {});
    ok('the next sync takes it out of the task list', (await tasksInList()) === 0);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
