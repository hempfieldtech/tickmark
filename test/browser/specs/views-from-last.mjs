// Calendar and Habits open with what they showed last (public/view-cache.js): after a reload, with the
// server slow to answer, both draw their last list at once; the answer leaves the page alone when
// nothing changed, and redraws it when something did.
import { cdpOnly, ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  if (cdpOnly('views-from-last')) return;
  const T = day(0);
  const srv = await startServer({ notes: { 'Routine.md': `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${T}\n- [ ] Call the bank 📅 ${T}\n` } });
  const br = await startBrowser();
  let slow = 0; // ms to hold /api/habits and /api/tasks/all
  const t = await tab(br, { onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    await sleep(slow);
    api.send('Fetch.continueRequest', { requestId: d.params.requestId });
  } });
  const { ev } = t;
  const habitRows = () => ev(`[...document.querySelectorAll('#habit-grid [data-hi] .hb-title')].map(a=>a.textContent).join(',')`);
  const chips = () => ev(`[...document.querySelectorAll('#cal-grid .cal-task')].map(c=>c.title.split('\\n')[0]).sort().join(',')`);
  const watch = (sel) => ev(`(() => { window.__muts = 0; window.__mo?.disconnect(); window.__ml = []; window.__mo = new MutationObserver((l) => { window.__muts += l.length; for (const m of l) window.__ml.push(m.type + ' ' + (m.target.className || m.target.nodeName) + ' ' + (m.attributeName || '')); }); window.__mo.observe(document.querySelector('${sel}'), { childList: true, subtree: true, attributes: true }); })()`);
  try {
    await t.send('Network.setBypassServiceWorker', { bypass: true });
    await t.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/habits' }, { urlPattern: '*/api/tasks/all' }] });
    await t.goto(srv.url + '/');
    // First visit: nothing kept yet, so both wait for the server.
    await ev(`document.querySelector('#btn-habits').click()`);
    await waitFor(async () => (await habitRows()) === 'Stretch', 8000).catch(() => {});
    ok('Habits loads on the first visit', (await habitRows()) === 'Stretch', await habitRows());
    await ev(`document.querySelector('#btn-calendar').click()`);
    await waitFor(async () => (await chips()).includes('Call the bank'), 8000).catch(() => {});
    ok('the Calendar loads on the first visit', (await chips()) === 'Call the bank,Stretch', await chips());
    ok('a copy is kept per person', await ev(`Object.keys(localStorage).some(k => k.endsWith('viewCache:habits')) && Object.keys(localStorage).some(k => k.endsWith('viewCache:calendar'))`));

    // Reload with a slow server: both draw their last list before the answer.
    slow = 2000;
    await t.goto(srv.url + '/');
    await ev(`document.querySelector('#btn-habits').click()`);
    await sleep(300);
    ok('Habits shows its last list at once', (await habitRows()) === 'Stretch', await habitRows());
    await watch('#habit-grid');
    await sleep(2500);
    ok('the same answer leaves Habits alone', (await ev('window.__muts')) === 0, JSON.stringify(await ev('window.__ml')));

    await ev(`document.querySelector('#btn-calendar').click()`);
    await sleep(300);
    ok('the Calendar shows its last tasks at once', (await chips()) === 'Call the bank,Stretch', await chips());
    await watch('#cal-grid');
    await sleep(2500);
    ok('the same answer leaves the Calendar alone', (await ev('window.__muts')) === 0, String(await ev('window.__muts')));

    // Something changed while the app was closed: the old copy shows first, then the server's answer.
    srv.write('Routine.md', srv.read('Routine.md') + `- [ ] Water plants 📅 ${T}\n- [ ] Read 🔁 every day 📅 ${T}\n`);
    await t.goto(srv.url + '/');
    await ev(`document.querySelector('#btn-calendar').click()`);
    await sleep(300);
    ok('the Calendar starts from the old copy', (await chips()) === 'Call the bank,Stretch', await chips());
    await waitFor(async () => (await chips()).includes('Water plants'), 6000).catch(() => {});
    ok('then shows what changed', (await chips()) === 'Call the bank,Read,Stretch,Water plants', await chips());
    await ev(`document.querySelector('#btn-habits').click()`);
    await sleep(300);
    ok('Habits starts from the old copy', (await habitRows()) === 'Stretch', await habitRows());
    await waitFor(async () => (await habitRows()).includes('Read'), 6000).catch(() => {});
    ok('then shows the new habit', (await habitRows()) === 'Read,Stretch', await habitRows());

    // Done still works on a list drawn from the copy, and the reload after it redraws.
    slow = 0;
    ok('the Done button is there', await ev(`!![...document.querySelectorAll('#habit-grid [data-ti], #habit-grid [data-hi]')].find(e=>e.textContent.includes('Read') && e.querySelector('.hb-done'))`));
    await ev(`[...document.querySelectorAll('#habit-grid [data-ti], #habit-grid [data-hi]')].find(e=>e.textContent.includes('Read') && e.querySelector('.hb-done')).querySelector('.hb-done').click()`);
    await waitFor(async () => !srv.read('Routine.md').includes(`Read 🔁 every day 📅 ${T}`), 6000).catch(() => {});
    ok('Done moves the habit on', !srv.read('Routine.md').includes(`Read 🔁 every day 📅 ${T}`), srv.read('Routine.md'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally {
    await t.close(); await br.stop(); await srv.stop();
  }
}
