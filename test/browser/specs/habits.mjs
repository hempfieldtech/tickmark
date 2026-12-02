// Habits (sidebar → Habits): repeating tasks as cards with streaks; Done checks the task in its note
// (it moves on to its next date and the streak grows); grid days tick and untick by hand; a habit can
// be hidden; it fits a phone. TICKMARK_SHOTS=<dir> also saves screenshots (Chromium only).
import fs from 'node:fs';
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const T = day(0);
  const note = `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${T}\n- [ ] Long walk 🔁 every week 📅 ${day(3)}\n- [ ] Call the bank 📅 ${T}\n`;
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
      ok('the summary counts what is due today', /Today 0 of 1/.test(await ev(`document.querySelector('#habit-summary').textContent`)));
      await shot(t, 'habits-before');

      // Done: checks the task in its note, which moves it on to tomorrow.
      await ev(`${stretch}.querySelector('.hb-done').click()`);
      await waitFor(() => srv.read('Routine.md').includes(`Stretch 🔁 every day 📅 ${day(1)}`), 8000).catch(() => {});
      ok('Done moved the task on in its note', srv.read('Routine.md').includes(`- [ ] Stretch 🔁 every day 📅 ${day(1)}`), srv.read('Routine.md'));
      await waitFor(async () => (await ev(`${stretch}?.querySelector('.hb-streak b').textContent`)) === '4', 8000).catch(() => {});
      ok('the streak grew to 4', (await ev(`${stretch}.querySelector('.hb-streak b').textContent`)) === '4');
      ok('the card says done today', /Done today/.test(await ev(`${stretch}.querySelector('.hb-state').textContent`)));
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
