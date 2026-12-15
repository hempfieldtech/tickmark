// Shared folders on a phone: open a folder under "Shared with me", edit a note, rename it and make one
// from the ⋯ menus, then leave the folder; the owner keeps everything.
import fs from 'node:fs';
import path from 'node:path';
import { ok, sleep, startServer, startBrowser, tab, waitFor, tapOn } from '../lib.mjs';

export default async function () {
  const srv = await startServer();
  const br = await startBrowser();
  const json = { 'Content-Type': 'application/json' };
  const call = (method, p, body, Cookie = '') => fetch(srv.url + p, { method, headers: { ...json, Cookie }, body: JSON.stringify(body) });
  const signIn = async (username) => (await call('POST', '/api/auth/login', { username, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  const t = await tab(br, { width: 390, height: 844, mobile: true });
  const { ev } = t;
  const until = (fn, ms = 8000) => waitFor(fn, ms).then(() => true, () => false);
  const file = (p) => path.join(srv.vault, 'alex', p), read = (p) => { try { return fs.readFileSync(file(p), 'utf8'); } catch { return null; } };
  const sidebar = async () => { await ev(`document.querySelector('#app').classList.add('sidebar-open')`); await sleep(400); };
  const pick = async (label) => { await sleep(300); await ev(`[...document.querySelectorAll('#menu button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`); await sleep(500); };
  const answer = (v) => ev(`(()=>{const d=[...document.querySelectorAll('dialog[open]')].pop(),i=d.querySelector('input');if(i&&${JSON.stringify(v)}!=null){i.value=${JSON.stringify(v)};i.dispatchEvent(new Event('input',{bubbles:true}))}(d.querySelector('button.primary,button[type=submit],button.danger')).click()})()`);
  try {
    await call('POST', '/api/setup/admin', { name: 'alex', password: 'correct horse' });
    const ca = await signIn('alex');
    await call('POST', '/api/users', { name: 'sam', password: 'correct horse' }, ca);
    const cs = await signIn('sam');
    await call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n\n- [ ] Book the hall\n' }, ca);
    for (const c of [ca, cs]) await call('PUT', '/api/config', { features: { folderShare: true } }, c);
    await call('POST', '/api/folder-shares', { path: 'Work', to: 'sam', edit: true }, ca);
    await t.goto(srv.url + '/');
    await ev(`(()=>{const f=document.querySelector('#login-form');f.username.value='sam';f.password.value='correct horse';f.requestSubmit()})()`);
    await sleep(2000); await sidebar();
    ok('Shared with me shows the folder', await until(() => ev(`/Work/.test(document.querySelector('#shared-tree')?.textContent)`)));
    await tapOn(t, '#shared-tree [data-share] .name'); await sleep(400);
    await tapOn(t, '#shared-tree .t-row.file .name'); await sleep(1200);
    await t.view('read');
    await tapOn(t, '#preview input.task-cb');
    ok("a tick reaches the owner's note", await until(() => /- \[x\] Book the hall/.test(read('Work/Plan.md'))), read('Work/Plan.md'));
    await sidebar(); await tapOn(t, '#shared-tree .t-row.file .t-more'); await pick('Rename…'); await answer('Big plan');
    ok('Rename from its menu', await until(() => read('Work/Big plan.md') != null && read('Work/Plan.md') == null), JSON.stringify(fs.readdirSync(file('Work'))));
    await sleep(800); await sidebar(); await tapOn(t, '#shared-tree [data-share] .t-more'); await pick('New note here'); await answer('Ideas');
    ok('New note here', await until(() => read('Work/Ideas.md') != null), JSON.stringify(fs.readdirSync(file('Work'))));
    ok('no sideways scrolling', await ev(`document.documentElement.scrollWidth <= innerWidth`));
    await sleep(1000); await sidebar(); await tapOn(t, '#shared-tree [data-share] .t-more'); await pick('Leave this folder…'); await answer(null);
    ok('Leave takes it out of the sidebar', await until(() => ev(`document.querySelector('#shared-tree').hidden`)));
    ok('…and the owner keeps the notes', read('Work/Ideas.md') != null && read('Work/Big plan.md') != null);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
