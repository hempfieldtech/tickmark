// A tick in a task list that can't be made (the task was changed elsewhere meanwhile, and the list can't
// be fetched again to show that) puts the box back and leaves the row clickable: no row stuck "busy".
import { cdpOnly, ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const ymd = (n = 0) => { const d = new Date(); if (process.env.TICKMARK_FAKE_DAYS) d.setDate(d.getDate() + +process.env.TICKMARK_FAKE_DAYS); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  if (cdpOnly('task-lists-errors')) return;
  const srv = await startServer({
    notes: {
      'Today.md': '# Today\n\n```tasks\ndue today or earlier\n```\n',
      'Work/Site.md': `# Site\n\n- [ ] Fix the gate 📅 ${ymd()}\n`,
    },
  });
  const br = await startBrowser();
  let fail = false;
  const t = await tab(br, { onEvent: async (d, api) => {
    if (d.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = d.params;
    if (fail && /\/api\/tasks\/list/.test(request.url)) {
      return api.send('Fetch.fulfillRequest', { requestId, responseCode: 500, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from('{"error":"broken"}').toString('base64') });
    }
    api.send('Fetch.continueRequest', { requestId });
  } });
  const { ev } = t;
  const row = `document.querySelector('#preview .tl-row')`;
  const state = () => ev(`(()=>{const r=${row};return r&&{busy:!!r.dataset.busy,state:r.dataset.state,checked:r.querySelector('.tl-cb').checked}})()`);
  try {
    await t.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
    await t.goto(srv.url + '/#' + encodeURIComponent('Today.md'));
    await t.view('read');
    ok('the list shows the task', await waitFor(() => ev(`!!${row}`)).then(() => true, () => false));

    fail = true; // the list can't update: it still shows the old task
    srv.write('Work/Site.md', `# Site\n\n- [ ] Fix the side gate 📅 ${ymd()}\n`); await sleep(1500);
    await ev(`${row}.querySelector('.tl-cb').click()`); await sleep(1500);
    let s = await state();
    ok('a failed tick puts the box back', s && s.state === 'todo' && !s.checked, JSON.stringify(s));
    ok('…and the row is not stuck busy', s && !s.busy, JSON.stringify(s));
    ok('…and the note is unchanged', /- \[ \] Fix the side gate/.test(srv.read('Work/Site.md')));

    fail = false;
    await ev(`${row}.querySelector('.tl-cb').click()`); // still the old task: it can't tick, but the row answers and the list redraws
    ok('the row still answers, and the list catches up', await waitFor(() => ev(`${row}?.textContent.includes('side gate')`), 8000).then(() => true, () => false));
    await ev(`${row}.querySelector('.tl-cb').click()`);
    ok('the next tick works', await waitFor(() => /- \[x\] Fix the side gate/.test(srv.read('Work/Site.md')), 6000).then(() => true, () => false), srv.read('Work/Site.md'));
    ok('no errors on the page', !t.errors.length, t.errors.join(' | '));
  } finally { await br.stop(); await srv.stop(); }
}
