// User profiles (Settings → Account): display name, email and picture; how others see them (the Share
// dialog, Users); managing stays by user name. And the preview without frontmatter, the draft label
// beside Save, live cursors between people who can edit without Live collaboration, and the changelog.
import fs from 'node:fs';
import { ok, sleep, startServer, startBrowser, tab, tapOn, waitFor } from '../lib.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
export default async function () {
  const srv = await startServer({ env: { TICKMARK_FEATURES: 'folderShare' } });
  const br = await startBrowser(), br2 = await startBrowser();
  const call = (method, p, body, Cookie = '') => fetch(srv.url + p, { method, headers: { 'Content-Type': 'application/json', Cookie }, body: body && JSON.stringify(body) });
  const signIn = async (username) => (await call('POST', '/api/auth/login', { username, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  const a = await tab(br), s = await tab(br2, { width: 390, height: 844, mobile: true });
  const shot = async (t, name) => { if (process.env.TICKMARK_SHOTS && !t.page) fs.writeFileSync(`${process.env.TICKMARK_SHOTS}/${name}.png`, Buffer.from((await t.send('Page.captureScreenshot')).result.data, 'base64')); };
  const login = async (t, name) => {
    await t.goto(srv.url + '/');
    await t.ev(`(()=>{const f=document.querySelector('#login-form');f.username.value='${name}';f.password.value='correct horse';f.requestSubmit()})()`);
    await waitFor(() => t.ev(`!!document.querySelector('#tree')?.textContent`)); await sleep(1000);
  };
  const until = (fn) => waitFor(fn).then(() => true, () => false);
  try {
    await call('POST', '/api/setup/admin', { name: 'alex', password: 'correct horse' });
    const ca = await signIn('alex');
    await call('POST', '/api/users', { name: 'sam', password: 'correct horse' }, ca);
    const cs = await signIn('sam');
    await call('POST', '/api/file', { path: 'Plan.md', content: '---\ntags: [work]\nword-goal: 900\n---\n# Plan\n\nHello there.\n' }, ca);
    await call('POST', '/api/file', { path: 'Mine.md', content: 'x\n' }, cs);
    await login(a, 'alex'); await login(s, 'sam');

    await s.ev(`document.querySelector('#btn-settings').click()`); await sleep(400);
    if (await s.ev(`!document.querySelector('.set-wrap').classList.contains('nav-open')`)) { await tapOn(s, '.set-menu-btn'); await sleep(400); }
    await tapOn(s, '.set-nav [data-sec="features"] + .set-twist'); await sleep(500);
    ok('phone: an arrow unfolds its section and leaves the menu open', await s.ev(`(()=>{const b=document.querySelector('.set-nav .set-sub[data-of="features"] button');const r=b?.getBoundingClientRect();return !!r&&r.width>0&&r.left>=0&&document.querySelector('#set-title').textContent!=='Features'})()`));
    await shot(s, 'settings-phone');
    await s.ev(`document.querySelector('.set-nav [data-sec="account"]').click()`); await sleep(700);
    await s.ev(`(()=>{document.querySelector('#me-display').value='Sam <b>Lee</b>';document.querySelector('#me-email').value='sam@example.com';document.querySelector('#me-profile').requestSubmit()})()`); await sleep(700);
    const prof = await (await call('GET', '/api/account/profile', null, cs)).json();
    ok('display name and email are saved', prof.own.displayName === 'Sam <b>Lee</b>' && prof.email === 'sam@example.com', JSON.stringify(prof));
    ok('no provider fields without SSO', await s.ev(`document.querySelector('#me-idp').hidden`));
    ok('a phone picture is refused if it is no image', (await call('PUT', '/api/account/profile', { avatar: 'data:image/svg+xml;base64,AAAA' }, cs)).status === 400);
    ok('a picture is saved', (await call('PUT', '/api/account/profile', { avatar: PNG }, cs)).status === 200);
    await shot(s, 'profile-phone');
    ok('Profile and Change password line up', await s.ev(`(()=>{const x=(q)=>document.querySelector(q).getBoundingClientRect().left;return x('#me-profile h4')===x('#me-password h4')})()`));
    ok('the page fits a phone', await s.ev(`document.documentElement.scrollWidth <= innerWidth`));

    await a.openNote('Plan'); await a.view('read');
    ok('Preview hides the frontmatter', await a.ev(`/Hello there/.test(document.querySelector('#preview').textContent) && !/word-goal|tags:/.test(document.querySelector('#preview').textContent)`));
    await a.ev(`(()=>{const r=document.querySelector('#tree [data-path="Plan.md"]'),b=r.getBoundingClientRect();r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+5,clientY:b.top+5}))})()`); await sleep(200);
    await a.ev(`[...document.querySelectorAll('#menu button')].find(b=>b.textContent.trim()==='Share…').click()`); await sleep(900);
    const who = `document.querySelector('#share-people-list li[data-to="sam"]')`;
    ok('Share shows the display name as text, the user name and the picture', await a.ev(`${who}.querySelector('b').textContent==='Sam <b>Lee</b>' && /sam$/.test(${who}.querySelector('.who').textContent.trim()) && ${who}.querySelector('.avatar img')?.naturalWidth===1`), await a.ev(`${who}.innerHTML`));
    await shot(a, 'share-profile');
    await a.ev(`${who}.querySelector('[data-act="share"]').click()`); await sleep(700);
    await a.ev(`(()=>{const x=${who}.querySelector('select');x.value='edit';x.dispatchEvent(new Event('change',{bubbles:true}))})()`); await sleep(700);
    await a.ev(`document.querySelector('#dlg-share').close()`);
    await s.ev(`document.querySelector('#dlg-settings').close()`);
    await waitFor(() => s.ev(`/Plan/.test(document.querySelector('#shared-tree').textContent)`));
    await s.ev(`[...document.querySelectorAll('#shared-tree .t-row')].find(r=>/Plan/.test(r.textContent)).click()`);
    ok('cursors are live between people who can edit, with Live collaboration off', await until(() => a.ev(`document.querySelector('#presence .pchip')?.title.startsWith('Sam <b>Lee</b> (sam)')`)), await a.ev(`document.querySelector('#presence').innerHTML`));
    await call('PUT', '/api/folder-shares', { id: (await (await call('GET', '/api/folder-shares', null, ca)).json()).outgoing[0].id, edit: false }, ca);
    ok('…and stop when it turns read-only', await until(() => a.ev(`!document.querySelector('#presence .pchip')`)));

    await a.view('edit');
    await a.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`); await a.type('More.'); await sleep(300);
    ok('typed text says Draft beside the Save button', /^Draft saved/.test(await a.ev(`document.querySelector('#save-state').textContent`)) && !(await a.ev(`document.querySelector('#btn-save').hidden`)), await a.ev(`document.querySelector('#save-state').textContent`));
    await a.ev(`document.querySelector('#btn-save').click()`); await sleep(900);
    ok('Save makes it just Saved, and the button goes', /^Saved/.test(await a.ev(`document.querySelector('#save-state').textContent`)) && await a.ev(`document.querySelector('#btn-save').hidden`));

    await a.ev(`document.querySelector('#btn-settings').click()`); await sleep(500);
    await a.ev(`document.querySelector('.set-nav [data-sec="users"]').click()`); await sleep(700);
    ok('Users shows the name, user name and email', /Sam <b>Lee<\/b> sam.*sam@example\.com/.test(await a.ev(`document.querySelector('#users-list').textContent`)), await a.ev(`document.querySelector('#users-list').textContent`));
    await shot(a, 'users');
    await a.ev(`document.querySelector('.set-nav [data-sec="about"]').click()`); await sleep(500);
    await a.ev(`document.querySelector('#about-changelog').click()`); await sleep(900);
    ok('About opens the changelog', await a.ev(`document.querySelector('#dlg-changelog').open && /0\.29\.0/.test(document.querySelector('#changelog').textContent)`));
    ok('…using the whole width of its dialog', await a.ev(`document.querySelector('#changelog').getBoundingClientRect().width > document.querySelector('#dlg-changelog').getBoundingClientRect().width - 20`));
    await shot(a, 'changelog');
    ok('no page errors', !a.errors.length && !s.errors.length, [...a.errors, ...s.errors].join(' | '));
  } finally { await a.close(); await s.close(); await br.stop(); await br2.stop(); await srv.stop(); }
}
