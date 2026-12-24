// The card editor's State, and Save after the note changed meanwhile (even the same line).
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Board.md': '---\nkanban: true\n---\n- [ ] Buy milk\n- [/] Fix login\n  - [ ] Check the logs\n- [ ] Write report 📅 2026-12-05 ^trep0001\n- [ ] Call Jo\n',
  } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await t.openNote('Board'); await t.view('read'); await sleep(500);
    const file = () => srv.read('Board.md');
    const openCard = async (title) => { await ev(`[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith(${JSON.stringify(title)})).click()`); await sleep(500); };
    const setState = (v) => ev(`(()=>{const s=document.querySelector('#card-state');s.value=${JSON.stringify(v)};s.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    const save = async () => { await ev(`document.querySelector('#card-form').requestSubmit()`); await sleep(1200); };
    const toastText = () => ev(`document.querySelector('#toast').textContent`);

    await openCard('Buy milk');
    ok('the editor shows the card\'s state', (await ev(`document.querySelector('#card-state').value`)) === ' ');
    await setState('/'); await save();
    ok('State: In progress', /^- \[\/\] Buy milk$/m.test(file()));
    await openCard('Buy milk'); await setState('x'); await save();
    ok('State: Done stamps the date and files it under Complete', /## Complete\n- \[x\] Buy milk ✅ \d{4}-\d\d-\d\d/.test(file()), file());
    await openCard('Fix login'); await ev(`document.querySelector('#card-title').value='Fix the login'`); await setState('x'); await save();
    ok('Done with an open sub-item: the name is saved, the state stays, and it says why', /^- \[\/\] Fix the login$/m.test(file()) && /finish its sub-items/.test(await toastText()), await toastText());

    // Changed meanwhile: another device moves lines around and changes this very item's date.
    await openCard('Write report');
    await ev(`document.querySelector('#card-title').value='Write the report'`);
    srv.write('Board.md', file().replace('- [ ] Write report 📅 2026-12-05 ^trep0001', '- [ ] New first item\n- [ ] Write report 📅 2026-12-09 ^trep0001'));
    await sleep(2500); // the open note picks up the change
    await save();
    ok('Save after the line changed meanwhile: your new name plus their new date', /^- \[ \] Write the report 📅 2026-12-09 \^trep0001$/m.test(file()), file());
    ok('it says what had changed elsewhere', /Its due date had changed elsewhere/.test(await toastText()), await toastText());
    // An item without an id, found by its old text after lines moved above it.
    await openCard('Call Jo');
    await ev(`document.querySelector('#card-date').value='2026-12-12'`);
    srv.write('Board.md', file().replace('---\n- [ ]', '---\n- [ ] Another new item\n- [ ]'));
    await sleep(2500);
    await save();
    ok('lines moving around it is not worth a word', (await toastText()).startsWith('Saved') && !/elsewhere/.test(await toastText()), await toastText());
    ok('an item without an id is found again after lines moved', /^- \[ \] Call Jo 📅 2026-12-12$/m.test(file()), file());
    // Removed meanwhile: the dialog stays open and says so.
    await openCard('Call Jo');
    await ev(`document.querySelector('#card-title').value='Call Jo back'`);
    srv.write('Board.md', file().replace(/^- \[ \] Call Jo.*\n/m, ''));
    await sleep(2500);
    await save();
    ok('removed meanwhile: the editor stays open and says so', (await ev(`document.querySelector('#dlg-card').open`)) && /isn't in the note any more/.test(await ev(`document.querySelector('#card-msg').textContent`)));
    await ev(`document.querySelector('#dlg-card').close()`);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
