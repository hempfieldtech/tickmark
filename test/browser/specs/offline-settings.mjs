// Settings while the server can't be reached: About, Appearance and Editor still work, the Editor inside Features (About shows what
// the server said last time, with the offline notice on top); the sections that need the server are
// greyed out. A theme picked offline reaches the server once it's back.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Away.md': '# Away\n' } });
  const br = await startBrowser();
  const t = await tab(br, { mobile: true, width: 390, height: 844 });
  const { ev } = t;
  const nav = (sec) => ev(`(() => { const b = document.querySelector('#dlg-settings .set-nav [data-sec="${sec}"]'); return b ? { disabled: b.disabled, active: b.classList.contains('active') } : null; })()`);
  const go = (sec) => ev(`document.querySelector('#dlg-settings .set-nav [data-sec="${sec}"]').click()`);
  let paused = false;
  try {
    await t.goto(srv.url + '/');
    await waitFor(() => ev('!!navigator.serviceWorker?.controller'), 15000).catch(() => {});
    await t.goto(srv.url + '/');
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(1200); // About, online: remembered
    await ev(`document.querySelector('#dlg-settings').close()`);
    await srv.pause(); paused = true;
    await t.goto(srv.url + '/'); await sleep(5000);
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(1200);
    ok('offline: Settings opens on About', (await nav('about'))?.active);
    const about = await ev(`document.querySelector('#about-update').innerText + ' | ' + document.querySelector('#about-list').innerText`);
    ok('About says it is running offline', about.includes('Tickmark is running offline') && about.includes('sync once the connection is back'), about);
    ok('About still shows the server details it saw last', about.includes('Server build') && about.includes('This device'), about);
    ok('server-only sections are greyed out', (await nav('caldav'))?.disabled && (await nav('users'))?.disabled && (await nav('backup'))?.disabled);
    ok('Appearance and Features stay available', !(await nav('appearance'))?.disabled && !(await nav('features'))?.disabled);
    await go('features'); await sleep(600);
    ok('Features offline: the switches and templates are greyed out, Editor works', await ev(`document.querySelector('#features-list').inert && document.querySelector('#set-templates').inert && !document.querySelector('#set-editor').inert && !document.querySelector('#features-offline').hidden`));
    await ev(`document.querySelector('#opt-lines').click()`); await sleep(400);
    ok('…line numbers switch on offline', await ev(`document.querySelector('#opt-lines').checked`));
    await go('appearance'); await sleep(600);
    ok('Appearance opens', (await nav('appearance'))?.active);
    await ev(`document.querySelector('#themes .theme-opt[data-id="sepia"]').click()`); await sleep(800);
    ok('the theme applies offline', await ev(`document.documentElement.dataset.theme === 'sepia'`), await ev('document.documentElement.dataset.theme'));
    await srv.resume(); paused = false;
    await ev(`document.querySelector('#btn-sync').click()`); // check now
    await waitFor(async () => !(await nav('caldav'))?.disabled, 20000).catch(() => {});
    ok('back online: the sections come back', !(await nav('caldav'))?.disabled);
    await waitFor(async () => (await srv.api('GET', '/api/config')).prefs?.themes?.light === 'sepia', 10000).catch(() => {});
    ok('back online: the Features switches work again', await waitFor(async () => { await go('features'); return ev(`!document.querySelector('#features-list').inert && document.querySelector('#features-offline').hidden`); }, 8000).then(() => true, () => false));
    ok('the editor option picked offline is saved too', (await srv.api('GET', '/api/config')).prefs?.lineNumbers === true);
    ok('the theme picked offline is saved on the server', (await srv.api('GET', '/api/config')).prefs?.themes?.light === 'sepia', JSON.stringify((await srv.api('GET', '/api/config')).prefs));
  } finally { await t.close(); await br.stop(); if (paused) await srv.resume().catch(() => {}); await srv.stop(); }
}
