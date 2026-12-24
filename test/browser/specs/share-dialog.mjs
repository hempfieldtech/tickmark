// The Share dialog: people here first, then a public link, the same for a note and a folder. A single
// note shared with someone, Settings → Sharing, and Public links under Shared folders and notes.
import fs from 'node:fs';
import path from 'node:path';
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ env: { TICKMARK_PUBLIC_URL: 'https://notes.example.com' } });
  const br = await startBrowser(), br2 = await startBrowser();
  const call = (method, p, body, Cookie = '') => fetch(srv.url + p, { method, headers: { 'Content-Type': 'application/json', Cookie }, body: JSON.stringify(body) });
  const signIn = async (username) => (await call('POST', '/api/auth/login', { username, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  const a = await tab(br), s = await tab(br2, { width: 390, height: 844, mobile: true });
  const until = (fn) => waitFor(fn).then(() => true, () => false);
  const login = async (t, name) => {
    await t.goto(srv.url + '/');
    await t.ev(`(()=>{const f=document.querySelector('#login-form');f.username.value=${JSON.stringify(name)};f.password.value='correct horse';f.requestSubmit()})()`);
    await waitFor(() => t.ev(`!!document.querySelector('#tree')?.textContent`)); await sleep(1200);
  };
  const menu = async (t, sel, label) => {
    await t.ev(`(()=>{const r=document.querySelector(${JSON.stringify(sel)});const b=r.getBoundingClientRect();r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+5,clientY:b.top+5}))})()`);
    await sleep(200);
    const l = await t.ev(`[...document.querySelectorAll('#menu button')].map(b=>b.textContent.trim())`);
    if (label) { await t.ev(`[...document.querySelectorAll('#menu button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`); await sleep(700); }
    else await t.ev(`document.querySelector('#menu').hidden=true`);
    return l;
  };
  const pick = (t, sel, v) => t.ev(`(()=>{const x=document.querySelector(${JSON.stringify(sel)});x.value=${JSON.stringify(v)};x.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const close = (t, id) => t.ev(`document.querySelector('${id}').close()`);
  const seen = (t, sel) => t.ev(`(()=>{const x=document.querySelector(${JSON.stringify(sel)});return !!x&&x.getClientRects().length>0})()`);
  const shot = async (t, name) => { if (process.env.TICKMARK_SHOTS && !t.page) fs.writeFileSync(`${process.env.TICKMARK_SHOTS}/${name}.png`, Buffer.from((await t.send('Page.captureScreenshot')).result.data, 'base64')); };
  const SAM = '#share-people-list li[data-to="sam"]', PERSON = SAM + ' select';
  const click = async (t, sel) => { await t.ev(`document.querySelector(${JSON.stringify(sel)}).click()`); await sleep(800); };
  const answer = async (t, yes = true) => { await waitFor(() => t.ev(`document.querySelector('#dlg-confirm').open`)); await t.ev(`document.querySelector('${yes ? '#confirm-ok' : '#confirm-cancel'}').click()`); await sleep(900); };
  const names = (t, sel) => t.ev(`[...document.querySelectorAll(${JSON.stringify(sel)}+' option')].map(o=>o.textContent).join()`);
  try {
    await call('POST', '/api/setup/admin', { name: 'alex', password: 'correct horse' });
    const ca = await signIn('alex');
    await call('POST', '/api/users', { name: 'sam', password: 'correct horse' }, ca);
    const cs = await signIn('sam');
    await call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n\n- [ ] Book the hall\n' }, ca);
    await call('POST', '/api/file', { path: 'Work/Other.md', content: 'other\n' }, ca);
    await call('PUT', '/api/config', { features: { folderShare: true, publicLinks: true, collab: false } }, ca);
    await call('PUT', '/api/config', { features: { folderShare: true } }, cs);
    await login(a, 'alex'); await login(s, 'sam');

    const l = await menu(a, '#tree [data-folder="Work"]');
    ok('a folder has one Share… in its menu', l.filter((x) => /^Share/.test(x)).join() === 'Share…', l.join());
    await a.ev(`document.querySelector('#tree [data-folder="Work"]').click()`); await sleep(300);
    await menu(a, '#tree [data-path="Work/Plan.md"]', 'Share…');
    ok('a note: people here first, then the public link', await a.ev(`(()=>{const p=document.querySelector('#share-people').getBoundingClientRect(),q=document.querySelector('#share-public').getBoundingClientRect();return p.height>0&&q.height>0&&p.bottom<=q.top})()`));
    ok('each name shows beside its button', await a.ev(`[...document.querySelectorAll('#share-people-list li')].every(l=>{const b=l.querySelector('b').getBoundingClientRect(),x=l.querySelector('select,button').getBoundingClientRect();return b.width>20&&b.height<30&&b.right<=x.left&&x.width<160})`));
    ok('not shared yet: a Share button per person, no menus and no link', await seen(a, SAM + ' [data-act="share"]') && !(await seen(a, PERSON)) && !(await seen(a, '#share-public-access')) && !(await seen(a, '#share-url')) && !(await seen(a, '#btn-share-remove')));
    ok('no class an ad blocker hides (Brave Shields took .share-head)', await a.ev(`!document.querySelector('.share-head, .share-title, .share-wrap')`));
    ok('Create public link is on the line of its heading', await a.ev(`(()=>{const h=document.querySelector('#share-public-h').getBoundingClientRect(),b=document.querySelector('#btn-share-create').getBoundingClientRect();return b.width>0&&b.left>h.right&&Math.abs((b.top+b.bottom)/2-(h.top+h.bottom)/2)<4})()`));
    await shot(a, 'share-none');
    await click(a, SAM + ' [data-act="share"]');
    ok('Share: read only first, with a menu and Remove beside the name', (await a.ev(`document.querySelector('${PERSON}').value`)) === 'read' && (await names(a, PERSON)) === 'Read only,Can edit' && await seen(a, SAM + ' [data-act="remove"]'));
    await pick(a, PERSON, 'edit');
    ok('sam sees the note under Shared with me, without the folder it is in', await until(() => s.ev(`/Plan/.test(document.querySelector('#shared-tree').textContent)`)) && !(await s.ev(`/Work|Other/.test(document.querySelector('#shared-tree').textContent)`)), await s.ev(`document.querySelector('#shared-tree').textContent`));
    await click(a, '#btn-share-create');
    ok('a public link, to read', (await a.ev(`document.querySelector('#share-url').value`)).startsWith('https://notes.example.com/s/') && /can read this note\./.test(await a.ev(`document.querySelector('#share-what').textContent`)));
    const url = await a.ev(`document.querySelector('#share-url').value`);
    ok('Live collaboration off: the link only has Read only, and a line under the heading says why', (await names(a, '#share-public-access')) === 'Read only' && await seen(a, '#share-collab-off') && /needs Live collaboration/.test(await a.ev(`document.querySelector('#share-collab-off').textContent`)) && !(await seen(a, '#btn-share-create')));
    ok('…under the heading, above the link', await a.ev(`(()=>{const h=document.querySelector('#share-public-h').getBoundingClientRect(),n=document.querySelector('#share-collab-off').getBoundingClientRect(),u=document.querySelector('#share-public-row').getBoundingClientRect();return n.top>=h.bottom&&n.bottom<=u.top})()`));
    ok('…and people can still be given Can edit', (await names(a, PERSON)) === 'Read only,Can edit');
    await shot(a, 'share-collab-off');
    ok('Remove public link comes last', await a.ev(`(()=>{const b=document.querySelector('#btn-share-remove');return b.classList.contains('danger')&&b.getClientRects().length>0&&b===b.parentElement.lastElementChild})()`));
    await close(a, '#dlg-share');
    await call('PUT', '/api/config', { features: { collab: true } }, ca); await a.goto(srv.url + '/'); await sleep(1500);
    await a.ev(`document.querySelector('#tree [data-path="Work/Plan.md"]')?.getClientRects().length || document.querySelector('#tree [data-folder="Work"]').click()`); await sleep(400);
    await menu(a, '#tree [data-path="Work/Plan.md"]', 'Share…');
    ok('Live collaboration on: Can edit is offered and the line is gone', (await names(a, '#share-public-access')) === 'Read only,Can edit' && !(await seen(a, '#share-collab-off')));
    await pick(a, '#share-public-access', 'edit'); await sleep(900);
    ok('the same link, now to edit', (await a.ev(`document.querySelector('#share-url').value`)) === url && /read and edit/.test(await a.ev(`document.querySelector('#share-what').textContent`)));
    await shot(a, 'share-note');
    await close(a, '#dlg-share');
    ok('the note has the shared mark in the tree', await a.ev(`!!document.querySelector('#tree [data-path="Work/Plan.md"] .t-people')`));

    // sam, on a phone.
    await s.ev(`document.querySelector('#app').classList.add('sidebar-open')`); await sleep(300); await shot(s, 'shared-with-me-phone');
    await s.ev(`document.querySelector('#shared-tree .t-row.file').click()`); await sleep(1200);
    await s.view('read'); await s.ev(`document.querySelector('#preview input.task-cb').click()`);
    ok("a tick by sam reaches alex's note", await until(() => /\[x\] Book/.test(fs.readFileSync(path.join(srv.vault, 'alex', 'Work/Plan.md'), 'utf8'))));
    ok("its name is alex's to change", await s.ev(`document.querySelector('#title').disabled && !document.querySelector('#editor').readOnly`));
    await s.ev(`document.querySelector('#btn-more').click()`); await sleep(200);
    const more = await s.ev(`[...document.querySelectorAll('#menu button')].map(b=>b.textContent.trim())`);
    ok('⋯ offers neither the trash nor sharing it on', more.includes('Properties…') && !more.some((x) => /trash|^Share/.test(x)), more.join());
    await s.ev(`document.querySelector('#menu').hidden=true`);
    await call('POST', '/api/rename', { from: 'Work/Plan.md', to: 'Work/Big plan.md' }, ca);
    ok('alex renames it: the open note follows', await until(() => s.ev(`document.querySelector('#title').value==='Big plan' && /Book/.test(document.querySelector('#editor').value)`)), await s.ev(`document.querySelector('#title').value`));

    // The folder it is in, and a note in a shared folder.
    await sleep(800);
    await menu(a, '#tree [data-folder="Work"]', 'Share…');
    await click(a, SAM + ' [data-act="share"]');
    ok('the folder too: says the note is shared already, and nothing changes', /already shared with sam/.test(await a.ev(`document.querySelector('#toast').textContent`)) && !(await seen(a, PERSON)), await a.ev(`document.querySelector('#toast').textContent`));
    await close(a, '#dlg-share');
    await menu(a, '#tree [data-path="Work/Big plan.md"]', 'Share…');
    ok('the link is still on it after the rename', (await a.ev(`document.querySelector('#share-url').value`)) === url);
    await click(a, SAM + ' [data-act="remove"]'); await answer(a, false);
    ok('Remove asks first', (await a.ev(`document.querySelector('${PERSON}').value`)) === 'edit');
    await click(a, SAM + ' [data-act="remove"]'); await answer(a);
    ok('Remove: it leaves sam', await until(() => s.ev(`document.querySelector('#shared-tree').hidden && document.querySelector('#editor').hidden`)));
    await close(a, '#dlg-share');
    await menu(a, '#tree [data-folder="Work"]', 'Share…'); await click(a, SAM + ' [data-act="share"]'); await shot(a, 'share-folder'); await close(a, '#dlg-share');
    await menu(a, '#tree [data-path="Work/Other.md"]', 'Share…');
    ok('a note in a shared folder says sam has it through the folder', /sam.*through the folder “Work”.*Read only/s.test(await a.ev(`document.querySelector('#share-people-list').textContent`)) && !(await seen(a, PERSON)));
    await close(a, '#dlg-share');

    // Settings.
    await a.ev(`document.querySelector('#btn-settings').click()`); await sleep(400);
    await a.ev(`document.querySelector('.set-nav [data-sec="shares"]').click()`); await sleep(900);
    ok('the folder keeps its shared mark', await a.ev(`!!document.querySelector('#tree [data-folder="Work"] .t-people')`));
    ok('Settings → Sharing lists both kinds', /Work.*with sam.*read only/s.test(await a.ev(`document.querySelector('#shares-people-list').textContent`)) && /Big plan/.test(await a.ev(`document.querySelector('#shares-list').textContent`)));
    await shot(a, 'settings-sharing');
    await a.ev(`document.querySelector('#shares-people-list [data-act="change"]').click()`); await sleep(700);
    await pick(a, PERSON, 'edit'); await sleep(800); await close(a, '#dlg-share');
    ok('Change… opens the dialog, and the list follows', await until(() => a.ev(`/can edit/.test(document.querySelector('#shares-people-list').textContent)`)));
    await a.ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(500);
    ok('Features: Public links is listed under Shared folders and notes', await a.ev(`!!document.querySelector('[data-feature="folderShare"]').closest('.feat-item').querySelector('.feat-opts [data-feature="publicLinks"]')`));
    await a.ev(`document.querySelector('[data-feature="folderShare"]').scrollIntoView({block:'center'})`); await shot(a, 'settings-features');
    await a.ev(`document.querySelector('[data-feature="folderShare"]').click()`); await sleep(900);
    ok('…with Live collaboration under them', await a.ev(`!!document.querySelector('[data-opts="publicLinks"] [data-feature="collab"]')`));
    ok('…and stays there by itself with that off', await a.ev(`(()=>{const x=document.querySelector('[data-feature="publicLinks"]');return x.checked&&!x.disabled})()`));
    await close(a, '#dlg-settings');
    await menu(a, '#tree [data-path="Work/Other.md"]', 'Share…');
    ok('public links only: no people in the dialog', !(await seen(a, '#share-people')) && await seen(a, '#share-public'));
    await click(a, '#btn-share-create');
    const gone = await a.ev(`document.querySelector('#share-url').value`), api = srv.url + '/api/public/' + gone.split('/s/')[1];
    const before = (await fetch(api)).status;
    await click(a, '#btn-share-remove'); await answer(a);
    ok('Remove public link: the link stops and the button to create one is back', before === 200 && (await fetch(api)).status === 404 && await seen(a, '#btn-share-create') && !(await seen(a, '#share-public-access')) && !(await seen(a, '#share-url')), `${before}`);
    await close(a, '#dlg-share');
    await call('PUT', '/api/config', { features: { publicLinks: false } }, ca); await a.goto(srv.url + '/'); await sleep(1500);
    ok('both off: no Share…', !(await menu(a, '#tree [data-folder="Work"]')).includes('Share…'));
    ok('no page errors', !a.errors.length && !s.errors.length, [...a.errors, ...s.errors].join(' | '));
    ok('nothing is wider than the phone', await s.ev(`document.documentElement.scrollWidth <= innerWidth`));
  } finally { await a.close(); await s.close(); await br.stop(); await br2.stop(); await srv.stop(); }
}
