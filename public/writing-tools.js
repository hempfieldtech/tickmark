// Writing tools. Always on: the bottom bar's reading time, the words in a selection, and a click on
// the word count for more about the text (sentences, paragraphs, average sentence length).
// The "writing" add-on (Settings → Features) adds: an outline of the open note (jump to a heading,
// drag or step a whole section somewhere else; a drawer on phones), a word goal per note
// (word-goal / word-goal-due in the frontmatter: progress in the bottom bar, a ring in the sidebar),
// writing stats (words written per day, from the server's word_day log), a daily note (one note per
// date in a folder, made from a template; arrows to the days before and after; the Calendar's day
// numbers open them) and unlinked mentions (other notes naming this one without linking it).
// The pure parts are in public/shared/writing-tools.js.
//
// app.js calls initWriting() once with what it needs (the `ctx` names below) and gets back the hooks
// it calls: wordBar (from renderWordCount), loadMentions (with the backlinks), applyWriting (after the
// add-on switches change), treeBadge (each sidebar row), and the commands for the palette and menus.

import { outline, sectionAt, moveSection, moveSectionStep, readingTime, readingMinutes, proseStats, noteGoal, goalProgress,
  dailyPath, dailyDay, nearbyDaily, addDay, linkMention, cleanFolder } from './shared/writing-tools.js';
import { textStats, countWords } from './shared/words.js';
import { parseFrontmatter, writeFrontmatter } from './shared/frontmatter.js';
import { caretXY } from './shared/caret.js';
import { fillVars, dailyName } from './shared/template-vars.js';

const UP = '<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';

