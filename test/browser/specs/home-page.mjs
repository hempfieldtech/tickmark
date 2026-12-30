// Settings → Features → Editor → Start on: what the app opens when it starts (the note open last by default,
// nothing, one chosen note, the Calendar or Habits). An address with a note or view in it still wins.
// Each device has its own choice (prefs.homes[device id]); the old shared prefs.home is the fallback.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Alpha.md': '# Alpha\n', 'Work/Plan.md': '# Plan\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const shown = () => ev(`(()=>({ title: document.title.split(' · ')[0], habits: !document.querySelector('#habit-view').hidden,
    calendar: !document.querySelector('#cal-view').hidden, empty: !document.querySelector('#empty').hidden }))()`);
  const devKey = `Object.keys(localStorage).find(k=>k.endsWith('deviceId'))`;
  const pref = () => ev(`fetch('/api/config').then(r=>r.json()).then(c=>c.prefs?.homes?.[JSON.parse(localStorage.getItem(${devKey}))] ?? null)`);
  const putPrefs = (prefs) => ev(`fetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefs:${JSON.stringify(prefs)}})})`);
  const settings = async () => {
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(500);
    await ev(`document.querySelector('#set-nav [data-sec="features"]').click()`); await sleep(300);
  };
  const pick = async (v) => { await ev(`(()=>{const s=document.querySelector('#opt-home');s.value=${JSON.stringify(v)};s.dispatchEvent(new Event('change'))})()`); await sleep(900); };
  const restart = async (hash = '') => { await t.goto(srv.url + '/' + hash); await sleep(1300); };
  try {
    await restart();
    let s = await shown();
    ok('a new account starts with nothing open', s.empty && s.title === 'Tickmark', JSON.stringify(s));
    await t.openNote('Alpha');
    await restart();
    ok('default: the note open last', (await shown()).title === 'Alpha');

    await settings();
    ok('Start on shows "The note open last"', (await ev(`document.querySelector('#opt-home').value`)) === 'last');
    await pick('note');
    ok('A note… shows the note field', await ev(`!document.querySelector('#opt-home-note-wrap').hidden`));
    ok('the list offers the notes', (await ev(`[...document.querySelectorAll('#home-notes option')].map(o=>o.value).join(',')`)) === 'Alpha,Work/Plan');
    await ev(`(()=>{const i=document.querySelector('#opt-home-note');i.value='nope';i.dispatchEvent(new Event('change'))})()`); await sleep(300);
    ok('an unknown name says so', /No note called "nope"/.test(await ev(`document.querySelector('#opt-home-msg').textContent`)));
    await ev(`(()=>{const i=document.querySelector('#opt-home-note');i.value='plan';i.dispatchEvent(new Event('change'))})()`); await sleep(900);
    ok('a name finds its note and saves it', (await pref()) === 'note:Work/Plan.md', String(await pref()));
    await restart();
    ok('starts on the chosen note', (await shown()).title === 'Plan');

    await settings(); await pick('habits'); await restart();
    ok('starts on Habits', (await shown()).habits);
    await settings(); await pick('calendar'); await restart();
    ok('starts on the Calendar', (await shown()).calendar);
    await restart('#Alpha.md');
    ok('a link to a note still opens that note', (await shown()).title === 'Alpha');
    await settings(); await pick('none'); await restart();
    s = await shown();
    ok('Nothing open: the empty page', s.empty && s.title === 'Tickmark', JSON.stringify(s));

    ok('Settings says the choice is for this device', /on this device/.test(await ev(`document.querySelector('#opt-home').closest('label').textContent`)));
    ok('the shared pref is untouched by a device pick', (await ev(`fetch('/api/config').then(r=>r.json()).then(c=>c.prefs?.home ?? null)`)) === null);

    // Another device (no device id yet) starts from the shared, pre-per-device choice, and picking there
    // leaves this device's choice alone.
    const mine = await ev(`JSON.parse(localStorage.getItem(${devKey}))`);
    await putPrefs({ home: 'habits' });
    await ev(`localStorage.removeItem(${devKey})`);
    await restart();
    ok('a new device uses the shared choice from before', (await shown()).habits);
    await settings(); await pick('calendar');
    const other = await ev(`JSON.parse(localStorage.getItem(${devKey}))`);
    ok('the new device got its own id', other && other !== mine, other);
    const homes = await ev(`fetch('/api/config').then(r=>r.json()).then(c=>c.prefs.homes)`);
    ok('both devices keep their own choice', homes[mine] === 'none' && homes[other] === 'calendar', JSON.stringify(homes));
    await ev(`localStorage.setItem(${devKey}, ${JSON.stringify(JSON.stringify(mine))})`);
    await restart();
    s = await shown();
    ok('back on the first device: its own choice (nothing open)', s.empty, JSON.stringify(s));

    await putPrefs({ homes: { [mine]: 'note:Gone.md' } }); await sleep(300);
    await restart();
    ok('a chosen note that is gone: the note open last instead', (await shown()).title === 'Alpha');
    await putPrefs({ homes: { [mine]: 'note:Work/Plan.md' } });
    await ev(`fetch('/api/rename',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:'Work',to:'Jobs'})})`); await sleep(600);
    await restart();
    ok('a renamed start note stays this device\'s start note', (await shown()).title === 'Plan');
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
