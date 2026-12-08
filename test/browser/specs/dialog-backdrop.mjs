// A click on the dimmed backdrop closes the dialogs that only show things (Trash, Deleted tasks, Help,
// Keybindings, Sync history, Note history, the switcher); a press inside that ends outside (selecting
// text) doesn't. Dialogs with a form to fill in stay open.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Alpha.md': '# Alpha\n\nline\n' } });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const isOpen = (id) => ev(`document.getElementById('${id}').open`);
  // Press and release at the window's top-left corner: on the backdrop, outside every dialog.
  const clickOutside = async () => { await t.mouse('move', 5, 5); await t.mouse('down', 5, 5); await t.mouse('up', 5, 5); await sleep(300); };
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Alpha');
    for (const id of ['dlg-trash', 'dlg-deleted', 'dlg-help', 'dlg-keys', 'dlg-synclog', 'dlg-history', 'dlg-switcher']) {
      await ev(`document.getElementById('${id}').showModal()`); await sleep(200);
      await clickOutside();
      ok(`${id}: a click outside closes it`, !(await isOpen(id)));
    }
    // A press inside that is let go outside keeps it open.
    await ev(`document.getElementById('dlg-trash').showModal()`); await sleep(200);
    const [x, y] = await ev(`(() => { const r = document.querySelector('#dlg-trash h3').getBoundingClientRect(); return [r.left + 5, r.top + 5]; })()`);
    await t.mouse('down', x, y); await t.mouse('move', 5, 5); await t.mouse('up', 5, 5); await sleep(300);
    ok('a drag from inside to outside keeps it open', await isOpen('dlg-trash'));
    await t.mouse('down', x, y); await t.mouse('up', x, y); await sleep(200);
    ok('a click inside keeps it open', await isOpen('dlg-trash'));
    await ev(`document.getElementById('dlg-trash').close()`);
    // A form dialog stays open.
    await ev(`document.getElementById('dlg-habit-new').showModal()`); await sleep(200);
    await clickOutside();
    ok('the new-habit form stays open on a click outside', await isOpen('dlg-habit-new'));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
