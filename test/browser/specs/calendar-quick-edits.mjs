// Two Calendar changes to one note, the second made before the first is saved, both stay (the second
// used to start from the same old copy and drop the first, with a false Offline notice). And Remove
// refuses when the item was changed elsewhere meanwhile, instead of deleting the changed one.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const SLOW = `(() => { if (window.__slow) return; window.__slow = 1; window.__delay = 0;
  const f = window.fetch.bind(window);
  window.fetch = (u, o = {}) => { const d = window.__delay; return d ? new Promise((r) => setTimeout(r, d)).then(() => f(u, o)) : f(u, o); };
})()`;

export default async function () {
  const now = new Date(), tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  const today = ymd(now), tmw = ymd(tomorrow);
  const srv = await startServer({ notes: { 'Dated.md': `# Dated\n\n- [ ] Pay rent 📅 ${today}\n- [ ] Water plants 📅 ${today}\n- [ ] Old thing 📅 ${today}\n` } });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  const menuOn = (title, item) => ev(`(() => { const c = [...document.querySelectorAll('#cal-grid .cal-task')].find((x) => ${title}.test(x.textContent)); const r = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 }));
      [...document.querySelectorAll('#menu button')].find((x) => x.textContent === ${JSON.stringify(item)}).click(); })()`);
  try {
    await t.goto(srv.url + '/#:calendar');
    await ev(SLOW);
    await waitFor(() => ev(`document.querySelectorAll('#cal-grid .cal-task').length === 3`), 8000);
    await ev(`window.__toasts = []; new MutationObserver(() => { const x = document.querySelector('#toast'); if (x.classList.contains('show')) window.__toasts.push(x.innerText); }).observe(document.querySelector('#toast'), { childList: true, attributes: true })`);
    await ev(`window.__delay = 400`);
    await menuOn('/Pay rent/', 'Due tomorrow');
    await sleep(60);
    await menuOn('/Water plants/', 'Due tomorrow');
    await waitFor(() => srv.read('Dated.md').includes(`Water plants 📅 ${tmw}`) && srv.read('Dated.md').includes(`Pay rent 📅 ${tmw}`), 8000).catch(() => {});
    const note = srv.read('Dated.md');
    ok('two quick changes to one note: both are saved', note.includes(`Pay rent 📅 ${tmw}`) && note.includes(`Water plants 📅 ${tmw}`), note);
    ok('...and no Offline notice', !(await ev(`window.__toasts.some((s) => /Offline/.test(s))`)), JSON.stringify(await ev('window.__toasts')));

    // Remove, right after the item's line was renamed elsewhere (as a sync or another device would).
    await ev(`window.__delay = 0`);
    await sleep(1500);
    srv.write('Dated.md', srv.read('Dated.md').replace('Old thing', 'Something else'));
    await menuOn('/Old thing/', 'Remove');
    await sleep(1200);
    ok('Remove of an item changed meanwhile: the note keeps it', srv.read('Dated.md').includes('Something else'), srv.read('Dated.md'));
    ok('...and says it changed', await ev(`window.__toasts.some((s) => /changed meanwhile/.test(s))`), JSON.stringify(await ev('window.__toasts')));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
