// A shared note sam can't save to any more (made read-only, or no longer shared) while what sam typed
// can't be copied into sam's own notes either (the server fails that): the text stays queued on this
// device, and once the copy works it lands as "(my unsaved copy)" exactly once.
import fs from 'node:fs';
import path from 'node:path';
import { cdpOnly, ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  if (cdpOnly('shared-rescue')) return;
  const srv = await startServer();
  const br = await startBrowser();
  const json = { 'Content-Type': 'application/json' };
  const call = (m, p, body, Cookie = '') => fetch(srv.url + p, { method: m, headers: { ...json, Cookie }, body: body ? JSON.stringify(body) : undefined });
  const signIn = async (username) => (await call('POST', '/api/auth/login', { username, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  let failCopies = false, failed = 0;
  const s = await tab(br, { onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = d.params;
    // POST /api/file is how a rescued copy is made (sam's own new note).
    if (failCopies && request.method === 'POST' && /\/api\/file$/.test(request.url)) {
      failed++;
      return api.send('Fetch.fulfillRequest', { requestId, responseCode: 500, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from('{"error":"disk full"}').toString('base64') });
    }
    api.send('Fetch.continueRequest', { requestId });
  } });
  const mine = () => fs.readdirSync(path.join(srv.vault, 'sam')).filter((f) => f.includes('my unsaved copy')).sort();
  const copy = (f) => fs.readFileSync(path.join(srv.vault, 'sam', f), 'utf8');
  const queued = (word) => s.ev(`Object.keys(localStorage).some((k) => k.includes('pending:.shared/') && localStorage[k].includes(${JSON.stringify(word)}))`);
  const typeAtStart = async (words) => { await s.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(0,0)})()`); await s.type(words); };
  try {
    await call('POST', '/api/setup/admin', { name: 'alex', password: 'correct horse' });
    const ca = await signIn('alex');
    await call('POST', '/api/users', { name: 'sam', password: 'correct horse' }, ca);
    const cs = await signIn('sam');
    for (const c of [ca, cs]) await call('PUT', '/api/config', { features: { folderShare: true } }, c);
    await call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n\n- [ ] Book the hall\n' }, ca);
    await call('POST', '/api/file', { path: 'Work/Menu.md', content: '# Menu\n' }, ca);
    const id = (await (await call('POST', '/api/folder-shares', { path: 'Work', to: 'sam', edit: true }, ca)).json()).id;
    const setEdit = (edit) => call('PUT', '/api/folder-shares', { id, edit }, ca);

    await s.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
    await s.goto(srv.url + '/');
    await s.ev(`(()=>{const f=document.querySelector('#login-form');f.username.value='sam';f.password.value='correct horse';f.requestSubmit()})()`);
    await waitFor(() => s.ev(`!!document.querySelector('#shared-tree .t-row.folder')`)); await sleep(800);
    await s.ev(`document.querySelector('#shared-tree .t-row.folder').click()`); await sleep(300);
    const openShared = async (name) => { await s.ev(`[...document.querySelectorAll('#shared-tree .t-row.file')].find(r=>r.textContent.trim()===${JSON.stringify(name)}).click()`); await sleep(900); };

    // 1. Made read-only while sam has typed, and the copy fails.
    await openShared('Plan');
    failCopies = true;
    await typeAtStart('Words one\n'); await sleep(50);
    await setEdit(false);
    ok('read-only: the copy was tried and failed', await waitFor(() => failed > 0).catch(() => false));
    await sleep(500);
    ok('…the text is kept on this device', await queued('Words one'));
    ok("…not in alex's note", !fs.readFileSync(path.join(srv.vault, 'alex', 'Work/Plan.md'), 'utf8').includes('Words one'));
    failCopies = false;
    ok('once copies work, it lands in sam\'s own notes (retried within 15 s)', await waitFor(() => mine().length === 1, 20000).catch(() => false), mine().join());
    ok('…with what sam typed', mine().length === 1 && copy(mine()[0]).startsWith('Words one'));
    ok('…and leaves the device queue', !(await queued('Words one')));
    await sleep(16000); // another retry round: no second copy
    ok('…only once', mine().length === 1, mine().join());

    // 2. No longer shared while sam has typed, and the copy fails.
    await setEdit(true); await sleep(1200);
    await openShared('Menu');
    failed = 0; failCopies = true;
    await typeAtStart('Words two\n'); await sleep(50);
    await call('DELETE', `/api/folder-shares?id=${id}`, null, ca);
    ok('stopped: the copy was tried and failed', await waitFor(() => failed > 0).catch(() => false));
    ok('…the note closes anyway', await waitFor(() => s.ev(`document.querySelector('#editor').hidden`)).catch(() => false));
    ok('…and the text is kept on this device', await queued('Words two'));
    failCopies = false;
    ok('once copies work, it lands in sam\'s own notes', await waitFor(() => mine().length === 2, 20000).catch(() => false), mine().join());
    ok('…with what sam typed', mine().some((f) => copy(f).startsWith('Words two')));
    await sleep(16000);
    ok('…only once, and the queue is empty', mine().length === 2 && !(await queued('Words two')), mine().join());
    ok('no errors on the page', !s.errors.length, s.errors.join(' | '));
  } finally { await br.stop(); await srv.stop(); }
}
