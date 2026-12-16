// The bar under the note on a phone: when it has to wrap, the word/character counts stay on the bottom
// row and the task states go on the row above. When everything fits on one line, the order is unchanged.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

const NOTE = '# Long\n\n' + 'Lorem ipsum dolor sit amet. '.repeat(400) + '\n\n'
  + '- [ ] One\n- [/] Two\n- [x] Three\n- [-] Four\n';

export default async function () {
  const srv = await startServer({ notes: { 'Long.md': NOTE, 'Short.md': '# Short\n\nHi.\n' } });
  const br = await startBrowser();
  const box = (sel) => `(()=>{const b=document.querySelector('${sel}').getBoundingClientRect();return {top:Math.round(b.top),bottom:Math.round(b.bottom),h:Math.round(b.height)}})()`;
  for (const [label, width, height, mobile] of [['phone', 360, 780, true], ['desktop', 1280, 800, false]]) {
    const t = await tab(br, { width, height, mobile });
    const { ev } = t;
    try {
      await t.goto(srv.url + '/?open=Long.md'); await sleep(1500);
      const words = await ev(box('#wc-words')), tasks = await ev(box('#wc-tasks')), bar = await ev(box('#word-count'));
      ok(`${label}: the bar shows counts and task states`, words.h > 0 && tasks.h > 0, JSON.stringify({ words, tasks }));
      if (label === 'phone') {
        ok('phone: the bar wraps here', bar.h > 40, JSON.stringify(bar));
        ok('phone: task states are on the top row', tasks.bottom <= words.top + 1, JSON.stringify({ words, tasks }));
        ok('phone: the counts are on the bottom row', words.bottom >= bar.bottom - 10, JSON.stringify({ words, bar }));
        ok('phone: nothing is wider than the screen', await ev(`document.documentElement.scrollWidth <= innerWidth + 1`));
      } else {
        ok('desktop: one line, counts and states side by side', Math.abs(words.top - tasks.top) < 6, JSON.stringify({ words, tasks }));
      }
      ok(`${label}: no page errors`, !t.errors.length, t.errors.join('\n'));
    } finally { await t.close(); }
  }
  // A short note on a phone with no tasks: one line, as before.
  const t = await tab(br, { width: 360, height: 780, mobile: true });
  try {
    await t.goto(srv.url + '/?open=Short.md'); await sleep(1500);
    const bar = await t.ev(box('#word-count'));
    ok('phone, short note: the bar stays one line', bar.h < 40, JSON.stringify(bar));
  } finally { await t.close(); }
  // A note without checklist items shows no task states (zero counts are for notes that have some),
  // and the Save button shows only while something typed isn't saved, in every view.
  const d = await tab(br, { width: 1280, height: 800 });
  try {
    await d.goto(srv.url + '/?open=Short.md'); await sleep(1500);
    ok('no checklist items: no task states', await d.ev(`document.querySelector('#wc-tasks').hidden`));
    await d.goto(srv.url + '/?open=Long.md'); await sleep(1500);
    ok('with checklist items: to do and in progress show', /to do/.test(await d.ev(`document.querySelector('#wc-tasks').textContent`)));
    const saveShown = () => d.ev(`!document.querySelector('#btn-save').hidden`);
    const everywhere = async (what, want) => {
      for (const v of ['split', 'read', 'edit']) {
        await d.view(v); await sleep(200);
        ok(`${what}, ${v}: the Save button ${want ? 'shows' : 'is hidden'}`, (await saveShown()) === want);
      }
    };
    await everywhere('nothing typed', false);
    await d.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`);
    await d.type('More'); await sleep(200);
    await everywhere('typed', true);
    await d.view('read'); await d.ev(`document.querySelector('#btn-save').click()`); await sleep(900);
    ok('Save works from Preview', /More/.test(srv.read('Long.md')));
    await everywhere('saved', false);
    await d.view('read'); await d.ev(`document.querySelector('#preview input[type=checkbox]').click()`); await sleep(900);
    ok('a tick in Preview saves at once: no Save button', !(await saveShown()));
    ok('no page errors', !d.errors.length, d.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
