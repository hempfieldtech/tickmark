// Writing tools (public/writing-tools.js): reading time and selection count in the bottom bar, the word
// count's box, and the "writing" add-on: outline (jump, step and drag sections, current section),
// word goal per note (bar + sidebar ring), daily notes (setup, template, arrows, Calendar day
// numbers), unlinked mentions (Link), writing stats, and everything gone when the add-on is off.
import fs from 'node:fs';
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

const STORY = `---
word-goal: 1000
word-goal-due: 2099-12-31
---
# Story

Once upon a time there was a fox. It ran fast!

## Chapter one

The fox met a crow.

## Chapter two

The crow flew away.

# Notes

Loose ends here.
`;

export default async function () {
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const srv = await startServer({ notes: {
    'Story.md': STORY,
    'Ideas.md': 'I should finish the story soon. Also [[Story]] is linked here.\n',
    'Templates/Daily.md': '# Day {{date}}\n\n- [ ] plan\n',
    'Journal/2026-01-01.md': '# old day\n',
  } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  const visible = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return !!e && !e.hidden && getComputedStyle(e).display!=='none' && e.getClientRects().length>0})()`);
  const editor = () => ev(`document.querySelector('#editor').value`);
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Story');
    await t.view('edit');

    // ---- bottom bar
    ok('reading time shows', /1 min read/.test(await text('#wc-read')), await text('#wc-read'));
    ok('word goal shows in the bar', /of 1,000 words · \d+ a day to/.test(await text('#wc-goal')), await text('#wc-goal'));
    ok('the sidebar has a ring beside Story', await ev(`!!document.querySelector('#tree .t-row[data-path="Story.md"] .wg-ring')`));
    ok('…and none beside Ideas', await ev(`!document.querySelector('#tree .t-row[data-path="Ideas.md"] .wg-ring')`));
    await ev(`(()=>{const e=document.querySelector('#editor');e.focus();const i=e.value.indexOf('Once upon a');e.setSelectionRange(i,i+'Once upon a'.length);document.dispatchEvent(new Event('selectionchange'))})()`);
    await sleep(200);
    ok('a selection shows its word count', (await text('#wc-sel')) === '3 words selected', await text('#wc-sel'));
    await ev(`(()=>{const e=document.querySelector('#editor');e.setSelectionRange(0,0);document.dispatchEvent(new Event('selectionchange'))})()`);
    await sleep(200);
    ok('no selection: hidden again', !(await visible('#wc-sel')));
    await ev(`document.querySelector('#wc-words').click()`); await sleep(200);
    const pop = await text('#wc-pop');
    ok('the word count opens a box with sentences and paragraphs', /Sentences\s*5/.test(pop) && /Paragraphs\s*4/.test(pop) && /Average sentence/.test(pop), pop);
    ok('…with Writing stats and the goal', /Writing stats/.test(pop) && /Change the word goal/.test(pop));
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(150);
    ok('Esc closes it', !(await visible('#wc-pop')));

    // ---- outline
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'O',code:'KeyO',ctrlKey:true,shiftKey:true,bubbles:true}))`); await sleep(300);
    ok('Ctrl+Shift+O opens the outline', await visible('#outline'));
    ok('it lists the four headings', (await ev(`[...document.querySelectorAll('#outline .ol-go')].map(b=>b.textContent).join('|')`)) === 'Story|Chapter one|Chapter two|Notes');
    ok('the outline is a column beside the editor', await ev(`(()=>{const o=document.querySelector('#outline').getBoundingClientRect(),e=document.querySelector('#editor').getBoundingClientRect();return o.left>=e.right-1 && o.width>150})()`));
    await ev(`document.querySelectorAll('#outline .ol-go')[2].click()`); await sleep(300);
    ok('a click puts the caret on that heading', await ev(`(()=>{const e=document.querySelector('#editor');return e.value.slice(e.selectionStart).startsWith('## Chapter two')})()`));
    ok('…and marks it as the current section', (await ev(`document.querySelector('#outline .ol-row.cur .ol-go')?.textContent`)) === 'Chapter two');
    await ev(`document.querySelectorAll('#outline .ol-row')[2].querySelector('[data-dir="-1"]').click()`); await sleep(400);
    let v = await editor();
    ok('Move up puts Chapter two (with its text) before Chapter one', v.indexOf('## Chapter two\n\nThe crow flew away.') < v.indexOf('## Chapter one') && v.includes('The fox met a crow.'), v);
    ok('the outline follows', (await ev(`[...document.querySelectorAll('#outline .ol-go')].map(b=>b.textContent).join('|')`)) === 'Story|Chapter two|Chapter one|Notes');
    await ev(`(()=>{document.querySelector('#editor').focus();document.execCommand('undo')})()`); await sleep(400);
    ok('one undo puts it back', (await editor()) === STORY, await editor());
    // drag "Notes" before "Story"
    await ev(`(()=>{const rows=document.querySelectorAll('#outline .ol-row');const dt=new DataTransfer();
      rows[3].dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
      rows[0].dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));
      rows[0].dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
      rows[3].dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}));})()`);
    await sleep(400);
    v = await editor();
    ok('dragging Notes onto Story moves that section to the top (after the frontmatter)', /^---[\s\S]*?---\n# Notes\n\nLoose ends here.\n\n# Story/.test(v), v);
    await ev(`(()=>{const rows=document.querySelectorAll('#outline .ol-row');const end=document.querySelector('#outline .ol-end');const dt=new DataTransfer();
      rows[0].dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
      end.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));
      end.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`);
    await sleep(400);
    ok('…and dropping it below the last row moves it back to the end', (await editor()).trimEnd() === STORY.trimEnd(), await editor());
    await t.view('read'); await sleep(400);
    await ev(`document.querySelector('#preview-wrap').scrollTop=0`); await sleep(300);
    ok('in Preview at the top, the first section is current', (await ev(`document.querySelector('#outline .ol-row.cur .ol-go')?.textContent`)) === 'Story');
    await ev(`(()=>{const h=[...document.querySelectorAll('#preview h2')].find(h=>/Chapter one/.test(h.textContent));document.querySelector('#preview-wrap').scrollTop+=h.getBoundingClientRect().top-document.querySelector('#preview-wrap').getBoundingClientRect().top;})()`);
    await sleep(300);
    ok('in Preview, the current section follows the scroll', (await ev(`document.querySelector('#outline .ol-row.cur .ol-go')?.textContent`)) === 'Chapter one');

    // ---- unlinked mentions (in Preview, under the backlinks)
    await sleep(500);
    ok('Ideas is under Linked from', /Ideas/.test(await text('#backlinks')));
    ok('…and its plain "story" under Unlinked mentions', await visible('#mentions') && (await text('#mentions .count')) === '1' && /finish the story soon/.test(await text('#mentions .mentions-list')));
    await ev(`document.querySelector('#mentions [data-link]').click()`); await sleep(1500);
    ok('Link turns the mention into a link, keeping its text', srv.read('Ideas.md').startsWith('I should finish the [[Story|story]] soon.'), srv.read('Ideas.md'));
    ok('…and the mention is gone from the list', !(await visible('#mentions')));

    // ---- writing stats
    await srv.api('PUT', '/api/file?path=Story.md', { content: STORY + '\nA brand new paragraph with nine more words in it.\n' });
    await sleep(300);
    await ev(`document.querySelector('#wc-words').click()`); await sleep(150);
    await ev(`document.querySelector('#wc-pop [data-act="stats"]').click()`); await sleep(800);
    ok('Writing stats opens', await ev(`document.querySelector('#dlg-writing').open`));
    const ws = await text('#writing-body');
    ok('it counts today\'s words', /Today\s*10\s*words/.test(ws), ws);
    ok('…with a year heatmap and Story among the notes', await ev(`document.querySelectorAll('#writing-body .hv-heat').length`) >= 364 && /Story/.test(await text('#writing-body .ws-top')));
    await ev(`(()=>{const s=document.querySelector('#writing-range');s.value='month';s.dispatchEvent(new Event('change'))})()`); await sleep(200);
    ok('Month shows this month as a calendar', await ev(`document.querySelector('#writing-body .hv-heatbox').classList.contains('month')`));
    await ev(`document.querySelector('#dlg-writing [data-close]').click()`); await sleep(200);

    // ---- daily note
    ok('Today\'s note is in the sidebar', await visible('#btn-daily'));
    await ev(`document.querySelector('#btn-daily').click()`); await sleep(500);
    ok('the first time it asks for folder and template', await ev(`document.querySelector('#dlg-daily').open`));
    ok('…suggesting Journal and the Daily template', (await ev(`document.querySelector('#daily-folder').value`)) === 'Journal' && (await ev(`document.querySelector('#daily-template').value`)) === 'Daily');
    await ev(`document.querySelector('#daily-ok').click()`); await sleep(1800);
    ok('today\'s note opens', (await ev(`document.title.split(' · ')[0]`)) === today);
    ok('…made from the template', srv.read(`Journal/${today}.md`) === `# Day ${today}\n\n- [ ] plan\n`, srv.read(`Journal/${today}.md`));
    ok('the arrows show; no Today button on today', await visible('#daily-nav') && !(await visible('#daily-nav [data-day-today]')));
    ok('previous goes to the nearest earlier daily note', (await ev(`document.querySelector('#daily-nav [data-day-step="-1"]').dataset.day`)) === '2026-01-01');
    ok('no later one', await ev(`document.querySelector('#daily-nav [data-day-step="1"]').disabled`));
    await ev(`document.querySelector('#daily-nav [data-day-step="-1"]').click()`); await sleep(1200);
    ok('it opens 2026-01-01', (await ev(`document.title.split(' · ')[0]`)) === '2026-01-01');
    ok('from there, next leads to today and Today shows', (await ev(`document.querySelector('#daily-nav [data-day-step="1"]').dataset.day`)) === today && await visible('#daily-nav [data-day-today]'));
    const prefs = await srv.api('GET', '/api/config');
    ok('the choice is saved with the account', prefs.prefs?.daily?.folder === 'Journal' && prefs.prefs?.daily?.template === 'Daily', JSON.stringify(prefs.prefs));
    // the Calendar's day numbers
    await ev(`document.querySelector('#btn-calendar').click()`); await sleep(1200);
    ok('the arrows are gone in the Calendar', !(await visible('#daily-nav')));
    ok('today\'s number is marked as having a note', await ev(`!!document.querySelector('.cal-cell[data-day="${today}"] .cal-num.has-note')`));
    const other = await ev(`[...document.querySelectorAll('.cal-cell')].map(b=>b.dataset.day).find(d=>d!=='${today}' && !document.querySelector('.cal-cell[data-day="'+d+'"] .has-note'))`);
    await ev(`document.querySelector('.cal-cell[data-day="${other}"] .cal-num').click()`); await sleep(1200);
    ok('with a mouse, a day\'s number makes its daily note', (await ev(`document.title.split(' · ')[0]`)) === other && srv.read(`Journal/${other}.md`).startsWith(`# Day ${other}`));
    await ev(`document.querySelector('#btn-calendar').click()`); await sleep(1200);
    const third = await ev(`[...document.querySelectorAll('.cal-cell')].map(b=>b.dataset.day).find(d=>!document.querySelector('.cal-cell[data-day="'+d+'"] .has-note'))`);
    await ev(`document.querySelector('.cal-cell[data-day="${third}"] .cal-tasks').click()`); await sleep(900);
    ok('the rest of the cell only picks the day', await ev(`document.querySelector('.cal-cell[data-day="${third}"]').classList.contains('sel') && !document.querySelector('#cal-view').hidden`) && !fs.existsSync(`${srv.vault}/Journal/${third}.md`));
    await ev(`document.querySelector('.cal-cell[data-day="${third}"] .cal-num').dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: 'touch' }))`); await sleep(900);
    ok('a finger on the number of a big touch screen only picks it too', await ev(`!document.querySelector('#cal-view').hidden`) && !fs.existsSync(`${srv.vault}/Journal/${third}.md`));
    await ev(`document.querySelector('#cal-day [data-daynote="${third}"]').click()`); await sleep(1800);
    ok('the button under the day makes its daily note', (await ev(`document.title.split(' · ')[0]`)) === third && srv.read(`Journal/${third}.md`).startsWith(`# Day ${third}`));

    // ---- palette and menu
    const cmds = await ev(`(()=>{document.querySelector('#btn-more').click();const m=[...document.querySelectorAll('#menu button')].map(b=>b.textContent);document.body.click();return m.join('|')})()`);
    ok('⋯ has Outline', /Outline/.test(cmds), cmds);

    // ---- add-on off
    await ev(`fetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({features:{writing:false}})})`);
    await t.goto(srv.url + '/?r=1#Story.md'); await sleep(800);
    ok('off: no outline', !(await visible('#outline')));
    ok('off: no goal in the bar', !(await visible('#wc-goal')));
    ok('off: no Today\'s note', !(await visible('#btn-daily')));
    ok('off: no rings', await ev(`!document.querySelector('#tree .wg-ring')`));
    ok('off: reading time still shows', await visible('#wc-read') || (await text('#wc-read')) !== '');
    ok('off: the server refuses the stats', (await srv.api('GET', '/api/writing/stats')).error?.includes('switched off'));
    await ev(`fetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({features:{writing:true}})})`);

    // ---- phone: the outline is a drawer that closes on a pick
    const p = await tab(br, { mobile: true, width: 390, height: 844 });
    await p.goto(srv.url + '/#Story.md'); await sleep(800);
    // Over CDP both tabs share one profile, so the outline is still open; Playwright gives each tab its own.
    if (!p.page) ok('phone: the outline stays open from before (this device)', await p.ev(`!document.querySelector('#outline').hidden`));
    else { await p.ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'O',code:'KeyO',ctrlKey:true,shiftKey:true,bubbles:true}))`); await sleep(300); }
    ok('phone: it is a drawer over the note', await p.ev(`getComputedStyle(document.querySelector('#outline')).position==='fixed'`));
    await p.ev(`document.querySelectorAll('#outline .ol-go')[1].click()`); await sleep(400);
    ok('phone: picking a heading closes it', await p.ev(`document.querySelector('#outline').hidden`));
    // ---- phone: tapping a date in the Calendar picks it and makes no note
    const notes = () => fs.readdirSync(`${srv.vault}/Journal`).sort().join();
    await p.goto(srv.url + '/?r=2#:calendar'); await sleep(1500);
    const before = notes(), at = await p.ev(`(()=>{const c=[...document.querySelectorAll('.cal-cell')].find(c=>!c.querySelector('.has-note')&&!c.classList.contains('sel'));const r=c.querySelector('.cal-num').getBoundingClientRect();return JSON.stringify({day:c.dataset.day,x:r.x+r.width/2,y:r.y+r.height/2})})()`).then(JSON.parse);
    await p.tap(at.x, at.y);
    await sleep(1200);
    ok('phone: tapping a date picks it, makes no note and stays in the Calendar', notes() === before && await p.ev(`document.querySelector('.cal-cell[data-day="${at.day}"]').classList.contains('sel') && !document.querySelector('#cal-view').hidden`), JSON.stringify(at) + notes());
    ok('phone: the button for that day\'s note is under the grid', await p.ev(`document.querySelector('#cal-day [data-daynote="${at.day}"]').getClientRects().length > 0`));
    if (process.env.TICKMARK_SHOTS && !p.page) fs.writeFileSync(`${process.env.TICKMARK_SHOTS}/cal-phone.png`, Buffer.from((await p.send('Page.captureScreenshot')).result.data, 'base64'));
    ok('no errors in the page', !t.errors.length && !p.errors.length, [...t.errors, ...p.errors].join('\n'));
    await p.close();
  } finally {
    await t.close(); await br.stop(); await srv.stop();
  }
}
