// Settings → Features → Editor → Zen mode makes Zen available: a button at the top right switches it, with
// "Enter Zen Mode (Ctrl+Shift+Enter)" / "Exit Zen Mode (Esc)" as its tooltip. Switching the setting on
// doesn't enter Zen. Off, there's no button, Ctrl+Shift+Enter does nothing and Focus and Typewriter are
// greyed out.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Alpha.md': '# Alpha\n\nline\n' } });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const zen = () => ev(`document.getElementById('app').classList.contains('zen')`);
  const btnShown = () => ev(`getComputedStyle(document.getElementById('btn-zen')).display !== 'none'`);
  const title = () => ev(`document.getElementById('btn-zen').title`);
  const setAvail = (on) => ev(`(()=>{const c=document.querySelector('#opt-zen');c.checked=${on};c.dispatchEvent(new Event('change'))})()`);
  const shortcut = async () => { await ev(`document.querySelector('#editor').focus()`); await t.key('Enter', { shift: true, ctrl: true }); await sleep(250); };
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Alpha'); await t.view('edit');
    ok('off by default: no Zen button', !(await btnShown()));
    ok('off: Focus and Typewriter are greyed out', await ev(`document.querySelector('#opt-zen-focus').disabled && document.querySelector('#opt-zen-type').disabled`));
    await shortcut();
    ok('off: Ctrl+Shift+Enter does nothing', !(await zen()));

    await setAvail(true); await sleep(250);
    ok('switching it on shows the button', await btnShown());
    ok('… without entering Zen', !(await zen()));
    ok('Focus and Typewriter can be used', await ev(`!document.querySelector('#opt-zen-focus').disabled && !document.querySelector('#opt-zen-type').disabled`));
    ok('tooltip outside Zen', (await title()) === 'Enter Zen Mode (Ctrl+Shift+Enter)', await title());

    await ev(`document.getElementById('btn-zen').click()`); await sleep(250);
    ok('the button enters Zen', await zen());
    ok('tooltip in Zen', (await title()) === 'Exit Zen Mode (Esc)', await title());
    ok('the button is still reachable in Zen', await btnShown());
    await ev(`document.getElementById('btn-zen').click()`); await sleep(250);
    ok('the button leaves Zen', !(await zen()));

    await shortcut();
    ok('Ctrl+Shift+Enter enters Zen', await zen());
    await t.key('Escape'); await sleep(250);
    ok('Esc leaves Zen', !(await zen()));

    // Being in Zen stays on this device: nothing goes to the server, and a zen value from it is ignored.
    await shortcut(); await sleep(1500);
    ok('entering Zen saves nothing to the account', (await srv.api('GET', '/api/config')).prefs?.zen !== true, JSON.stringify((await srv.api('GET', '/api/config')).prefs));
    ok('…while the Zen mode setting is saved', (await srv.api('GET', '/api/config')).prefs?.zenAvail === true);
    await t.key('Escape'); await sleep(250);
    await srv.api('PUT', '/api/config', { prefs: { zen: true } }); await sleep(1200);
    ok('another device\'s Zen doesn\'t switch this one', !(await zen()));

    await shortcut();
    await setAvail(false); await sleep(250);
    ok('switching it off leaves Zen and hides the button', !(await zen()) && !(await btnShown()));
    await sleep(1500); // the setting reaches the server
    await t.goto(srv.url + '/'); await sleep(500);
    ok('stays off after a reload', !(await btnShown()));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
