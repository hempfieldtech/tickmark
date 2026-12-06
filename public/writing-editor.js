// Writing comfort in the editor (Source and Split):
// - formatting shortcuts: Ctrl+B bold, Ctrl+I italic, Ctrl+K link, Ctrl+Shift+X strikethrough,
//   Ctrl+1…6 headings (Ctrl+Alt+1…6 too, for browsers that keep Ctrl+1 for their tabs);
// - a formatting bar above the keyboard on phones;
// - find and replace (Ctrl+H), with every match highlighted in the text;
// - tables: Tab / Shift+Tab move between cells and line the columns up, Enter starts a new row;
// - smarter paste: a link pasted over selected text makes a Markdown link, rich text (a web page,
//   a document) becomes Markdown; Ctrl+Shift+V pastes plain text;
// - focus and typewriter modes, two Zen extras each on its own switch.
// Vim mode keeps its own keys: outside insert mode none of these shortcuts act.
// Pure text logic is in shared/writing.js (unit-tested); rich paste in shared/paste-md.js.

import { toggleWrap, makeLink, toggleHeading, toggleList, tableTab, tableEnter, tableEdit, findAll, expand, replaceAllEdit, inFence, isUrl } from './shared/writing.js';
import { htmlToMarkdown, isRich } from './shared/paste-md.js';
import { cleanHtml } from './shared/html.js';
import { textMirror, caretXY } from './shared/caret.js';

