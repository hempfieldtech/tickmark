// The preview redraws by parts: typing changes only the blocks it touched (an embed or image elsewhere
// stays the same element, no flicker), checkboxes still tick their own line after lines move, sync
// marks follow a #sync tag typed into a heading, a slow note's preview waits for a pause in typing, and
// a long note shows its first part at once and the rest just after.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const big = ['# Big', ''];
  for (let s = 0; s < 40; s++) {
    big.push(`## Part ${s}`, '', `Text of part ${s} with **bold** and \`code\`.`, '');
    for (let i = 0; i < 20; i++) big.push(`- [ ] Item ${s}.${i} with some words to draw`);
    big.push('');
  }
  const srv = await startServer({
    notes: {
      'Parts.md': '# Parts\n\nFirst paragraph.\n\n![[Other]]\n\n## Tasks\n\n- [ ] One\n- [ ] Two\n\n## Later\n\n- [ ] Three\n',
      'Other.md': '# Other\n\nEmbedded text.\n',
      'Big.md': big.join('\n'),
    },
    // An account that is never reached, so items under a #sync heading get their sync state.
    config: { accounts: [{ id: 'a1', name: 'Test', url: 'http://127.0.0.1:9/', calendarUrl: 'http://127.0.0.1:9/c/', itemTags: ['task'], sectionTags: ['sync'] }] },
  });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const caretAfter = (s) => ev(`(() => { const e = document.querySelector('#editor'); const i = e.value.indexOf(${JSON.stringify(s)}) + ${s.length}; e.focus(); e.setSelectionRange(i, i); })()`);
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Parts');
    await t.view('split');
    await waitFor(() => ev(`/Embedded text/.test(document.querySelector('#preview .embed')?.textContent || '')`), 8000).catch(() => {});
    ok('the embed shows', await ev(`/Embedded text/.test(document.querySelector('#preview .embed')?.textContent || '')`));
    await ev(`document.querySelector('#preview .embed').closest('#preview > *').__kept = 1; document.querySelector('#preview h2').__kept = 1`);

    // Typing in the first paragraph: only that block is new.
    await caretAfter('First paragraph');
    await t.type(' more');
    await waitFor(() => ev(`/First paragraph more/.test(document.querySelector('#preview').textContent)`), 5000).catch(() => {});
    ok('the typed text shows', await ev(`/First paragraph more/.test(document.querySelector('#preview').textContent)`));
    ok('the embed block is the same element (not redrawn)', await ev(`document.querySelector('#preview .embed').closest('#preview > *').__kept === 1`));
    ok('a heading further down is the same element', await ev(`document.querySelector('#preview h2').__kept === 1`));

    // New lines above the tasks: every checkbox still ticks its own line.
    await caretAfter('First paragraph more.');
    await t.key('Enter'); await t.key('Enter'); await t.type('Inserted line.');
    await sleep(500);
    ok('the heading below stayed the same element after lines moved', await ev(`document.querySelector('#preview h2').__kept === 1`));
    await ev(`[...document.querySelectorAll('#preview input.task-cb')].find(cb => /Three/.test(cb.closest('li').textContent)).click()`);
    await sleep(300);
    ok("ticking Three edits Three's line", /- \[x\] Three/.test(await ev(`document.querySelector('#editor').value`)) && /- \[ \] One/.test(await ev(`document.querySelector('#editor').value`)), await ev(`document.querySelector('#editor').value`));
    ok('checkbox lines follow the new line numbers', await ev(`(() => { const v = document.querySelector('#editor').value.split('\\n'); return [...document.querySelectorAll('#preview input.task-cb')].every(cb => /\\[[ x]\\]/.test(v[+cb.dataset.line])); })()`));

    // #sync typed into a heading: the items under it, in blocks that didn't change, are now synced.
    ok('before: One is not synced', !(await ev(`[...document.querySelectorAll('#preview input.task-cb')].find(cb => /One/.test(cb.closest('li').textContent)).classList.contains('synced')`)));
    await caretAfter('## Tasks');
    await t.type(' #sync');
    await waitFor(() => ev(`[...document.querySelectorAll('#preview input.task-cb')].find(cb => /One/.test(cb.closest('li').textContent)).classList.contains('synced')`), 5000).catch(() => {});
    ok('after #sync: One and Two are synced', await ev(`[...document.querySelectorAll('#preview input.task-cb')].filter(cb => /One|Two/.test(cb.closest('li').textContent)).every(cb => cb.classList.contains('synced'))`));
    ok('the heading got its sync mark', await ev(`!!document.querySelector('#preview h2 .sync-mark')`));
    ok('Three (under another heading) is not synced', !(await ev(`[...document.querySelectorAll('#preview input.task-cb')].find(cb => /Three/.test(cb.closest('li').textContent)).classList.contains('synced')`)));
    await t.key('Backspace'); await t.key('Backspace'); await t.key('Backspace'); await t.key('Backspace'); await t.key('Backspace'); await t.key('Backspace');
    await waitFor(() => ev(`!document.querySelector('#preview h2 .sync-mark')`), 5000).catch(() => {});
    ok('removing #sync takes the marks away again', await ev(`!document.querySelector('#preview h2 .sync-mark') && ![...document.querySelectorAll('#preview input.task-cb')].some(cb => cb.classList.contains('synced'))`));

    // The embedded note changes elsewhere: its block is redrawn.
    srv.write('Other.md', '# Other\n\nChanged elsewhere.\n');
    await waitFor(() => ev(`/Changed elsewhere/.test(document.querySelector('#preview .embed')?.textContent || '')`), 8000).catch(() => {});
    ok('an embed whose note changed is redrawn', await ev(`/Changed elsewhere/.test(document.querySelector('#preview .embed')?.textContent || '')`));
    await ev(`document.querySelector('#editor').dispatchEvent(new Event('blur'))`); await sleep(500);
    await ev(`document.querySelector('#btn-save').click()`); await sleep(800); // saved: leaving doesn't ask Save / Discard

    // A long note: all of it shows, and its last checkbox ticks its own line.
    await t.openNote('Big');
    await waitFor(() => ev(`/Part 39/.test(document.querySelector('#preview').textContent)`), 8000).catch(() => {});
    ok('a long note shows to the end', await ev(`/Item 39\\.19/.test(document.querySelector('#preview').textContent)`));
    ok('every item has its checkbox numbered', await ev(`[...document.querySelectorAll('#preview input.task-cb')].every((cb, i) => cb.dataset.i == i && cb.dataset.line)`));
    await ev(`[...document.querySelectorAll('#preview input.task-cb')].at(-1).click()`);
    await sleep(300);
    ok('the last item ticks its own line', /- \[x\] Item 39\.19/.test(await ev(`document.querySelector('#editor').value`)));

    // Typing in it (slow to draw, under a CPU slowed 6 times): the preview waits for a pause.
    if (t.send && !t.page) await t.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    await caretAfter('# Big');
    await t.type('P'); // this draw is measured as slow…
    await waitFor(() => ev(`/BigP/.test(document.querySelector('#preview h1').textContent)`), 5000).catch(() => {});
    await sleep(300);
    await t.type('Q'); // …so this one waits
    await sleep(30);
    const early = await ev(`/BigPQ/.test(document.querySelector('#preview h1').textContent)`);
    await waitFor(() => ev(`/BigPQ/.test(document.querySelector('#preview h1').textContent)`), 5000).catch(() => {});
    if (t.send && !t.page) await t.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    // Only Chromium can slow its CPU down; elsewhere the note draws fast enough not to wait.
    if (t.send && !t.page) ok('a slow preview waits for a pause in typing', !early);
    ok('… then shows the typed text', await ev(`/BigPQ/.test(document.querySelector('#preview h1').textContent)`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
