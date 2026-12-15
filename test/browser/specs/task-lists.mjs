// Task lists: a ```tasks block lists tasks from every note in the preview. They tick in place (with the
// note's own rules: filing, repeats, sub-items), the list follows changes elsewhere, a line it can't read
// says so, the ⋯ menu and the palette insert one, and public pages leave it out.
import { ok, sleep, startServer, startBrowser, tab, waitFor, engine } from '../lib.mjs';

const ymd = (n = 0) => { const d = new Date(); if (process.env.TICKMARK_FAKE_DAYS) d.setDate(d.getDate() + +process.env.TICKMARK_FAKE_DAYS); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const block = (q) => '```tasks\n' + q + '\n```';

export default async function () {
  const srv = await startServer({
    env: { TICKMARK_PUBLIC_URL: 'https://notes.example.com' },
    notes: {
      'Shared/Today.md': `# Today\n\n${block('due today or earlier\ngroup by due')}\n\n- [ ] Own item 📅 ${ymd()}\n\nAfter the list\n`,
      'Broken.md': `# Broken\n\n${block('overdue\nfrobnicate')}\n`,
      'Plain.md': '# Plain\n\nSome text\n',
      'Holder.md': '# Holder\n\n![[Shared/Today]]\n',
      'Work/Site.md': `# Site\n\n- [ ] Fix **login** page #work 📅 ${ymd(-2)}\n- [ ] Parent 📅 ${ymd()}\n    - [ ] Child\n- [ ] Not yet 📅 ${ymd(20)}\n\nEnd\n`,
      'Home.md': `# Home\n\n- [ ] Water plants 🔁 every day 📅 ${ymd()}\n- [ ] <img src=x onerror="window.pwned=1"><script>window.pwned=1</script>Odd ![[Plain]] 📅 ${ymd()}\n`,
      'Templates/T.md': `- [ ] From a template 📅 ${ymd()}\n`,
    },
  });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  const rows = () => ev(`[...document.querySelectorAll('#preview .tl-row')].map(r=>r.querySelector('.tl-text').textContent.trim()+(r.dataset.state==='todo'?'':'='+r.dataset.state))`);
  const has = (s) => rows().then((r) => r.some((x) => x.startsWith(s)));
  const box = (s) => `[...document.querySelectorAll('#preview .tl-row')].find(r=>r.textContent.includes(${JSON.stringify(s)})).querySelector('.tl-cb')`;
  const until = (fn, ms = 8000) => waitFor(fn, ms).then(() => true, () => false);
  try {
    await t.goto(srv.url + '/#' + encodeURIComponent('Shared/Today.md'));
    await t.view('read');
    ok('the block lists tasks from several notes', await until(() => has('Fix login')) && await has('Water plants') && await has('Own item'), JSON.stringify(await rows()));
    ok('not the ones due later, nor from templates', !(await has('Not yet')) && !(await has('From a template')));
    ok('grouped by due date', /^Overdue 1,Today 4$/.test(await ev(`[...document.querySelectorAll('.tl-group')].map(g=>g.textContent).join()`)), await ev(`document.querySelector('.task-list').innerText`));
    ok('each names its note', await ev(`/Site/.test(${box('Fix login')}.parentElement.querySelector('.tl-note').textContent)`));
    ok('Markdown in a task shows', await ev(`!!document.querySelector('.tl-text strong')`));
    await sleep(300);
    ok('HTML in a task can\'t run, and embeds stay names', (await ev(`window.pwned`)) == null && await ev(`!document.querySelector('.tl-text script, .tl-text [onerror], .task-list .embed')`));
    ok('the note\'s own checkbox still maps to its own line', (await ev(`document.querySelectorAll('#preview input.task-cb').length`)) === 1);

    await ev(`${box('Parent')}.click()`);
    await sleep(1200);
    ok('an item with open sub-items stays open', /- \[ \] Parent/.test(srv.read('Work/Site.md')) && (await rows()).includes('Parent'), JSON.stringify(await rows()));

    await ev(`${box('Fix login')}.click()`);
    ok('ticked, it leaves the list', await until(async () => !(await has('Fix login'))));
    let site = srv.read('Work/Site.md');
    ok('its note has it done, dated and filed under Complete', new RegExp(`Complete[\\s\\S]*- \\[x\\] Fix \\*\\*login\\*\\* page #work 📅 ${ymd(-2)} ✅ ${ymd()}`).test(site), site);
    await ev(`document.querySelector('#toast button').click()`);
    ok('Undo brings it back', await until(() => has('Fix login')) && /- \[ \] Fix/.test(srv.read('Work/Site.md')) && !/Complete/.test(srv.read('Work/Site.md')), srv.read('Work/Site.md'));

    await ev(`${box('Water plants')}.click()`);
    ok('a repeating one moves to its next date', await until(() => srv.read('Home.md').includes(`- [ ] Water plants 🔁 every day 📅 ${ymd(1)}`)) && await until(async () => !(await has('Water plants'))), srv.read('Home.md'));

    await ev(`${box('Own item')}.click()`);
    ok('an item of the open note ticks too', await until(() => /- \[x\] Own item/.test(srv.read('Shared/Today.md'))) && await until(async () => !(await has('Own item'))));

    await ev(`${box('Fix login')}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`);
    await ev(`[...document.querySelectorAll('#menu button')].find(b=>/In progress/.test(b.textContent)).click()`);
    ok('right-click sets a state, and it stays listed', await until(async () => (await rows()).includes('Fix login page #work=doing')) && await until(() => /- \[\/\] Fix/.test(srv.read('Work/Site.md'))), JSON.stringify(await rows()));

    // A change from outside the app (a sync, another device).
    srv.write('Plain.md', `# Plain\n\n- [ ] Brand new 📅 ${ymd(-1)}\n`);
    ok('the list follows a change in another note', await until(() => has('Brand new'), 12000));

    await ev(`${box('Fix login')}.parentElement.querySelector('.tl-note').click()`);
    ok('the note\'s name opens it at the task', await until(() => ev(`location.hash.includes('Site') && (e=>e.value.slice(e.selectionStart).startsWith('- [/] Fix'))(document.querySelector('#editor'))`)));

    await t.view('read');
    await t.openNote('Holder');
    ok('a list in an embedded note works', await until(() => ev(`[...document.querySelectorAll('#preview .embed .tl-row')].some(r=>/Brand new/.test(r.textContent))`)));

    await t.openNote('Broken');
    const err = await ev(`document.querySelector('.tl-error')?.textContent || ''`);
    ok('a line it can\'t read says which', /Line 2: frobnicate/.test(err) && !(await ev(`document.querySelector('.tl-row')`)), err);

    await t.openNote('Plain');
    await ev(`document.querySelector('#btn-more').click()`);
    await ev(`[...document.querySelectorAll('#menu button')].find(b=>/Insert task list/.test(b.textContent)).click()`);
    await until(() => ev(`!!document.querySelector('#menu .menu-pick button')`));
    await ev(`[...document.querySelectorAll('#menu .menu-pick button')].find(b=>/^This week/.test(b.textContent)).click()`);
    ok('⋯ inserts a This week list, shown at once', await until(() => /```tasks\noverdue or due this week\ngroup by due\n```\n$/.test(srv.read('Plain.md'))) && await until(() => has('Brand new')), srv.read('Plain.md'));
    ok('a bad query is refused by the server too', /filter/.test((await srv.api('GET', '/api/tasks/list?q=frob')).error || ''));

    const share = await srv.api('POST', '/api/shares', { path: 'Shared' });
    if (engine === 'chromium') {
      const p = await tab(br, {});
      await p.send('Page.navigate', { url: `${srv.url}/s/${share.token}/Today.md` });
      await until(() => p.ev(`/After the list/.test(document.querySelector('#doc')?.textContent)`));
      const pub = await p.ev(`document.querySelector('#doc').textContent`);
      ok('a public page leaves the list out', /After the list/.test(pub) && !/Brand new|Fix|due today/.test(pub), pub);
      await p.close();
    }
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