export function initWritingEditor(ctx) {
  const { $, el, S, folds, replaceRange, toast, store, mobile, effectiveView, applyView, vim, renderGutter } = ctx;
  const ed = el.editor, ws = $('#workspace');
  const escH = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const vimBusy = () => vim.on && vim.mode !== 'insert' && vim.mode !== 'replace';
  const editing = () => S.mode === 'note' && !ed.hidden && effectiveView() !== 'read';

  /** Apply an edit { from, to, text, sel } as one undoable change. False when a fold was in the way. */
  function apply(r) {
    if (!r) return false;
    if (folds.touches(r.from, r.to)) { toast('Opened the folded section'); return false; }
    if (ed.value.slice(r.from, r.to) !== r.text) replaceRange(r.from, r.to, r.text);
    else ed.focus();
    ed.setSelectionRange(r.sel[0], r.sel[1]);
    return true;
  }
  const sel = () => [ed.selectionStart, ed.selectionEnd];
  const fmt = {
    bold: () => apply(toggleWrap(ed.value, ...sel(), '**')),
    italic: () => apply(toggleWrap(ed.value, ...sel(), '*')),
    strike: () => apply(toggleWrap(ed.value, ...sel(), '~~')),
    link: () => apply(makeLink(ed.value, ...sel())),
    heading: (n) => apply(toggleHeading(ed.value, ed.selectionStart, n)),
    list: () => apply(toggleList(ed.value, ed.selectionStart)),
  };
  // Keys the app already has (Ctrl+L checklist, Tab indent) are sent to the editor as key presses.
  const key = (k, o = {}) => ed.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === 'Tab' ? 'Tab' : 'Key' + k.toUpperCase(), bubbles: true, cancelable: true, ...o }));

  // ---------------------------------------------------------------- keys in the editor
  let plainPaste = 0;
  ed.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || vimBusy()) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    let done = false;
    if (mod && k === 'v') { plainPaste = e.shiftKey ? Date.now() : 0; return; }
    if (mod && !e.altKey && !e.shiftKey && k === 'b') done = fmt.bold() || true;
    else if (mod && !e.altKey && !e.shiftKey && k === 'i') done = fmt.italic() || true;
    else if (mod && !e.altKey && !e.shiftKey && k === 'k') done = fmt.link() || true;
    else if (mod && e.shiftKey && !e.altKey && (e.code === 'KeyX' || k === 'x')) done = fmt.strike() || true;
    else if (mod && !e.shiftKey && /^Digit[1-6]$/.test(e.code)) done = fmt.heading(+e.code.slice(5)) || true;
    else if (e.key === 'Tab' && !mod && !e.altKey) done = apply(tableTab(ed.value, ed.selectionStart, e.shiftKey ? -1 : 1));
    else if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && ed.selectionStart === ed.selectionEnd) done = apply(tableEnter(ed.value, ed.selectionStart));
    if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // ---------------------------------------------------------------- paste
  ed.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd || cd.files?.length) return; // files: attached by the app
    const plain = Date.now() - plainPaste < 1500;
    plainPaste = 0;
    if (plain || vimBusy()) return;
    const [s, en] = sel();
    const txt = cd.getData('text/plain');
    // A link over selected words: [words](link).
    const chosen = ed.value.slice(s, en);
    if (s !== en && isUrl(txt) && !chosen.includes('\n') && !isUrl(chosen)) {
      e.preventDefault();
      const url = txt.trim().replace(/[()\s]/g, (c) => encodeURIComponent(c));
      apply({ from: s, to: en, text: `[${chosen}](${url})`, sel: [s + chosen.length + url.length + 4, s + chosen.length + url.length + 4] });
      return;
    }
    const html = cd.getData('text/html');
    if (!html || inFence(ed.value, s)) return;
    const md = richToMarkdown(html);
    if (!md || md.trim() === txt.trim()) return;
    e.preventDefault();
    apply({ from: s, to: en, text: md, sel: [s + md.length, s + md.length] });
  });
  /** Clipboard HTML → Markdown, through the note sanitiser; null when it has no formatting worth keeping. */
  function richToMarkdown(html) {
    const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
    const clean = cleanHtml(body.replace(/<!--(?:Start|End)Fragment-->/g, ''), '#preview');
    const t = document.createElement('template');
    t.innerHTML = clean;
    if (!isRich(t.content)) return null;
    return htmlToMarkdown(t.content);
  }

  // ---------------------------------------------------------------- phone formatting bar
  const bar = document.createElement('div');
  bar.id = 'fmt-bar';
  bar.className = 'fmt-bar';
  bar.hidden = true;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Formatting');
  const B = [['bold', '<b>B</b>', 'Bold'], ['italic', '<i>I</i>', 'Italic'], ['strike', '<s>S</s>', 'Strikethrough'],
    ['heading', 'H', 'Heading (tap again for the next level)'], ['link', '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>', 'Link'],
    ['list', '<svg viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/></svg>', 'List'],
    ['check', '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/></svg>', 'Checklist item'],
    ['outdent', '<svg viewBox="0 0 24 24"><path d="M20 6H10M20 12h-8M20 18H10M7 9l-3 3 3 3"/></svg>', 'Outdent'],
    ['indent', '<svg viewBox="0 0 24 24"><path d="M20 6H10M20 12h-8M20 18H10M4 9l3 3-3 3"/></svg>', 'Indent']];
  bar.innerHTML = B.map(([c, h, t]) => `<button type="button" data-cmd="${c}" aria-label="${t}" title="${t}">${h}</button>`).join('');
  document.body.append(bar);
  bar.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard up
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  bar.addEventListener('click', (e) => {
    const c = e.target.closest('button')?.dataset.cmd;
    if (!c) return;
    ed.focus();
    if (c === 'heading') {
      const v = ed.value, ls = v.lastIndexOf('\n', ed.selectionStart - 1) + 1;
      const cur = (/^(#{1,6})\s/.exec(v.slice(ls)) || [, ''])[1].length;
      fmt.heading(cur >= 3 ? cur : cur + 1); // 1 → 2 → 3 → plain
    } else if (c === 'check') key('l', { ctrlKey: true });
    else if (c === 'indent') key('Tab');
    else if (c === 'outdent') key('Tab', { shiftKey: true });
    else fmt[c]();
    ed.dispatchEvent(new Event('input', { bubbles: true }));
  });
  function placeBar() {
    const want = mobile.matches && document.activeElement === ed && editing();
    bar.hidden = !want;
    el.app.classList.toggle('fmt-bar-on', want);
    if (!want) return;
    const vv = window.visualViewport;
    bar.style.top = vv ? `${vv.offsetTop + vv.height - bar.offsetHeight}px` : '';
    bar.style.bottom = vv ? 'auto' : '0';
  }
  ed.addEventListener('focus', placeBar);
  document.addEventListener('selectionchange', () => { if (mobile.matches && bar.hidden === (document.activeElement === ed)) placeBar(); });
  ed.addEventListener('blur', () => setTimeout(placeBar, 0));
  window.visualViewport?.addEventListener('resize', placeBar);
  window.visualViewport?.addEventListener('scroll', placeBar);
  mobile.addEventListener('change', placeBar);

  // ---------------------------------------------------------------- find and replace
  const fb = document.createElement('div');
  fb.id = 'find-bar';
  fb.className = 'find-bar';
  fb.hidden = true;
  fb.setAttribute('role', 'search');
  fb.innerHTML = `
    <div class="find-row">
      <input id="find-q" type="text" placeholder="Find" aria-label="Find" spellcheck="false" autocomplete="off">
      <span id="find-count" class="find-count" aria-live="polite"></span>
      <button type="button" data-opt="matchCase" title="Match case" aria-label="Match case" aria-pressed="false">Aa</button>
      <button type="button" data-opt="word" title="Whole word" aria-label="Whole word" aria-pressed="false"><u>ab</u></button>
      <button type="button" data-opt="regex" title="Pattern (regular expression)" aria-label="Pattern" aria-pressed="false">.*</button>
      <button type="button" data-act="prev" title="Previous (Shift+Enter)" aria-label="Previous match"><svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg></button>
      <button type="button" data-act="next" title="Next (Enter)" aria-label="Next match"><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>
      <button type="button" data-act="close" title="Close (Esc)" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>
    <div class="find-row">
      <input id="find-r" type="text" placeholder="Replace" aria-label="Replace with" spellcheck="false" autocomplete="off">
      <button type="button" class="find-txt" data-act="one" title="Replace this match (Enter in this box)">Replace</button>
      <button type="button" class="find-txt" data-act="all" title="Replace every match (Ctrl+Alt+Enter)">All</button>
    </div>`;
  ws.append(fb);
  const marks = document.createElement('div');
  marks.id = 'find-marks';
  marks.setAttribute('aria-hidden', 'true');
  marks.innerHTML = '<div class="find-marks-in"></div>';
  ws.append(marks);
  const marksIn = marks.firstChild;
  const fq = fb.querySelector('#find-q'), fr = fb.querySelector('#find-r'), fc = fb.querySelector('#find-count');
  const F = { opts: { matchCase: false, word: false, regex: false, ...store.get('findOpts', {}) }, list: [], cur: -1, text: null, err: '' };
  for (const b of fb.querySelectorAll('[data-opt]')) b.setAttribute('aria-pressed', String(!!F.opts[b.dataset.opt]));

  function search(keepCur = false) {
    F.text = ed.value;
    F.err = '';
    try { F.list = findAll(F.text, fq.value, F.opts); } catch (e) { F.list = []; F.err = e.message; }
    if (!keepCur || F.cur >= F.list.length) {
      const at = ed.selectionStart;
      F.cur = F.list.length ? Math.max(0, F.list.findIndex((m) => m.e > at)) : -1;
      if (F.cur < 0 && F.list.length) F.cur = 0;
    }
    drawMarks();
  }
  function count() {
    fb.classList.toggle('bad', !!F.err);
    fc.textContent = F.err ? F.err : !fq.value ? '' : F.list.length ? `${F.cur + 1} of ${F.list.length}${F.list.length >= 10000 ? '+' : ''}` : 'No matches';
    fc.title = F.err;
  }
  /** Highlight every match: one pass over a copy of the text (the measuring mirror), boxes in text coordinates. */
  function drawMarks() {
    count();
    if (fb.hidden || !editing() || !F.list.length) { marksIn.innerHTML = ''; return; }
    const m = textMirror(ed), fo = ed.folds;
    const shown = fo ? fo.display() : ed.value;
    const map = (p) => (fo ? fo.displayPos(p) : p);
    let html = '', at = 0;
    const idx = [];
    F.list.slice(0, 3000).forEach((x, i) => {
      const a = map(x.s), b = map(x.e);
      if (b - a !== x.e - x.s || a < at) return; // inside a fold
      html += escH(shown.slice(at, a)) + `<span data-fm="${i}">${escH(shown.slice(a, b))}</span>`;
      at = b; idx.push(i);
    });
    m.innerHTML = html + escH(shown.slice(at)) + '<span>​</span>';
    const mr = m.getBoundingClientRect();
    let out = '';
    for (const sp of m.querySelectorAll('span[data-fm]')) {
      const i = +sp.dataset.fm;
      for (const r of sp.getClientRects()) {
        out += `<span class="find-mark${i === F.cur ? ' cur' : ''}" style="left:${r.left - mr.left}px;top:${r.top - mr.top}px;width:${Math.max(2, r.width)}px;height:${r.height}px"></span>`;
      }
    }
    m.textContent = '';
    marksIn.innerHTML = out;
    placeMarks();
  }
  function placeMarks() {
    if (fb.hidden) return;
    const wr = ws.getBoundingClientRect(), er = ed.getBoundingClientRect();
    Object.assign(marks.style, { left: `${er.left - wr.left + ed.clientLeft}px`, top: `${er.top - wr.top + ed.clientTop}px`, width: `${ed.clientWidth}px`, height: `${ed.clientHeight}px` });
    marksIn.style.transform = `translate(${-ed.scrollLeft}px, ${-ed.scrollTop}px)`;
    // The bar sits at the top right of the text (the left half in Split view).
    fb.style.right = `${Math.max(8, wr.right - er.right + 18)}px`;
  }
  function go(d, { focusText = false } = {}) {
    if (!F.list.length) { count(); return; }
    F.cur = (F.cur + d + F.list.length) % F.list.length;
    show(focusText);
  }
  function show(focusText) {
    const x = F.list[F.cur];
    if (!x) { drawMarks(); return; }
    if (folds.touches(x.s, x.e)) F.text = null; // opened its fold
    const c = caretXY(ed, x.s);
    if (c.top < ed.scrollTop + 20 || c.top + c.h > ed.scrollTop + ed.clientHeight - 20) ed.scrollTop = Math.max(0, c.top - ed.clientHeight / 3);
    ed.setSelectionRange(x.s, x.e);
    if (focusText) ed.focus();
    drawMarks();
  }
  function replaceOne() {
    if (F.text !== ed.value) search(true);
    const x = F.list[F.cur];
    if (!x) return;
    const sel0 = ed.selectionStart, sel1 = ed.selectionEnd;
    // The first press only goes to the match if the cursor isn't on it yet.
    if (sel0 !== x.s || sel1 !== x.e) { show(false); return; }
    const t = expand(fr.value, ed.value, x, F.opts.regex);
    const active = document.activeElement;
    if (!apply({ from: x.s, to: x.e, text: t, sel: [x.s + t.length, x.s + t.length] })) return;
    active?.focus();
    search();
    if (F.list.length) show(false);
  }
  function replaceAll() {
    if (F.text !== ed.value) search(true);
    const r = replaceAllEdit(ed.value, F.list, fr.value, F.opts.regex);
    if (!r) { toast('Nothing to replace'); return; }
    folds.touches(r.from, r.to); // open any fold in the way: the whole change is one step
    const active = document.activeElement;
    replaceRange(r.from, r.to, r.text);
    active?.focus();
    toast(`Replaced ${r.count} ${r.count === 1 ? 'match' : 'matches'}`);
    search();
  }
  function openFind() {
    if (S.mode !== 'note' || !S.path) return;
    if (effectiveView() === 'read') { S.view = mobile.matches ? 'edit' : 'split'; store.set('view', S.view); applyView(); }
    const [s, e] = sel();
    const chosen = ed.value.slice(s, e);
    if (chosen && !chosen.includes('\n') && chosen.length < 200) fq.value = F.opts.regex ? chosen.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : chosen;
    fb.hidden = false;
    marks.hidden = false;
    fq.focus();
    fq.select();
    search();
    placeMarks();
  }
  function closeFind() {
    if (fb.hidden) return;
    fb.hidden = true;
    marksIn.innerHTML = '';
    const x = F.list[F.cur];
    ed.focus();
    if (x && F.text === ed.value) ed.setSelectionRange(x.s, x.e);
  }
  fq.addEventListener('input', () => { search(); if (F.list.length) show(false); });
  fq.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.altKey) { e.preventDefault(); replaceAll(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (F.text !== ed.value) search(true); go(e.shiftKey ? -1 : 1); }
  });
  fr.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.altKey) { e.preventDefault(); replaceAll(); }
    else if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
  });
  fb.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') { e.preventDefault(); fq.focus(); fq.select(); }
  });
  fb.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.opt) {
      F.opts[b.dataset.opt] = !F.opts[b.dataset.opt];
      b.setAttribute('aria-pressed', String(F.opts[b.dataset.opt]));
      store.set('findOpts', F.opts);
      search();
      return;
    }
    ({ prev: () => go(-1), next: () => go(1), close: closeFind, one: replaceOne, all: replaceAll })[b.dataset.act]?.();
  });
  // Keep the highlights in step with the text: typing, scrolling, a resize, another note.
  ed.addEventListener('scroll', () => { if (!fb.hidden) placeMarks(); });
  ed.addEventListener('input', () => { if (!fb.hidden) { clearTimeout(F.t); F.t = setTimeout(() => search(true), 120); } });
  window.addEventListener('resize', () => { if (!fb.hidden) drawMarks(); });
  setInterval(() => {
    if (fb.hidden) return;
    if (!editing()) { fb.hidden = true; marksIn.innerHTML = ''; return; }
    if (F.text !== ed.value) search(true);
  }, 600);
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'h' || e.defaultPrevented) return;
    if (S.mode !== 'note' || !S.path || document.querySelector('dialog[open]')) return;
    if (document.activeElement === ed && vimBusy()) return;
    e.preventDefault();
    openFind();
  });
  ed.addEventListener('keydown', (e) => { // Esc in the text closes the find bar (unless Vim wants it)
    if (e.key === 'Escape' && !fb.hidden && !vim.on && !e.defaultPrevented) { e.preventDefault(); closeFind(); }
  });

  // ---------------------------------------------------------------- focus and typewriter (Zen extras)
  const Z = { focus: !!store.get('zenFocus', false), type: !!store.get('zenTypewriter', false) };
  const dim = document.createElement('div');
  dim.id = 'focus-dim';
  dim.setAttribute('aria-hidden', 'true');
  dim.innerHTML = '<div class="fd-top"></div><div class="fd-bottom"></div>';
  ws.append(dim);
  const zenOn = () => S.zen && editing();
  function applyZenExtras() {
    el.app.classList.toggle('zen-focus', Z.focus);
    el.app.classList.toggle('zen-typewriter', Z.type);
    const a = $('#opt-zen-focus'), b = $('#opt-zen-type');
    if (a) a.checked = Z.focus;
    if (b) b.checked = Z.type;
    requestAnimationFrame(() => { renderGutter(); drawFocus(); centre(); });
  }
  function setFocusMode(on) { Z.focus = !!on; store.set('zenFocus', Z.focus); applyZenExtras(); }
  function setTypewriter(on) { Z.type = !!on; store.set('zenTypewriter', Z.type); applyZenExtras(); }
  /** The paragraph around the caret: from the blank line above to the blank line below. */
  function paragraph() {
    const v = ed.value, lines = v.split('\n');
    const ln = v.slice(0, ed.selectionStart).split('\n').length - 1;
    let a = ln, b = ln;
    if (lines[ln].trim()) {
      while (a > 0 && lines[a - 1].trim()) a--;
      while (b < lines.length - 1 && lines[b + 1].trim()) b++;
    }
    let s = 0;
    for (let i = 0; i < a; i++) s += lines[i].length + 1;
    let e = s;
    for (let i = a; i <= b; i++) e += lines[i].length + (i < b ? 1 : 0);
    return [s, e];
  }
  function drawFocus() {
    const on = Z.focus && zenOn();
    dim.hidden = !on;
    if (!on) return;
    const wr = ws.getBoundingClientRect(), er = ed.getBoundingClientRect();
    const [a, b] = paragraph();
    const ta = caretXY(ed, a), tb = caretXY(ed, b);
    const top = Math.max(er.top, ta.y) - wr.top, bottom = Math.min(er.bottom, tb.y + tb.h) - wr.top;
    Object.assign(dim.style, { left: `${er.left - wr.left}px`, width: `${er.width}px`, top: `${er.top - wr.top}px`, height: `${er.height}px` });
    dim.firstChild.style.height = `${Math.max(0, top - (er.top - wr.top))}px`;
    dim.lastChild.style.top = `${Math.max(0, bottom - (er.top - wr.top))}px`;
  }
  /** Typewriter: the caret's line stays in the middle of the text area. */
  function centre() {
    if (!Z.type || !zenOn()) return;
    const c = caretXY(ed, ed.selectionStart);
    ed.scrollTop = Math.max(0, c.top + c.h / 2 - ed.clientHeight / 2);
  }
  const caretMoved = () => { if (!S.zen) return; requestAnimationFrame(() => { centre(); drawFocus(); }); };
  ed.addEventListener('input', caretMoved);
  ed.addEventListener('keyup', (e) => { if (/^(Arrow|Page|Home|End|Enter|Backspace|Delete)/.test(e.key) || vim.on) caretMoved(); });
  ed.addEventListener('mouseup', caretMoved);
  ed.addEventListener('focus', caretMoved);
  ed.addEventListener('scroll', () => { if (Z.focus && S.zen) requestAnimationFrame(drawFocus); });
  window.addEventListener('resize', () => requestAnimationFrame(drawFocus));
  // Zen itself is switched in the app: follow the class on #app.
  new MutationObserver(() => requestAnimationFrame(() => { drawFocus(); centre(); placeBar(); }))
    .observe(el.app, { attributes: true, attributeFilter: ['class'] });
  $('#opt-zen-focus')?.addEventListener('change', (e) => setFocusMode(e.target.checked));
  $('#opt-zen-type')?.addEventListener('change', (e) => setTypewriter(e.target.checked));
  applyZenExtras();

  /** Palette: tidy the table under the cursor, or add a row / column. */
  function tableCmd(what) {
    const r = tableEdit(ed.value, ed.selectionStart, what);
    if (!r) { toast('Put the cursor in a table first'); return; }
    apply(r);
  }
  return { openFind, closeFind, setFocusMode, setTypewriter, zenExtras: () => ({ ...Z }), tableCmd, fmt };
}
