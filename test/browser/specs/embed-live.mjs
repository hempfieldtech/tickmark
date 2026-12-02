// Embeds follow their note: when an embedded note changes on the server (a CalDAV sync, another device,
// another editor), the note holding the embed shows the change without being reopened, as text and as
// a board.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: {
    'Holder.md': '# Holder\n\n![[Tasks]]\n\n![[Board|kanban]]\n',
    'Tasks.md': '# Tasks\n\n- [ ] Buy milk\n- [ ] Call mum\n',
    'Board.md': '# Board\n\n- [ ] Card one\n- [ ] Card two\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Holder');
    await t.view('read');
    await waitFor(() => ev(`!!document.querySelector('.kb-card')`), 8000);
    ok('the text embed shows its tasks', /Buy milk/.test(await ev(`document.querySelector('#preview').textContent`)));

    // A change from outside the app (what a sync does to the file).
    srv.write('Tasks.md', '# Tasks\n\n- [x] Buy milk\n- [ ] Call mum\n- [ ] Water plants\n');
    await waitFor(() => ev(`/Water plants/.test(document.querySelector('#preview').textContent)`), 10000).catch(() => {});
    ok('the text embed shows the new item', await ev(`/Water plants/.test(document.querySelector('#preview').textContent)`));
    ok('...and the tick', await ev(`[...document.querySelectorAll('#preview .embed li')].some(li=>/Buy milk/.test(li.textContent) && li.querySelector('input:checked'))`));

    srv.write('Board.md', '# Board\n\n- [ ] Card one\n- [x] Card two\n- [ ] Card three\n');
    await waitFor(() => ev(`[...document.querySelectorAll('.kb-card')].some(c=>/Card three/.test(c.textContent))`), 10000).catch(() => {});
    ok('the board embed shows the new card', await ev(`[...document.querySelectorAll('.kb-card')].some(c=>/Card three/.test(c.textContent))`));

    // A note that isn't embedded changing leaves the preview alone.
    await ev(`document.querySelector('#preview').dataset.mark = '1'`);
    srv.write('Other.md', '# Other\n\nhello\n');
    await sleep(4500);
    ok('an unrelated note does not redraw the preview', (await ev(`document.querySelector('#preview').dataset.mark`)) === '1');
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
