// A note kept in due-date order (sort-tasks: due) re-sorts when a due date changes anywhere in the app:
// here from the Calendar, and on Save after typing a new date in the editor. A note without the setting
// keeps its order.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export default async function () {
  const now = new Date(), later = new Date(now); later.setDate(now.getDate() + 5);
  const today = ymd(now), d5 = ymd(later);
  const sorted = `---\nsort-tasks: due\n---\n- [ ] Alpha 📅 ${today}\n- [ ] Beta 📅 ${d5}\n`;
  const srv = await startServer({ notes: { 'Sorted.md': sorted, 'Plain.md': `- [ ] Gamma 📅 ${today}\n- [ ] Delta 📅 ${d5}\n` } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const menuOn = (title, item) => ev(`(() => { const c = [...document.querySelectorAll('#cal-grid .cal-task')].find((x) => ${title}.test(x.textContent)); const r = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 }));
      [...document.querySelectorAll('#menu button')].find((x) => x.textContent === ${JSON.stringify(item)}).click(); })()`);
  const order = (p) => srv.read(p).split('\n').filter((l) => l.startsWith('- [')).map((l) => l.split(' ')[3]).join(',');
  try {
    await t.goto(srv.url + '/#:calendar');
    await waitFor(() => ev(`document.querySelectorAll('#cal-grid .cal-task').length >= 2`), 8000);
    await menuOn('/Alpha/', 'No due date');
    await waitFor(() => !srv.read('Sorted.md').includes(`Alpha 📅`), 8000).catch(() => {});
    ok('Calendar: clearing a date re-sorts the note (undated last)', order('Sorted.md') === 'Beta,Alpha', srv.read('Sorted.md'));
    await menuOn('/Gamma/', 'No due date');
    await waitFor(() => !srv.read('Plain.md').includes(`Gamma 📅`), 8000).catch(() => {});
    ok('a note without sort-tasks keeps its order', order('Plain.md') === 'Gamma,Delta', srv.read('Plain.md'));

    // Typing a date in the editor: sorted when you press Save, not while you type.
    await t.openNote('Sorted'); await t.view('edit');
    await ev(`(()=>{const e=document.querySelector('#editor');const i=e.value.indexOf('Alpha')+5;e.focus();e.setSelectionRange(i,i)})()`);
    await t.type(` 📅 ${today}`); await sleep(300);
    ok('typing a date doesn\'t move lines under the cursor', /Beta[^\n]*\n- \[ \] Alpha/.test(await ev(`document.querySelector('#editor').value`)));
    await ev(`document.querySelector('#btn-save').click()`); await sleep(1500);
    ok('Save re-sorts it', order('Sorted.md') === 'Alpha,Beta', srv.read('Sorted.md'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
