// Shared folders: alex shares a folder with sam from the folder's menu; sam edits it under "Shared with
// me", both see each other's changes and cursors, read-only really is, and stopping closes sam's note.
import fs from 'node:fs';
import path from 'node:path';
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer();
  const br = await startBrowser(), br2 = await startBrowser(); // one browser each: they're two people
  const json = { 'Content-Type': 'application/json' };
  const post = (p, body, Cookie = '') => fetch(srv.url + p, { method: 'POST', headers: { ...json, Cookie }, body: JSON.stringify(body) });
  const signIn = async (username) => (await post('/api/auth/login', { username, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  const a = await tab(br), s = await tab(br2);
  const file = (n, p) => path.join(srv.vault, n, p);
  const text = (t, sel) => t.ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  const click = (t, sel) => t.ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const menu = async (t, sel, label) => {
    await t.ev(`(()=>{const r=document.querySelector(${JSON.stringify(sel)});const b=r.getBoundingClientRect();r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+5,clientY:b.top+5}))})()`);
    await sleep(200);
    const l = await t.ev(`[...document.querySelectorAll('#menu button')].map(b=>b.textContent.trim())`);
    if (label) { await t.ev(`[...document.querySelectorAll('#menu button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`); await sleep(500); }
    return l;
  };
  /** Pick what sam can do, sharing it first if it isn't; '' stops sharing. */
  const access = async (t, v) => {
    const press = (act) => t.ev(`document.querySelector('#share-people-list [data-act="${act}"]')?.click()`);
    if (!v) { await press('remove'); await waitFor(() => t.ev(`document.querySelector('#dlg-confirm').open`)); return t.ev(`document.querySelector('#confirm-ok').click()`); }
    await press('share'); await waitFor(() => t.ev(`(()=>{const x=document.querySelector('#share-people-list select');return !!x&&!x.disabled})()`));
    await t.ev(`(()=>{const x=document.querySelector('#share-people-list select');x.value=${JSON.stringify(v)};x.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  };
  const login = async (t, name) => {
    await t.goto(srv.url + '/');
    await t.ev(`(()=>{const f=document.querySelector('#login-form');f.username.value=${JSON.stringify(name)};f.password.value='correct horse';f.requestSubmit()})()`);
    await waitFor(() => t.ev(`!!document.querySelector('#tree')?.textContent`)); await sleep(1200);
  };
  try {
    await post('/api/setup/admin', { name: 'alex', password: 'correct horse' });
    const ca = await signIn('alex');
    await post('/api/users', { name: 'sam', password: 'correct horse' }, ca);
    const cs = await signIn('sam');
    await post('/api/file', { path: 'Work/Plan.md', content: '# Plan\n\n- [ ] Book the hall\n- [ ] Order chairs\n\nSee [[Guests]] and [[Diary]].\n' }, ca);
    await post('/api/file', { path: 'Work/Guests.md', content: '# Guests\n' }, ca);
    await post('/api/file', { path: 'Diary.md', content: 'private\n' }, ca);
    await post('/api/file', { path: 'Guests.md', content: "sam's own guests\n" }, cs);
    const feats = (c, on) => fetch(srv.url + '/api/config', { method: 'PUT', headers: { ...json, Cookie: c }, body: JSON.stringify({ features: { folderShare: on } }) });
    await feats(ca, false); await feats(cs, false);
    await login(a, 'alex'); await login(s, 'sam');
    ok('switched off: no menu item', !(await menu(a, '#tree [data-folder="Work"]')).includes('Share…'));
    await a.ev(`document.querySelector('#menu').hidden=true`);
    for (const t of [a, s]) { await t.ev(`(()=>{const c=document.querySelector('[data-feature="folderShare"]');document.querySelector('#btn-settings')?.click();})()`); await sleep(600); await t.ev(`document.querySelector('[data-feature="folderShare"]').click()`); await sleep(600); await t.ev(`document.querySelector('#dlg-settings').close()`); }

    await menu(a, '#tree [data-folder="Work"]', 'Share…');
    ok('the dialog lists sam, without access', (await a.ev(`[...document.querySelectorAll('#share-people-list li')].map(o=>o.dataset.to+':'+!!o.querySelector('select')).join()`)) === 'sam:false');
    await access(a, 'edit'); await sleep(900);
    ok('…and what they can do once shared', (await a.ev(`document.querySelector('#share-people-list select').value`)) === 'edit');
    await a.ev(`document.querySelector('#dlg-share').close()`);
    ok("alex's folder is marked as shared", await a.ev(`!!document.querySelector('#tree [data-folder="Work"] .t-people')`));
    ok('sam sees it at once, with whose it is', /Shared with me.*Work.*alex/s.test(await text(s, '#shared-tree') || ''), await text(s, '#shared-tree'));
    ok('…apart from their own notes', !/Work/.test(await text(s, '#tree') || ''));

    await click(s, '#shared-tree .t-row.folder'); await sleep(300);
    await s.ev(`[...document.querySelectorAll('#shared-tree .t-row.file')].find(r=>r.textContent.trim()==='Plan').click()`); await sleep(900);
    await s.view('split');
    ok('it opens, saying whose folder it is in', (await text(s, '#crumbs')) === 'alex / Work /', await text(s, '#crumbs'));
    ok("a link goes to the shared note, not sam's own by that name", !(await s.ev(`document.querySelector('#preview a.wikilink[data-target="Guests"]').classList.contains('missing')`)));
    ok("…and a link out of the folder says nothing is there", await s.ev(`document.querySelector('#preview a.wikilink[data-target="Diary"]').classList.contains('missing')`));
    await s.ev(`document.querySelector('#preview a.wikilink[data-target="Guests"]').click()`); await sleep(900);
    ok('following it opens the shared one', (await s.ev(`document.querySelector('#editor').value`)) === '# Guests\n');
    await s.ev(`history.back()`); await sleep(1000);

    await a.ev(`document.querySelector('#tree [data-folder="Work"]').click()`); await sleep(200); await a.openNote('Plan'); await a.view('split');
    await s.ev(`document.querySelector('#preview input.task-cb').click()`);
    ok('a tick by sam shows for alex', await waitFor(() => a.ev(`/\\[x\\] Book the hall/.test(document.querySelector('#editor').value)`)).catch(() => false));
    ok("…in alex's own file", /\[x\] Book the hall/.test(fs.readFileSync(file('alex', 'Work/Plan.md'), 'utf8')));
    ok("…and no copy in sam's vault", !fs.readdirSync(file('sam', '.')).includes('Work'));
    ok('each sees the other is there', await waitFor(async () => (await a.ev(`document.querySelector('#presence .pchip')?.title||''`)).startsWith('sam') && (await s.ev(`document.querySelector('#presence .pchip')?.title||''`)).startsWith('alex')).catch(() => false));
    await a.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`); await a.type('From alex\n');
    ok('typing by alex shows for sam', await waitFor(() => s.ev(`document.querySelector('#editor').value.includes('From alex')`)).catch(() => false));
    ok("alex's cursor shows for sam", await waitFor(() => s.ev(`/alex/.test(document.querySelector('#cursors').textContent)`)).catch(() => false));
    await s.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(0,0)})()`); await s.type('From sam\n');
    ok('typing by sam shows for alex', await waitFor(() => a.ev(`document.querySelector('#editor').value.startsWith('From sam') && document.querySelector('#editor').value.includes('From alex')`)).catch(() => false));

    await s.ev(`document.querySelector('#btn-more').click()`); await sleep(200);
    const more = await s.ev(`[...document.querySelectorAll('#menu button')].map(b=>b.textContent.trim())`);
    ok('⋯ leaves out what only the owner can do', !more.some((l) => /^(Share|History|Deleted tasks|Attachments|Calendar)/.test(l)) && more.includes('Properties…'), more.join());
    await s.ev(`document.querySelector('#menu').hidden=true`);
    await s.ev(`document.querySelector('#btn-save').click()`); await sleep(800);

    // A file alex pastes shows for sam (from the share, not from sam's own files).
    await fetch(srv.url + '/api/attachments', { method: 'POST', headers: { ...json, Cookie: ca }, body: JSON.stringify({ name: 'dot.png', note: 'Work/Plan.md', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }) });
    await a.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`); await a.type('\n![dot](/attachments/dot.png)\n');
    ok('a picture in the note shows for sam', await waitFor(() => s.ev(`(()=>{const i=document.querySelector('#preview img');i?.scrollIntoView();return i?.naturalWidth===1})()`)).catch(() => false), await s.ev(`document.querySelector('#preview img')?.src`));
    await a.ev(`document.querySelector('#btn-save').click()`); await sleep(1200);

    // Read-only.
    await menu(a, '#tree [data-folder="Work"]', 'Share…');
    await access(a, 'read'); await sleep(1500);
    ok('made read-only: the open note says so and locks', /^Read-only: alex/.test(await text(s, '#crumbs')) && await s.ev(`document.querySelector('#editor').readOnly && document.querySelector('#title').disabled && document.querySelector('#preview input.task-cb').disabled`));
    const was = fs.readFileSync(file('alex', 'Work/Plan.md'), 'utf8');
    await s.ev(`document.querySelector('#editor').focus()`); await s.type('nope'); await s.ev(`document.querySelector('#preview input.task-cb').click()`); await sleep(800);
    ok('nothing sam does changes it', fs.readFileSync(file('alex', 'Work/Plan.md'), 'utf8') === was && !(await s.ev(`document.querySelector('#editor').value.includes('nope')`)));
    await access(a, 'edit'); await sleep(1500);
    ok('and editable again', await s.ev(`!document.querySelector('#editor').readOnly`));

    // Stopped while sam has typed something that isn't saved yet.
    await a.ev(`document.querySelector('#dlg-share').close()`); await a.ev(`document.querySelector('#tree [data-path="Diary.md"]').click()`); await sleep(1500);
    await s.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(0,0)})()`); await s.type('Unsaved words\n'); await sleep(100);
    await menu(a, '#tree [data-folder="Work"]', 'Share…');
    await access(a, ''); await sleep(2000);
    ok("stopping closes sam's open note and empties the list", await s.ev(`document.querySelector('#shared-tree').hidden && document.querySelector('#editor').hidden`));
    ok('what sam typed is kept as their own note', fs.existsSync(file('sam', 'Plan (my unsaved copy).md')) && fs.readFileSync(file('sam', 'Plan (my unsaved copy).md'), 'utf8').startsWith('Unsaved words'));
    ok("…and not in alex's", !fs.readFileSync(file('alex', 'Work/Plan.md'), 'utf8').includes('Unsaved words'));
    ok('no errors on either page', !a.errors.length && !s.errors.length, [...a.errors, ...s.errors].join(' | '));
  } finally { await br.stop(); await br2.stop(); await srv.stop(); }
}
