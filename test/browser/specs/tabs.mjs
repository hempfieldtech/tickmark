// Tabs (Settings → Features → Editor → Tabs, per device): opening a note replaces the current tab unless it has
// typed changes (then a new tab); a middle-click opens a new tab; switching never asks and keeps what
// was typed; closing a tab with typed changes asks Save / Discard / Keep editing; the tabs come back
// after a reload, follow a rename, the Calendar stays outside them, and a tab can be dragged elsewhere in the row.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Alpha.md': '# Alpha\n', 'Beta.md': '# Beta\n', 'Gamma.md': '# Gamma\n\nline\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const tabs = () => ev(`[...document.querySelectorAll('#tabbar .tab')].map(x=>x.dataset.path.replace('.md','')+(x.classList.contains('on')?'*':'')+(x.querySelector('.tab-dot')?'~':'')).join(',')`);
  const title = () => ev(`document.title.split(' · ')[0]`);
  const dlgOpen = () => ev(`document.querySelector('#dlg-confirm').open`);
  const clickTab = async (name) => { await ev(`document.querySelector('#tabbar .tab[data-path="${name}.md"] .tab-name').click()`); await sleep(900); };
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Alpha');
    ok('no tab row while tabs are off', await ev(`document.querySelector('#tabbar').hidden`));
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(400);
    await ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(300);
    await ev(`document.querySelector('#opt-tabs').click()`); await sleep(200);
    await ev(`document.querySelector('#dlg-settings').close()`); await sleep(300);
    ok('turning tabs on gives the open note a tab', (await tabs()) === 'Alpha*', await tabs());

    await t.openNote('Beta');
    ok('opening a note replaces the current tab', (await tabs()) === 'Beta*', await tabs());
    await ev(`document.querySelector('#tree .t-row[data-path="Gamma.md"]').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,button:1}))`); await sleep(900);
    ok('a middle-click opens a new tab', (await tabs()) === 'Beta,Gamma*', await tabs());

    await t.view('edit');
    await ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`);
    await t.type('typed here'); await sleep(300);
    ok('typing marks the tab', (await tabs()) === 'Beta,Gamma*~', await tabs());
    const caret = await ev(`document.querySelector('#editor').selectionStart`);
    await t.openNote('Alpha');
    ok('opening a note from a tab with typed changes: a new tab, no question', !(await dlgOpen()) && (await tabs()) === 'Beta,Gamma~,Alpha*', await tabs());

    await clickTab('Gamma');
    ok('switching back keeps the typing', /typed here/.test(await ev(`document.querySelector('#editor').value`)) && (await title()) === 'Gamma');
    ok('…and the cursor where it was', (await ev(`document.querySelector('#editor').selectionStart`)) === caret);
    await clickTab('Beta');
    ok('switching tabs never asks', !(await dlgOpen()) && (await title()) === 'Beta');

    await clickTab('Gamma');
    await ev(`document.querySelector('#tabbar .tab[data-path="Gamma.md"] .tab-x').click()`); await sleep(400);
    ok('closing a tab with typed changes asks', await dlgOpen());
    await ev(`[...document.querySelectorAll('#dlg-confirm button')].find(b=>b.textContent==='Discard').click()`); await sleep(1500);
    ok('Discard closes it and opens the next tab', (await tabs()) === 'Beta,Alpha*' && (await title()) === 'Alpha', await tabs());
    ok('…and takes the typing out of the note', !/typed here/.test(srv.read('Gamma.md')), srv.read('Gamma.md'));

    await ev(`document.querySelector('#tabbar .tab[data-path="Beta.md"]').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,button:1}))`); await sleep(600);
    ok('a middle-click on a tab closes it', (await tabs()) === 'Alpha*', await tabs());
    await ev(`document.querySelector('#tree .t-row[data-path="Beta.md"]').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,button:1}))`); await sleep(900);

    await t.goto(srv.url + '/?again'); await sleep(800);
    ok('the tabs come back after a reload', (await tabs()).replace('*', '') === 'Alpha,Beta', await tabs());

    await t.openNote('Beta');
    await ev(`(()=>{const i=document.querySelector('#title');i.value='Bravo';i.dispatchEvent(new Event('blur'))})()`); await sleep(1500);
    ok('a renamed note keeps its tab', (await tabs()) === 'Alpha,Bravo*', await tabs());

    await ev(`document.querySelector('#btn-calendar').click()`); await sleep(800);
    ok('the Calendar stays outside the tabs', !(await dlgOpen()) && (await tabs()) === 'Alpha,Bravo', await tabs());
    await clickTab('Alpha');
    ok('a tab opens its note from the Calendar', (await title()) === 'Alpha' && (await tabs()) === 'Alpha*,Bravo');

    // Drag a tab: dropped on the right half of another tab it goes after it, on the left half before it.
    await ev(`document.querySelector('#tree .t-row[data-path="Gamma.md"]').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,button:1}))`); await sleep(900);
    const drag = (from, to, side) => ev(`(()=>{const q=(n)=>document.querySelector('#tabbar .tab[data-path="'+n+'.md"]');const src=q('${from}'),dst=q('${to}'),r=dst.getBoundingClientRect(),dt=new DataTransfer();
      const x=${side === 'after' ? 'r.right-4' : 'r.left+4'},y=r.top+r.height/2;
      src.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
      dst.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt,clientX:x,clientY:y}));
      const mark=dst.classList.contains('drop-${side}');
      dst.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,clientX:x,clientY:y}));
      src.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}));return mark})()`);
    ok('a middle-clicked note opens next to the current tab', (await tabs()) === 'Alpha,Gamma*,Bravo', await tabs());
    ok('dragging a tab shows where it will go', await drag('Alpha', 'Bravo', 'after'));
    ok('…and drops it there', (await tabs()) === 'Gamma*,Bravo,Alpha', await tabs());
    await drag('Bravo', 'Gamma', 'before');
    ok('a tab dropped on the left half goes before', (await tabs()) === 'Bravo,Gamma*,Alpha', await tabs());
    ok('no drop line left behind', !(await ev(`document.querySelector('#tabbar .drop-before,#tabbar .drop-after,#tabbar .dragging')`)));
    await t.goto(srv.url + '/?order'); await sleep(800);
    ok('the new order comes back after a reload', (await tabs()).replace('*', '') === 'Bravo,Gamma,Alpha', await tabs());
    ok('no page errors', !t.errors.length, t.errors.join('\n'));

    // A phone (same browser, so the same device setting): no tab row, and leaving asks as before.
    const p = await tab(br, { width: 390, height: 800, mobile: true });
    try {
      await p.goto(srv.url + '/?phone'); await sleep(600);
      await p.ev(`localStorage.setItem(Object.keys(localStorage).find(k=>k.endsWith(':tabs'))||'tickmark:tabs','true')`);
      await p.goto(srv.url + '/?phone2'); await sleep(600);
      await p.openNote('Alpha');
      ok('phones show no tab row', await p.ev(`getComputedStyle(document.querySelector('#tabbar')).display === 'none'`));
      await p.view('edit');
      await p.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`);
      await p.type('phone words'); await sleep(300);
      await p.openNote('Bravo');
      ok('…and leaving a typed-in note asks there, as without tabs', await p.ev(`document.querySelector('#dlg-confirm').open`));
      ok('no page errors on the phone', !p.errors.length, p.errors.join('\n'));
    } finally { await p.close(); }
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
