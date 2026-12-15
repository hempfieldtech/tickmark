// Task lists on a phone: holding a box opens the state menu without ticking, a tap ticks; and with the
// server gone, a note with a list still shows what the list had last.
import { ok, sleep, startServer, startBrowser, tab, waitFor, engine, tapOn } from '../lib.mjs';

export default async function () {
  if (engine !== 'chromium') return console.log('SKIP task-lists-phone: needs raw touch events (Chromium)');
  const srv = await startServer({ notes: {
    'List.md': '# List\n\n```tasks\nnot done\n```\n',
    'Work.md': '# Work\n\n- [ ] Call the bank\n- [ ] Buy paint\n',
  } });
  const br = await startBrowser();
  const t = await tab(br, { width: 390, height: 844, mobile: true });
  const { ev } = t;
  let stopped = false;
  const until = (fn, ms = 10000) => waitFor(fn, ms).then(() => true, () => false);
  const rows = () => ev(`[...document.querySelectorAll('#preview .tl-row')].map(r=>r.querySelector('.tl-text').textContent.trim()+(r.dataset.state==='todo'?'':'='+r.dataset.state)).join()`);
  const work = () => ev(`fetch('/api/file?path=Work.md').then(r=>r.json()).then(f=>f.content)`);
  try {
    await t.goto(srv.url + '/');
    await waitFor(() => ev('!!navigator.serviceWorker?.controller'), 15000).catch(() => {});
    await t.goto(srv.url + '/#List.md'); await t.view('read');
    ok('the list shows', await until(async () => (await rows()).includes('Call the bank')), await rows());
    const [x, y] = await ev(`(()=>{const b=[...document.querySelectorAll('#preview .tl-row')].find(r=>r.textContent.includes('Call the bank')).querySelector('.tl-cb').getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`);
    await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await sleep(800);
    const open = await ev(`!document.querySelector('#menu').hidden`);
    await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(500);
    ok('holding a box opens the state menu', open && await ev(`!document.querySelector('#menu').hidden && /In progress/i.test(document.querySelector('#menu').textContent)`));
    ok('…and does not tick the task', (await work()).includes('- [ ] Call the bank'));
    await ev(`[...document.querySelectorAll('#menu button')].find(b=>/In progress/i.test(b.textContent)).click()`);
    ok('In progress is saved in its note', await until(async () => (await work()).includes('- [/] Call the bank')), await work());
    await sleep(1600);
    await ev(`[...document.querySelectorAll('#preview .tl-row')].find(r=>r.textContent.includes('Buy paint')).querySelector('.tl-cb').setAttribute('data-x','1')`);
    await tapOn(t, '#preview .tl-cb[data-x]');
    ok('a tap ticks', await until(async () => /- \[x\] Buy paint/.test(await work())), await work());
    ok('no sideways scrolling', await ev(`document.documentElement.scrollWidth <= innerWidth`));
    await sleep(1500);
    await srv.stop(); stopped = true;
    await t.goto(srv.url + '/#List.md'); await sleep(5000); await t.view('read');
    ok('offline, the list shows what it had last', await until(async () => (await rows()).includes('Call the bank')), await ev(`document.querySelector('#preview').innerText`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); if (!stopped) await srv.stop(); }
}
