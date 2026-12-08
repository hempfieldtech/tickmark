// Writing tools in the editor: formatting shortcuts (and Vim keeping its own keys), tables (Tab, Enter),
// find and replace (highlights, replace all as one undo step), smarter paste (a link over words, rich
// text to Markdown, Ctrl+Shift+V plain), focus and typewriter modes in Zen, and the phone formatting bar.
import { ok, sleep, startServer, startBrowser, tab, cdpOnly } from '../lib.mjs';

const NOTE = 'hello world\n\n| a | bb |\n|---|---|\n| 1 | 2 |\n\nCat cat concat\n';

export default async function () {
  if (cdpOnly('writing-editor')) return;
  const srv = await startServer({ notes: { 'Doc.md': NOTE, 'Long.md': Array.from({ length: 80 }, (_, i) => `Paragraph ${i} line one\nline two of ${i}\n`).join('\n') } });
  const br = await startBrowser();
  try {
    let t = await tab(br);
    let { ev, send } = t;
    // A key with modifiers through CDP (ctrl 2, shift 8, alt 1).
    const chord = async (key, code, { ctrl = true, shift = false, alt = false } = {}, vk = 0) => {
      const k = { key, code, windowsVirtualKeyCode: vk || key.toUpperCase().charCodeAt(0), modifiers: (ctrl ? 2 : 0) | (shift ? 8 : 0) | (alt ? 1 : 0) };
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
      await sleep(80);
    };
    const val = () => ev(`document.querySelector('#editor').value`);
    const setSel = (a, b = a) => ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(${a},${b})})()`);
    const selText = () => ev(`(()=>{const e=document.querySelector('#editor');return e.value.slice(e.selectionStart,e.selectionEnd)})()`);
    await t.goto(srv.url + '/'); await t.openNote('Doc'); await t.view('edit');

    // ---- formatting shortcuts
    await setSel(2);
    await chord('b', 'KeyB');
    ok('Ctrl+B bolds the word under the cursor', (await val()).startsWith('**hello** world'), (await val()).slice(0, 20));
    await chord('b', 'KeyB');
    ok('… and again takes it off', (await val()).startsWith('hello world'));
    await setSel(6, 11);
    await chord('i', 'KeyI');
    ok('Ctrl+I italicises the selection', (await val()).startsWith('hello *world*'));
    await chord('z', 'KeyZ');
    ok('Ctrl+Z undoes it', (await val()).startsWith('hello world\n'));
    await setSel(6, 11);
    await chord('k', 'KeyK');
    ok('Ctrl+K makes a link with the cursor in the address', (await val()).startsWith('hello [world]()') && (await ev(`document.querySelector('#editor').selectionStart`)) === 14);
    await chord('z', 'KeyZ');
    await chord('X', 'KeyX', { shift: true });
    ok('Ctrl+Shift+X strikes it through', (await val()).startsWith('hello ~~world~~'));
    await chord('z', 'KeyZ');
    await setSel(3);
    await chord('2', 'Digit2', {}, 50);
    ok('Ctrl+2 makes the line a heading', (await val()).startsWith('## hello world'));
    await chord('2', 'Digit2', {}, 50);
    ok('… the same again makes it plain', (await val()).startsWith('hello world'));
    await chord('3', 'Digit3', { alt: true }, 51);
    ok('Ctrl+Alt+3 works too', (await val()).startsWith('### hello world'));
    await chord('3', 'Digit3', { alt: true }, 51);

    // ---- tables
    let v = await val();
    await setSel(v.indexOf('| a') + 2);
    await t.key('Tab');
    v = await val();
    ok('Tab in a table lines the columns up', v.includes('| a   | bb  |\n| --- | --- |\n| 1   | 2   |'), v);
    ok('… and selects the next cell', (await selText()) === 'bb');
    await t.key('Tab'); await t.key('Tab');
    ok('Tab goes on into the next row', (await selText()) === '2');
    await t.key('Tab', { shift: true });
    ok('Shift+Tab goes back', (await selText()) === '1');
    await setSel((await val()).indexOf('2   |') + 5);
    await t.key('Enter');
    v = await val();
    ok('Enter in a table row starts a new row', v.includes('| 1   | 2   |\n|     |     |\n'), v);
    await t.type('3');
    ok('… typing goes into its first cell', (await val()).includes('| 3   |     |') || (await val()).includes('| 3  |     |') || /\| 3\s*\|\s*\|/.test(await val()));
    // Tab outside a table still indents as before.
    await setSel((await val()).indexOf('Cat'));
    await t.key('Tab');
    ok('Tab outside a table is unchanged (a tab character)', (await val()).includes('\tCat cat'));
    await chord('z', 'KeyZ');

    // ---- find and replace
    await chord('h', 'KeyH');
    ok('Ctrl+H opens the find bar', await ev(`!document.querySelector('#find-bar').hidden && document.activeElement.id === 'find-q'`));
    await t.type('cat');
    await sleep(300);
    ok('it counts the matches', /of 3$/.test(await ev(`document.querySelector('#find-count').textContent`)), await ev(`document.querySelector('#find-count').textContent`));
    ok('and highlights them in the text', (await ev(`document.querySelectorAll('#find-marks .find-mark').length`)) === 3);
    const box = await ev(`(()=>{const m=document.querySelector('#find-marks .find-mark').getBoundingClientRect(),c=document.querySelector('#editor').getBoundingClientRect();return m.width>10&&m.height>8&&m.left>=c.left&&m.top>=c.top})()`);
    ok('… over the words', box);
    await ev(`document.querySelector('#find-bar [data-opt="word"]').click()`); await sleep(200);
    ok('Whole word leaves out concat', /of 2$/.test(await ev(`document.querySelector('#find-count').textContent`)));
    await ev(`document.querySelector('#find-bar [data-opt="word"]').click()`); await sleep(200);
    await ev(`document.querySelector('#find-r').focus()`);
    await t.type('dog');
    const before = await val();
    await ev(`document.querySelector('#find-bar [data-act="all"]').click()`); await sleep(300);
    ok('Replace all', (await val()).includes('dog dog condog'), await val());
    ok('… the count shows no matches now', (await ev(`document.querySelector('#find-count').textContent`)) === 'No matches');
    await ev(`document.querySelector('#editor').focus()`);
    await chord('z', 'KeyZ');
    ok('one Ctrl+Z undoes the whole replace', (await val()) === before);
    await ev(`document.querySelector('#find-q').focus()`);
    await ev(`document.querySelector('#find-bar [data-opt="regex"]').click()`);
    await ev(`(()=>{const q=document.querySelector('#find-q');q.value='(\\\\w+)ll(o)';q.dispatchEvent(new Event('input'))})()`);
    await ev(`(()=>{const r=document.querySelector('#find-r');r.value='$2$1';})()`);
    await ev(`document.querySelector('#find-bar [data-act="all"]').click()`); await sleep(300);
    ok('pattern replace with groups', (await val()).startsWith('ohe world'), (await val()).slice(0, 12));
    await ev(`document.querySelector('#editor').focus()`); await chord('z', 'KeyZ');
    await ev(`document.querySelector('#find-bar [data-opt="regex"]').click()`);
    await ev(`document.querySelector('#find-q').focus()`);
    await t.key('Escape');
    ok('Esc closes the find bar and its highlights', await ev(`document.querySelector('#find-bar').hidden && !document.querySelector('#find-marks .find-mark')`));

    // ---- paste
    const paste = (data) => ev(`(()=>{const dt=new DataTransfer();${Object.entries(data).map(([k, x]) => `dt.setData(${JSON.stringify(k)},${JSON.stringify(x)});`).join('')}const e=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});document.querySelector('#editor').dispatchEvent(e);return e.defaultPrevented})()`);
    v = await val();
    await setSel(v.indexOf('world'), v.indexOf('world') + 5);
    await paste({ 'text/plain': 'https://example.com/a' });
    ok('a link pasted over words makes a Markdown link', (await val()).startsWith('hello [world](https://example.com/a)'));
    await chord('z', 'KeyZ');
    const end = (await val()).length;
    await setSel(end);
    await paste({ 'text/plain': 'Title Some bold and link one two', 'text/html': '<meta charset="utf-8"><h2>Title</h2><p>Some <b>bold</b> and <a href="https://x.org/p">link</a></p><ul><li>one</li><li>two</li></ul><script>window.bad=1</script><img src=x onerror="window.bad=2"><img src="https://x.org/i.png" alt="pic">' });
    v = await val();
    ok('rich text becomes Markdown', v.endsWith('## Title\n\nSome **bold** and [link](https://x.org/p)\n\n- one\n- two\n\n![pic](https://x.org/i.png)'), JSON.stringify(v.slice(end)));
    ok('… with nothing from the clipboard run', (await ev(`window.bad`)) === undefined);
    await chord('z', 'KeyZ');
    await setSel((await val()).length);
    await ev(`document.querySelector('#editor').dispatchEvent(new KeyboardEvent('keydown',{key:'V',code:'KeyV',ctrlKey:true,shiftKey:true,bubbles:true}))`);
    const plainTaken = await paste({ 'text/plain': 'plain', 'text/html': '<b>plain</b>' });
    ok('Ctrl+Shift+V leaves the paste plain', plainTaken === false);
    const codeAt = (await val()).length;
    await ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.setSelectionRange(${codeAt},${codeAt});document.execCommand('insertText',false,'\\n\`\`\`\\n')})()`);
    ok('inside a code block rich text pastes plain', (await paste({ 'text/plain': 'x', 'text/html': '<b>x</b>' })) === false);
    await chord('z', 'KeyZ');

    // ---- Vim keeps its own keys
    await ev(`(()=>{const c=document.querySelector('#opt-vim');c.checked=true;c.dispatchEvent(new Event('change'))})()`); await sleep(200);
    v = await val();
    await setSel(2);
    await chord('i', 'KeyI');
    ok('Vim normal mode: Ctrl+I does not format', (await val()) === v);
    await ev(`(()=>{const c=document.querySelector('#opt-vim');c.checked=false;c.dispatchEvent(new Event('change'))})()`); await sleep(200);

    await sleep(9500);
    ok('the edits were saved to the note', srv.read('Doc.md').includes('| a   | bb  |'), srv.read('Doc.md'));

    // ---- focus and typewriter in Zen
    await t.openNote('Long'); await t.view('edit');
    await ev(`(()=>{for(const id of ['opt-zen-focus','opt-zen-type']){const c=document.querySelector('#'+id);c.checked=true;c.dispatchEvent(new Event('change'))}})()`);
    ok('the switches are remembered', await ev(`localStorage.getItem(Object.keys(localStorage).find(k=>k.endsWith('zenFocus')))==='true'`));
    await ev(`(()=>{const c=document.querySelector('#opt-zen');c.checked=true;c.dispatchEvent(new Event('change'))})()`);
    await ev(`document.querySelector('#btn-zen').click()`); await sleep(300);
    const at = (await val()).indexOf('Paragraph 40');
    await setSel(at + 3);
    await t.key('ArrowDown'); await sleep(300);
    const fd = await ev(`(()=>{const d=document.querySelector('#focus-dim');const top=d.querySelector('.fd-top').getBoundingClientRect(),bot=d.querySelector('.fd-bottom').getBoundingClientRect(),c=document.querySelector('#editor').getBoundingClientRect();return {shown:getComputedStyle(d).display!=='none',top:top.height,gap:bot.top-top.bottom,mid:c.top+c.height/2,topEnd:top.bottom,botStart:bot.top}})()`);
    ok('focus mode dims above and below the paragraph', fd.shown && fd.top > 50 && fd.gap > 20 && fd.gap < 90, JSON.stringify(fd));
    ok('typewriter keeps the caret line in the middle', fd.topEnd < fd.mid && fd.botStart > fd.mid, JSON.stringify(fd));
    await t.key('ArrowDown'); await t.key('ArrowDown'); await t.key('ArrowDown'); await sleep(300);
    const fd2 = await ev(`(()=>{const d=document.querySelector('#focus-dim');const top=d.querySelector('.fd-top').getBoundingClientRect(),bot=d.querySelector('.fd-bottom').getBoundingClientRect(),c=document.querySelector('#editor').getBoundingClientRect();return {topEnd:top.bottom,botStart:bot.top,mid:c.top+c.height/2}})()`);
    ok('… still in the middle after moving on to the next paragraph', fd2.topEnd < fd2.mid && fd2.botStart > fd2.mid, JSON.stringify(fd2));
    await ev(`(()=>{const c=document.querySelector('#opt-zen');c.checked=false;c.dispatchEvent(new Event('change'))})()`); await sleep(300);
    ok('out of Zen nothing is dimmed', await ev(`getComputedStyle(document.querySelector('#focus-dim')).display==='none'`));
    ok('no page errors (desktop)', !t.errors.length, t.errors.join('\n'));
    await t.close();

    // ---- phone formatting bar
    t = await tab(br, { width: 390, height: 800, mobile: true });
    ({ ev, send } = t);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }); // focus and blur events as in a focused window
    await t.goto(srv.url + '/'); await ev(`document.querySelector('#btn-sidebar, #btn-menu')?.click()`); await sleep(300);
    await t.openNote('Doc'); await t.view('edit');
    await setSel(2); await sleep(300);
    ok('phone: the formatting bar shows while typing', await ev(`!document.querySelector('#fmt-bar').hidden`));
    await ev(`document.querySelector('#fmt-bar [data-cmd="bold"]').click()`); await sleep(100);
    ok('phone: B bolds the word', (await val()).startsWith('**hello**'));
    ok('… and the keyboard stays (the text keeps focus)', await ev(`document.activeElement.id === 'editor'`));
    await ev(`document.querySelector('#fmt-bar [data-cmd="check"]').click()`); await sleep(100);
    ok('phone: the checklist button makes a checklist item', (await val()).startsWith('- [ ] **hello**'));
    await ev(`document.querySelector('#fmt-bar [data-cmd="heading"]').click()`); await sleep(100);
    ok('phone: H makes a heading', (await val()).startsWith('# - [ ]') || (await val()).startsWith('# '));
    await ev(`document.querySelector('#editor').blur()`); await sleep(100);
    ok('phone: the bar goes away with the keyboard', await ev(`document.querySelector('#fmt-bar').hidden`), await ev(`document.activeElement.id+' '+document.activeElement.tagName`));
    ok('no page errors (phone)', !t.errors.length, t.errors.join('\n'));
    await t.close();
  } finally { await br.stop(); await srv.stop(); }
}
