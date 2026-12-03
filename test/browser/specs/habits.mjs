// Habits (sidebar → Habits): repeating tasks as cards with streaks; Done checks the task in its note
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
      ok('one card per repeating task', (await ev(`document.querySelectorAll('.habit-card').length`)) === 2);
      const stretch = `[...document.querySelectorAll('.habit-card')].find(c=>c.querySelector('.hb-title').textContent==='Stretch')`;
      ok('the streak counts the run before today', (await ev(`${stretch}.querySelector('.hb-streak b').textContent`)) === '3');
      ok('it says it is due today', /Due today/.test(await ev(`${stretch}.querySelector('.hb-state').textContent`)));
      // A task-app tick only changes the date (the line stays put in the note): the order follows the date.
      const order = () => ev(`[...document.querySelectorAll('.habit-card .hb-title')].map(a=>a.textContent).join(',')`);
      ok('soonest due first', (await order()) === 'Stretch,Long walk', await order());
      srv.write('Routine.md', srv.read('Routine.md').replace(`Stretch 🔁 every day 📅 ${T}`, `Stretch 🔁 every day 📅 ${day(5)}`));
      await waitFor(async () => (await order()) === 'Long walk,Stretch', 8000).catch(() => {});
      ok('a date changed outside the app reorders the cards', (await order()) === 'Long walk,Stretch', await order());
      srv.write('Routine.md', srv.read('Routine.md').replace(`Stretch 🔁 every day 📅 ${day(5)}`, `Stretch 🔁 every day 📅 ${T}`));
      await waitFor(async () => (await order()) === 'Stretch,Long walk', 8000).catch(() => {});
      ok('the summary counts what is due today', /Today 0 of 1/.test(await ev(`document.querySelector('#habit-summary').textContent`)));
      const walk0 = `[...document.querySelectorAll('.habit-card')].find(c=>c.querySelector('.hb-title').textContent==='Long walk')`;
      ok('a due time shows with the rule', /🔁 every week @ 07:15/.test(await ev(`${walk0}.querySelector('.hb-sub').textContent`)));
      ok('no time, no @', !/@/.test(await ev(`${stretch}.querySelector('.hb-sub').textContent`)));
      // Empty day boxes stand out from the card on a light and a dark theme.
      for (const theme of ['light', 'dark', 'nord']) {
        const d = await ev(`(() => { document.documentElement.dataset.theme = '${theme}'; const c = document.querySelector('.hb-cell.off'); const rgb = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number);
          const a = rgb(getComputedStyle(c).backgroundColor), b = rgb(getComputedStyle(c.closest('.habit-card')).backgroundColor); return Math.max(...a.map((v, i) => Math.abs(v - b[i]))); })()`);
        ok(`${theme}: an empty day box stands out from the card`, d >= 18, String(d));
      }
      await ev(`document.documentElement.dataset.theme = 'light'`);
      await shot(t, 'habits-before'); if (process.env.TICKMARK_SHOTS) { await ev(`document.documentElement.dataset.theme = 'dracula'`); await shot(t, 'habits-dracula'); await ev(`document.documentElement.dataset.theme = 'light'`); }

      // Done: checks the task in its note, which moves it on to tomorrow.
      await ev(`${stretch}.querySelector('.hb-done').click()`);
      await waitFor(() => srv.read('Routine.md').includes(`Stretch 🔁 every day 📅 ${day(1)}`), 8000).catch(() => {});
      ok('Done moved the task on in its note', srv.read('Routine.md').includes(`- [ ] Stretch 🔁 every day 📅 ${day(1)}`), srv.read('Routine.md'));
      await waitFor(async () => (await ev(`${stretch}?.querySelector('.hb-streak b').textContent`)) === '4', 8000).catch(() => {});
      ok('the streak grew to 4', (await ev(`${stretch}.querySelector('.hb-streak b').textContent`)) === '4');
      ok('the card says done today', /Done today/.test(await ev(`${stretch}.querySelector('.hb-state').textContent`)));
      ok('cards are in due order: Stretch (tomorrow) before Long walk (in 3 days)', (await ev(`[...document.querySelectorAll('.habit-card .hb-title')].map(a=>a.textContent).join(',')`)) === 'Stretch,Long walk');
      ok('no Done button once done', !(await ev(`!!${stretch}.querySelector('.hb-done')`)));
      ok('the summary says all done', /Today 1 of 1/.test(await ev(`document.querySelector('#habit-summary').textContent`)));
      await shot(t, 'habits-done');

      // A grid day ticked by hand, then unticked.
      const cell = `${stretch}.querySelector('.hb-cell[data-day="${day(-5)}"]')`;
      await ev(`${cell}.click()`); await sleep(900);
      ok('a day ticked by hand shows as done', await ev(`${cell}.classList.contains('done')`));
      ok('...and is in the log', (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').log.some((e) => e.day === day(-5)));
      await ev(`${cell}.click()`); await sleep(900);
      ok('unticked again', !(await ev(`${cell}.classList.contains('done')`)));

      // Hidden from the tracker, and back.
      const walk = `[...document.querySelectorAll('.habit-card')].find(c=>c.querySelector('.hb-title').textContent==='Long walk')`;
      await ev(`${walk}.querySelector('.hb-more').click()`); await sleep(200);
      await ev(`[...document.querySelectorAll('#menu button, #menu [role=menuitem]')].find(b=>/Hide from Habits/.test(b.textContent)).click()`); await sleep(900);
      ok('a hidden habit leaves the grid', (await ev(`document.querySelectorAll('.habit-card').length`)) === 1);
      ok('the Hidden switch appears', await ev(`!document.querySelector('#habit-hidden-wrap').hidden`));
      await ev(`document.querySelector('#habit-show-hidden').click()`); await sleep(300);
      ok('Hidden shows it again, dimmed', await ev(`!!document.querySelector('.habit-card.is-hidden')`));

      // The trial views: each one shows every habit and works the same controls.
      const pick = (v) => ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
      const nShown = await ev(`document.querySelectorAll('.habit-card').length`);
      for (const v of ['list', 'week', 'overview', 'mix']) {
        await pick(v); await sleep(200);
        ok(`${v} view: one entry per habit`, (await ev(`document.querySelectorAll('#habit-grid [data-hi]').length`)) === nShown);
        ok(`${v} view: titles and menus`, await ev(`[...document.querySelectorAll('#habit-grid [data-hi]')].every(e => e.querySelector('.hb-title') && e.querySelector('.hb-more'))`));
      }
      await pick('today'); await sleep(200);
      ok('today view: what is done today is a tile', await ev(`[...document.querySelectorAll('.hv-tile')].some(e => /Stretch/.test(e.textContent))`));
      ok('today view: the rest is coming up', await ev(`[...document.querySelectorAll('.hv-later li')].some(e => /Long walk/.test(e.textContent))`));
      await pick('mix'); await sleep(200);
      await shot(t, 'habits-mix');
      ok('mix view: heatmap, then tiles, then the week', await ev(`(() => { const m = document.querySelector('.hv-combo'); const k = [...m.children].map(e => e.className); return k[0].includes('hv-heatbox') && k[1].includes('hv-tiles') && k[2].includes('hv-mixweek'); })()`));
      ok('mix view: the heatmap is full width', await ev(`(() => { const b = document.querySelector('.hv-combo .hv-heatbox').getBoundingClientRect(), m = document.querySelector('.hv-combo').getBoundingClientRect(); return Math.abs(b.width - m.width) < 2; })()`));
      ok('mix view: what is done today is a tile', await ev(`[...document.querySelectorAll('.hv-combo .hv-tile')].some(e => /Stretch/.test(e.textContent))`));
      ok('mix view: seven days per row', await ev(`[...document.querySelectorAll('.hv-mixweek .hv-row')].every(r => r.querySelectorAll('.hb-cell').length === 7)`));
      const mcell = `[...document.querySelectorAll('.hv-mixweek .hv-row')].find(r=>/Stretch/.test(r.textContent)).querySelector('button.hb-cell:not(.today)')`;
      const mWas = await ev(`${mcell}.classList.contains('done')`);
      await ev(`${mcell}.click()`); await sleep(900);
      ok('mix view: a day ticks from the week', (await ev(`${mcell}.classList.contains('done')`)) === !mWas);
      await ev(`${mcell}.click()`); await sleep(900);
      await pick('week'); await sleep(200);
      const wcell = `[...document.querySelectorAll('.hv-week tr[data-hi]')].find(r=>/Stretch/.test(r.textContent)).querySelector('button.hb-cell:not(.today)')`;
      const wasDone = await ev(`${wcell}.classList.contains('done')`);
      await ev(`${wcell}.click()`); await sleep(900);
      ok('week view: a day ticks from the table', (await ev(`${wcell}.classList.contains('done')`)) === !wasDone);
      await ev(`${wcell}.click()`); await sleep(900);
      await t.goto(srv.url + '/#:habits'); await sleep(1500);
      ok('the chosen view is kept', (await ev(`document.querySelector('#habit-view-pick').value`)) === 'week' && (await ev(`!!document.querySelector('.hv-week')`)));
      await pick('cards'); await sleep(200);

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
      ok('phone: cards show', (await p.ev(`document.querySelectorAll('.habit-card').length`)) >= 1);
      ok('phone: nothing is wider than the screen', await p.ev(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.habit-card')].every(c=>c.getBoundingClientRect().right <= innerWidth + 1)`));
      for (const v of ['list', 'week', 'today', 'overview', 'mix']) {
        await p.ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`); await sleep(200);
        if (v === 'mix') await shot(p, 'habits-mix-phone');
        ok(`phone, ${v} view: fits the screen`, await p.ev(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('#habit-grid *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)`));
      }
      await p.ev(`(() => { const s = document.querySelector('#habit-view-pick'); s.value = 'cards'; s.dispatchEvent(new Event('change')); })()`);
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
