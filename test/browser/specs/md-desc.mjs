// Descriptions in the card editor (and a new event) have an Edit / Preview switch: Preview when there
// is a description, Edit when there's none; the preview draws Markdown in the theme's colours.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Board.md': '---\nkanban: true\n---\n- [ ] Buy milk\n    Two **litres**, from [the shop](https://example.com)\n- [ ] Call Jo\n',
  } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await t.openNote('Board'); await t.view('read'); await sleep(500);
    const openCard = async (title) => { await ev(`[...document.querySelectorAll('#preview .kb-card')].find(c=>c.querySelector('.kb-title').textContent.startsWith(${JSON.stringify(title)})).click()`); await sleep(500); };
    const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.offsetParent !== null; })()`);
    const mode = () => ev(`document.querySelector('#dlg-card .md-mode [aria-checked="true"]')?.dataset.m`);

    await openCard('Buy milk');
    ok('with a description it opens on Preview', (await mode()) === 'preview');
    ok('the preview draws Markdown', await ev(`document.querySelector('#dlg-card .md-desc strong')?.textContent === 'litres'`));
    ok('the text box is hidden meanwhile', !(await shown('#card-notes')));
    await ev(`document.querySelector('#dlg-card .md-mode [data-m="edit"]').click()`);
    ok('Edit shows the text box with the Markdown', (await shown('#card-notes')) && /Two \*\*litres\*\*/.test(await ev(`document.querySelector('#card-notes').value`)));
    ok('… focused', await ev(`document.activeElement === document.querySelector('#card-notes')`));
    await ev(`document.querySelector('#card-notes').value += '\\nand *bread*'`);
    await ev(`document.querySelector('#dlg-card .md-mode [data-m="preview"]').click()`);
    ok('Preview shows what was just typed', await ev(`document.querySelector('#dlg-card .md-desc em')?.textContent === 'bread'`));
    await ev(`document.querySelector('#dlg-card .md-desc').click()`);
    ok('a click on the preview goes back to editing', (await mode()) === 'edit' && (await shown('#card-notes')));
    // The theme's colours, on a dark theme.
    await ev(`document.querySelector('#dlg-card .md-mode [data-m="preview"]').click()`);
    await ev(`document.documentElement.dataset.theme = 'dark'`);
    ok('the preview uses the theme (same background as the text box)', await ev(`(() => { const c = (s) => getComputedStyle(document.querySelector(s)).backgroundColor; return c('#dlg-card .md-desc') === c('#card-title'); })()`));
    ok('the switch uses the theme too', await ev(`getComputedStyle(document.querySelector('#dlg-card .md-mode button')).backgroundColor === getComputedStyle(document.querySelector('#card-title')).backgroundColor`));
    await ev(`document.documentElement.dataset.theme = 'light'`);
    await ev(`document.querySelector('#card-form').requestSubmit()`); await sleep(1200);
    ok('Save keeps the edited description', /- \[ \] Buy milk\n {4}Two \*\*litres\*\*, from \[the shop\]\(https:\/\/example.com\)\n {4}and \*bread\*\n/.test(srv.read('Board.md')), srv.read('Board.md'));

    await openCard('Call Jo');
    ok('without a description it opens on Edit', (await mode()) === 'edit' && (await shown('#card-notes')));
    await ev(`document.querySelector('#dlg-card').close()`);
    ok('the new-event description has the switch too', await ev(`!!document.querySelector('#cal-new-desc').mdReset && !!document.querySelector('#cal-new-desc').closest('label').querySelector('.md-mode')`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
