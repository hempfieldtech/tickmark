// The everyday phone flows, with touch, at phone size: open a note from the sidebar, tick a task, type
// a list (Enter carries the bullet on), Save, Settings' section drawer, and nothing wider than the screen.
// Worth running on every engine: TICKMARK_ENGINE=firefox / webkit (see README.md).
import { ok, sleep, startServer, startBrowser, tab, tapOn } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Groceries.md': '# Groceries\n\n- [ ] Milk\n- [ ] Bread\n',
    'Other.md': '# Other\n\nSome text.\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, { width: 390, height: 844, mobile: true });
  const { ev } = t;
  const sidebarOpen = () => ev(`document.querySelector('#app').classList.contains('sidebar-open')`);
  const noWiderThanScreen = () => ev(`document.documentElement.scrollWidth <= innerWidth + 1`);
  try {
    await t.goto(srv.url + '/');
    ok('nothing is wider than the screen at start', await noWiderThanScreen());

    await tapOn(t, '#btn-menu'); await sleep(500);
    ok('the menu button opens the sidebar', await sidebarOpen());
    const row = await ev(`(()=>{const e=[...document.querySelectorAll('#tree *')].find(e=>e.children.length===0&&e.textContent.trim()==='Groceries');if(!e)return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`);
    ok('the note is in the sidebar', !!row);
    await t.tap(row[0], row[1]); await sleep(1200);
    ok('tapping it opens the note', (await ev(`document.querySelector('#preview')?.textContent || ''`)).includes('Milk'));
    ok('and closes the sidebar', !(await sidebarOpen()));

    await t.view('preview');
    await tapOn(t, '#preview input[type=checkbox]'); await sleep(2500);
    ok('tapping a checkbox ticks it in the note', srv.read('Groceries.md').includes('- [x] Milk'));

    await t.view('edit');
    ok('no Save button while nothing is typed', await ev(`document.querySelector('#btn-save-fab').hidden`));
    // Caret at the end of "Bread" (ticking Milk moved it under Complete, so that isn't the note's end).
    await ev(`(()=>{const e=document.querySelector('#editor');e.focus();const i=e.value.indexOf('Bread')+5;e.setSelectionRange(i,i)})()`);
    await t.key('Enter'); await sleep(100);
    ok('Enter after a list item starts the next one', (await ev(`document.querySelector('#editor').value`)).includes('- [ ] Bread\n- [ ] \n'));
    await t.type('Eggs'); await sleep(100);
    // An Android keyboard: keydown says "Unidentified" (229), and only the line break itself tells it was Enter.
    await ev(`(()=>{const e=document.querySelector('#editor');
      e.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:229,bubbles:true,cancelable:true}));
      const b=new InputEvent('beforeinput',{inputType:'insertLineBreak',bubbles:true,cancelable:true});
      if (e.dispatchEvent(b)) e.setRangeText('\\n', e.selectionStart, e.selectionEnd, 'end');})()`);
    ok('Enter from a phone keyboard carries the list on too', (await ev(`document.querySelector('#editor').value`)).includes('- [ ] Eggs\n- [ ] '));
    await t.type('Jam');
    await t.key('Enter', { shift: true });
    ok('Shift+Enter is still a plain line break', /- \[ \] Jam\n(?!- )/.test(await ev(`document.querySelector('#editor').value`)));
    await t.key('Backspace');
    await t.view('preview'); await sleep(200);
    ok('the Save button shows once something is typed, in Preview too', await ev(`!document.querySelector('#btn-save-fab').hidden`));
    await t.view('edit'); await sleep(200);
    await tapOn(t, '#btn-save-fab'); await sleep(1500);
    ok('and goes once saved', await ev(`document.querySelector('#btn-save-fab').hidden`));
    ok('Save writes what was typed', srv.read('Groceries.md').includes('- [ ] Bread\n- [ ] Eggs\n- [ ] Jam\n'));
    ok('nothing is wider than the screen in the editor', await noWiderThanScreen());

    await tapOn(t, '#btn-menu'); await sleep(500);
    await tapOn(t, '#btn-settings'); await sleep(800);
    ok('Settings opens', await ev(`document.querySelector('#dlg-settings').open`));
    await tapOn(t, '#dlg-settings .set-menu-btn'); await sleep(400);
    ok('its section button opens the section drawer', await ev(`document.querySelector('#dlg-settings .set-wrap').classList.contains('nav-open')`));
    await t.key('Escape'); await sleep(400);
    ok('Esc closes the drawer first', await ev(`document.querySelector('#dlg-settings').open && !document.querySelector('#dlg-settings .set-wrap').classList.contains('nav-open')`));
    await t.key('Escape'); await sleep(400);
    ok('then Settings', !(await ev(`document.querySelector('#dlg-settings').open`)));

    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
