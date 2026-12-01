// Settings → API → Try it: every body field is a button that adds it with an example.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer();
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  try {
    await t.goto(srv.url + '/');
    await ev(`document.querySelector('#btn-settings').click()`); await sleep(600);
    await ev(`document.querySelector('.set-nav [data-sec="api"]').click()`); await sleep(1200);
    const pick = (label) => ev(`(()=>{const s=document.querySelector('#api-ep');s.value=[...s.options].find(o=>o.textContent===${JSON.stringify(label)}).value;s.dispatchEvent(new Event('change'))})()`);
    await pick('POST /api/v1/tasks'); await sleep(200);
    ok('every body field shows as a button', (await ev(`[...document.querySelectorAll('#api-fields button')].map(b=>b.textContent).join(',')`)) === 'text,heading,state,due,priority,recur,notes');
    await ev(`document.querySelector('#api-fields button[data-k="recur"]').click()`);
    ok('recur is added with an example', JSON.parse(await ev(`document.querySelector('#api-body').value`)).recur === 'every month on the last day');
    await ev(`document.querySelector('[data-p="path"]').value='ApiTry.md'`);
    await ev(`document.querySelector('#btn-api-send').click()`); await sleep(1200);
    const res = await ev(`document.querySelector('#api-result').textContent`);
    ok('the result has the rule in words and as an RRULE', res.includes('"recur": "every month on the last day"') && res.includes('"rrule": "FREQ=MONTHLY;BYMONTHDAY=-1"'));
    ok('it is in the note', srv.read('ApiTry.md').includes('🔁 every month on the last day'));
    await pick('GET /api/v1/notes'); await sleep(200);
    ok('no buttons for endpoints without a body', await ev(`getComputedStyle(document.querySelector('#api-fields')).display==='none'`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
