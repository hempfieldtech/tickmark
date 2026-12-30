// The corner beside Save: quiet while something typed waits for Save (it is still saved by itself),
// "Saved" once Save is pressed, and a failed save shows even while the button is there.
import { ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'A.md': '# A\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const label = () => ev(`document.querySelector('#save-state').textContent`), button = () => ev(`!document.querySelector('#btn-save').hidden`);
  const type = async (x) => { await ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`); await t.type(x); await sleep(300); };
  try {
    await t.goto(srv.url + '/'); await t.openNote('A'); await t.view('edit');
    await type('One.');
    ok('typing shows the Save button and no label', await button() && (await label()) === '', await label());
    ok('it is still saved by itself', await waitFor(() => srv.read('A.md').includes('One.'), 12000).then(() => true, () => false));
    await sleep(500);
    ok('…quietly: the button stays, no label', await button() && (await label()) === '', await label());
    await ev(`document.querySelector('#btn-save').click()`); await sleep(900);
    ok('Save says Saved and the button goes', /^Saved/.test(await label()) && !(await button()), await label());
    await ev(`(()=>{const f=window.fetch;window.fetch=(u,o)=>o?.method==='PUT'&&String(u).includes('/api/file')?Promise.resolve(new Response('{"error":"disk full"}',{status:500,headers:{'Content-Type':'application/json'}})):f(u,o)})()`);
    await type('Two.'); await ev(`document.querySelector('#editor').blur()`);
    ok('a failed save shows while the button is there', await waitFor(async () => (await label()) === 'Save failed', 5000).then(() => true, () => false) && await button(), await label());
    await sleep(1500);
    ok('…and stays there', (await label()) === 'Save failed', await label());
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
