// The card editor closes on a click outside; with changes it asks Save / Discard / Keep editing.
// Also boards embedded in another note (their changes go to the board's own note).
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Board.md': '- [ ] Buy milk\n- [/] Fix login\n  - [ ] Check the logs\n',
    'Home.md': '# Home\n\n![[Board|kanban]]\n',
  } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await t.openNote('Home'); await t.view('read'); await sleep(800);
    const file = () => srv.read('Board.md');
    const isOpen = (id) => ev(`document.querySelector('${id}').open`);
    const openCard = async (title) => { await ev(`[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith(${JSON.stringify(title)})).click()`); await sleep(500); };
    ok('the embedded board shows the other note\'s cards', (await ev(`document.querySelectorAll('#preview .kanban-embed .kb-card').length`)) === 2);
    await ev(`document.querySelector('#preview .kb-sub').click()`); await sleep(1200);
    ok('ticking a sub-item on the embedded board changes that note', /  - \[x\] Check the logs ✅/.test(file()));
    await openCard('Buy milk');
    await t.click(8, 8); await sleep(400);
    ok('no changes: a click outside closes the editor', !(await isOpen('#dlg-card')) && !(await isOpen('#dlg-confirm')));
    await openCard('Buy milk');
    await ev(`document.querySelector('#card-title').value='Buy oat milk'`);
    await t.click(8, 8); await sleep(400);
    ok('with changes it asks', (await ev(`[...document.querySelectorAll('#dlg-confirm button')].filter(b=>!b.hidden).map(b=>b.textContent).join('|')`)) === 'Keep editing|Discard|Save');
    await ev(`document.querySelector('#confirm-cancel').click()`); await sleep(300);
    ok('Keep editing keeps the change open', (await isOpen('#dlg-card')) && (await ev(`document.querySelector('#card-title').value`)) === 'Buy oat milk');
    await t.click(8, 8); await sleep(300); await ev(`document.querySelector('#confirm-extra').click()`); await sleep(500);
    ok('Discard closes without saving', !(await isOpen('#dlg-card')) && !/oat/.test(file()));
    await openCard('Buy milk');
    await ev(`document.querySelector('#card-title').value='Buy oat milk'`);
    await t.click(8, 8); await sleep(300); await ev(`document.querySelector('#confirm-ok').click()`); await sleep(1200);
    ok('Save saves into the board\'s own note', !(await isOpen('#dlg-card')) && /^- \[ \] Buy oat milk$/m.test(file()));
    await openCard('Buy oat');
    const r = await ev(`(()=>{const b=document.querySelector('#card-title').getBoundingClientRect();return [b.x+10,b.y+5]})()`);
    await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r[0], y: r[1], button: 'left', clickCount: 1 });
    await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8, button: 'left' });
    await t.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 8, button: 'left', clickCount: 1 }); await sleep(300);
    ok('pressing inside and letting go outside keeps it open', await isOpen('#dlg-card'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
