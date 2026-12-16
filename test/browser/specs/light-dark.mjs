// A theme for light and one for dark (Settings → Appearance), and a button that switches between them.
// The pair follows you between devices; which side shows is each device's own.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const own = { id: 'my-night', name: 'Night', dark: true, colors: { bg: '#101820', panel: '#16202a', surface: '#1b2733', line: '#333333', text: '#e8eef4', muted: '#99a0a8', accent: '#55aaff', accentSoft: '#223344', danger: '#ee6666', warn: '#ddaa44', mark: '#554411', codeBg: '#1a222a' } };
  // Someone who had picked Solarized Dark before there were two themes.
  const srv = await startServer({ notes: { 'Hello.md': '# Hello\n' }, config: { customThemes: [own], prefs: { theme: 'solarized-dark' }, features: { themes: true } } });
  const br = await startBrowser();
  const t = await tab(br), { ev } = t;
  const theme = () => ev('document.documentElement.dataset.theme');
  const prefs = async () => (await srv.api('GET', '/api/config')).prefs;
  const click = async (sel) => { await ev(`document.querySelector(${JSON.stringify(sel)}).click()`); await sleep(250); };
  const checked = () => ev(`[...document.querySelectorAll('#themes [aria-checked="true"]')].map(b => b.dataset.id).join()`);
  try {
    await t.goto(srv.url + '/'); await sleep(600);
    ok('the theme from before still shows', (await theme()) === 'solarized-dark', await theme());
    ok('the button offers light', (await ev(`document.querySelector('#btn-mode').title`)) === 'Switch to light');
    await click('#btn-mode');
    ok('its light partner is filled in', (await theme()) === 'solarized-light', await theme());
    ok('the button shows one icon, now for dark', (await ev(`document.querySelector('#btn-mode').title + [...document.querySelectorAll('#btn-mode svg')].filter(s => getComputedStyle(s).display !== 'none').length`)) === 'Switch to dark1');
    await t.goto(srv.url + '/?again'); await sleep(400);
    ok('it stays after a reload', (await theme()) === 'solarized-light', await theme());

    await click('#btn-settings'); await click('.set-nav [data-sec="appearance"]');
    ok('Settings: both picked, in their own groups', (await checked()) === 'solarized-light,solarized-dark', await checked());
    ok('Settings: the mode is Light', (await ev(`document.querySelector('#theme-mode [aria-checked="true"]').dataset.mode`)) === 'light');
    ok('Settings: the mode switch can be seen and read', await ev(`[...document.querySelectorAll('#theme-mode button')].every(b => { const r = b.getBoundingClientRect(), p = b.parentElement.getBoundingClientRect(); return r.height > 20 && p.height >= r.height; })`));
    await click('#themes [data-id="my-night"]');
    ok('picking the dark theme while light changes nothing on screen', (await theme()) === 'solarized-light' && (await checked()) === 'solarized-light,my-night', await checked());
    await click('#themes [data-id="sepia"]');
    ok('picking a light one shows at once', (await theme()) === 'sepia');
    await waitFor(async () => (await prefs()).themes?.light === 'sepia').catch(() => {});
    ok('the pair is saved, the mode is not', JSON.stringify((await prefs()).themes) === '{"light":"sepia","dark":"my-night"}' && !JSON.stringify(await prefs()).includes('ode"'), JSON.stringify(await prefs()));
    await click('#theme-mode [data-mode="dark"]');
    ok('Dark shows your own theme', (await theme()) === 'my-night' && (await ev(`getComputedStyle(document.body).backgroundColor`)) === 'rgb(16, 24, 32)', await theme());

    if (!t.page) {
      const system = (v) => t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v }] }).then(() => sleep(300));
      await system('light'); await click('#theme-mode [data-mode="system"]');
      const a = await theme(); await system('dark'); const b = await theme();
      ok('Follow device: the pair follows it', a === 'sepia' && b === 'my-night', `${a} ${b}`);
      await ev(`document.querySelector('#dlg-settings').close()`);
      await click('#btn-mode');
      ok('the button overrides it, and says so', (await theme()) === 'sepia' && /Follow device/.test(await ev(`document.querySelector('#toast').textContent`)), await theme());
      await system('light'); await system('dark');
      ok('and stays', (await theme()) === 'sepia');
    } else { await ev(`document.querySelector('#dlg-settings').close()`); await ev(`window.tickmarkTheme.setMode('light')`); }

    // Another change arrives from another device: the pair changes here, the side doesn't.
    await srv.api('PUT', '/api/config', { prefs: { themes: { light: 'catppuccin-latte', dark: 'nord' } } });
    await waitFor(async () => (await theme()) === 'catppuccin-latte').catch(() => {});
    ok('a pair picked on another device arrives live, still light here', (await theme()) === 'catppuccin-latte', await theme());
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true }))`); await sleep(300);
    await ev(`(() => { const i = document.activeElement; i.value = 'switch light'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300);
    await t.key('Enter'); await sleep(400);
    ok('the palette switches too', (await theme()) === 'nord', await theme());

    // A custom theme that's deleted: plain Dark takes its place.
    await ev(`window.tickmarkTheme.setPair({ dark: 'my-night' })`);
    await ev(`window.tickmarkThemes.apply([])`);
    ok('its theme gone: plain Dark', (await theme()) === 'dark', await theme());
    ok('no page errors', !t.errors.length, t.errors.join('\n'));

    const m = await tab(br, { width: 360, height: 740, mobile: true });
    try {
      await m.goto(srv.url + '/'); await m.ev(`document.querySelector('#app').classList.add('sidebar-open')`); await sleep(500);
      ok('phone: the button is on screen beside Settings', await m.ev(`(() => { const a = document.querySelector('#btn-mode').getBoundingClientRect(), b = document.querySelector('#btn-settings').getBoundingClientRect(); return a.width > 20 && a.left >= 0 && a.right <= b.left + 1 && b.right <= innerWidth; })()`));
      const x = await m.ev(`document.documentElement.dataset.theme`); await m.ev(`document.querySelector('#btn-mode').click()`); await sleep(200);
      ok('phone: it switches', x !== await m.ev(`document.documentElement.dataset.theme`));
      ok('phone: no page errors', !m.errors.length, m.errors.join('\n'));
    } finally { await m.close(); }
    if (process.env.TICKMARK_SHOTS && !t.page) {
      const fs = await import('node:fs');
      await ev(`window.tickmarkTheme.setPair({ light: 'sepia', dark: 'nord' })`);
      for (const mode of ['light', 'dark']) {
        await ev(`window.tickmarkTheme.setMode('${mode}')`); await click('#btn-settings'); await click('.set-nav [data-sec="appearance"]'); await sleep(400);
        fs.writeFileSync(`${process.env.TICKMARK_SHOTS}/settings-${mode}.png`, Buffer.from((await t.send('Page.captureScreenshot')).result.data, 'base64'));
        await ev(`document.querySelector('#dlg-settings').close()`); await sleep(200);
        fs.writeFileSync(`${process.env.TICKMARK_SHOTS}/app-${mode}.png`, Buffer.from((await t.send('Page.captureScreenshot')).result.data, 'base64'));
      }
    }
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
