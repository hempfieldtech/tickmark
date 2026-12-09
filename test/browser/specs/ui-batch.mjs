// Small UI fixes: the Calendar's New button is just + on phones (in line with its filters), the
// Calendar/Habits tooltips, a board's Add box lets go on a tap outside it, a checkbox's state menu
// (no stray tick after it opens, and a held finger opens it), and Settings' Save bar sits flush at
// the bottom with nothing showing under it.
import { ok, sleep, startServer, startBrowser, tab, tapOn } from '../lib.mjs';

export default async function () {
  const accounts = Array.from({ length: 4 }, (_, i) => ({ id: 'a' + i, name: 'Acct ' + i, url: 'http://127.0.0.1:9/dav' + i + '/', tag: 'task' + i }));
  const srv = await startServer({
    notes: {
      'Board.md': '---\nkanban: true\n---\n- [ ] Write the plan\n- [ ] Buy milk\n',
      'List.md': '# List\n\n- [ ] Alpha\n- [ ] Beta\n',
    },
    config: { accounts },
  });
  const br = await startBrowser();
  try {
    // ---- desktop
    let t = await tab(br, { width: 1300, height: 850 });
    let { ev } = t;
    await t.goto(srv.url + '/'); await sleep(800);
    const tips = await ev(`[document.querySelector('#btn-calendar').title, document.querySelector('#btn-habits').title]`);
    ok('Calendar and Habits links have no tooltip (their labels say it)', tips.every((s) => !s), tips.join(' | '));
    await t.goto(srv.url + '/#:calendar'); await sleep(1200);
    ok('desktop: the New button reads + New', (await ev(`document.querySelector('#cal-new').innerText.trim()`)) === '+ New');

    // Settings, CalDAV accounts, scrolled half way: the Save bar ends at the bottom of the scroll box.
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(600);
    await ev(`document.querySelector('#set-nav [data-sec="caldav"]').click()`); await sleep(500);
    const footGap = () => ev(`(()=>{const f=document.querySelector('#settings-form');f.scrollTop=Math.round((f.scrollHeight-f.clientHeight)/2);const b=f.getBoundingClientRect(),r=f.querySelector(':scope > .set-foot').getBoundingClientRect();return Math.round(b.top+f.clientTop+f.clientHeight-r.bottom)})()`);
    let gap = await footGap();
    ok('desktop: nothing shows under the Save bar while scrolling', Math.abs(gap) <= 1, gap);
    await ev(`document.querySelector('#dlg-settings [data-close]')?.click()`); await sleep(300);

    // Checkbox menu: right-click opens it; a click arriving right after (Safari's Control-click) doesn't tick.
    await t.goto(srv.url + '/'); await t.openNote('List'); await t.view('preview');
    const cbAt = (i) => ev(`(()=>{const b=document.querySelectorAll('#preview input.task-cb')[${i}].getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`);
    let [x, y] = await cbAt(0);
    if (t.page) await t.page.mouse.click(x, y, { button: 'right' });
    else {
      await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 });
      await t.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
    }
    await sleep(300);
    ok('right-click on a checkbox opens the state menu', await ev(`!document.querySelector('#menu').hidden && /In progress/.test(document.querySelector('#menu').textContent)`));
    await ev(`document.querySelectorAll('#preview input.task-cb')[0].dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,ctrlKey:true}))`);
    await sleep(1200);
    ok('a click right after the menu opened does not tick the box', srv.read('List.md').includes('- [ ] Alpha'), srv.read('List.md'));
    await ev(`[...document.querySelectorAll('#menu button')].find(b=>/In progress/.test(b.textContent)).click()`); await sleep(1500);
    ok('picking In progress sets [/]', srv.read('List.md').includes('- [/] Alpha'), srv.read('List.md'));
    ok('no page errors (desktop)', !t.errors.length, t.errors.join('\n'));
    await t.close();

    // ---- phone
    t = await tab(br, { width: 390, height: 844, mobile: true });
    ({ ev } = t);
    await t.goto(srv.url + '/#:calendar'); await sleep(1200);
    const nb = await ev(`(()=>{const b=document.querySelector('#cal-new'),f=document.querySelector('#cal-note');const r=b.getBoundingClientRect(),q=f.getBoundingClientRect();return {text:b.innerText.trim(),label:b.getAttribute('aria-label'),top:r.top,bottom:r.bottom,ftop:q.top,fbottom:q.bottom}})()`);
    ok('phone: the New button is just +', nb.text === '+', JSON.stringify(nb));
    ok('phone: it keeps a name for screen readers', /New task or event/.test(nb.label || ''));
    ok('phone: it sits on the filters\' row', nb.top < nb.fbottom && nb.bottom > nb.ftop, JSON.stringify(nb));

    // Hold a checkbox: the state menu opens, and letting go doesn't tick it.
    await t.goto(srv.url + '/'); await t.openNote('List'); await t.view('preview');
    [x, y] = await cbAt(1);
    // A held finger needs raw touch events (Chromium only); Playwright can only tap.
    if (!t.page) {
      await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await sleep(700);
      ok('phone: holding a checkbox opens the state menu', await ev(`!document.querySelector('#menu').hidden && /Cancelled/.test(document.querySelector('#menu').textContent)`));
      await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(1200);
      ok('phone: letting go does not tick it', srv.read('List.md').includes('- [ ] Beta'), srv.read('List.md'));
      await ev(`document.querySelector('#menu').hidden = true`);
    }
    await tapOn(t, '#preview input.task-cb:not(:checked)'); await sleep(1500);
    ok('phone: a plain tap still ticks', /- \[x\] (Alpha|Beta)/.test(srv.read('List.md')), srv.read('List.md'));

    // Board Add box: a tap outside lets go of it (a synthetic pointerdown, as iOS keeps the focus on taps
    // that land on something that can't take focus); empty, it closes; with a draft, it stays.
    await t.openNote('Board'); await sleep(500);
    await tapOn(t, '#preview .kb-add'); await sleep(300);
    ok('phone: the Add box opens with focus', await ev(`document.activeElement?.closest?.('.kb-add-box') != null`));
    await t.type('Half typed'); await sleep(100);
    await ev(`document.querySelector('#preview .kb-col-name, #preview .kanban').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}))`); await sleep(400);
    ok('phone: a tap outside takes the focus off it', await ev(`!document.activeElement?.closest?.('.kb-add-box')`));
    ok('phone: with a draft, the box stays with its text', (await ev(`document.querySelector('.kb-add-box textarea')?.value`)) === 'Half typed');
    await ev(`(()=>{const a=document.querySelector('.kb-add-box textarea');a.focus();a.value='';a.dispatchEvent(new Event('input'))})()`);
    await ev(`document.querySelector('#preview .kanban').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}))`); await sleep(500);
    ok('phone: empty, it closes', await ev(`!document.querySelector('.kb-add-box')`));

    // Settings on a phone: Save bar flush at the bottom too.
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(600);
    await ev(`document.querySelector('#set-nav [data-sec="caldav"]').click()`); await sleep(500);
    gap = await footGap();
    ok('phone: nothing shows under the Save bar', Math.abs(gap) <= 1, gap);
    ok('no page errors (phone)', !t.errors.length, t.errors.join('\n'));
    await t.close();
  } finally { await br.stop(); await srv.stop(); }
}
