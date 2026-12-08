// A public page leaves out embedded notes, and boards of notes outside the share, without a trace: no
// message, no empty box, no gap where the embed's paragraph was. Boards of shared notes still show.
import { ok, sleep, startServer, startBrowser, tab, waitFor, cdpOnly } from '../lib.mjs';

export default async function () {
  if (cdpOnly('public embeds')) return;
  const srv = await startServer({
    env: { TICKMARK_PUBLIC_URL: 'https://notes.example.com' },
    notes: {
      'Shared/Page.md': '# Page\n\nBefore\n\n![[Private]]\n\nMiddle ![[Private|inline]] text\n\n![[Private|kanban]]\n\n![[Board#Nope|kanban]]\n\n![[Board|kanban]]\n\nAfter\n',
      'Shared/Board.md': '# Board\n\n- [ ] Card one\n- [x] Card two\n',
      'Private.md': '# Private\n\nSecret words\n',
    },
  });
  const br = await startBrowser();
  const share = await srv.api('POST', '/api/shares', { path: 'Shared' });
  const p = await tab(br, {});
  try {
    await p.send('Page.navigate', { url: `${srv.url}/s/${share.token}/Page.md` });
    await waitFor(() => p.ev(`!!document.querySelector('#doc .kb-card')`), 10000).catch(() => {});
    await sleep(300);
    const text = await p.ev(`document.querySelector('#doc').textContent`);
    ok('no message about embedded notes', !/embedded|isn't shown|isn't part of this share|No heading/i.test(text), text);
    ok('nothing of the private note shows', !/Secret words/.test(text));
    ok('the inline embed leaves its paragraph text', /Middle\s+text/.test(text), text);
    ok('no empty paragraphs left behind', (await p.ev(`[...document.querySelectorAll('#doc p')].filter(x => !x.textContent.trim() && !x.children.length).length`)) === 0);
    ok('only the shared board is drawn', (await p.ev(`document.querySelectorAll('#doc .kanban-embed').length`)) === 1);
    ok('its cards show', (await p.ev(`document.querySelectorAll('#doc .kb-card').length`)) === 2);
    ok('the text around them stays', /Before/.test(text) && /After/.test(text));
  } finally { await p.close(); }
  await br.stop();
  await srv.stop();
}
