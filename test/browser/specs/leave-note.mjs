// Leaving a note you typed in asks Save / Discard / Keep editing. Typing still saves as you pause, so
// Discard puts back the note as it was before the typing (merged on the server, so a change made
// elsewhere meanwhile stays). Ticks and other clicks aren't typing: they never ask.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Alpha.md': '# Alpha\n\n- [ ] One\n', 'Beta.md': '# Beta\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const title = () => ev(`document.title.split(' · ')[0]`);
  const dlgOpen = () => ev(`document.querySelector('#dlg-confirm').open`);
  const choose = async (label) => { await ev(`[...document.querySelectorAll('#dlg-confirm button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`); await sleep(1200); };
  const disk = (p) => ev(`fetch('/api/file?path=${p}').then(r=>r.json()).then(f=>f.content)`);
  const typeAtEnd = async (text) => { await ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`); await t.type(text); await sleep(200); };
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Alpha'); await t.view('edit');
    await typeAtEnd('half a thought');
    await t.openNote('Beta');
    ok('leaving after typing asks', await dlgOpen());
    ok('…with Save, Discard and Keep editing', (await ev(`[...document.querySelectorAll('#dlg-confirm button')].filter(b=>!b.hidden).map(b=>b.textContent).join(',')`)) === 'Keep editing,Discard,Save');
    await choose('Keep editing');
    ok('Keep editing stays on the note', (await title()) === 'Alpha' && /half a thought/.test(await ev(`document.querySelector('#editor').value`)));

    // Meanwhile someone else changes the note: Discard must keep their change.
    await ev(`fetch('/api/file?path=Alpha.md').then(r=>r.json()).then(f=>fetch('/api/file?path=Alpha.md',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:f.content.replace('# Alpha','# Alpha (renamed elsewhere)'),baseContent:f.content})}))`);
    await sleep(1500);
    await t.openNote('Beta');
    ok('asks again', await dlgOpen());
    await choose('Discard');
    ok('Discard goes on to the other note', (await title()) === 'Beta');
    const a = await disk('Alpha.md');
    ok('Discard takes the typing back out', !/half a thought/.test(a), JSON.stringify(a));
    ok('…but keeps the change made elsewhere', /renamed elsewhere/.test(a), JSON.stringify(a));

    await t.openNote('Alpha'); await t.view('edit');
    await typeAtEnd('keep this');
    await t.openNote('Beta');
    await choose('Save');
    ok('Save goes on', (await title()) === 'Beta');
    ok('…and keeps the typing', /keep this/.test(await disk('Alpha.md')));

    await t.openNote('Alpha'); await t.view('read');
    await ev(`document.querySelector('#preview .task-cb').click()`); await sleep(800);
    await t.openNote('Beta');
    ok('a tick in Preview never asks', !(await dlgOpen()) && (await title()) === 'Beta');

    await t.openNote('Alpha'); await t.view('edit');
    await typeAtEnd(' and more');
    await ev(`document.querySelector('#btn-save').click()`); await sleep(1200);
    await t.openNote('Beta');
    ok('after pressing Save, leaving doesn\'t ask', !(await dlgOpen()) && (await title()) === 'Beta');

    await t.openNote('Alpha'); await t.view('edit');
    await typeAtEnd('x');
    await ev(`document.querySelector('#btn-calendar').click()`); await sleep(800);
    ok('opening the Calendar asks too', await dlgOpen());
    await choose('Discard');
    ok('…and Discard there opens the Calendar', await ev(`!document.querySelector('#cal-view').hidden`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