export function initWriting(ctx) {
  const { $, S, api, applyEdit, ask, basename, closeOnBackdrop, editEmbedded, effectiveView, el, enc, esc, feat,
    loadBacklinks, loadTree, localDate, mobile, open, openProps, replaceRange, store, templateName, templates, toast } = ctx;
  // Each tool has its own switch (Settings → Features → Writing).
  const outlineOn = () => feat('outline'), goalOn = () => feat('wordGoal'), statsOn = () => feat('writingStats'), dailyOn = () => feat('dailyNote'), mentionsOn = () => feat('mentions');
  const today = () => localDate(new Date());
  const num = (n) => Number(n || 0).toLocaleString();
  const words = (n) => `${num(n)} word${n === 1 ? '' : 's'}`;
  const fmtDay = (d, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, o);
  const posOfLine = (text, line) => { let p = 0; for (let i = 0; i < line && p >= 0; i++) p = text.indexOf('\n', p) + 1; return Math.max(0, p); };
  const lineOfPos = (text, pos) => text.slice(0, pos).split('\n').length - 1;

  // ---------------------------------------------------------------- the bottom bar
  /** Called from renderWordCount (the open note changed, or another note opened). */
  function wordBar(text, n) {
    const read = $('#wc-read');
    read.hidden = !n;
    read.textContent = readingTime(n);
    read.title = `About ${readingMinutes(n)} minute${readingMinutes(n) === 1 ? '' : 's'} to read, at ${230} words a minute`;
    renderSelection();
    renderGoal(text, n);
    renderDailyNav();
    renderOutline();
    if (!$('#wc-pop').hidden && pop.path !== S.path) closePop();
  }

  /** The selected text in the editor, or in the preview. */
  function selectionText() {
    if (S.mode !== 'note') return '';
    const ed = el.editor;
    if (document.activeElement === ed && ed.selectionEnd > ed.selectionStart) return ed.value.slice(ed.selectionStart, ed.selectionEnd);
    const sel = getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && el.preview.contains(sel.getRangeAt(0).commonAncestorContainer)) return sel.toString();
    return '';
  }
  function renderSelection() {
    const box = $('#wc-sel'), t = selectionText();
    const n = t ? countWords(t) : 0;
    box.hidden = !t;
    if (t) { box.textContent = `${words(n)} selected`; box.title = `${num(textStats(t).chars)} characters selected`; }
  }
  let selRaf = 0;
  document.addEventListener('selectionchange', () => {
    if (S.mode !== 'note') return;
    cancelAnimationFrame(selRaf);
    selRaf = requestAnimationFrame(() => { renderSelection(); if (ol.open) updateCurrent(); });
  });

  // ---- word goal (add-on): `word-goal: 1500` (and `word-goal-due: 2026-12-31`) in the frontmatter
  function renderGoal(text, n) {
    const b = $('#wc-goal');
    const g = goalOn() && S.mode === 'note' ? noteGoal(text) : null;
    b.hidden = !g;
    if (!g) { if (goalOn() && S.mode === 'note') goalChanged(S.path, null); return; }
    const p = goalProgress(n, g, today());
    b.innerHTML = `<span class="wg-bar" aria-hidden="true"><i></i></span><span>${num(n)} of ${num(g.goal)} words${p.met ? ' · reached' : p.late ? ` · was due ${esc(fmtDay(p.due))}` : p.perDay != null ? ` · ${num(p.perDay)} a day to ${esc(fmtDay(p.due))}` : ''}</span>`;
    b.querySelector('i').style.width = `${Math.round(p.pct * 100)}%`;
    b.classList.toggle('met', p.met);
    b.classList.toggle('late', p.late);
    b.title = `Word goal for this note: ${num(g.goal)} words${p.due ? ` by ${fmtDay(p.due, { weekday: 'long', day: 'numeric', month: 'long' })}` : ''}${p.met ? ' (reached)' : `, ${num(p.left)} to go`}. Click to change it in Properties.`;
    // The note's ring in the sidebar follows as you type (the server's copy catches up when it saves).
    goalChanged(S.path, { ...g, words: n });
  }
  /** A note's goal (or null: none) changed, here or elsewhere: keep S.goals and its sidebar ring in step. */
  function goalChanged(path, g) {
    if (!S.goals || !goalOn()) return;
    const before = S.goals[path];
    if (!g && !before) return;
    if (g) S.goals[path] = g; else delete S.goals[path];
    const row = el.tree.querySelector(`.t-row.file[data-path="${CSS.escape(path)}"]`);
    if (!row) return;
    const same = before && g && before.goal === g.goal && before.due === g.due
      && Math.round(goalProgress(before.words, before, today()).pct * 40) === Math.round(goalProgress(g.words, g, today()).pct * 40);
    if (same && row.querySelector('.wg-ring')) return;
    row.querySelector('.wg-ring')?.remove();
    if (g) row.querySelector('.name')?.insertAdjacentHTML('afterend', ring(goalProgress(g.words, g, today())));
  }
  $('#wc-goal').onclick = () => openProps();
  /** A small progress ring for a note with a word goal (beside its name in the sidebar). */
  const ring = (p) => `<span class="wg-ring${p.met ? ' met' : ''}${p.late ? ' late' : ''}" title="Word goal: ${num(p.words)} of ${num(p.goal)} words${p.met ? ' (reached)' : ''}"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><circle class="v" cx="8" cy="8" r="6" stroke-dasharray="${(p.pct * 37.7).toFixed(1)} 40" transform="rotate(-90 8 8)"/></svg></span>`;
  function treeBadge(path) {
    const g = goalOn() && S.goals?.[path];
    return g ? ring(goalProgress(g.words, g, today())) : '';
  }
  /** Set (or with an empty answer remove) the open note's word goal. */
  async function setGoal() {
    if (S.mode !== 'note') return;
    const cur = noteGoal(el.editor.value);
    const v = await ask('Word goal for this note (empty removes it)', cur ? String(cur.goal) : '1000');
    if (v == null) return;
    const n = Math.round(Number(String(v).replace(/[\s,.']/g, '')));
    if (String(v).trim() && !(n >= 1 && n <= 9999999)) return toast('A word goal is a number of words, for example 1500');
    const fm = parseFrontmatter(el.editor.value);
    const entries = fm.entries.filter((e) => !/^word-goal$/i.test(e.key || '') && !(!String(v).trim() && /^word-goal-due$/i.test(e.key || '')));
    if (String(v).trim()) entries.splice(Math.max(0, fm.entries.findIndex((e) => /^word-goal$/i.test(e.key || ''))), 0, { key: 'word-goal', kind: 'text', value: String(n) });
    applyEdit(writeFrontmatter(fm.body, entries));
    toast(String(v).trim() ? `Word goal: ${num(n)} words (add word-goal-due in Properties for a deadline)` : 'Word goal removed');
  }

  // ---- the word count's popover: more about the text
  const pop = { path: null };
  function openPop() {
    if (S.mode !== 'note') return;
    const box = $('#wc-pop'), text = el.editor.value;
    const s = proseStats(text), { chars } = textStats(text), sel = selectionText();
    const g = goalOn() ? noteGoal(text) : null;
    const row = (k, v) => `<dt>${esc(k)}</dt><dd>${v}</dd>`;
    box.innerHTML = `<dl class="wc-stats">${row('Words', num(s.words))}${row('Characters', num(chars))}${row('Sentences', num(s.sentences))}` +
      `${row('Paragraphs', num(s.paragraphs))}${row('Average sentence', s.sentences ? `${num(s.avgSentence)} words` : '–')}${row('Reading time', s.words ? esc(readingTime(s.words).replace(' read', '')) : '–')}` +
      `${sel ? row('Selected', `${esc(words(countWords(sel)))}, ${num(textStats(sel).chars)} characters`) : ''}</dl>` +
      (goalOn() || statsOn() ? `<div class="wc-pop-actions">${goalOn() ? `<button type="button" class="btn small" data-act="goal">${g ? 'Change the word goal…' : 'Set a word goal…'}</button>` : ''}${statsOn() ? '<button type="button" class="btn small" data-act="stats">Writing stats…</button>' : ''}</div>` : '');
    box.hidden = false;
    pop.path = S.path;
    const r = $('#wc-words').getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`;
    box.style.bottom = `${innerHeight - r.top + 6}px`;
    $('#wc-words').setAttribute('aria-expanded', 'true');
  }
  function closePop() { $('#wc-pop').hidden = true; $('#wc-words').setAttribute('aria-expanded', 'false'); }
  $('#wc-words').addEventListener('click', () => ($('#wc-pop').hidden ? openPop() : closePop()));
  $('#wc-words').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#wc-words').click(); } });
  $('#wc-pop').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a) closePop();
    if (a === 'goal') setGoal();
    else if (a === 'stats') openStats();
  });
  document.addEventListener('pointerdown', (e) => { if (!$('#wc-pop').hidden && !e.target.closest('#wc-pop, #wc-words')) closePop(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#wc-pop').hidden) { closePop(); $('#wc-words').focus(); } });

  // ---------------------------------------------------------------- outline (add-on)
  const ol = { open: !!store.get('outline', false), items: [], text: null, cur: -2, drag: null, tops: null, topsW: 0 };
  const list = $('#outline-list');
  function setOutline(open) {
    ol.open = !!open;
    store.set('outline', ol.open);
    applyOutline();
    if (ol.open) renderOutline(true);
  }
  function applyOutline() {
    const show = ol.open && outlineOn();
    el.app.classList.toggle('outline-open', show);
    $('#outline').hidden = !show;
  }
  const toggleOutline = () => { if (outlineOn()) setOutline(!ol.open); };
  $('#outline-close').onclick = () => setOutline(false);
  // On a phone the outline is a drawer over the note: a tap outside it closes it.
  document.addEventListener('pointerdown', (e) => { if (mobile.matches && ol.open && !$('#outline').hidden && !e.target.closest('#outline, #menu, #btn-more, .dlg')) setOutline(false); });

  function renderOutline(force = false) {
    if (!ol.open || !outlineOn() || S.mode !== 'note') return;
    const text = el.editor.value;
    if (!force && text === ol.text && list.dataset.path === S.path) return updateCurrent();
    ol.text = text; ol.tops = null;
    ol.items = outline(text);
    list.dataset.path = S.path;
    list.innerHTML = ol.items.map((h, i) => `<li class="ol-row lvl-${h.level}" data-i="${i}" draggable="true">` +
      `<button type="button" class="ol-go" title="${esc(h.name)}">${esc(h.name)}</button>` +
      `<span class="ol-move"><button type="button" class="icon-btn" data-dir="-1" aria-label="Move “${esc(h.name)}” up" title="Move this section up">${UP}</button>` +
      `<button type="button" class="icon-btn" data-dir="1" aria-label="Move “${esc(h.name)}” down" title="Move this section down">${DOWN}</button></span></li>`).join('') +
      (ol.items.length ? '<li class="ol-end" aria-hidden="true"></li>' : '');
    $('#outline-empty').hidden = ol.items.length > 0;
    ol.cur = -2;
    updateCurrent();
  }
  /** The preview's own headings (not those of embedded notes or boards), in order. */
  const previewHeadings = () => [...el.preview.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((h) => !h.closest('.embed, .kanban, .item-notes, .filter-banner'));
  const headText = (h) => { const c = h.cloneNode(true); c.querySelectorAll('.tag, .sync-mark, button, .fold-btn').forEach((n) => n.remove()); return c.textContent.replace(/\s+/g, ' ').trim().toLowerCase(); };
  /** The preview heading for outline entry i: by position when they line up, else by name. */
  function previewHeading(i) {
    const hs = previewHeadings();
    if (hs.length === ol.items.length) return hs[i];
    const want = ol.items[i]?.name.toLowerCase();
    return hs.find((h) => headText(h) === want);
  }
  /** Which line the reader is at: the caret while typing, else what's at the top of the editor or preview. */
  function currentLine() {
    const v = effectiveView(), ed = el.editor;
    if (v !== 'read' && document.activeElement === ed) return lineOfPos(ed.value, ed.selectionStart);
    if (v !== 'edit') {
      const r = el.previewWrap.getBoundingClientRect(), top = r.top + 40; // a heading counts once it's near the top
      const hs = previewHeadings();
      let at = -1;
      for (let i = 0; i < hs.length; i++) { if (hs[i].getBoundingClientRect().top <= top) at = i; else break; }
      if (at < 0 && hs.length && hs[0].getBoundingClientRect().top < r.bottom) at = 0; // at the top: the first heading on screen
      if (at < 0) return -1;
      if (hs.length === ol.items.length) return ol.items[at].line;
      const want = headText(hs[at]);
      return ol.items.find((h) => h.name.toLowerCase() === want)?.line ?? -1;
    }
    // Source, not typing: the heading positions in the text box (measured once per text and width).
    if (!ol.tops || ol.topsW !== ed.clientWidth) { ol.tops = ol.items.map((h) => caretXY(ed, posOfLine(ed.value, h.line)).top); ol.topsW = ed.clientWidth; }
    let at = -1;
    for (let i = 0; i < ol.tops.length; i++) { if (ol.tops[i] <= ed.scrollTop + 40) at = i; else break; }
    if (at < 0 && ol.tops.length && ol.tops[0] < ed.scrollTop + ed.clientHeight) at = 0;
    return at < 0 ? -1 : ol.items[at].line;
  }
  function updateCurrent() {
    if (!ol.open || !outlineOn() || S.mode !== 'note') return;
    const i = sectionAt(ol.items, currentLine());
    if (i === ol.cur) return;
    ol.cur = i;
    list.querySelectorAll('.ol-row.cur').forEach((r) => { r.classList.remove('cur'); r.removeAttribute('aria-current'); });
    const row = list.querySelector(`.ol-row[data-i="${i}"]`);
    if (row) { row.classList.add('cur'); row.setAttribute('aria-current', 'location'); row.scrollIntoView({ block: 'nearest' }); }
  }
  let curRaf = 0;
  const updateSoon = () => { if (!ol.open) return; cancelAnimationFrame(curRaf); curRaf = requestAnimationFrame(updateCurrent); };
  el.editor.addEventListener('scroll', updateSoon);
  el.previewWrap.addEventListener('scroll', updateSoon);
  addEventListener('resize', () => { ol.tops = null; updateSoon(); });
  // Source, Split and Preview are classes on #app (applyView): what's on screen changed.
  new MutationObserver(() => { ol.cur = -2; updateSoon(); }).observe(el.app, { attributes: true, attributeFilter: ['class'] });

  function jump(i) {
    const h = ol.items[i];
    if (!h) return;
    const ed = el.editor, v = effectiveView(), pos = posOfLine(ed.value, h.line);
    if (v !== 'read') {
      ed.focus({ preventScroll: true });
      ed.setSelectionRange(pos, pos);
      ed.scrollTop = Math.max(0, caretXY(ed, pos).top - 8);
    }
    if (v !== 'edit') { const ph = previewHeading(i); if (ph) setTimeout(() => ph.scrollIntoView({ block: 'start' }), v === 'split' ? 80 : 0); }
    if (mobile.matches) setOutline(false);
    ol.cur = -2;
    setTimeout(updateCurrent, 120);
  }
  /** Put the moved text in the editor as one undoable change, and the caret on the moved heading. */
  function applyMove(next, name, level, near) {
    const ed = el.editor, old = ed.value;
    if (next === old) return;
    if (effectiveView() !== 'read' && !ed.hidden) {
      let a = 0;
      while (a < old.length && a < next.length && old[a] === next[a]) a++;
      let b = 0;
      while (b < old.length - a && b < next.length - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
      replaceRange(a, old.length - b, next.slice(a, next.length - b));
    }
    if (ed.value !== next) applyEdit(next); // Preview, or a folded section was in the way
    const moved = outline(next).filter((h) => h.name === name && h.level === level).sort((x, y) => Math.abs(x.line - near) - Math.abs(y.line - near))[0];
    renderOutline(true);
    if (moved) {
      const i = ol.items.findIndex((h) => h.line === moved.line);
      if (effectiveView() !== 'read') { const p = posOfLine(next, moved.line); ed.setSelectionRange(p, p); }
      list.querySelector(`.ol-row[data-i="${i}"] .ol-go`)?.focus({ preventScroll: true });
      ol.cur = -2; updateCurrent();
    }
  }
  const endLine = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.ol-row');
    if (!row) return;
    const h = ol.items[+row.dataset.i];
    const step = e.target.closest('[data-dir]');
    if (step && h) {
      const next = moveSectionStep(el.editor.value, h.line, +step.dataset.dir);
      if (next === el.editor.value) return toast(+step.dataset.dir < 0 ? 'Already the first section here' : 'Already the last section here');
      return applyMove(next, h.name, h.level, h.line + (+step.dataset.dir) * (h.end - h.line));
    }
    if (e.target.closest('.ol-go')) jump(+row.dataset.i);
  });
  // Drag a heading onto another to move its whole section there (before it), or below the last row for the end.
  const DRAG_TYPE = 'application/x-tickmark-section';
  const clearDrop = () => list.querySelectorAll('.drop-before, .dragging').forEach((r) => r.classList.remove('drop-before', 'dragging'));
  list.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.ol-row');
    if (!row) return;
    ol.drag = +row.dataset.i;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(DRAG_TYPE, row.dataset.i);
    row.classList.add('dragging');
  });
  list.addEventListener('dragover', (e) => {
    if (ol.drag == null) return;
    const t = e.target.closest('.ol-row, .ol-end');
    if (!t) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!t.classList.contains('drop-before')) { list.querySelectorAll('.drop-before').forEach((r) => r.classList.remove('drop-before')); t.classList.add('drop-before'); }
  });
  list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) list.querySelectorAll('.drop-before').forEach((r) => r.classList.remove('drop-before')); });
  list.addEventListener('drop', (e) => {
    if (ol.drag == null) return;
    e.preventDefault();
    const t = e.target.closest('.ol-row, .ol-end'), h = ol.items[ol.drag];
    ol.drag = null; clearDrop();
    if (!t || !h) return;
    const text = el.editor.value;
    const to = t.classList.contains('ol-end') ? endLine(text) : ol.items[+t.dataset.i].line;
    applyMove(moveSection(text, h.line, to), h.name, h.level, to);
  });
  list.addEventListener('dragend', () => { ol.drag = null; clearDrop(); });

  // ---------------------------------------------------------------- daily note (add-on)
  const dailyPref = () => S.config?.prefs?.daily || null;
  const findFile = (p) => S.files.find((f) => f.path.toLowerCase() === p.toLowerCase());
  const hasDaily = (day) => { const p = dailyOn() && dailyPref(); return !!(p && findFile(dailyPath(p.folder, day, p.name))); };
  /** Open the daily note of `day` (today by default), made from the chosen template if it doesn't exist yet. */
  async function openDaily(day = today()) {
    if (!dailyOn()) return;
    let p = dailyPref();
    if (!p && !(p = await setupDaily())) return;
    const path = dailyPath(p.folder, day, p.name);
    const have = findFile(path);
    if (have) return open(have.path);
    let content = `# ${fmtDay(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}\n\n`;
    if (p.template) {
      try {
        const t = await api('GET', `/api/file?path=${enc(`Templates/${p.template}.md`)}`);
        content = fillVars(t.content, { day, title: dailyName(p.name, day) });
      } catch (e) { toast(e.status === 404 ? `The daily note template “${p.template}” is gone: started without it` : `Couldn't read the template: ${e.message}`); }
    }
    try { await api('POST', '/api/file', { path, content }); } catch (e) { if (e.status !== 409) return toast(e.status ? e.message : 'Offline: a new daily note needs the server'); }
    await loadTree();
    await open(findFile(path)?.path || path);
  }
  /** The first time (or Settings → Features → Editor → Change…): which folder, name and template. Resolves to the saved choice, or null. */
  const NEW_FOLDER = '//new'; // no folder starts with a slash
  /** Folders a daily note can go in: every folder but Templates (and what's in it) and hidden ones. */
  const dailyFolders = () => (S.folders || []).filter((f) => !/^templates(\/|$)/i.test(f) && !f.split('/').some((x) => x.startsWith('.')))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  function renderDailyDlg() {
    $('#daily-newfolder-row').hidden = $('#daily-folder-pick').value !== NEW_FOLDER;
    const folder = $('#daily-folder-pick').value === NEW_FOLDER ? cleanFolder($('#daily-folder').value) : $('#daily-folder-pick').value;
    $('#daily-name-eg').textContent = `Today's would be ${dailyPath(folder, today(), $('#daily-name').value)}`;
  }
  $('#daily-folder-pick').addEventListener('input', () => { renderDailyDlg(); if ($('#daily-folder-pick').value === NEW_FOLDER) $('#daily-folder').focus(); });
  $('#daily-folder').addEventListener('input', renderDailyDlg);
  $('#daily-name').addEventListener('input', renderDailyDlg);
  function setupDaily() {
    const dlg = $('#dlg-daily'), p = dailyPref();
    const folders = dailyFolders();
    if (p?.folder && !folders.some((f) => f.toLowerCase() === p.folder.toLowerCase())) folders.unshift(p.folder);
    $('#daily-folder-pick').innerHTML = `<option value="${NEW_FOLDER}">New folder…</option><option value="">Top of your notes</option>`
      + folders.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
    $('#daily-folder-pick').value = p ? folders.find((f) => f.toLowerCase() === p.folder.toLowerCase()) ?? '' : NEW_FOLDER;
    $('#daily-folder').value = 'Journal';
    $('#daily-name').value = p?.name || '';
    renderDailyDlg();
    const names = templates().map((f) => templateName(f.path));
    $('#daily-template').innerHTML = `<option value="">None (just the date as a heading)</option>` + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    $('#daily-template').value = p && names.includes(p.template) ? p.template : (names.find((n) => /daily|journal/i.test(n)) || '');
    $('#daily-msg').textContent = '';
    $('#daily-ok').textContent = p ? 'Save' : 'Save and open';
    dlg.showModal();
    return new Promise((resolve) => {
      const form = $('#daily-form');
      form.onsubmit = async (e) => {
        e.preventDefault();
        const isNew = $('#daily-folder-pick').value === NEW_FOLDER;
        let folder = isNew ? cleanFolder($('#daily-folder').value) : $('#daily-folder-pick').value;
        if (isNew) {
          if (!folder) { $('#daily-msg').textContent = 'Name the new folder'; $('#daily-folder').focus(); return; }
          if (/^templates(\/|$)/i.test(folder)) { $('#daily-msg').textContent = 'Daily notes can\'t go in the Templates folder'; $('#daily-folder').focus(); return; }
          // A name that's already a folder means that folder.
          folder = (S.folders || []).find((f) => f.toLowerCase() === folder.toLowerCase()) || folder;
        }
        const daily = { folder, template: $('#daily-template').value, name: $('#daily-name').value.trim() };
        try {
          if (isNew && !(S.folders || []).includes(folder)) { await api('POST', '/api/folder', { path: folder }); await loadTree(); }
          S.config = await api('PUT', '/api/config', { prefs: { daily } });
          store.set('config', S.config);
          dlg.close('ok');
          renderDailySetting(); renderDailyNav();
          resolve(S.config.prefs?.daily || daily);
        } catch (err) { $('#daily-msg').textContent = err.message; }
      };
      dlg.addEventListener('close', () => { if (dlg.returnValue !== 'ok') resolve(null); }, { once: true });
    });
  }
  closeOnBackdrop($('#dlg-daily'));
  function renderDailySetting() {
    const box = $('#daily-set'), p = dailyPref();
    box.hidden = !dailyOn();
    $('#daily-set-text').innerHTML = p ? `Daily notes go in <b>${esc(p.folder || 'the top of your notes')}</b>${p.name ? `, named like <b>${esc(dailyName(p.name, today()))}</b>` : ''}${p.template ? `, made from the template <b>${esc(p.template)}</b>` : ', with the date as a heading'}.`
      : 'Daily notes: not set up yet (the first Today\'s note asks).';
    $('#btn-daily-set').textContent = p ? 'Change…' : 'Set up…';
  }
  $('#btn-daily-set').onclick = () => setupDaily();
  $('#btn-daily').onclick = () => openDaily();
  /** ‹ Today › beside a daily note's name: the nearest daily notes before and after it. */
  function renderDailyNav() {
    const nav = $('#daily-nav'), p = dailyPref();
    const day = dailyOn() && p && S.mode === 'note' ? dailyDay(p.folder, S.path, p.name) : null;
    nav.hidden = !day;
    if (!day) return;
    const paths = S.files.map((f) => f.path), t = today();
    const prev = nearbyDaily(p.folder, paths, day, -1, p.name);
    let next = nearbyDaily(p.folder, paths, day, 1, p.name);
    if (!next && day < t) next = t;
    const [bp, bt, bn] = nav.querySelectorAll('button');
    bp.disabled = !prev; bp.dataset.day = prev || '';
    bp.title = prev ? `Previous daily note: ${fmtDay(prev)}` : 'No earlier daily note';
    bn.disabled = !next; bn.dataset.day = next || '';
    bn.title = next ? `Next daily note: ${fmtDay(next)}${next === t && !hasDaily(t) ? ' (made when you go there)' : ''}` : 'No later daily note';
    bt.hidden = day === t;
  }
  $('#daily-nav').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-day-today')) openDaily();
    else if (b.dataset.day) openDaily(b.dataset.day);
  });

  // ---------------------------------------------------------------- writing stats (add-on)
  const dlgStats = $('#dlg-writing');
  closeOnBackdrop(dlgStats);
  let statsData = null;
  async function openStats() {
    if (!statsOn()) return;
    $('#writing-range').value = store.get('writingHeat', 'year') === 'month' ? 'month' : 'year';
    if (!dlgStats.open) dlgStats.showModal();
    if (!statsData) $('#writing-body').innerHTML = '<p class="note">Loading…</p>';
    try { statsData = await api('GET', '/api/writing/stats'); } catch (e) { $('#writing-body').innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
    renderStats();
  }
  function weekStart() {
    try { const l = new Intl.Locale(navigator.language); return ((l.getWeekInfo?.() || l.weekInfo)?.firstDay ?? 1) % 7; } catch { return 1; }
  }
  function renderStats() {
    const s = statsData, t = s.today, range = $('#writing-range').value;
    const max = Math.max(1, ...Object.values(s.days));
    const lvl = (n) => (!n ? 0 : Math.min(4, Math.max(1, Math.ceil((n / max) * 4))));
    const cell = (d, label = '') => {
      if (d > t) return `<span class="hv-heat future">${label}</span>`;
      if (!s.first || d < s.first) return `<span class="hv-heat none" title="${esc(fmtDay(d))}: before words were counted">${label}</span>`;
      const n = s.days[d] || 0;
      return `<span class="hv-heat l${lvl(n)}${d === t ? ' today' : ''}" title="${esc(fmtDay(d))}: ${esc(words(n))}">${label}</span>`;
    };
    const cells = [];
    if (range === 'month') {
      const first = t.slice(0, 8) + '01';
      const lead = (new Date(`${first}T12:00:00`).getDay() - weekStart() + 7) % 7;
      for (let i = 0; i < 7; i++) cells.push(`<b>${esc(fmtDay(addDay(first, i - lead), { weekday: 'narrow' }))}</b>`);
      for (let i = 0; i < lead; i++) cells.push('<span class="hv-heat pad" aria-hidden="true"></span>');
      for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDay(d, 1)) cells.push(cell(d, `<i>${+d.slice(8)}</i>`));
    } else {
      const dow = new Date(`${t}T12:00:00`).getDay();
      const from = addDay(t, -(((dow - weekStart() + 7) % 7) + 7 * 51));
      for (let i = 0, d = from; i < 52 * 7; i++, d = addDay(d, 1)) cells.push(cell(d));
    }
    const tile = (k, v, sub = '') => `<div class="ws-tile"><span class="ws-k">${esc(k)}</span><b>${v}</b>${sub ? `<span class="ws-sub">${sub}</span>` : ''}</div>`;
    const top = (rows, label) => rows.length ? `<ol class="ws-top">${rows.map((r) => `<li>${label(r)}<span>${esc(words(r.words))}</span></li>`).join('')}</ol>` : '<p class="note">Nothing written in the last 30 days.</p>';
    $('#writing-body').innerHTML = `
      <div class="hv-heatbox wide${range === 'month' ? ' month' : ''}"><div class="hv-heatmap" aria-label="Words written per day">${cells.join('')}</div>
        <div class="hv-mixfoot"><span class="hv-sub">${s.first ? `Counting since ${esc(fmtDay(s.first, { day: 'numeric', month: 'long', year: 'numeric' }))}` : 'Nothing counted yet: words are counted as you write'}</span>
        <div class="hv-legend"><span>Less</span>${[0, 1, 2, 3, 4].map((l) => `<span class="hv-heat l${l}"></span>`).join('')}<span>More</span></div></div></div>
      <div class="ws-tiles">
        ${tile('Today', num(s.days[t] || 0), 'words')}
        ${tile('Last 7 days', num(s.week), 'words')}
        ${tile('This month', num(s.thisMonth), 'words')}
        ${tile('Last 30 days', num(s.month30), 'words')}
        ${tile('Streak', num(s.streak), `day${s.streak === 1 ? '' : 's'} in a row · best ${num(s.best)}`)}
        ${tile('Best day', s.bestDay ? num(s.bestDay.words) : '–', s.bestDay ? esc(fmtDay(s.bestDay.day)) : '')}
      </div>
      <div class="ws-cols">
        <section><h4>Notes written most <span class="note">last 30 days</span></h4>${top(s.notes, (r) => `<a href="#" data-path="${esc(r.path)}">${esc(basename(r.path))}</a>`)}</section>
        <section><h4>Folders <span class="note">last 30 days</span></h4>${top(s.folders, (r) => `<span>${esc(r.folder || 'Top level')}</span>`)}</section>
      </div>
      <p class="note">Words written are what each note grew by that day (deleting text doesn't count against you), the same count as a words-written goal in Habits. Kept for about 400 days.</p>`;
  }
  $('#writing-range').onchange = () => { store.set('writingHeat', $('#writing-range').value); if (statsData) renderStats(); };
  $('#writing-body').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-path]');
    if (!a) return;
    e.preventDefault();
    dlgStats.close();
    open(a.dataset.path);
  });

  // ---------------------------------------------------------------- unlinked mentions (add-on)
  const ment = { list: [], path: null };
  async function loadMentions() {
    const box = $('#mentions');
    const path = S.path;
    if (!mentionsOn() || !path || S.mode !== 'note') { box.hidden = true; return; }
    let list;
    try { list = await api('GET', `/api/writing/mentions?path=${enc(path)}`); } catch { box.hidden = true; return; }
    if (S.path !== path) return;
    ment.list = list; ment.path = path;
    box.hidden = !list.length;
    box.querySelector('.count').textContent = list.length >= 50 ? '50+' : String(list.length);
    const name = basename(path);
    const mark = (s) => { const i = s.toLowerCase().indexOf(name.toLowerCase()); return i < 0 ? esc(s) : `${esc(s.slice(0, i))}<mark>${esc(s.slice(i, i + name.length))}</mark>${esc(s.slice(i + name.length))}`; };
    box.querySelector('.mentions-list').innerHTML = list.map((m, i) => `<div class="mention"><a href="#" data-open="${i}" title="Open ${esc(m.path)} at this line">${esc(basename(m.path))}</a>` +
      `<span class="m-text">${mark(m.text)}</span><button type="button" class="btn small" data-link="${i}" title="Turn this into a link to ${esc(name)}">Link</button></div>`).join('');
  }
  /** How a link from elsewhere names this note: its name, or its path when another note has the same name. */
  function linkTarget(path) {
    const name = basename(path);
    return S.files.filter((f) => basename(f.path).toLowerCase() === name.toLowerCase()).length > 1 ? path.replace(/\.md$/i, '') : name;
  }
  $('#mentions').addEventListener('click', async (e) => {
    const o = e.target.closest('[data-open]'), l = e.target.closest('[data-link]');
    if (o) { e.preventDefault(); const m = ment.list[+o.dataset.open]; if (m) open(m.path, { line: m.line }); return; }
    if (!l) return;
    const m = ment.list[+l.dataset.link], here = ment.path;
    if (!m || !here) return;
    l.disabled = true;
    let done = false;
    await editEmbedded(m.path, (cur) => { const next = linkMention(cur, m, basename(here), linkTarget(here)); done = next != null; return next ?? cur; });
    if (!done) toast(`That line in ${basename(m.path)} changed meanwhile: open it to link by hand`);
    else toast(`Linked in ${basename(m.path)}`);
    if (S.path === here) { loadMentions(); loadBacklinks(); }
  });

  // ---------------------------------------------------------------- switches, commands, keys
  /** After loading or changing the add-on switches (and at start). */
  function applyWriting() {
    $('#btn-daily').hidden = !dailyOn();
    applyOutline();
    renderDailySetting();
    if (S.mode === 'note') { renderOutline(true); renderDailyNav(); renderGoal(el.editor.value, countWords(el.editor.value)); loadMentions(); }
  }
  /** Palette commands (the palette drops them while the add-on is off). */
  const commands = () => [
    { id: 'writing-daily', feature: 'dailyNote', label: 'Today\'s note', hint: 'Alt+Shift+D', detail: 'the daily note for today', run: () => openDaily() },
    { id: 'writing-daily-set', feature: 'dailyNote', label: 'Daily note: Choose folder and template…', run: () => setupDaily() },
    { id: 'writing-stats', feature: 'writingStats', label: 'Writing stats…', detail: 'words written per day, streaks, busiest notes', run: () => openStats() },
    ...(S.mode === 'note' ? [
      { id: 'writing-outline', feature: 'outline', label: `Note: ${ol.open ? 'Hide' : 'Show'} outline`, hint: 'Ctrl+Shift+O', run: () => toggleOutline() },
      { id: 'writing-goal', feature: 'wordGoal', label: 'Note: Set word goal…', run: () => setGoal() },
      { id: 'note-text-stats', label: 'Note: Word count and reading time', run: () => setTimeout(openPop) },
    ] : []),
  ];
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o' && outlineOn() && S.mode === 'note') { e.preventDefault(); toggleOutline(); }
    else if (e.altKey && e.shiftKey && !mod && e.code === 'KeyD' && dailyOn()) { e.preventDefault(); openDaily(); }
  });

  return { wordBar, goalChanged, loadMentions, applyWriting, treeBadge, toggleOutline, openDaily, hasDaily, openStats, setGoal, commands, outlineOpen: () => ol.open && outlineOn() };
}
