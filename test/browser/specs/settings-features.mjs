// Settings → Features: add-ons in groups (Task management, Writing, Customising and sharing), each a
// heading with a line under it, like the other Settings pages, so the left pane lists the groups under
// Features (no folds). An add-on with options shows them under its switch while it's on. The daily note
// setup is in Writing tools' options, Live collaboration sits beside it in Writing; Vim is only in
// Settings → Editor. And the left pane's arrow is only on sections that list headings when opened.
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
    const group = (id) => `document.querySelector('#features-list .feat-group[data-group="${id}"]')`;
    ok('Task management groups Calendar, Habits and Kanban', await ev(`(() => { const g = ${group('tasks')}; return !!g && ['calendar','habits','kanban'].every((f) => g.querySelector('[data-feature="' + f + '"]')); })()`));
    ok('no folds in Features', !(await ev(`!!document.querySelector('#features-list details')`)));
    ok('Vim is not in Features', !(await ev(`!!document.querySelector('#features-list [data-feature="vim"]')`)));
    ok('every group has a heading and a description', await ev(`[...document.querySelectorAll('#features-list .feat-group')].map((g) => !!g.querySelector('h4').textContent && !!g.querySelector('h4 + .note').textContent).join() === 'true,true,true'`));
    ok('every add-on is in a group', await ev(`[...document.querySelectorAll('#features-list [data-feature]')].every((i) => i.closest('.feat-group'))`));
    const subnav = () => ev(`[...document.querySelectorAll('.set-nav .set-sub button')].map((b) => b.textContent).join()`);
    ok('the left pane lists the groups under Features', (await subnav()) === 'Task management,Writing,Customising and sharing', await subnav());
    await ev(`[...document.querySelectorAll('.set-nav .set-sub button')].find((b) => b.textContent === 'Customising and sharing').click()`); await sleep(700);
    // (the last group may not reach the top of a short page, so: in view, and marked)
    ok('picking one scrolls to it', await ev(`(() => { const h = ${group('other')}.querySelector('h4'); const b = h.closest('.set-body').getBoundingClientRect(); const r = h.getBoundingClientRect(); return r.top >= b.top - 2 && r.bottom <= b.bottom && h.classList.contains('flash'); })()`));
    ok('Writing tools shows its options (the daily note) under its switch', await ev(`!!document.querySelector('.feat-opts[data-opts="writing"] #daily-set')`));
    ok('Habits shows where it looks under its switch', await ev(`!!document.querySelector('.feat-opts[data-opts="habits"] #habit-scope')`));
    ok('Live collaboration sits in the Writing group', await ev(`!!${group('writing')}.querySelector('[data-feature="collab"]')`));
    await ev(`(() => { const i = document.querySelector('[data-feature="habits"]'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(600);
    ok('switching Habits off hides its options', !(await ev(`!!document.querySelector('.feat-opts[data-opts="habits"]')`)));
    ok('…and the left pane still lists the groups', (await subnav()) === 'Task management,Writing,Customising and sharing', await subnav());
    // The arrow in the left pane: on a section exactly when opening it lists headings under it.
    const secs = await ev(`[...document.querySelectorAll('.set-nav [data-sec]')].filter((b) => !b.hidden).map((b) => b.dataset.sec)`);
    const wrong = [];
    for (const sec of secs) {
      const arrow = await ev(`document.querySelector('.set-nav [data-sec="${sec}"]').classList.contains('has-sub')`);
      await ev(`document.querySelector('.set-nav [data-sec="${sec}"]').click()`); await sleep(700);
      if (arrow !== !!(await subnav())) wrong.push(`${sec}: arrow ${arrow}, listed "${await subnav()}"`);
    }
    ok('an arrow only on sections that list headings', !wrong.length, wrong.join('; '));
    await ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(400);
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
