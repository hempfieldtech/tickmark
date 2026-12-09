// Runs every command in the command palette (and the sidebar menus) once, with a note open, and checks
// none of them throws. A smoke check for the parts of the app that live in their own files and only
// get their pieces from app.js at start-up: a piece that wasn't handed over only fails when it's used.
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

// Commands that leave the page, need a person (a file picker) or change what the rest relies on.
const SKIP = /^(Sign out|Note: Move to trash|Note: Attach file…|Note: Close|New note|New folder|Go to note…)$|^Theme: (?!Dracula$)/;

export default async function () {
  const srv = await startServer({ notes: {
    'Smoke.md': '---\ntags: [a]\n---\n# Smoke\n\n## Tasks\n- [ ] one #task 📅 2026-01-05\n- [x] two #task\n\nSee [[Other]].\n',
    'Other.md': '# Other\n',
    'Folder/Inside.md': 'inside\n',
    'Templates/Daily.md': '# {{date}}\n- [ ] plan\n',
  } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const closeAll = () => ev(`(()=>{document.querySelectorAll('dialog[open]').forEach(d=>d.close());document.querySelectorAll('.menu').forEach(m=>m.hidden=true);document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))})()`);
  const palette = async () => { await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'F1',bubbles:true}))`); await sleep(250); };
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Smoke');
    await palette();
    const labels = await ev(`[...document.querySelectorAll('#switcher-list .lbl')].map(e=>e.textContent)`);
    await closeAll();
    ok('the palette lists commands', labels.length > 30, labels.length);
    const failed = [];
    for (const label of labels) {
      if (SKIP.test(label)) continue;
      if (t.page && /^Note: Print/.test(label)) continue; // headless Firefox under Playwright drops the page at print()
      if ((await ev(`document.querySelector('#title')?.value`)) !== 'Smoke') { await t.openNote('Smoke'); }
      const before = t.errors.length;
      await palette();
      await ev(`(()=>{const i=document.querySelector('#switcher-input');i.value=${JSON.stringify(label)};i.dispatchEvent(new Event('input'))})()`);
      await sleep(100);
      const ran = await ev(`(()=>{const li=[...document.querySelectorAll('#switcher-list li[data-i]')].find(l=>l.querySelector('.lbl')?.textContent===${JSON.stringify(label)});if(!li)return false;li.click();return true})()`);
      await sleep(700);
      await closeAll(); await sleep(150);
      if (t.page?.isClosed()) { ok(`the page is still open after ${label}`, false); break; }
      if (!ran || t.errors.length > before) failed.push(label + (ran ? '' : ' (not found)'));
    }
    ok('every command runs', !failed.length, failed.join(', '));
    // the board toggle flips with the note: Show as board, then Show as text
    const run = async (label) => {
      await palette();
      await ev(`(()=>{const i=document.querySelector('#switcher-input');i.value=${JSON.stringify(label)};i.dispatchEvent(new Event('input'))})()`);
      await sleep(100);
      const found = await ev(`(()=>{const li=[...document.querySelectorAll('#switcher-list li[data-i]')].find(l=>l.querySelector('.lbl')?.textContent===${JSON.stringify(label)});li?.click();return !!li})()`);
      await sleep(1500); await closeAll();
      return found;
    };
    if ((await ev(`document.querySelector('#title')?.value`)) !== 'Smoke') await t.openNote('Smoke');
    const board = () => /^kanban: true$/m.test(srv.read('Smoke.md'));
    if (!board()) await run('Note: Show as board');
    ok('Note: Show as board makes it a board', board());
    ok('then the palette offers Note: Show as text, which turns it back', await run('Note: Show as text') && !board());
    // the sidebar's menus: a note and a folder
    for (const [what, sel] of [['note', '.t-row[data-path="Other.md"]'], ['folder', '.t-row[data-folder="Folder"]']]) {
      const shown = await ev(`(()=>{const r=document.querySelector(${JSON.stringify(sel)});if(!r)return false;const b=r.getBoundingClientRect();r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:b.x+5,clientY:b.y+5}));return true})()`);
      await sleep(300);
      ok(`the ${what} menu opens`, shown && await ev(`[...document.querySelectorAll('.menu')].some(m=>!m.hidden&&m.offsetHeight>0)`));
      await closeAll();
    }
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
