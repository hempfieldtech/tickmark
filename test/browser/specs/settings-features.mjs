// Settings → Features: every add-on is in a group (Task management, Writing, Customising and sharing),
// each the same fold with a header and a line under it; add-ons with options have the same "Options"
// fold under their switch (closed at first, remembered per device). The daily note setup is in Writing
// tools' options, Live collaboration sits beside it in Writing; Vim is only in Settings → Editor.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Hello.md': '# Hello\n' }, config: { features: { calendar: true, habits: true, kanban: true, writing: true, collab: true, vim: false } } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const features = async () => { await ev(`document.querySelector('#btn-settings').click()`); await sleep(400); await ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(400); };
  try {
    await t.goto(srv.url + '/'); await sleep(1200);
    await features();
    const group = `document.querySelector('#features-list details.feat-group[data-fold="group:tasks"]')`;
    ok('Task management groups Calendar, Habits and Kanban', await ev(`(() => { const g = ${group}; return !!g && g.open && ['calendar','habits','kanban'].every((f) => g.querySelector('[data-feature="' + f + '"]')); })()`));
    ok('Vim is not in Features', !(await ev(`!!document.querySelector('#features-list [data-feature="vim"]')`)));
    const wopts = `document.querySelector('#features-list details.feat-opts[data-fold="opt:writing"]')`;
    ok('every group has a title and a description', await ev(`[...document.querySelectorAll('#features-list details.feat-group')].map((g) => !!g.querySelector('.fg-title').textContent && !!g.querySelector('.fg-desc').textContent).join() === 'true,true,true'`));
    ok('every add-on is in a group', await ev(`[...document.querySelectorAll('#features-list [data-feature]')].every((i) => i.closest('details.feat-group'))`));
    ok('options folds all read "Options" and start closed', await ev(`[...document.querySelectorAll('#features-list details.feat-opts')].every((d) => d.querySelector('summary').textContent.trim() === 'Options' && !d.open)`));
    ok('Writing tools has an options fold with the daily note', await ev(`(() => { const d = ${wopts}; return !!d && !!d.querySelector('#daily-set'); })()`));
    ok('Live collaboration sits in the Writing group', await ev(`!!document.querySelector('details[data-fold="group:writing"] > .feat-group-body > .feat-item [data-feature="collab"]')`));
    await ev(`${wopts}.querySelector('summary').click()`); await sleep(200);
    ok('Habits has an options fold with where it looks', await ev(`!!document.querySelector('details.feat-opts[data-fold="opt:habits"] #habit-scope')`));
    // Folding is remembered on this device.
    await ev(`${group}.querySelector('summary').click()`); await sleep(200);
    await t.goto(srv.url + '/?again'); await sleep(1200);
    await features();
    ok('a closed group stays closed', !(await ev(`${group}.open`)));
    ok('an opened options fold stays open', await ev(`${wopts}.open`));
    // Switching an add-on inside a group still works.
    await ev(`(() => { const i = document.querySelector('[data-feature="kanban"]'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
    ok('a switch in a group turns its add-on off', (await srv.api('GET', '/api/config')).features.kanban === false);
    // Vim: the Editor's switch shows even with the add-on off, and turns it back on.
    await ev(`document.querySelector('.set-nav [data-sec="editor"]').click()`); await sleep(300);
    ok('Vim is in Settings → Editor even with its add-on off', await ev(`!document.querySelector('#opt-vim').closest('label').hidden`));
    await ev(`document.querySelector('#opt-vim').click()`); await sleep(600);
    ok('ticking Vim there turns the add-on on', (await srv.api('GET', '/api/config')).features.vim === true);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
