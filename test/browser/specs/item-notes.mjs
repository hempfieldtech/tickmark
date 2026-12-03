// A task's notes (plain lines indented under it: its description in the task app) show on their own
// lines under the task in the preview, not run on after its title.
import { ok, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Tasks.md': '# Tasks\n\n- [ ] Buy milk ^tabc123\n    Two litres\n    From the corner shop\n- [/] Paint fence\n    Blue, not green\n    - [ ] Buy paint\n- [ ] No notes here\n',
    'Holder.md': '# Holder\n\n![[Tasks]]\n',
    'Wrap.md': '# Wrap\n\n- [ ] A weekly task whose title and rule wrap on a phone 🔁 every week 📅 2026-12-09\n- [ ] Next task\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Tasks');
    await t.view('read');
    await waitFor(() => ev(`!!document.querySelector('#preview .item-notes')`), 8000).catch(() => {});
    const notes = await ev(`[...document.querySelectorAll('#preview .item-notes')].map(n => n.textContent.trim())`);
    ok('each item with notes gets a notes block', notes.length === 2, JSON.stringify(notes));
    ok('the notes keep their own lines', notes[0] === 'Two litres\nFrom the corner shop', JSON.stringify(notes[0]));
    ok('an in-progress item gets one too', notes[1] === 'Blue, not green', JSON.stringify(notes[1]));
    const sep = await ev(`(() => { const n = document.querySelector('#preview .item-notes'); const cb = n.closest('li').querySelector('input'); return n.getBoundingClientRect().top >= cb.getBoundingClientRect().bottom - 1; })()`);
    ok('the notes sit below the title, not beside it', sep);
    ok('the title line has no notes text', await ev(`(() => { const li = document.querySelector('#preview .item-notes').closest('li'); return !/Two litres/.test([...li.childNodes].filter(n => !n.classList?.contains('item-notes')).map(n => n.textContent).join('')); })()`));
    ok('the sub-item stays a sub-item', await ev(`!!document.querySelector('#preview li .item-notes + ul li input')`));
    ok('an item without notes is untouched', await ev(`[...document.querySelectorAll('#preview li')].some(li => /No notes here/.test(li.textContent) && !li.querySelector('.item-notes'))`));
    // Ticking still works on an item with notes.
    await ev(`document.querySelector('#preview .item-notes').closest('li').querySelector('input').click()`);
    await waitFor(() => /- \[x\] Buy milk/.test(srv.read('Tasks.md')), 8000).catch(() => {});
    ok('ticking an item with notes edits the right line', /- \[x\] Buy milk.*\n {4}Two litres/.test(srv.read('Tasks.md')), srv.read('Tasks.md'));

    await t.openNote('Holder');
    await t.view('read');
    await waitFor(() => ev(`!!document.querySelector('#preview .embed .item-notes')`), 8000).catch(() => {});
    ok('embeds split notes too', await ev(`!!document.querySelector('#preview .embed .item-notes')`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); }

  // On a phone a long task wraps: the wrapped part starts under the title, not under the checkbox
  // (it looked like another item there).
  const p = await tab(br, { width: 360, height: 700, mobile: true });
  try {
    await p.goto(srv.url + '/');
    await p.openNote('Wrap');
    await p.view('read');
    await waitFor(() => p.ev(`!!document.querySelector('#preview li .due')`), 8000).catch(() => {});
    const r = await p.ev(`(() => { const li = document.querySelector('#preview li'), cb = li.querySelector('.task-cb'); const rg = document.createRange(); rg.setStartAfter(cb); rg.setEndAfter(li.lastChild);
      const rects = [...rg.getClientRects()].filter(x => x.width > 1); return { lines: new Set(rects.map(x => Math.round(x.top))).size, left: Math.min(...rects.map(x => x.left)), cb: cb.getBoundingClientRect().right }; })()`);
    ok('phone: the long task wraps', r.lines > 1, JSON.stringify(r));
    ok('phone: every wrapped line starts right of the checkbox', r.left >= r.cb, JSON.stringify(r));
  } finally { await p.close(); await br.stop(); await srv.stop(); }
}
