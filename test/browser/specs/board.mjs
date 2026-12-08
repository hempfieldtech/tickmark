// Board columns (0.26.0) and the card editor's Repeats.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Board.md': '---\nkanban: true\n---\n- [ ] Write the plan #task 🔺 📅 2026-12-03 ^tplan001\n- [/] Fix login #task ^tlogin01\n- [ ] Buy milk\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await t.openNote('Board'); await t.view('read');
    const file = () => srv.read('Board.md');
    const cols = () => ev(`[...document.querySelectorAll('#preview .kb-board > .kb-col')].map(c=>c.querySelector('.kb-col-name').textContent)`);
    const inCol = (name) => ev(`[...[...document.querySelectorAll('#preview .kb-col')].find(c=>c.querySelector('.kb-col-name').textContent===${JSON.stringify(name)})?.querySelectorAll('.kb-title')||[]].map(t=>t.textContent)`);
    const menu = async (label) => { await ev(`[...document.querySelectorAll('#menu button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`); await sleep(300); };
    const colMenu = async (name) => { await ev(`[...document.querySelectorAll('#preview button.kb-col-name')].find(b=>b.textContent===${JSON.stringify(name)}).click()`); await sleep(200); };
    const cardMenu = async (title) => { await ev(`[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith(${JSON.stringify(title)})).querySelector('.kb-more').click()`); await sleep(200); };
    const openCard = async (title) => { await ev(`[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith(${JSON.stringify(title)})).click()`); await sleep(400); };
    const set = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`);

    ok('a board starts with the four state columns', JSON.stringify(await cols()) === '["To do","In progress","Done","Cancelled"]');
    await colMenu('In progress'); await menu('Add a column after this…');
    await set('#kbcol-name', 'Needs review');
    ok('a new column\'s tag follows its name', (await ev(`document.querySelector('#kbcol-tag').value`)) === 'needs-review');
    await set('#kbcol-tag', 'review');
    await ev(`document.querySelector('#kbcol-color .ev-sw[title="Yellow"]').click()`);
    await ev(`document.querySelector('#kbcol-form').requestSubmit()`);
    await waitFor(async () => file().includes('Needs review') && (await cols()).length === 5, 5000).catch(() => {});
    ok('adding a column writes kanban-columns', file().includes('  - "Needs review | doing | review | #c9a227"'));
    ok('it shows after In progress, coloured', JSON.stringify(await cols()) === '["To do","In progress","Needs review","Done","Cancelled"]' &&
      await ev(`[...document.querySelectorAll('#preview .kb-col')][2].classList.contains('kb-colored')`));
    ok('a card\'s ⋯ says Options', (await ev(`document.querySelector('#preview .kb-card .kb-more').title`)) === 'Options');
    await cardMenu('Buy milk');
    const labels = await ev(`[...document.querySelectorAll('#menu button')].map(b => b.textContent)`);
    ok('its menu names the columns without "Move to"', labels.includes('Needs review') && !labels.some((l) => /^Move to/.test(l)), JSON.stringify(labels));
    await menu('Needs review'); await sleep(500);
    ok('a to-do card moved there becomes in progress with the tag', /^- \[\/\] Buy milk #review$/m.test(file()));
    await cardMenu('Fix login'); await menu('Needs review'); await sleep(500);
    ok('both cards are in that column', JSON.stringify((await inCol('Needs review')).map((x) => x.split(' #')[0])) === '["Fix login","Buy milk"]');
    await cardMenu('Fix login'); await menu('Done'); await sleep(500);
    ok('moving on to Done takes the tag off and completes it', /^- \[x\] Fix login #task ✅ \d{4}-\d\d-\d\d \^tlogin01$/m.test(file()));
    await colMenu('To do'); await menu('Rename or colour…');
    ok('a plain column can\'t change its state or tag', await ev(`document.querySelector('#kbcol-state').disabled && document.querySelector('#kbcol-tag-row').hidden`));
    await set('#kbcol-name', 'Backlog'); await ev(`document.querySelector('#kbcol-color .ev-sw[title="Blue"]').click()`);
    await ev(`document.querySelector('#kbcol-form').requestSubmit()`); await sleep(800);
    ok('renamed and coloured', (await cols())[0] === 'Backlog' && /Backlog \| todo \|\s*\| #3a6fd8/.test(file()));
    await colMenu('Needs review'); await menu('Move left'); await sleep(500);
    ok('a column moves left', JSON.stringify(await cols()) === '["Backlog","Needs review","In progress","Done","Cancelled"]');
    // Dragging a column's heading onto the right half of another column puts it after that one.
    await ev(`(()=>{
      const cols=[...document.querySelectorAll('#preview .kb-col')], by=(n)=>cols.find(c=>c.querySelector('.kb-col-name').textContent===n);
      const dt=new DataTransfer(), src=by('Needs review').querySelector('h6'), dst=by('Done'), r=dst.getBoundingClientRect();
      src.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
      const at={bubbles:true,cancelable:true,dataTransfer:dt,clientX:r.right-10,clientY:r.top+20};
      dst.dispatchEvent(new DragEvent('dragover',at)); dst.dispatchEvent(new DragEvent('drop',at));
    })()`); await sleep(900);
    ok('dragging a column heading reorders the columns', JSON.stringify(await cols()) === '["Backlog","In progress","Done","Needs review","Cancelled"]', JSON.stringify(await cols()));
    ok('the order is saved in the note', /  - In progress \| doing\n  - Done \| done\n  - "Needs review/.test(file()));
    await colMenu('Needs review'); await menu('Remove column');
    ok('removing a column with cards asks first', (await ev(`document.querySelector('#dlg-confirm').open && document.querySelector('#confirm-text').textContent`) || '').includes('move to In progress'));
    await ev(`document.querySelector('#confirm-ok').click()`); await sleep(800);
    ok('its cards are back in the plain column', JSON.stringify((await inCol('In progress')).map((x) => x.split(' #')[0])) === '["Buy milk"]');

    // Repeats in the card editor
    await openCard('Write the plan');
    ok('the card editor opens with Doesn\'t repeat', await ev(`document.querySelector('#dlg-card').open && document.querySelector('#card-repeat').value===''`));
    await set('#card-repeat', 'custom'); await set('#card-repeat-text', 'now and then');
    ok('a rule it can\'t read says so', (await ev(`document.querySelector('#card-repeat-hint').textContent`)).startsWith('Not a rule'));
    await ev(`document.querySelector('#card-form').requestSubmit()`); await sleep(300);
    ok('and Save is refused', await ev(`document.querySelector('#dlg-card').open`));
    await set('#card-repeat-text', 'every 2 weeks on monday, friday');
    ok('a rule it reads is described', (await ev(`document.querySelector('#card-repeat-hint').textContent`)) === 'Repeats every 2 weeks on Monday, Friday');
    await set('#card-repeat-done', 'done');
    await ev(`document.querySelector('#card-form').requestSubmit()`); await sleep(800);
    ok('Save writes the rule, keeping 🔺 and the id', file().includes('- [ ] Write the plan #task 🔺 🔁 every 2 weeks on Monday, Friday when done 📅 2026-12-03 ^tplan001'));
    await openCard('Write the plan');
    ok('reopened: Custom, repeating from when it\'s done', JSON.stringify(await ev(`[document.querySelector('#card-repeat').value, document.querySelector('#card-repeat-text').value, document.querySelector('#card-repeat-done').value]`)) === '["custom","every 2 weeks on Monday, Friday","done"]');
    await set('#card-repeat', ''); await ev(`document.querySelector('#card-form').requestSubmit()`); await sleep(800);
    ok('Doesn\'t repeat removes the rule', file().includes('- [ ] Write the plan #task 🔺 📅 2026-12-03 ^tplan001'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
