// Touch dragging where the browser has none (touch-drag.js, for Firefox for Android): hold a card, then
// move it to another column; a quick swipe still scrolls instead; the sidebar drags notes into folders.
// Forced on with localStorage tickmark:touchDrag=on, so it runs on every engine.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Board.md': '---\nkanban: true\n---\n- [ ] Buy milk\n- [ ] Call Sam\n',
    'Loose.md': '# Loose\n',
    'Archive/Old.md': '# Old\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, { width: 390, height: 844, mobile: true });
  const { ev } = t;
  const center = (expr) => ev(`(()=>{const e=${expr};if(!e)return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`);
  // Touch events made in the page (real ones go to the element the finger first touched).
  const touch = (type, [x, y]) => ev(`(()=>{
    if (${JSON.stringify(type)} === 'touchstart') window.__tt = document.elementFromPoint(${x}, ${y});
    const p = new Touch({ identifier: 1, target: window.__tt, clientX: ${x}, clientY: ${y} });
    const live = ${JSON.stringify(type)} === 'touchend' ? [] : [p];
    window.__tt.dispatchEvent(new TouchEvent(${JSON.stringify(type)}, { touches: live, targetTouches: live, changedTouches: [p], bubbles: true, cancelable: true }));
  })()`);
  const drag = async (from, to, { hold = 350, steps = 6 } = {}) => {
    await touch('touchstart', from); await sleep(hold);
    for (let i = 1; i <= steps; i++) { await touch('touchmove', [from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]); await sleep(30); }
    await touch('touchend', to); await sleep(800);
  };
  const card = (title) => `[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith(${JSON.stringify(title)}))`;
  const col = (name) => `[...document.querySelectorAll('#preview .kb-col')].find(c=>c.querySelector('.kb-col-name')?.textContent===${JSON.stringify(name)})`;
  try {
    await t.goto(srv.url + '/');
    if (!(await ev(`(()=>{try{new Touch({identifier:1,target:document.body});return true}catch{return false}})()`))) return console.log('SKIP touch-drag: this browser can\'t make Touch events in a page');
    await ev(`localStorage.setItem('tickmark:touchDrag', 'on')`);
    await t.goto(srv.url + '/');
    ok('touch dragging is on', await ev(`document.documentElement.classList.contains('touch-drag')`));

    await t.ev(`document.querySelector('#app').classList.add('sidebar-open')`); await t.openNote('Board'); await t.view('read');
    // At phone width the board scrolls sideways and Done starts off screen: dragging to the edge
    // scrolls the board until Done is under the finger.
    const from = await center(card('Buy milk'));
    await drag(from, [from[0] + 120, from[1]], { hold: 0, steps: 4 });
    ok('a quick swipe doesn\'t drag', /^- \[ \] Buy milk$/m.test(srv.read('Board.md')));

    const edge = [await ev(`(()=>{const b=document.querySelector('#preview .kb-board').getBoundingClientRect();return b.right-12})()`), from[1]];
    await touch('touchstart', from); await sleep(350);
    for (let i = 1; i <= 6; i++) { await touch('touchmove', [from[0] + (edge[0] - from[0]) * i / 6, from[1]]); await sleep(30); }
    const underFinger = `document.elementFromPoint(${edge[0]}, ${edge[1]})?.closest('.kb-col')?.querySelector('.kb-col-name')?.textContent`;
    let reached = false;
    for (const end = Date.now() + 5000; !reached && Date.now() < end;) { await touch('touchmove', edge); reached = (await ev(underFinger)) === 'Done'; }
    ok('holding at the edge scrolls the board to Done', reached);
    await touch('touchend', edge); await sleep(800);
    await waitFor(() => /^- \[x\] Buy milk/m.test(srv.read('Board.md')), 4000).catch(() => {});
    ok('hold, then move: the card goes to Done', /^- \[x\] Buy milk/m.test(srv.read('Board.md')), srv.read('Board.md'));
    ok('the dragged copy is gone afterwards', !(await ev(`document.querySelector('.touch-ghost')`)));

    await ev(`document.querySelector('#app').classList.add('sidebar-open')`); await sleep(400);
    const row = (name) => `[...document.querySelectorAll('#tree .t-row')].find(r=>r.textContent.trim()===${JSON.stringify(name)})`;
    await drag(await center(row('Loose')), await center(row('Archive')));
    await waitFor(async () => (await srv.api('GET', '/api/tree')).files?.some?.((f) => f.path === 'Archive/Loose.md'), 4000).catch(() => {});
    ok('a note dragged onto a folder in the sidebar moves there', (await ev(`fetch('/api/tree').then(r=>r.json()).then(j=>JSON.stringify(j))`)).includes('Archive/Loose.md'));

    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
