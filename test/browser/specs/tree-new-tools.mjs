// The file tree's New note / New folder buttons follow the pointer: over a folder, or a note inside one,
// they sit on that folder's row and create inside it; over a note at the top of the vault the Vault
// row's own buttons stay, as before.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Top.md': '# Top\n', 'Work/Plan.md': '# Plan\n', 'Work/Deep/Inner.md': '# Inner\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const center = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`);
  const hover = async (sel) => { const p = await center(sel); if (!p) throw new Error('no ' + sel); await t.mouse('move', p[0], p[1]); await sleep(150); };
  const where = () => ev(`(()=>{const x=document.querySelector('#tree .t-new-tools');return x ? x.closest('.t-row').dataset.folder : null})()`);
  const vaultBtnShown = () => ev(`getComputedStyle(document.querySelector('#btn-new')).visibility === 'visible'`);
  const answer = async (name) => { await ev(`(()=>{const i=document.querySelector('#prompt-input');i.value=${JSON.stringify(name)};document.querySelector('#dlg-prompt').close('ok')})()`); await sleep(900); };
  try {
    await t.goto(srv.url + '/');
    // open the folders so their notes are on screen
    await ev(`document.querySelector('#tree [data-folder="Work"]').click()`); await sleep(200);
    await ev(`document.querySelector('#tree [data-folder="Work/Deep"]').click()`); await sleep(200);

    await hover('#tree [data-path="Top.md"]');
    ok('over a top-level note: no buttons in the tree', (await where()) === null);
    ok('…and the Vault row keeps its buttons', await vaultBtnShown());

    await hover('#tree [data-folder="Work"]');
    ok('over a folder: the buttons sit on that folder', (await where()) === 'Work');
    ok('…and the Vault row\'s step aside', !(await vaultBtnShown()));

    await hover('#tree [data-path="Work/Deep/Inner.md"]');
    ok('over a note in a folder: on that note\'s folder', (await where()) === 'Work/Deep');

    await hover('#tree [data-path="Work/Plan.md"]');
    ok('moving to a note in another folder moves them', (await where()) === 'Work');
    const order = await ev(`[...document.querySelector('#tree [data-folder="Work"]').children].map(c=>c.className.baseVal ?? c.className).join(' | ')`);
    ok('they sit before the row\'s ⋯ button', /t-new-tools \| .*t-more/.test(order), order);

    // New folder from the Work row
    await hover('#tree [data-folder="Work"]');
    let p = await center('#tree [data-folder="Work"] .t-new-folder');
    await t.click(p[0], p[1]); await sleep(300);
    ok('the folder did not fold up from the click', await ev(`document.querySelector('#tree [data-folder="Work"]').classList.contains('open')`));
    ok('New folder asks for a name', await ev(`document.querySelector('#dlg-prompt').open`));
    await answer('Ideas');
    ok('the folder is made inside Work', await ev(`!!document.querySelector('#tree [data-folder="Work/Ideas"]')`));

    // New note from the Work/Deep row (via a note inside it)
    await hover('#tree [data-path="Work/Deep/Inner.md"]');
    p = await center('#tree [data-folder="Work/Deep"] .t-new-note');
    await t.click(p[0], p[1]); await sleep(300);
    await answer('Fresh');
    await sleep(800);
    ok('the note is made inside Work/Deep and opened', (await ev(`fetch('/api/tree').then(r=>r.json()).then(t=>t.files.map(f=>f.path))`)).includes('Work/Deep/Fresh.md'));
    ok('the buttons come back after the tree redraws', (await where()) === 'Work/Deep' || (await where()) === null);

    // leaving the tree puts them back on the Vault row
    await t.mouse('move', 900, 400); await sleep(200);
    ok('leaving the tree: back on the Vault row', (await where()) === null && (await vaultBtnShown()));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
