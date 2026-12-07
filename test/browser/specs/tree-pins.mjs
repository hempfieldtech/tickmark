// File tree → pin button: a pinned note or folder sits above everything else in its folder (so a note
// like Inbox can go above the folders). The pin button sits on the row next to the ⋯ (shown on hover, and
// always, filled, on a pinned row, where it unpins); the ⋯ menu only offers Pin on screens without hover.
// Pins are a synced pref (prefs.pinned), so they show on another device straight away and follow renames.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Alpha.md': '# Alpha\n', 'Inbox.md': '# Inbox\n', 'Work/Plan.md': '# Plan\n', 'Zoo/Lion.md': '# Lion\n' } });
  const br = await startBrowser();
  const t = await tab(br), t2 = await tab(br);
  const order = (tt = t) => tt.ev(`[...document.querySelectorAll('#tree > .t-row')].map(r=>r.dataset.folder ?? r.dataset.path).join(',')`);
  const menu = async (sel, label) => {
    await t.ev(`(()=>{const r=document.querySelector('#tree ${sel}');const b=r.getBoundingClientRect();
      r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+5,clientY:b.top+5}))})()`); await sleep(200);
    const labels = await t.ev(`[...document.querySelectorAll('#menu button')].map(b=>b.textContent.trim())`);
    if (label) { await t.ev(`[...document.querySelectorAll('#menu button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`); await sleep(900); }
    return labels;
  };
  const center = (sel) => t.ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`);
  const hover = async (sel) => { const p = await center(sel); await t.mouse('move', p[0], p[1]); await sleep(200); };
  const pinBtn = (sel) => `#tree ${sel} > .t-pin-btn`;
  const shown = (sel) => t.ev(`(()=>{const b=document.querySelector(${JSON.stringify(pinBtn(sel))});return !!b && getComputedStyle(b).opacity === '1' && getComputedStyle(b).display !== 'none'})()`);
  const clickPin = async (sel) => { await hover('#tree ' + sel); const p = await center(pinBtn(sel)); await t.click(p[0], p[1]); await sleep(900); };
  const pins = () => t.ev(`fetch('/api/config').then(r=>r.json()).then(c=>c.prefs?.pinned ?? [])`);
  try {
    await t.goto(srv.url + '/'); await t2.goto(srv.url + '/'); await sleep(800);
    ok('folders first, then notes, by name', (await order()) === 'Work,Zoo,Alpha.md,Inbox.md', await order());

    await t.mouse('move', 900, 400); await hover('#tree [data-path="Alpha.md"]'); // used with a mouse
    ok('the ⋯ menu no longer offers Pin to top', !(await menu('[data-path="Inbox.md"]')).some((l) => /Pin|Unpin/.test(l)));
    await t.ev(`document.querySelector('#menu').hidden = true`); await sleep(100);
    await t.mouse('move', 900, 400); await sleep(200);
    ok('the pin button is hidden until you hover the row', !(await shown('[data-path="Inbox.md"]')));
    await hover('#tree [data-path="Inbox.md"]');
    ok('…and shows on hover', await shown('[data-path="Inbox.md"]'));
    await clickPin('[data-path="Inbox.md"]');
    ok('clicking it did not open the note', !(await t.ev(`document.querySelector('#tree [data-path="Inbox.md"]').classList.contains('active')`)));
    ok('the pinned note goes above the folders', (await order()) === 'Inbox.md,Work,Zoo,Alpha.md', await order());
    await t.mouse('move', 900, 400); await sleep(200);
    ok('…and its pin stays shown without hover', await shown('[data-path="Inbox.md"]'));
    ok('…titled Unpin', (await t.ev(`document.querySelector(${JSON.stringify(pinBtn('[data-path="Inbox.md"]'))}).title`)) === 'Unpin');
    ok('saved as a synced pref', JSON.stringify(await pins()) === '["Inbox.md"]', JSON.stringify(await pins()));
    ok('another open tab shows it at once', (await order(t2)) === 'Inbox.md,Work,Zoo,Alpha.md', await order(t2));

    await clickPin('[data-folder="Zoo"]');
    ok('clicking a folder\'s pin did not open the folder', !(await t.ev(`document.querySelector('#tree [data-folder="Zoo"]').classList.contains('open')`)));
    await hover('#tree [data-folder="Work"]');
    const kids = await t.ev(`[...document.querySelector('#tree [data-folder="Work"]').children].map(c=>(c.className.baseVal ?? c.className)).join(' | ')`);
    ok('on a hovered folder: New note, New folder, pin, then ⋯ in one row', /t-new-tools \| .*t-pin-btn \| .*t-more/.test(kids), kids);
    ok('pinned folders come before pinned notes', (await order()) === 'Zoo,Inbox.md,Work,Alpha.md', await order());
    await t.goto(srv.url + '/'); await sleep(1000);
    ok('pins stay after a reload', (await order()) === 'Zoo,Inbox.md,Work,Alpha.md', await order());

    await t.ev(`fetch('/api/rename',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:'Inbox.md',to:'Box.md'})})`); await sleep(1200);
    ok('a renamed pinned note stays pinned', (await order()) === 'Zoo,Box.md,Work,Alpha.md', await order());

    await clickPin('[data-path="Box.md"]');
    ok('Unpin puts it back in name order', (await order()) === 'Zoo,Work,Alpha.md,Box.md', await order());
    ok('the pref follows', JSON.stringify(await pins()) === '["Zoo/"]', JSON.stringify(await pins()));

    // A phone (no hover): the button only shows on pinned rows, and the ⋯ menu offers Pin to top.
    const ph = await tab(br, { width: 390, height: 844, mobile: true });
    await ph.goto(srv.url + '/'); await ph.ev(`document.querySelector('#app').classList.add('sidebar-open')`); await sleep(500);
    const phShown = (sel) => ph.ev(`(()=>{const b=document.querySelector(${JSON.stringify(pinBtn(sel))});return !!b && getComputedStyle(b).display !== 'none'})()`);
    // A tap in the sidebar marks it as used by touch (first guessed from the screen).
    await ph.ev(`document.querySelector('#tree').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}))`);
    {
      ok('phone: a pinned row shows its pin', await phShown('[data-folder="Zoo"]'));
      ok('phone: other rows show none', !(await phShown('[data-path="Alpha.md"]')));
      const labels = await ph.ev(`(()=>{const r=document.querySelector('#tree [data-path="Alpha.md"]');const b=r.getBoundingClientRect();
        r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+5,clientY:b.top+5}));
        return [...document.querySelectorAll('#menu button')].map(b=>b.textContent.trim())})()`);
      ok('phone: the ⋯ menu offers Pin to top', labels.includes('Pin to top'), JSON.stringify(labels));
    }
    // Back on the computer: a mouse in the sidebar again shows the buttons on hover.
    await ph.ev(`document.querySelector('#tree').dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}))`);
    ok('after a mouse is used again, unpinned rows get their button back', await phShown('[data-path="Alpha.md"]'));
    ok('no page errors', !t.errors.length && !t2.errors.length && !ph.errors.length, [...t.errors, ...t2.errors, ...ph.errors].join('\n'));
    await ph.close();
  } finally { await t.close(); await t2.close(); await br.stop(); await srv.stop(); }
}
