// Footnotes and callouts in the preview, an embed and a public page; printing shows only the note;
// Export as HTML / Word for a note and a folder.
import { cdpOnly, ok, sleep, startServer, startBrowser, tab, waitFor } from '../lib.mjs';

const NOTE = [
  '# Essay', '', 'First claim.[^a] Second claim.[^2] Again the first.[^a] Missing.[^none]', '',
  '> [!warning] Mind the gap', '> Body of the warning', '> - [ ] task in a callout', '',
  '> [!tip]- Folded tip', '> Hidden at first', '', '- [ ] plain task', '',
  '[^2]: The second note', '[^a]: The **first** note', '', '# Part two', '', 'See [site](https://example.com).', '',
].join('\n');

export default async function () {
  const srv = await startServer({
    notes: { 'Essay.md': NOTE, 'Holder.md': '# Holder\n\n![[Essay]]\n', 'Book/01 Start.md': 'Chapter one text.\n', 'Book/02 End.md': '# The end\n\nLast words.[^x]\n\n[^x]: A note\n' },
    env: { TICKMARK_PUBLIC_URL: 'https://notes.example.com' },
  });
  const br = await startBrowser();
  const t = await tab(br, {});
  const { ev } = t;
  try {
    await t.goto(srv.url + '/');
    await t.openNote('Essay');
    await t.view('read');
    await waitFor(() => ev(`!!document.querySelector('#preview section.footnotes')`), 8000).catch(() => {});
    const refs = await ev(`[...document.querySelectorAll('#preview sup.fn-ref')].map(s => s.dataset.fn + '=' + s.textContent)`);
    ok('footnote numbers follow reading order, a repeat keeps its number', refs.join(',') === 'a=1,2=2,a=1', JSON.stringify(refs));
    ok('a reference without a note stays as typed', await ev(`document.querySelector('#preview').textContent.includes('[^none]')`));
    const notes = await ev(`[...document.querySelectorAll('#preview section.footnotes li')].map(li => li.textContent.replace('↩', '').trim())`);
    ok('the notes are gathered at the end, numbered in order', notes.join('|') === 'The first note|The second note', JSON.stringify(notes));
    ok('the notes section is the last thing in the preview', await ev(`document.querySelector('#preview').lastElementChild.matches('section.footnotes')`));
    ok('no note definitions are left in the text', await ev(`!document.querySelector('#preview .fn-def')`));
    await ev(`document.querySelector('#preview sup.fn-ref a').click()`);
    await sleep(300);
    ok('clicking a number flashes its note', await ev(`document.querySelector('#preview section.footnotes li').classList.contains('fn-flash')`));
    await ev(`document.querySelector('#preview a.fn-back').click()`);
    await sleep(300);
    ok('↩ goes back to the reference', await ev(`document.querySelector('#preview sup.fn-ref').classList.contains('fn-flash')`));
    ok('the clicks do not change the address', await ev(`!location.hash || location.hash.startsWith('#:') || !location.hash.includes('fn')`));

    const callouts = await ev(`[...document.querySelectorAll('#preview .callout')].map(c => c.tagName + ':' + c.dataset.callout + ':' + c.querySelector('.callout-label').textContent + ':' + (c.open ?? ''))`);
    ok('callouts render with type and title', callouts.join('|') === 'DIV:warning:Mind the gap:|DETAILS:tip:Folded tip:false', JSON.stringify(callouts));
    ok('a callout has its theme colour', await ev(`getComputedStyle(document.querySelector('#preview .callout')).borderLeftColor !== getComputedStyle(document.querySelector('#preview .callout[data-callout=tip]')).borderLeftColor`));
    await ev(`document.querySelector('#preview .callout input.task-cb').click()`);
    await waitFor(() => /- \[x\] task in a callout/.test(srv.read('Essay.md')), 8000).catch(() => {});
    ok('ticking a task inside a callout edits its line', /> - \[x\] task in a callout/.test(srv.read('Essay.md')) && /^- \[ \] plain task/m.test(srv.read('Essay.md')), srv.read('Essay.md'));

    // Printing: only the note, also from Source view.
    await t.view('edit');
    if (!cdpOnly('print layout')) {
      await ev(`dispatchEvent(new Event('beforeprint'))`);
      await t.send('Emulation.setEmulatedMedia', { media: 'print' });
      const layout = await ev(`({ printing: document.body.classList.contains('printing'), side: getComputedStyle(document.querySelector('#sidebar')).display, top: getComputedStyle(document.querySelector('#topbar')).display, editor: getComputedStyle(document.querySelector('#editor')).display, preview: getComputedStyle(document.querySelector('#preview-wrap')).display, h1: getComputedStyle(document.querySelectorAll('#preview > h1')[1]).breakBefore, link: getComputedStyle(document.querySelector('#preview a[href^="http"]'), '::after').content, folded: document.querySelector('#preview details.callout').open })`);
      ok('print: sidebar, top bar and editor are hidden', layout.side === 'none' && layout.top === 'none' && layout.editor === 'none', JSON.stringify(layout));
      ok('print: the note shows even from Source view', layout.printing && layout.preview === 'block', JSON.stringify(layout));
      ok('print: a later top heading starts a new page', layout.h1 === 'page', JSON.stringify(layout));
      ok('print: links show their address', /example\.com/.test(layout.link), JSON.stringify(layout));
      ok('print: folded callouts print open', layout.folded === true, JSON.stringify(layout));
      await t.send('Emulation.setEmulatedMedia', { media: '' });
      await ev(`dispatchEvent(new Event('afterprint'))`);
      ok('print: everything is back afterwards', await ev(`!document.body.classList.contains('printing') && !document.querySelector('#preview details.callout').open`));
    }

    // Exports: catch the file the page hands to the browser.
    await ev(`(() => { window.__files = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__files.push(b); return o(b); }; HTMLAnchorElement.prototype.click = function () { window.__names = (window.__names || []).concat(this.download); }; })()`);
    const menu = async (label) => {
      await ev(`document.querySelector('#btn-more').click()`); await sleep(200);
      await ev(`[...document.querySelectorAll('.menu button, .menu [role=menuitem], .menu li')].find(b => b.textContent.trim() === ${JSON.stringify(label)})?.click()`);
      await sleep(800);
    };
    await menu('Export as HTML');
    const html = await ev(`window.__files.at(-1)?.text()`);
    ok('HTML export: a file named after the note', (await ev(`window.__names?.at(-1)`)) === 'Essay.html', await ev(`JSON.stringify(window.__names)`));
    ok('HTML export: a whole page with no scripts allowed', /^<!DOCTYPE html>/.test(html || '') && /script-src 'none'/.test(html) && !/<script/i.test(html), (html || '').slice(0, 300));
    ok('HTML export: footnotes and callouts are in it', /class="footnotes"/.test(html) && /class="callout"/.test(html) && /The second note/.test(html), '');
    ok('HTML export: no app-only attributes', !/data-i=|data-own=|class="wikilink"/.test(html), '');
    await menu('Export as Word');
    const docx = await ev(`window.__files.at(-1)?.arrayBuffer().then(b => { const u = new Uint8Array(b); return { pk: u[0] === 0x50 && u[1] === 0x4b, size: u.length, type: window.__files.at(-1).type }; })`);
    ok('Word export: a zip (.docx)', docx?.pk && docx.size > 2000 && /wordprocessingml/.test(docx.type), JSON.stringify(docx));
    ok('Word export: named after the note', (await ev(`window.__names?.at(-1)`)) === 'Essay.docx');

    // A folder as one document: its notes in name order.
    await ev(`(() => { const r = [...document.querySelectorAll('#tree .t-row')].find(r => r.dataset.folder === 'Book'); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 50, clientY: 50 })); })()`);
    await sleep(200);
    await ev(`[...document.querySelectorAll('.menu button, .menu [role=menuitem], .menu li')].find(b => b.textContent.trim() === 'Export as one HTML file')?.click()`);
    await sleep(1000);
    const book = await ev(`window.__files.at(-1)?.text()`);
    ok('folder export: named after the folder', (await ev(`window.__names?.at(-1)`)) === 'Book.html', await ev(`JSON.stringify(window.__names)`));
    ok('folder export: notes in order, a note without its own heading gets its name', /<h1>01 Start<\/h1>[^]*Chapter one text[^]*<h1>The end<\/h1>[^]*Last words/.test(book || ''), (book || '').slice(-800));

    // An embed keeps its own footnotes.
    await t.openNote('Holder');
    await waitFor(() => ev(`!!document.querySelector('#preview .embed section.footnotes')`), 8000).catch(() => {});
    ok('an embedded note shows its own footnotes', await ev(`document.querySelectorAll('#preview .embed section.footnotes li').length === 2`));
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); }

  // Public page.
  if (cdpOnly('public page')) { await br.stop(); await srv.stop(); return; }
  const share = await srv.api('POST', '/api/shares', { path: 'Essay.md' });
  const p = await tab(br, {});
  try {
    await p.send('Page.navigate', { url: srv.url + '/s/' + share.token });
    await waitFor(() => p.ev(`!!document.querySelector('#doc section.footnotes')`), 10000).catch(() => {});
    ok('public page: footnotes', (await p.ev(`[...document.querySelectorAll('#doc sup.fn-ref')].map(s => s.textContent).join(',')`)) === '1,2,1');
    ok('public page: callouts', (await p.ev(`document.querySelectorAll('#doc .callout').length`)) === 2);
  } finally { await p.close(); }
  await br.stop();
  await srv.stop();
}
