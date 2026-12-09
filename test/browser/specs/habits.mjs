// Habits (sidebar → Habits): repeating tasks as habits with streaks, in four views; Done checks the task in its note
// (it moves on to its next date and the streak grows); grid days tick and untick by hand; a habit can
// be hidden; it fits a phone. TICKMARK_SHOTS=<dir> also saves screenshots (Chromium only).
import fs from 'node:fs';
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const T = day(0);
  const note = `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${T}\n- [ ] Long walk 🔁 every week 📅 ${day(3)} 07:15\n- [ ] Call the bank 📅 ${T}\n`;
  const srv = await startServer({ notes: { 'Routine.md': note } });
  const br = await startBrowser();
  const shots = process.env.TICKMARK_SHOTS;
  const shot = async (t, name) => {
    if (!shots || !t.send || t.page) return;
    const r = await t.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${shots}/${name}.png`, Buffer.from(r.result.data, 'base64'));
  };
  try {
    // Seed a three-day run before today.
    await srv.api('GET', '/api/habits');
    const key = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').key;
    for (const n of [-3, -2, -1]) await srv.api('POST', '/api/habits/mark', { key, day: day(n), done: true });

    const t = await tab(br, { width: 1300, height: 850 });
    const { ev } = t;
    try {
      await t.goto(srv.url + '/');
      ok('the sidebar has a Habits link', await ev(`!document.querySelector('#btn-habits').hidden`));
      await ev(`document.querySelector('#btn-habits').click()`); await sleep(1200);
      ok('Habits opens with #:habits', (await ev('location.hash')) === '#:habits');
      // Overview is the default: one row per habit (a tile for today's ones says data-ti, not data-hi).
      const row = (name) => `[...document.querySelectorAll('#habit-grid [data-hi]')].find(c=>c.querySelector('.hb-title').textContent==='${name}')`;
      const stretch = row('Stretch');
      const pick = (v) => ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
      ok('Overview is the default view', (await ev(`document.querySelector('#habit-view-pick').value`)) === 'overview' && (await ev(`!!document.querySelector('.hv-combo')`)));
      ok('the dropdown has four views', (await ev(`[...document.querySelectorAll('#habit-view-pick option')].map(o=>o.value).join(',')`)) === 'overview,list,week,today');
      ok('one row per repeating task', (await ev(`document.querySelectorAll('#habit-grid [data-hi]').length`)) === 2);
      ok('the streak counts the run before today', (await ev(`${stretch}.querySelector('.hb-streak b').textContent`)) === '3');
      ok('it says it is due today', /Due today/.test(await ev(`${stretch}.querySelector('.hb-state').textContent`)));
      ok('overview: heatmap, then tiles, then the week', await ev(`(() => { const k = [...document.querySelector('.hv-combo').children].map(e => e.className); return k[0].includes('hv-heatbox') && k[1].includes('hv-tiles') && k[2].includes('hv-mixweek'); })()`));
      ok('overview: the heatmap is full width', await ev(`(() => { const b = document.querySelector('.hv-combo .hv-heatbox').getBoundingClientRect(), m = document.querySelector('.hv-combo').getBoundingClientRect(); return Math.abs(b.width - m.width) < 2; })()`));
      ok('overview: seven days per row', await ev(`[...document.querySelectorAll('.hv-mixweek .hv-row')].every(r => r.querySelectorAll('.hb-cell').length === 7)`));
      // A task-app tick only changes the date (the line stays put in the note): the order follows the date.
      const order = () => ev(`[...document.querySelectorAll('#habit-grid [data-hi] .hb-title')].map(a=>a.textContent).join(',')`);
      ok('soonest due first', (await order()) === 'Stretch,Long walk', await order());
      srv.write('Routine.md', srv.read('Routine.md').replace(`Stretch 🔁 every day 📅 ${T}`, `Stretch 🔁 every day 📅 ${day(5)}`));
      await waitFor(async () => (await order()) === 'Long walk,Stretch', 8000).catch(() => {});
      ok('a date changed outside the app reorders the habits', (await order()) === 'Long walk,Stretch', await order());
      srv.write('Routine.md', srv.read('Routine.md').replace(`Stretch 🔁 every day 📅 ${day(5)}`, `Stretch 🔁 every day 📅 ${T}`));
      await waitFor(async () => (await order()) === 'Stretch,Long walk', 8000).catch(() => {});
      ok('the summary counts what is due today', /Today 0 of 1/.test(await ev(`document.querySelector('#habit-summary').textContent`)));
      ok('a due time shows with the rule', /🔁 every week @ 07:15/.test(await ev(`${row('Long walk')}.querySelector('.hv-sub').textContent`)));
      ok('no time, no @', !/@/.test(await ev(`${stretch}.querySelector('.hv-sub').textContent`)));
      // Empty day boxes stand out from their background on a light and a dark theme.
      for (const theme of ['light', 'dark', 'nord']) {
        const d = await ev(`(() => { document.documentElement.dataset.theme = '${theme}'; const c = document.querySelector('.hb-cell.off'); const rgb = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number);
          const a = rgb(getComputedStyle(c).backgroundColor), b = rgb(getComputedStyle(c.closest('.hv-list')).backgroundColor); return Math.max(...a.map((v, i) => Math.abs(v - b[i]))); })()`);
        ok(`${theme}: an empty day box stands out`, d >= 18, String(d));
      }
      await ev(`document.documentElement.dataset.theme = 'light'`);
      await shot(t, 'habits-before'); if (process.env.TICKMARK_SHOTS) { await ev(`document.documentElement.dataset.theme = 'dracula'`); await shot(t, 'habits-dracula'); await ev(`document.documentElement.dataset.theme = 'light'`); }

      // Done (today's tile): checks the task in its note, which moves it on to tomorrow.
      const tileOf = (name) => `[...document.querySelectorAll('.hv-tile')].find(c=>c.querySelector('.hb-title').textContent==='${name}')`;
      // The tick shows at once, before the save is back: hold the note's upload for 2 s to be sure.
      await ev(`(() => { const f = window.realFetch = window.fetch; window.fetch = async (u, o) => { if (/\\/api\\/file/.test(String(u)) && o?.method === 'PUT') await new Promise((r) => setTimeout(r, 2000)); return f(u, o); }; })()`);
      await ev(`${tileOf('Stretch')}.querySelector('.hb-done').click()`);
      await sleep(300);
      ok('Done shows at once, before the save is back', /Done today/.test(await ev(`${stretch}.querySelector('.hb-state').textContent`)) && srv.read('Routine.md').includes(`Stretch 🔁 every day 📅 ${T}`), await ev(`${stretch}.querySelector('.hb-state').textContent`));
      ok('… already in its next place: Stretch before Long walk', (await order()) === 'Stretch,Long walk', await order());
      await waitFor(() => srv.read('Routine.md').includes(`Stretch 🔁 every day 📅 ${day(1)}`), 8000).catch(() => {});
      await ev(`window.fetch = window.realFetch`);
      ok('Done moved the task on in its note', srv.read('Routine.md').includes(`- [ ] Stretch 🔁 every day 📅 ${day(1)}`), srv.read('Routine.md'));
      await waitFor(async () => (await ev(`${stretch}?.querySelector('.hb-streak b').textContent`)) === '4', 8000).catch(() => {});
      ok('the streak grew to 4', (await ev(`${stretch}.querySelector('.hb-streak b').textContent`)) === '4');
      ok('the row says done today', /Done today/.test(await ev(`${stretch}.querySelector('.hb-state').textContent`)));
      ok('in due order: Stretch (tomorrow) before Long walk (in 3 days)', (await order()) === 'Stretch,Long walk', await order());
      ok('overview: a habit done today leaves the tiles', !(await ev(`!!${tileOf('Stretch')}`)));
      ok('overview: with nothing left it says all done', /All done for today/.test(await ev(`document.querySelector('.hv-combo .hv-none')?.textContent || ''`)));
      ok('the summary says all done', /Today 1 of 1/.test(await ev(`document.querySelector('#habit-summary').textContent`)));
      await shot(t, 'habits-done');

      // A day ticked by hand from the week rows, then unticked.
      const mcell = `${stretch}.querySelector('button.hb-cell:not(.today)')`;
      // On the week's first day there is no earlier day in the row to tick.
      if (await ev(`!!${mcell}`)) {
        const mWas = await ev(`${mcell}.classList.contains('done')`);
        await ev(`${mcell}.click()`); await sleep(900);
        ok('overview: a day ticks from the week', (await ev(`${mcell}.classList.contains('done')`)) === !mWas);
        await ev(`${mcell}.click()`); await sleep(900);
      }
      await pick('list'); await sleep(200);
      const cell = `${stretch}.querySelector('.hb-cell[data-day="${day(-5)}"]')`;
      await ev(`${cell}.click()`); await sleep(900);
      ok('a day ticked by hand shows as done', await ev(`${cell}.classList.contains('done')`));
      ok('...and is in the log', (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').log.some((e) => e.day === day(-5)));
      await ev(`${cell}.click()`); await sleep(900);
      ok('unticked again', !(await ev(`${cell}.classList.contains('done')`)));

      // Every view: one entry per habit, each with its title and the menu that hides it.
      for (const v of ['overview', 'list', 'week', 'today']) {
        await pick(v); await sleep(200);
        ok(`${v} view: one entry per habit`, (await ev(`document.querySelectorAll('#habit-grid [data-hi]').length`)) === 2);
        ok(`${v} view: titles and menus`, await ev(`[...document.querySelectorAll('#habit-grid [data-hi]')].every(e => e.querySelector('.hb-title') && e.querySelector('.hb-more'))`));
      }
      ok('today view: what is done today is a tile', await ev(`!!${tileOf('Stretch')}`));
      ok('today view: the rest is coming up', await ev(`[...document.querySelectorAll('.hv-later li')].some(e => /Long walk/.test(e.textContent))`));

      // Hidden from the tracker (from the Today view's Coming up list), and back.
      await ev(`${row('Long walk')}.querySelector('.hb-more').click()`); await sleep(200);
      await ev(`[...document.querySelectorAll('#menu button, #menu [role=menuitem]')].find(b=>/Hide from Habits/.test(b.textContent)).click()`); await sleep(900);
      ok('a hidden habit leaves the page', (await ev(`document.querySelectorAll('#habit-grid [data-hi]').length`)) === 1);
      ok('the Hidden switch appears', await ev(`!document.querySelector('#habit-hidden-wrap').hidden`));
      await ev(`document.querySelector('#habit-show-hidden').click()`); await sleep(300);
      ok('Hidden shows it again, dimmed', await ev(`!!document.querySelector('#habit-grid [data-hi].is-hidden')`));
      await pick('overview'); await sleep(200);
      ok('overview: hidden ones show dimmed too', await ev(`!!document.querySelector('.hv-mixweek .hv-row.is-hidden')`));
      await shot(t, 'habits-overview');

      await pick('week'); await sleep(200);
      const wcell = `[...document.querySelectorAll('.hv-week tr[data-hi]')].find(r=>/Stretch/.test(r.textContent)).querySelector('button.hb-cell:not(.today)')`;
      if (await ev(`!!${wcell}`)) { // none on the week's first day
        const wasDone = await ev(`${wcell}.classList.contains('done')`);
        await ev(`${wcell}.click()`); await sleep(900);
        ok('week view: a day ticks from the table', (await ev(`${wcell}.classList.contains('done')`)) === !wasDone);
        await ev(`${wcell}.click()`); await sleep(900);
      }
      await t.goto(srv.url + '/#:habits'); await sleep(1500);
      ok('the chosen view is kept', (await ev(`document.querySelector('#habit-view-pick').value`)) === 'week' && (await ev(`!!document.querySelector('.hv-week')`)));
      await ev(`localStorage.setItem('tickmark:habitView', JSON.stringify('cards'))`);
      await t.goto(srv.url + '/#:habits'); await sleep(1500);
      ok('a removed view falls back to Overview', (await ev(`document.querySelector('#habit-view-pick').value`)) === 'overview');

      // The heatmap's range: a year of weeks by default, or this month as a calendar.
      const range = (v) => ev(`(() => { const s = document.querySelector('.hv-range'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      ok('heatmap: Year by default', (await ev(`document.querySelector('.hv-range').value`)) === 'year' && (await ev(`document.querySelectorAll('.hv-heatmap .hv-heat').length`)) === 364);
      await range('month'); await sleep(200);
      const dim = new Date(+T.slice(0, 4), +T.slice(5, 7), 0).getDate();
      ok('heatmap: Month shows each day of this month, numbered', (await ev(`[...document.querySelectorAll('.hv-heatbox.month .hv-heat:not(.pad) i')].map(i => i.textContent).join(',')`)) === Array.from({ length: dim }, (_, i) => i + 1).join(','));
      ok('heatmap: Month has the weekday letters and 7 columns', await ev(`document.querySelectorAll('.hv-heatbox.month .hv-heatmap > b').length === 7 && getComputedStyle(document.querySelector('.hv-heatbox.month .hv-heatmap')).gridTemplateColumns.split(' ').length === 7`));
      await shot(t, 'habits-month');
      await t.goto(srv.url + '/#:habits'); await sleep(1500);
      ok('heatmap: the range is kept', (await ev(`document.querySelector('.hv-range').value`)) === 'month');
      await range('year'); await sleep(200);

      // The View dropdown follows the theme (it was the browser's own white box on dark themes).
      for (const theme of ['dark', 'light']) {
        const same = await ev(`(() => { document.documentElement.dataset.theme = '${theme}'; const s = document.querySelector('#habit-view-pick'); const p = document.createElement('i'); p.style.background = 'var(--surface)'; p.style.color = 'var(--text)'; document.body.append(p);
          const a = getComputedStyle(s), b = getComputedStyle(p), r = a.backgroundColor === b.backgroundColor && a.color === b.color; p.remove(); return r; })()`);
        ok(`${theme}: the View dropdown uses the theme's colours`, same);
      }

      // Skip: the task moves on in its note, the day shows as skipped, the streak starts again. (Stretch was
      // done today further up: set it back to due today and not done first.)
      await srv.api('POST', '/api/habits/mark', { key, day: T, done: false });
      srv.write('Routine.md', srv.read('Routine.md').replace(/Stretch 🔁 every day 📅 \S+/, `Stretch 🔁 every day 📅 ${T}`));
      await waitFor(async () => /Due today/.test(await ev(`${row('Stretch')}.querySelector('.hb-state').textContent`)), 8000).catch(() => {});
      await ev(`${row('Stretch')}.querySelector('.hb-more').click()`); await sleep(200);
      await ev(`[...document.querySelectorAll('#menu button')].find(b=>/Skip this one/.test(b.textContent)).click()`); await sleep(2000);
      ok('skip: the task moved on to tomorrow in its note', srv.read('Routine.md').includes(`Stretch 🔁 every day 📅 ${day(1)}`), srv.read('Routine.md'));
      ok('skip: the streak starts again', (await ev(`${row('Stretch')}.querySelector('.hb-streak b').textContent`)) === '0');
      ok('skip: it says skipped today', /Skipped today/.test(await ev(`${row('Stretch')}.querySelector('.hb-state').textContent`)));
      ok('skip: today is marked skipped', await ev(`!!${row('Stretch')}.querySelector('.hb-cell.today.skip')`));
      ok('skip: not counted as done', !(await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').log.some((e) => e.day === T && e.source !== 'skip'));

      // The sidebar link again goes back.
      await ev(`document.querySelector('#btn-habits').click()`); await sleep(600);
      ok('clicking Habits again leaves it', (await ev('location.hash')) !== '#:habits' && (await ev(`document.querySelector('#habit-view').hidden`)));
      ok('no page errors', !t.errors.length, t.errors.join('\n'));
    } finally { await t.close(); }

    // A phone: one column, nothing wider than the screen.
    const p = await tab(br, { width: 360, height: 780, mobile: true });
    try {
      await p.goto(srv.url + '/');
      await p.ev(`document.querySelector('#btn-habits').click()`); await sleep(1200);
      ok('phone: habits show', (await p.ev(`document.querySelectorAll('#habit-grid [data-hi]').length`)) >= 1);
      for (const v of ['overview', 'list', 'week', 'today']) {
        await p.ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`); await sleep(200);
        if (v === 'overview') await shot(p, 'habits-overview-phone');
        ok(`phone, ${v} view: fits the screen`, await p.ev(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('#habit-grid *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)`));
      }
      await p.ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = 'overview'; s.dispatchEvent(new Event('change')); })()`);
      await p.ev(`(() => { const s = document.querySelector('.hv-range'); s.value = 'month'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(200);
      ok('phone, month heatmap: fits the screen', await p.ev(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('#habit-grid *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)`));
      ok('phone, month heatmap: every day shows', (await p.ev(`[...document.querySelectorAll('.hv-heatbox.month .hv-heat:not(.pad)')].filter(e => e.offsetWidth > 0).length`)) >= 28);
      await shot(p, 'habits-month-phone');
      await p.ev(`(() => { const s = document.querySelector('.hv-range'); s.value = 'year'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await shot(p, 'habits-phone');
      ok('phone: no page errors', !p.errors.length, p.errors.join('\n'));
    } finally { await p.close(); }

    // Switched off: the link goes, and the server refuses.
    await srv.api('PUT', '/api/config', { features: { habits: false } });
    const off = await tab(br, {});
    try {
      await off.goto(srv.url + '/');
      ok('off: no Habits link', await off.ev(`document.querySelector('#btn-habits').hidden`));
    } finally { await off.close(); }
  } finally { await br.stop(); await srv.stop(); }
}
