// A word goal typed into (or taken out of) a note's frontmatter shows at once: the bar under the note
// and the ring beside it in the sidebar, without a reload. Also after a reload, and for a note that
// isn't open (changed on another device).
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

export default async function () {
  const srv = await startServer({ notes: { 'Ideas.md': '# Ideas\n\nA few words to count here.\n', 'Other.md': '# Other\n' } });
  const br = await startBrowser();
  const t = await tab(br);
  const { ev } = t;
  const ring = (p) => ev(`!!document.querySelector('#tree .t-row[data-path="${p}"] .wg-ring')`);
  const bar = () => ev(`(()=>{const e=document.querySelector('#wc-goal');return !!e && !e.hidden && e.getClientRects().length>0})()`);
  const typeAt = async (pos, s) => { await ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(${pos},${pos})})()`); await t.type(s); };
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Ideas');
    await t.view('edit');
    ok('no goal: no ring, no bar', !(await ring('Ideas.md')) && !(await bar()));

    await typeAt(0, '---\nword-goal: 500\n---\n');
    await sleep(800);
    ok('typed goal: the bar shows', await bar());
    ok('typed goal: the ring shows beside the note', await ring('Ideas.md'));

    const len = await ev(`'---\\nword-goal: 500\\n---\\n'.length`);
    await ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(0,${len})})()`);
    await t.type(''); await ev(`(()=>{const e=document.querySelector('#editor');e.setRangeText('',0,${len},'start');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContentForward'}))})()`);
    await sleep(800);
    ok('frontmatter gone from the editor', !(await ev(`document.querySelector('#editor').value.includes('word-goal')`)));
    ok('goal taken out: the bar goes', !(await bar()));
    ok('goal taken out: the ring goes', !(await ring('Ideas.md')));

    // Saved and reloaded: still no ring.
    await ev(`document.querySelector('#btn-save')?.click()`); await sleep(1000);
    await t.goto(srv.url + '/'); await sleep(500);
    ok('after a reload: no ring', !(await ring('Ideas.md')));

    // Another device adds a goal to a note that isn't open here.
    srv.write('Other.md', '---\nword-goal: 300\n---\n# Other\n');
    await sleep(2500);
    ok('a goal added elsewhere shows its ring', await ring('Other.md'));
    srv.write('Other.md', '# Other\n');
    await sleep(2500);
    ok('…and taken out elsewhere, it goes', !(await ring('Other.md')));
    ok('no errors', !t.errors.length, t.errors.join('\n'));
  } finally {
    await t.close(); await br.close?.(); await srv.stop();
  }
}
