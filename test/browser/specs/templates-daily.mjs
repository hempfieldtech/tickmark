// Template variables with a date format ({{date:DD.MM.YYYY}}), ⋯ → Apply template as just a search box and
// the templates, and the Daily note dialog: a folder dropdown (New folder… first, Templates and hidden
// folders left out), a note name with variables (the date added when it has none), today's name shown.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const dmy = `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()}`;
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yDmy = `${pad(yest.getDate())}.${pad(yest.getMonth() + 1)}.${yest.getFullYear()}`;
  const srv = await startServer({ notes: {
    'Plan.md': '',
    'Templates/Stamp.md': 'Made {{date:DD.MM.YYYY}} ({{date}}) for {{title}}\n',
    'Templates/Daily/Inner.md': 'x\n',
    'Templates/Day.md': '# {{title}}\n\n{{date:dddd}}\n',
    'Work/Log.md': 'x\n',
    'Work/Old/a.md': 'x\n',
    '.hidden/n.md': 'x\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const visible = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return !!e && !e.hidden && getComputedStyle(e).display!=='none' && e.getClientRects().length>0})()`);
  const set = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  try {
    await t.goto(srv.url + '/');
    // ---- ⋯ → Apply template…
    await t.openNote('Plan'); await t.view('edit');
    await ev(`document.querySelector('#btn-more').click()`); await sleep(200);
    await ev(`[...document.querySelectorAll('#menu button')].find(b => b.textContent === 'Apply template…').click()`); await sleep(300);
    const menu = await ev(`[...document.querySelectorAll('#menu button')].map(b => b.textContent)`);
    ok('Apply template shows only the templates', JSON.stringify(menu) === JSON.stringify(['Day', 'Daily/Inner', 'Stamp']) || JSON.stringify(menu.sort()) === JSON.stringify(['Day', 'Daily/Inner', 'Stamp'].sort()), JSON.stringify(menu));
    ok('…with a search box, focused', await ev(`document.activeElement?.matches('#menu input[type=search]')`));
    await set('#menu input[type=search]', 'sta'); await sleep(150);
    ok('the search narrows it', JSON.stringify(await ev(`[...document.querySelectorAll('#menu .menu-pick-list button')].map(b => b.textContent)`)) === '["Stamp"]');
    await t.key('Enter'); await sleep(400);
    ok('{{date:DD.MM.YYYY}}, {{date}} and {{title}} filled in', (await ev(`document.querySelector('#editor').value`)) === `Made ${dmy} (${today}) for Plan\n`, await ev(`document.querySelector('#editor').value`));

    // ---- daily note dialog
    await ev(`document.querySelector('#btn-daily').click()`); await sleep(500);
    ok('the first time it asks', await ev(`document.querySelector('#dlg-daily').open`));
    const opts = await ev(`[...document.querySelectorAll('#daily-folder-pick option')].map(o => o.textContent)`);
    ok('folders: New folder… first, then the top, then each folder', JSON.stringify(opts) === JSON.stringify(['New folder…', 'Top of your notes', 'Work', 'Work/Old']), JSON.stringify(opts));
    ok('New folder… is picked, named Journal', (await ev(`document.querySelector('#daily-folder-pick').selectedIndex`)) === 0 && (await ev(`document.querySelector('#daily-folder').value`)) === 'Journal' && await visible('#daily-folder'));
    ok('today\'s name is shown', (await ev(`document.querySelector('#daily-name-eg').textContent`)) === `Today's would be Journal/${today}.md`, await ev(`document.querySelector('#daily-name-eg').textContent`));
    await ev(`(()=>{const s=document.querySelector('#daily-folder-pick');s.value='Work';s.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(100);
    ok('an existing folder hides the name box', !(await visible('#daily-folder')));
    await ev(`(()=>{const s=document.querySelector('#daily-folder-pick');s.selectedIndex=0;s.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(100);
    await set('#daily-folder', 'Diary');
    await set('#daily-name', 'Log');
    ok('a name without a date gets the date', (await ev(`document.querySelector('#daily-name-eg').textContent`)) === `Today's would be Diary/Log ${today}.md`);
    await set('#daily-name', 'Log {{date:DD.MM.YYYY}}');
    ok('a name with a formatted date', (await ev(`document.querySelector('#daily-name-eg').textContent`)) === `Today's would be Diary/Log ${dmy}.md`);
    await ev(`(()=>{const s=document.querySelector('#daily-template');s.value='Day';s.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await ev(`document.querySelector('#daily-ok').click()`); await sleep(1800);
    const made = (() => { try { return srv.read(`Diary/Log ${dmy}.md`); } catch { return null; } })();
    ok('the new folder and today\'s note are made', made != null);
    ok('…from the template, {{title}} is the note\'s name', made === `# Log ${dmy}\n\n${now.toLocaleDateString('en-US', { weekday: 'long' })}\n`, JSON.stringify(made));
    const prefs = await srv.api('GET', '/api/config');
    ok('the name is saved', prefs.prefs?.daily?.name === 'Log {{date:DD.MM.YYYY}}' && prefs.prefs?.daily?.folder === 'Diary', JSON.stringify(prefs.prefs?.daily));
    srv.write(`Diary/Log ${yDmy}.md`, '# y\n');
    await t.goto(srv.url + '/'); await sleep(800);
    await ev(`document.querySelector('#btn-daily').click()`); await sleep(1500);
    ok('the arrows find yesterday\'s note under the same name', (await ev(`document.querySelector('#daily-nav [data-day-step="-1"]').dataset.day`)) === `${yest.getFullYear()}-${pad(yest.getMonth() + 1)}-${pad(yest.getDate())}`,
      await ev(`document.querySelector('#daily-nav [data-day-step="-1"]').dataset.day`));

    // Change…: the saved folder is picked, Templates refused.
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(300);
    await ev(`document.querySelector('#btn-daily-set').click()`); await sleep(300);
    ok('Change…: the saved folder and name are filled in', (await ev(`document.querySelector('#daily-folder-pick').value`)) === 'Diary' && (await ev(`document.querySelector('#daily-name').value`)) === 'Log {{date:DD.MM.YYYY}}');
    await ev(`(()=>{const s=document.querySelector('#daily-folder-pick');s.selectedIndex=0;s.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await set('#daily-folder', 'Templates');
    await ev(`document.querySelector('#daily-ok').click()`); await sleep(400);
    ok('a new folder can\'t be Templates', /Templates/.test(await ev(`document.querySelector('#daily-msg').textContent`)));
    const bad = await fetch(srv.url + '/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: srv.url }, body: JSON.stringify({ prefs: { daily: { folder: 'D', template: '', name: 'a/b' } } }) });
    ok('the server refuses a name with a /', bad.status === 400);
    const okFmt = await fetch(srv.url + '/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: srv.url }, body: JSON.stringify({ prefs: { daily: { folder: 'D', template: '', name: '{{date:DD/MM/YYYY}}' } } }) });
    ok('…but takes a / inside a date format', okFmt.status === 200);
  } finally { await t.close(); }
  await br.stop();
  await srv.stop();
}
