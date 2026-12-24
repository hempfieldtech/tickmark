// Habits: skipping an overdue habit (yesterday's, say after midnight) skips that day only. The skip shows on
// yesterday, today's occurrence stays due, and the task's date moves to today, not past it.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const T = day(0), Y = day(-1);
  const srv = await startServer({ notes: { 'Routine.md': `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${Y}\n` } });
  const br = await startBrowser();
  try {
    const key = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').key;
    await srv.api('POST', '/api/habits/mark', { key, day: day(-2), done: true });
    const t = await tab(br, { width: 1300, height: 850 });
    const { ev } = t;
    try {
      await t.goto(srv.url + '/#:habits');
      await waitFor(() => ev(`!!document.querySelector('#habit-grid [data-hi]')`), 8000);
      const row = `document.querySelector('#habit-grid [data-hi]')`;
      await ev(`${row}.querySelector('.hb-more').click()`); await sleep(200);
      await ev(`[...document.querySelectorAll('#menu button')].find(b=>/Skip this one/.test(b.textContent)).click()`); await sleep(2000);
      ok('late skip: the task moved to today in its note', srv.read('Routine.md').includes(`Stretch 🔁 every day 📅 ${T}`), srv.read('Routine.md'));
      const log = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').log;
      ok('late skip: logged for yesterday, nothing for today', log.length === 2 && log.some((e) => e.occ === Y && e.day === Y && e.source === 'skip') && !log.some((e) => e.day === T), JSON.stringify(log));
      ok('late skip: it says due today, not skipped today', /Due today/.test(await ev(`${row}.querySelector('.hb-state').textContent`)), await ev(`${row}.querySelector('.hb-state').textContent`));
      ok('late skip: today is not marked skipped', !(await ev(`!!${row}.querySelector('.hb-cell.today.skip')`)));
      const heat = await ev(`[...document.querySelectorAll('.hv-heatmap .hv-heat[title]')].slice(-2).map(c=>c.title.split(': ')[1])`);
      ok('late skip: the heat map has it on yesterday, and today still due', heat.join('|') === '0 of 1 done, 1 skipped|0 of 1 done', heat.join('|'));
      ok('late skip: no page errors', !t.errors.length, t.errors.join('\n'));
    } finally { await t.close(); }
  } finally { await br.stop(); await srv.stop(); }
}
