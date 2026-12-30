// Settings → Features: add-ons in groups (Task management, Writing, Sharing, API), each a
// heading with a line under it, like the other Settings pages, so the left pane lists the groups under
// Features (no folds). An add-on with options shows them under its switch while it's on. The daily note
// setup is under the Daily note switch, Live collaboration under Public links; Vim is only under
// Editor, which with Templates is a heading of its own on the same page. And the left pane's arrow is only on sections that list headings when opened.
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
    ok('every group has a heading and a description', await ev(`[...document.querySelectorAll('#features-list .feat-group')].map((g) => !!g.querySelector('h4').textContent && !!g.querySelector('h4 + .note').textContent).join() === 'true,true,true,true'`));
    ok('every add-on is in a group', await ev(`[...document.querySelectorAll('#features-list [data-feature]')].every((i) => i.closest('.feat-group'))`));
    const subnav = () => ev(`[...document.querySelectorAll('.set-nav .set-sub button')].map((b) => b.textContent).join()`);
    ok('the left pane lists the groups under Features', (await subnav()) === 'Task management,Writing,Sharing,API,Editor,Templates', await subnav());
    await ev(`[...document.querySelectorAll('.set-nav .set-sub button')].find((b) => b.textContent === 'API').click()`); await sleep(700);
    // (the last group may not reach the top of a short page, so: in view, and marked)
    ok('picking one scrolls to it', await ev(`(() => { const h = ${group('api')}.querySelector('h4'); const b = h.closest('.set-body').getBoundingClientRect(); const r = h.getBoundingClientRect(); return r.top >= b.top - 2 && r.bottom <= b.bottom && h.classList.contains('flash'); })()`));
    ok('each writing tool has its own switch, all on after the single one was', await ev(`['outline','wordGoal','writingStats','dailyNote','mentions'].every((f) => ${group('writing')}.querySelector('[data-feature="' + f + '"]')?.checked)`));
    ok('Daily note shows its options under its switch', await ev(`!!document.querySelector('.feat-opts[data-opts="dailyNote"] #daily-set')`));
    ok('no switch for themes and custom CSS: always there', await ev(`!document.querySelector('[data-feature="themes"]') && !document.querySelector('.css-card').hidden`));
    ok('Habits shows where it looks under its switch', await ev(`!!document.querySelector('.feat-opts[data-opts="habits"] #habit-scope')`));
    ok('without public links there is no Live collaboration switch', !(await ev(`!!document.querySelector('[data-feature="collab"]')`)));
    await ev(`(() => { const i = document.querySelector('[data-feature="habits"]'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(600);
    ok('switching Habits off hides its options', !(await ev(`!!document.querySelector('.feat-opts[data-opts="habits"]')`)));
    ok('…and the left pane still lists the groups', (await subnav()) === 'Task management,Writing,Sharing,API,Editor,Templates', await subnav());
    // The arrow in the left pane: on a section exactly when opening it lists headings under it.
    const secs = await ev(`[...document.querySelectorAll('.set-nav [data-sec]')].filter((b) => !b.hidden).map((b) => b.dataset.sec)`);
    const wrong = [];
    for (const sec of secs) {
      const arrow = await ev(`document.querySelector('.set-nav [data-sec="${sec}"]').classList.contains('has-sub')`);
      await ev(`document.querySelector('.set-nav [data-sec="${sec}"]').click()`); await sleep(700);
      if (arrow !== !!(await subnav())) wrong.push(`${sec}: arrow ${arrow}, listed "${await subnav()}"`);
    }
    ok('an arrow only on sections that list headings', !wrong.length, wrong.join('; '));
    // The arrow lists a section's headings without opening it; picking one goes there and lights it up.
    await ev(`document.querySelector('.set-nav [data-sec="about"]').click()`); await sleep(500);
    const twist = (sec) => `document.querySelector('.set-nav [data-sec="${sec}"] + .set-twist')`;
    const listed = (sec) => ev(`[...document.querySelectorAll('.set-nav .set-sub[data-of="${sec}"] button')].map((b) => b.textContent).join()`);
    await ev(`${twist('features')}.click()`); await sleep(200);
    ok('the arrow lists the headings and stays on the page', (await listed('features')) === 'Task management,Writing,Sharing,API,Editor,Templates' && (await ev(`document.querySelector('#set-title').textContent`)) === 'About', await listed('features'));
    await ev(`${twist('appearance')}.click()`); await sleep(200);
    ok('two can be open at once', !!(await listed('appearance')) && !!(await listed('features')));
    await ev(`${twist('appearance')}.click()`); await sleep(200);
    ok('the arrow folds it again', !(await listed('appearance')) && (await ev(`${twist('appearance')}.getAttribute('aria-expanded')`)) === 'false');
    await ev(`[...document.querySelectorAll('.set-nav .set-sub[data-of="features"] button')].find((b) => b.textContent === 'Sharing').click()`); await sleep(250);
    ok('a heading in another section opens it there, lit up', await ev(`(() => { const h = ${group('sharing')}.querySelector('h4'), b = h.closest('.set-body').getBoundingClientRect(), r = h.getBoundingClientRect(); return document.querySelector('#set-title').textContent === 'Features' && r.top >= b.top - 2 && r.bottom <= b.bottom && h.classList.contains('flash'); })()`));
    await sleep(500);
    await ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(400);
    // Switching an add-on inside a group still works.
    await ev(`(() => { const i = document.querySelector('[data-feature="kanban"]'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
    ok('a switch in a group turns its add-on off', (await srv.api('GET', '/api/config')).features.kanban === false);
    // Vim: the Editor's switch shows even with the add-on off, and turns it back on.
    ok('Editor and Templates are no sections of their own any more', !(await ev(`!!document.querySelector('.set-nav [data-sec="editor"], .set-nav [data-sec="templates"]')`)));
    await ev(`[...document.querySelectorAll('.set-nav .set-sub[data-of="features"] button')].find((b) => b.textContent === 'Templates').click()`); await sleep(700);
    ok('Templates is a heading in Features, with its list', await ev(`(() => { const x = document.querySelector('#btn-tpl-new').getBoundingClientRect(), b = document.querySelector('.set-main > [data-sec="features"]').getBoundingClientRect(); return x.height > 0 && x.top >= b.top && x.bottom <= b.bottom; })()`));
    await ev(`document.querySelector('#btn-tpl-new').click()`); await sleep(200);
    await ev(`(() => { document.querySelector('#tpl-name').value = 'Weekly'; document.querySelector('#tpl-content').value = '# Week'; document.querySelector('#btn-tpl-save').click(); })()`); await sleep(900);
    ok('…and a template can be made there', srv.read('Templates/Weekly.md').startsWith('# Week') && (await ev(`document.querySelector('#tpl-list').textContent`)).includes('Weekly'));
    await ev(`document.querySelector('#btn-tpl-cancel').click()`); await sleep(200);
    ok('Vim is under Editor even with its add-on off', await ev(`!document.querySelector('#opt-vim').closest('label').hidden`));
    await ev(`document.querySelector('#opt-vim').click()`); await sleep(600);
    ok('ticking Vim there turns the add-on on', (await srv.api('GET', '/api/config')).features.vim === true);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
