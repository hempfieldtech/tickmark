// File tree → Pin to top: a pinned note or folder sits above everything else in its folder (so a note
// like Inbox can go above the folders), with a pin mark; Unpin puts it back in name order. Pins are a
// synced pref (prefs.pinned), so they show on another device straight away and follow renames.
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
  const pins = () => t.ev(`fetch('/api/config').then(r=>r.json()).then(c=>c.prefs?.pinned ?? [])`);
  try {
    await t.goto(srv.url + '/'); await t2.goto(srv.url + '/'); await sleep(800);
    ok('folders first, then notes, by name', (await order()) === 'Work,Zoo,Alpha.md,Inbox.md', await order());

    ok('a note\'s menu offers Pin to top', (await menu('[data-path="Inbox.md"]', 'Pin to top')).includes('Pin to top'));
    ok('the pinned note goes above the folders', (await order()) === 'Inbox.md,Work,Zoo,Alpha.md', await order());
    ok('…with a pin mark', await t.ev(`!!document.querySelector('#tree [data-path="Inbox.md"] .t-pin')`));
    ok('saved as a synced pref', JSON.stringify(await pins()) === '["Inbox.md"]', JSON.stringify(await pins()));
    ok('another open tab shows it at once', (await order(t2)) === 'Inbox.md,Work,Zoo,Alpha.md', await order(t2));

    await menu('[data-folder="Zoo"]', 'Pin to top');
    ok('pinned folders come before pinned notes', (await order()) === 'Zoo,Inbox.md,Work,Alpha.md', await order());
    await t.goto(srv.url + '/'); await sleep(1000);
    ok('pins stay after a reload', (await order()) === 'Zoo,Inbox.md,Work,Alpha.md', await order());

    await t.ev(`fetch('/api/rename',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:'Inbox.md',to:'Box.md'})})`); await sleep(1200);
    ok('a renamed pinned note stays pinned', (await order()) === 'Zoo,Box.md,Work,Alpha.md', await order());

    ok('a pinned row\'s menu offers Unpin', (await menu('[data-path="Box.md"]', 'Unpin')).includes('Unpin'));
    ok('Unpin puts it back in name order', (await order()) === 'Zoo,Work,Alpha.md,Box.md', await order());
    ok('the pref follows', JSON.stringify(await pins()) === '["Zoo/"]', JSON.stringify(await pins()));
    ok('no page errors', !t.errors.length && !t2.errors.length, [...t.errors, ...t2.errors].join('\n'));
  } finally { await t.close(); await t2.close(); await br.stop(); await srv.stop(); }
}
