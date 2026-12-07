// A task's notes (plain lines indented under it: its description in the task app) show on their own
// lines under the task in the preview, not run on after its title.
import { ok, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Tasks.md': '# Tasks\n\n- [ ] Buy milk ^tabc123\n    Two litres\n    From the corner shop\n- [/] Paint fence\n    Blue, not green\n    - [ ] Buy paint\n- [ ] No notes here\n',
    'Holder.md': '# Holder\n\n![[Tasks]]\n',
    'Gap.md': '# Gap\n\n- [ ] First\n- [ ] Second #task 🔁 every week 📅 2026-12-09\n\n- [ ] Third after a blank line\n    Its note\n- [ ] Fourth\n',
    'Wrap.md': '# Wrap\n\n- [ ] A weekly task whose title and rule wrap on a phone 🔁 every week 📅 2026-12-09\n- [ ] Next task\n',
  },
  // An account that is never reached, so #task items get their sync mark (which once slid over a chip).
  config: { accounts: [{ id: 'a1', name: 'Test', url: 'http://127.0.0.1:9/', calendarUrl: 'http://127.0.0.1:9/c/', itemTags: ['task'], sectionTags: ['sync'] }] } });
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

    // A blank line between tasks makes Markdown wrap each item in a paragraph that starts with a line
    // break after the checkbox: that is not where the title ends.
    await t.openNote('Gap');
    await t.view('read');
    await waitFor(() => ev(`document.querySelectorAll('#preview li').length === 4`), 8000).catch(() => {});
    const gap = await ev(`[...document.querySelectorAll('#preview li')].map(li => ({ notes: li.querySelector('.item-notes')?.textContent.trim() || '', title: [...li.querySelector('p').childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim() }))`);
    ok('blank line: every title stays on its checkbox line', gap.map((g) => g.title).join('|') === 'First|Second|Third after a blank line|Fourth', JSON.stringify(gap));
    ok('the sync mark names the account; the synced box itself has no tooltip', await ev(`(() => { const m = document.querySelector('#preview .sync-mark'); const cb = document.querySelector('#preview input.task-cb.synced'); return !!m && m.title === 'Syncs with Test' && !!cb && !cb.title; })()`), await ev(`document.querySelector('#preview .sync-mark')?.title`));
    ok('blank line: the sync mark sits in its own place, not over a chip', await ev(`(() => { const m = [...document.querySelectorAll('#preview li')][1].querySelector('p > .sync-mark'); if (!m) return false; const a = m.getBoundingClientRect(), b = m.querySelector('svg').getBoundingClientRect(); return b.left >= a.left - 1 && b.right <= a.right + 1; })()`));
    ok('blank line: only real notes become notes', gap.map((g) => g.notes).join('|') === '||Its note|', JSON.stringify(gap));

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
