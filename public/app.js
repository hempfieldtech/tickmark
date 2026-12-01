import { marked } from './vendor/marked.esm.js';
import { checkboxLines, changeItem, parseTasks, normTag, localDate, sortTasks, sortKeysFrom, SORT_KEYS, autoSort, fileByDue, dueHeadersFrom, DUE_BUCKETS, archiveItem, unarchiveItem, isArchiveHeading, isFinishedHeading, sectionName, taskModel, buildTaskLine, itemNotes, notesLines, setBodyField } from './shared/tasks.js';
import { parseRecurrence, describeRecurrence } from './shared/recur.js';
import { textStats } from './shared/words.js';
import { parseFrontmatter, writeFrontmatter } from './shared/frontmatter.js';
import { parseConflicts, countConflicts, resolveConflicts } from './shared/conflicts.js';
import { highlight } from './shared/highlight.js';
import { safeUrl } from './shared/url.js';
import { cleanHtml, OWN } from './shared/html.js';
import { Vim } from './vim.js';
import { installFolds } from './editor-folds.js';
import { KB_ITEM, SYNC_ICON, kanbanCards, cardBits, cardHTML, boardColumns, columnOf, colId, colStyle, retagBody, formatColumn, hasCustomColumns, COLUMNS_KEY, STATE_COL } from './shared/kanban.js';
import { textMirror, caretXY, lineCol, hue, cursorsHTML } from './shared/caret.js';
import { initCalendar } from './calendar.js';
import { initThemes } from './themes.js';

// ---------------------------------------------------------------- the right page for this code
// The server stamps each module with the build it belongs to. If this app.js finds itself on a page
// from another build (a cached old page after an update, say), parts it needs are missing and it
// would only half start: no notes, every Settings section. Start over from the server instead.
const SELF_BUILD = '__TICKMARK_BUILD__';
const PAGE_BUILD = document.querySelector('meta[name="tickmark-build"]')?.content;
if (PAGE_BUILD && PAGE_BUILD !== 'dev' && !SELF_BUILD.startsWith('__') && SELF_BUILD !== PAGE_BUILD) window.tickmarkHeal?.(true);
if (new URLSearchParams(location.search).has('fresh')) { // back from tickmarkHeal: tidy the address
  const u = new URL(location.href); u.searchParams.delete('fresh'); history.replaceState(history.state, '', u.pathname + u.search + u.hash);
}

// ---------------------------------------------------------------- utilities
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
// Per-user keys (notes cache, unsaved edits, settings) are namespaced by the signed-in user, so two
// people sharing a browser never see, or save into, each other's notes. View prefs are per device.
const DEVICE_KEYS = new Set(['view', 'noSidebar', 'vim', 'lineNumbers', 'zen', 'zeroCounts', 'wide', 'sideWidth']);
// Theme and editor options are also saved on the server (config.prefs), so they follow you between devices
// and survive a cleared cache; the copies in localStorage just make them apply before the server answers.
let prefsFromServer = false;
const prefQueue = {};
const sendPrefs = debounce(() => {
  const prefs = { ...prefQueue };
  for (const k in prefQueue) delete prefQueue[k];
  api('PUT', '/api/config', { prefs }).then((c) => { S.config = c; store.set('config', c); }).catch(() => Object.assign(prefQueue, prefs, { ...prefQueue }));
}, 400);
function savePref(k, v) {
  if (prefsFromServer || !S.booted) return;
  prefQueue[k] = v;
  sendPrefs();
}
const store = {
  user: '',
  key(k) { return 'tickmark:' + (this.user && !DEVICE_KEYS.has(k) ? `u:${this.user}:` : '') + k; },
  get(k, d = null) { try { const v = localStorage.getItem(this.key(k)); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(this.key(k), JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(this.key(k)); } catch {} },
};
const basename = (p) => p.split('/').pop().replace(/\.md$/i, '');
const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const joinPath = (dir, name) => (dir ? `${dir}/${name}` : name);
const mobile = matchMedia('(max-width: 760px)');

/** What a link to a file is, by its extension: image, video, audio, or (for an attachment) file. */
function mediaKind(href) {
  const ext = (String(href).split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (/^(mp4|webm|mov|m4v|ogv)$/.test(ext)) return 'video';
  if (/^(mp3|m4a|ogg|oga|wav|flac|aac|opus)$/.test(ext)) return 'audio';
  if (/^(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/.test(ext) || !String(href).startsWith('/attachments/')) return 'image';
  return 'file';
}

async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { // no network: callers tell this apart by the missing status (offline queue)
    throw new Error("You're offline, and this needs the server. Try again once you're back online");
  }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && S.me?.mode === 'multi' && !url.startsWith('/api/auth/')) showLogin('Your session ended. Please sign in again.');
  if (!r.ok) { const e = new Error(data.error || r.statusText); e.status = r.status; throw e; }
  return data;
}

const el = {
  app: $('#app'), tree: $('#tree'), treePane: $('#tree-pane'), results: $('#search-results'), search: $('#search'),
  editor: $('#editor'), preview: $('#preview'), previewWrap: $('#preview-wrap'), backlinks: $('#backlinks'), wordCount: $('#word-count'),
  empty: $('#empty'), title: $('#title'), crumbs: $('#crumbs'), saveState: $('#save-state'),
  sync: $('#btn-sync'), menu: $('#menu'), toast: $('#toast'),
};

const S = {
  config: store.get('config'),
  files: [], folders: [], inbox: 'Inbox.md',
  taskFilter: new Set(), // checklist states the preview shows (empty = all); see applyTaskFilter
  path: null, base: '', hash: null,
  saving: null, saveAgain: false,
  view: store.get('view', 'split'),
  mode: 'empty', // empty | note | calendar
  openFolders: new Set(store.get('openFolders', [])),
  sync: { state: 'idle' },
  lastSyncAt: 0,
  me: null, // { mode: 'single' } or { mode: 'multi', user, localLogin, sso }
  sel: new Set(), // selected rows in the file tree: 'f:<note path>' / 'd:<folder path>'
  selecting: false, // selection mode (from a row's menu): plain clicks select
};
// Folding headings in the editor (editor-folds.js): el.editor.value and its selection stay the real text.
const folds = installFolds(el.editor, { store, path: () => S.path, onChange: () => { renderGutter(); renderCursors(); } });
const tagOpts = () => ({ itemTags: S.config?.itemTags || ['task'], sectionTags: S.config?.sectionTags || ['sync'] });
const syncConfigured = () => !!S.config?.accounts?.some((a) => a.url && a.calendarUrl);

/** A short notice; `action` is { label, run } or a list of them (shown as buttons). */
function toast(msg, action) {
  const actions = action ? [].concat(action) : [];
  el.toast.innerHTML = esc(msg) + actions.map((a) => ` <button>${esc(a.label)}</button>`).join('');
  el.toast.querySelectorAll('button').forEach((b, i) => (b.onclick = () => { el.toast.classList.remove('show'); actions[i].run(); }));
  el.toast.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.toast.classList.remove('show'), action ? 7000 : 3200);
}

/** A menu of { label, run, danger } items. Destructive (danger) items always go last, after a divider.
 *  An item with `expand(button)` grows inside the menu instead of closing it. */
function showMenu(anchor, items) {
  items = items.filter((it) => !(it.demoOff && S.me?.demo) && (!it.feature || feat(it.feature))); // e.g. Share…: off in the demo, or with Public links switched off
  el.menu.innerHTML = '';
  el.menu.anchor = anchor;
  const safe = items.filter((it) => !it.danger), danger = items.filter((it) => it.danger);
  for (const it of [...safe, ...danger]) {
    if (it.danger && it === danger[0] && safe.length) el.menu.append(document.createElement('hr'));
    const b = document.createElement('button');
    b.textContent = it.label;
    if (it.danger) b.className = 'danger';
    b.onclick = () => { if (it.expand) { it.expand(b); placeMenu(); } else { hideMenu(); it.run(); } };
    el.menu.append(b);
  }
  el.menu.hidden = false;
  placeMenu();
}
/** A menu anchor at the pointer (a right-click), so the menu opens where you clicked. */
const atPointer = (e) => ({ point: true, getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) });
function placeMenu() {
  const r = el.menu.anchor.getBoundingClientRect();
  const mw = el.menu.offsetWidth, mh = el.menu.offsetHeight;
  el.menu.style.left = Math.max(8, Math.min(el.menu.anchor.point ? r.left : r.right - mw, innerWidth - mw - 8)) + 'px';
  el.menu.style.top = Math.max(8, r.bottom + mh + 8 > innerHeight ? Math.min(r.top - mh - 4, innerHeight - mh - 8) : r.bottom + 4) + 'px';
}
const hideMenu = () => { el.menu.hidden = true; };
/** A menu with a search box over its options: items(q) gives [{ label, sub, disabled, run }]. */
function searchMenu(anchor, placeholder, items) {
  el.menu.innerHTML = `<div class="menu-pick"><input type="search" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off" spellcheck="false"><div class="menu-pick-list" role="listbox"></div></div>`;
  el.menu.anchor = anchor;
  const input = el.menu.querySelector('input'), out = el.menu.querySelector('.menu-pick-list');
  let shown = [], sel = 0;
  const step = (d) => { const ok = shown.map((x, i) => (x.disabled ? -1 : i)).filter((i) => i >= 0); if (!ok.length) return; sel = ok[(ok.indexOf(sel) + d + ok.length) % ok.length]; };
  const render = () => {
    shown = items(input.value.trim());
    if (shown[sel]?.disabled || sel >= shown.length) { sel = -1; step(1); }
    out.innerHTML = shown.length ? shown.map((x, i) => `<button type="button" role="option" data-i="${i}" aria-selected="${i === sel}"${x.disabled ? ' disabled' : ''}>${esc(x.label)}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</button>`).join('')
      : '<p class="note">No match</p>';
    out.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    placeMenu();
  };
  const pick = (i) => { const x = shown[i]; if (x && !x.disabled) { hideMenu(); x.run(); } };
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenu(); anchor.focus?.(); }
  });
  out.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) pick(+b.dataset.i); });
  el.menu.hidden = false;
  render();
  input.focus();
}
document.addEventListener('pointerdown', (e) => { if (!el.menu.hidden && !el.menu.contains(e.target)) hideMenu(); });

/**
 * Ask before doing something, in the app's own dialog (not the browser's confirm box). Resolves true
 * for the action button, false for Cancel or Esc. `ok` names the action ("Delete", "Sign out");
 * `danger` makes it red. Opens on top of any open dialog.
 */
function confirmDlg(text, { ok = 'OK', danger = false, extra = null, cancel = 'Cancel' } = {}) {
  const dlg = $('#dlg-confirm'), btn = $('#confirm-ok'), ex = $('#confirm-extra');
  $('#confirm-text').textContent = text;
  btn.textContent = ok;
  btn.classList.toggle('danger', danger);
  $('#confirm-cancel').textContent = cancel;
  // A third choice (Save / Discard / Keep editing): resolves to 'extra' instead of true.
  ex.hidden = !extra;
  ex.textContent = extra || '';
  dlg.returnValue = '';
  dlg.showModal();
  btn.focus();
  return new Promise((res) => { dlg.onclose = () => res(dlg.returnValue === 'ok' ? true : dlg.returnValue === 'extra' ? 'extra' : false); });
}
/** Close `dlg` (by its cancel event, like Esc) on a click on the dimmed backdrop. Only when the press
 *  started outside too, so dragging to select text and letting go outside keeps it open. */
function closeOnBackdrop(dlg) {
  let downOutside = false;
  const outside = (e) => { const r = dlg.getBoundingClientRect(); return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
  dlg.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
  dlg.addEventListener('click', (e) => {
    if (!downOutside || !outside(e)) return;
    downOutside = false;
    if (dlg.requestClose) dlg.requestClose(); // fires cancel, so unsaved-change checks run
    else if (dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) dlg.close();
  });
}
function ask(label, value = '') {
  const dlg = $('#dlg-prompt'), input = $('#prompt-input');
  $('#prompt-label span').textContent = label;
  input.value = value;
  dlg.returnValue = '';
  dlg.showModal();
  input.select();
  return new Promise((res) => { dlg.onclose = () => res(dlg.returnValue === 'ok' ? input.value.trim() : null); });
}
document.querySelectorAll('dialog [data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close('cancel')));

// ---------------------------------------------------------------- markdown rendering
let cbIndex = 0;
const today = () => localDate(new Date());
function fmtDue(date, time) {
  const d = new Date(date + 'T00:00');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  return time ? `${label} ${time}` : label;
}
const dueClass = (date) => (date < today() ? 'overdue' : date === today() ? 'today' : '');

marked.use({
  gfm: true,
  renderer: {
    checkbox({ checked }) { return `<input type="checkbox" class="task-cb" data-own="${OWN}" data-i="${cbIndex++}"${checked ? ' checked' : ''}>`; },
    // Raw HTML and <style> in a note render, after cleanHtml (shared/html.js) strips anything that could
    // run code and scopes the CSS to the note. Every marked.parse() below goes through md().
    html({ text }) { return text; },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      if (!safeUrl(href)) return text;
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''}>${text}</a>`;
    },
    // Fenced code: highlighted for its language, with the language's name on the block.
    code({ text, lang }) {
      const h = highlight(text.replace(/\n$/, ''), lang);
      return `<div class="codeblock" data-family="${esc(h.family)}"${h.label ? ` data-lang="${esc(h.label)}"` : ''}><pre><code>${h.html}</code></pre></div>\n`;
    },
    image({ href, title, text }) {
      if (!safeUrl(href)) return esc(text);
      // Attachments: audio and video play in place, a PDF or other file is a link to it.
      const kind = mediaKind(href);
      if (kind === 'video') return `<video src="${esc(href)}" controls preload="metadata"${title ? ` title="${esc(title)}"` : ''}></video>`;
      if (kind === 'audio') return `<audio src="${esc(href)}" controls preload="metadata"></audio>`;
      if (kind === 'file') return `<a href="${esc(href)}" class="attachment-link">📎 ${esc(text || decodeURIComponent(href.split('/').pop()))}</a>`;
      return `<img src="${esc(href)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">`;
    },
  },
  extensions: [
    {
      name: 'wikilink', level: 'inline',
      start(src) { const i = src.search(/!?\[\[/); return i < 0 ? undefined : i; },
      tokenizer(src) {
        const m = /^!?\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/.exec(src);
        // A template variable in the target stands for its value: [[{{date}}]] links to today's note.
        if (m) { const target = linkVars(m[1].trim()); return { type: 'wikilink', raw: m[0], target, label: m[2] ? m[2].trim() : target }; }
      },
      renderer(t) {
        // ![[Note]] (or ![[Note#Heading]]) shows that note inside this one; filled in after rendering.
        // ![[Note|kanban]] shows its checklist as a board instead.
        if (t.raw.startsWith('!')) return `<span class="embed" data-target="${esc(t.target)}"${/^kanban$/i.test(t.label) ? ' data-view="kanban"' : ''}></span>`;
        return `<a href="#" class="wikilink" data-target="${esc(t.target)}">${esc(t.label)}</a>`;
      },
    },
    {
      name: 'tag', level: 'inline',
      start(src) { const m = /(^|[\s(])#[\p{L}\p{N}_/-]*[\p{L}_/-]/u.exec(src); return m ? m.index + m[1].length : undefined; },
      tokenizer(src) {
        const m = /^#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/u.exec(src);
        if (m) return { type: 'tag', raw: m[0], tag: m[1] };
      },
      renderer(t) {
        const sync = tagOpts().itemTags.map(normTag).includes(normTag(t.tag)) || tagOpts().sectionTags.map(normTag).includes(normTag(t.tag));
        return `<span class="tag${sync ? ' tag-sync' : ''}" role="link" tabindex="0">#${esc(t.tag)}</span>`;
      },
    },
    {
      name: 'due', level: 'inline',
      start(src) { const i = src.search(/📅|due:\d/u); return i < 0 ? undefined : i; },
      tokenizer(src) {
        const m = /^(?:📅|due:)\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/u.exec(src);
        if (m) return { type: 'due', raw: m[0], date: m[1], time: m[2] };
      },
      renderer(t) { return `<span class="due ${dueClass(t.date)}" title="Due ${esc(t.date)}${t.time ? ' ' + esc(t.time) : ''}">📅 ${esc(fmtDue(t.date, t.time))}</span>`; },
    },
    {
      name: 'recur', level: 'inline',
      start(src) { const i = src.indexOf('🔁'); return i < 0 ? undefined : i; },
      tokenizer(src) {
        const m = /^🔁\s*(.+?)(?=\s+(?:📅|due:|✅|⏫|🔼|🔽|🔺|⏬|#[\p{L}_/-]|\^[A-Za-z0-9-]+[ \t]*(?:\n|$))|[ \t]*(?:\n|$))/u.exec(src);
        const rule = m && parseRecurrence(m[1]);
        // Rules Tickmark doesn't understand render as plain text, the same way they sync.
        if (rule) return { type: 'recur', raw: m[0], rule };
      },
      renderer(t) { const d = describeRecurrence(t.rule); return `<span class="due recur" title="Repeats ${esc(d)}">🔁 ${esc(d)}</span>`; },
    },
    {
      name: 'blockid', level: 'inline',
      start(src) { const m = /(^|[ \t])\^[A-Za-z0-9-]+[ \t]*(?:\n|$)/.exec(src); return m ? m.index + m[1].length : undefined; },
      tokenizer(src) { const m = /^\^[A-Za-z0-9-]+(?=[ \t]*(?:\n|$))/.exec(src); if (m) return { type: 'blockid', raw: m[0] }; },
      renderer() { return ''; },
    },
  ],
});

/** Markdown only knows [ ] and [x]: draw "[/] …" (in progress) and "[-] …" (cancelled) items as checkboxes too. */
function drawStates(root) {
  root.querySelectorAll('li').forEach((li) => {
    const host = li.firstChild?.nodeName === 'P' ? li.firstChild : li;
    const t = host.firstChild;
    const m = t?.nodeType === 3 && /^\[([/-])\]\s/.exec(t.textContent);
    if (!m) return;
    t.textContent = t.textContent.slice(m[0].length);
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'task-cb';
    cb.dataset.state = m[1] === '/' ? 'progress' : 'cancelled';
    if (m[1] === '-') cb.checked = true;
    host.insertBefore(cb, host.firstChild);
  });
}

/** Markdown to clean HTML for a container matching `scope`. */
const md = (text, scope) => cleanHtml(marked.parse(text), scope);


function renderPreview() {
  if (S.mode !== 'note') return;
  const text = el.editor.value;
  let body = text, head = '';
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  if (fm) { body = text.slice(fm[0].length); head = `<div class="frontmatter">${esc(fm[1])}</div>`; }
  const nConf = countConflicts(text);
  if (nConf) {
    head = `<div class="conflict-banner"><span>This note has ${nConf === 1 ? 'a merge conflict' : `${nConf} merge conflicts`}: edits made here and elsewhere touched the same lines. Its tasks don't sync until it's settled.</span> <button type="button" class="btn small conflict-resolve">Resolve…</button></div>` + head;
  }
  cbIndex = 0;
  // `kanban: true` in the frontmatter: the preview is the note's checklist as a board.
  if (fm && isBoardNote(text) && feat('kanban')) {
    el.preview.innerHTML = head + '<div class="board-note"></div>';
    renderKanban(el.preview.querySelector('.board-note'), S.path, text, null, S.path + '#');
    return;
  }
  el.preview.innerHTML = head + md(body, '#preview');
  // Markdown only knows [ ] and [x]: turn "[/] …" and "[-] …" list items into checkboxes too, then
  // number every checkbox in document order (the order checkboxLines() lists their source lines).
  drawStates(el.preview);
  el.preview.querySelectorAll('input.task-cb').forEach((cb, i) => (cb.dataset.i = i));

  const lines = checkboxLines(text);
  const parsed = isTemplate(S.path) ? [] : parseTasks(text, tagOpts());
  const synced = new Set(parsed.filter((t) => t.synced).map((t) => t.line));
  // The 📅 mark: only on items already linked to a CalDAV task (they have their ^id); new ones get it
  // after their first sync. A #sync heading gets the mark itself, and #sync in the frontmatter a line under it.
  const linked = new Set(parsed.filter((t) => t.synced && t.blockId).map((t) => t.line));
  if (!isTemplate(S.path)) markSyncScopes(text);
  el.preview.querySelectorAll('input.task-cb').forEach((cb) => {
    const line = lines[+cb.dataset.i];
    const li = cb.closest('li');
    if (line == null) { cb.disabled = true; return; }
    cb.dataset.line = line;
    if (cb.dataset.state === 'progress') { cb.indeterminate = true; cb.title = 'In progress'; li?.classList.add('progress-item'); }
    if (cb.dataset.state === 'cancelled') { cb.title = 'Cancelled'; li?.classList.add('cancelled-item'); }
    if (li) li.dataset.st = cb.dataset.state === 'progress' ? 'progress' : cb.dataset.state === 'cancelled' ? 'cancelled' : cb.checked ? 'done' : 'todo';
    if (cb.checked && li) {
      li.classList.add('done-item');
      li.querySelectorAll(':scope > .due, :scope > p > .due').forEach((d) => d.classList.remove('overdue', 'today'));
    }
    if (synced.has(line)) {
      cb.classList.add('synced');
      cb.title = linked.has(line) ? 'Syncs with your CalDAV task list' : 'Goes to your CalDAV task list at the next sync';
      if (!linked.has(line)) return;
      const mark = document.createElement('span');
      mark.className = 'sync-mark';
      mark.title = 'Syncs with your CalDAV task list';
      mark.innerHTML = SYNC_ICON;
      if (cb.parentElement.tagName === 'P') cb.parentElement.append(mark);
      else li?.insertBefore(mark, li.querySelector(':scope > ul, :scope > ol'));
    }
  });
  el.preview.querySelectorAll('a.wikilink').forEach((a) => { if (!a.dataset.target.startsWith('#') && !resolveLink(a.dataset.target)) a.classList.add('missing'); });
  applyFolds(true);
  applyTaskFilter();
  fillEmbeds(el.preview, [S.path]);
}

/** The preview's sync scopes: a 📅 on each heading with a section tag (#sync), and a line under the
 * frontmatter when the note's own tags include one (then every checklist item in it syncs). */
/** The name of the CalDAV connection a section tag routes to (Settings → CalDAV), or a generic one. */
function accountNameFor(tag) {
  const a = (S.config?.accounts || []).find((x) => (x.sectionTags || []).map(normTag).includes(normTag(tag)));
  return a?.name?.trim() || 'your CalDAV task list';
}
function markSyncScopes(text) {
  const sect = new Set(tagOpts().sectionTags.map(normTag));
  const mark = (title) => { const m = document.createElement('span'); m.className = 'sync-mark'; m.title = title; m.innerHTML = SYNC_ICON; return m; };
  el.preview.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
    if (h.closest('.embed')) return;
    const t = [...h.querySelectorAll('.tag')].find((x) => sect.has(normTag(x.textContent)));
    if (t) h.append(mark(`Every checklist item under this heading syncs with ${accountNameFor(t.textContent)} (${t.textContent})`));
  });
  const fm = parseFrontmatter(text);
  const tags = fm.entries.filter((e) => e.key?.toLowerCase() === 'tags').flatMap((e) => (Array.isArray(e.value) ? e.value : String(e.value).split(/[,\s]+/)));
  const hit = tags.map(normTag).find((x) => sect.has(x));
  if (hit) {
    const note = document.createElement('p');
    note.className = 'sync-scope-note';
    note.append(mark(''), ` Every checklist item in this note syncs with ${accountNameFor(hit)}.`);
    note.title = `#${hit} in the note's tags`;
    const fmBox = el.preview.querySelector(':scope > .frontmatter');
    if (fmBox) fmBox.after(note); else el.preview.prepend(note);
  }
}

// ---- embedded notes: ![[Note]] and ![[Note#Heading]], read-only, up to three levels deep
const embedCache = new Map(); // path → { mtime, content }
async function embedText(path) {
  const pend = store.get(pendingKey(path)); // changed offline and not uploaded yet: show that
  if (pend) return pend.content;
  const mtime = S.files.find((f) => f.path === path)?.mtime;
  const hit = embedCache.get(path);
  if (hit && hit.mtime === mtime) return hit.content;
  const f = await api('GET', `/api/file?path=${enc(path)}`);
  embedCache.set(path, { mtime, content: f.content });
  return f.content;
}
/** The part of a note under a heading (to the next heading of the same or a higher level), and its first line. */
function sectionOf(text, heading) {
  const lines = text.split('\n');
  const want = heading.trim().toLowerCase();
  let start = -1, level = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!h) continue;
    if (start >= 0 && h[1].length <= level) return { text: lines.slice(start, i).join('\n'), start };
    if (start < 0 && h[2].replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '').trim().toLowerCase() === want) { start = i; level = h[1].length; }
  }
  return start >= 0 ? { text: lines.slice(start).join('\n'), start } : null;
}
let embedSeq = 0;
async function fillEmbeds(root, chain) {
  const path0 = S.path;
  for (const box of root.querySelectorAll('span.embed:not([data-done])')) {
    box.dataset.done = '1';
    const [name, heading] = box.dataset.target.split('#');
    const f = resolveLink(name);
    const title = `${f ? basename(f.path) : name}${heading ? ' › ' + heading : ''}`;
    box.innerHTML = `<a href="#" class="embed-title wikilink" data-target="${esc(box.dataset.target)}">${esc(title)}</a><span class="embed-body"></span>`;
    const body = box.querySelector('.embed-body');
    body.dataset.scope = ++embedSeq; // its own CSS styles only this embed (see shared/html.js)
    if (!f) { box.classList.add('missing'); body.textContent = 'No such note yet.'; continue; }
    if (chain.includes(f.path) || chain.length > 3) { body.textContent = chain.includes(f.path) ? 'Embeds itself, so it isn\'t shown here.' : 'Nested too deep to show.'; continue; }
    if (box.dataset.view === 'kanban' && feat('kanban')) {
      box.classList.add('kanban-embed');
      try {
        const full = await embedText(f.path);
        if (S.path !== path0) return;
        const sec = heading ? sectionOf(full, heading) : null;
        if (heading && !sec) { body.textContent = `No heading “${heading}” in ${basename(f.path)}.`; continue; }
        renderKanban(body, f.path, full, sec ? { from: sec.start, to: sec.start + sec.text.split('\n').length } : null, `${f.path}#${heading || ''}`);
      } catch (e) { body.textContent = `Couldn't load it: ${e.message}`; }
      continue;
    }
    try {
      const full = await embedText(f.path);
      let text, lines;
      if (heading) {
        const sec = sectionOf(full, heading);
        text = sec ? sec.text : `*No heading “${heading}” in ${basename(f.path)}.*`;
        lines = sec ? checkboxLines(sec.text).map((l) => l + sec.start) : [];
      } else {
        text = full.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, '');
        lines = checkboxLines(full); // skips the frontmatter itself, so line numbers are the file's
      }
      if (S.path !== path0) return; // moved on to another note meanwhile
      const save = cbIndex;
      body.innerHTML = md(text, `.embed-body[data-scope="${body.dataset.scope}"]`);
      cbIndex = save;
      // Checkboxes in an embed edit the other note's line (a click, or right-click for a state).
      drawStates(body);
      body.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
        const li = cb.closest('li');
        cb.className = 'task-cb embed-task';
        if (lines[i] == null) { cb.disabled = true; return; }
        cb.dataset.epath = f.path;
        cb.dataset.line = lines[i];
        cb.title = `In ${basename(f.path)}`;
        if (cb.dataset.state === 'progress') { cb.indeterminate = true; li?.classList.add('progress-item'); }
        if (cb.dataset.state === 'cancelled') li?.classList.add('cancelled-item');
        if (cb.checked) li?.classList.add('done-item');
      });
      body.dataset.foldKey = `fold:${S.path}>${box.dataset.target}`;
      applyFolds(true, body);
      body.querySelectorAll('a.wikilink').forEach((a) => { if (!a.dataset.target.startsWith('#') && !resolveLink(a.dataset.target)) a.classList.add('missing'); });
      await fillEmbeds(body, [...chain, f.path]);
    } catch (e) { body.textContent = `Couldn't load it: ${e.message}`; }
  }
}

// ---- kanban boards: ![[Note|kanban]] (or ![[Note#Heading|kanban]]), or a note's own checklist when its
// frontmatter says `kanban: true`, shows checklist items as cards in To do / In progress / Done /
// Cancelled columns. Dragging a card to a column sets its state, by the same rules as clicking it
// (sub-items first to finish it; cancelling cancels them; finished items filed under Complete /
// Cancelled); dropping it on a card in To do or In progress puts it there in the note. Sub-items show
// on their card and can be ticked there. "+ Add" writes a new item after the board's open items;
// finished cards can be archived (moved under an "Archive" heading, see archiveItem) to keep the board
// clean, and the Archived button shows them again. Columns can be resized by dragging their edge.
/** Lines of a note whose items are linked to a CalDAV task (synced, with their ^id): they get the calendar mark. */
const syncedLines = (path, text) => (isTemplate(path) ? new Set() : new Set(parseTasks(text, tagOpts()).filter((t) => t.synced && t.blockId).map((t) => t.line)));
const kbShowArchived = new Set(); // boards showing their Archived column (this visit)
let kbAdding = null; // { key, ch, text, at } while an "Add" box is open, so it (and what's typed in it) survives the board re-rendering
const kbWidthKey = (key) => 'kbw:' + key;
function renderKanban(body, path, text, range, key = path + '#') {
  const all = kanbanCards(text, range);
  const cards = all.filter((c) => !c.archived), archived = all.filter((c) => c.archived);
  const showArch = kbShowArchived.has(key) && archived.length > 0;
  const finished = cards.filter((c) => c.ch === 'x' || c.ch === '-').length;
  const today = localDate(new Date());
  const widths = store.get(kbWidthKey(key), {}) || {};
  body.classList.add('kanban');
  body.dataset.path = path;
  body.dataset.key = key;
  if (range) { body.dataset.from = range.from; body.dataset.to = range.to; } else { delete body.dataset.from; delete body.dataset.to; }
  const linked = syncedLines(path, text);
  const cols = boardColumns(text);
  const card = (c, col) => cardHTML(c, col, { today, synced: linked.has(c.line), linked });
  const column = (id, name, list, { add = false, state = id, col = null } = {}) => {
    const w = widths[id];
    const style = (w ? `flex: 0 0 ${Math.round(w)}px;` : '') + (col ? colStyle(col) : '');
    return `<section class="kb-col${w ? ' kb-sized' : ''}${col?.color ? ' kb-colored' : ''}" data-ch="${esc(id)}" data-state="${state}" aria-label="${esc(name)}"${style ? ` style="${esc(style)}"` : ''}>` +
      `<h6>${col ? `<button type="button" class="kb-col-name" title="Rename, colour, add a column…">${esc(name)}</button>` : `<span class="kb-col-name">${esc(name)}</span>`} <b>${list.length}</b></h6><div class="kb-cards">` +
      list.map((c) => card(c, col ? col.ch : id)).join('') + '</div>' +
      (add ? `<button type="button" class="kb-add" data-ch="${esc(id)}">+ Add</button>` : '') +
      `<span class="kb-resize" title="Drag to resize (double-click resets)" aria-hidden="true"></span></section>`;
  };
  const bar = `<div class="kb-bar">` +
    (finished ? `<button type="button" class="kb-archive-all" title="Move every done and cancelled card under an Archive heading in the note">Archive finished (${finished})</button>` : '') +
    (archived.length ? `<button type="button" class="kb-show-arch" aria-pressed="${showArch}">${showArch ? 'Hide' : 'Show'} archived (${archived.length})</button>` : '') +
    (Object.keys(widths).length ? `<button type="button" class="kb-reset-w" title="Back to equal column widths">Reset widths</button>` : '') + '</div>';
  body.innerHTML = bar + '<div class="kb-board">' + cols.map((col) => {
    const id = colId(col);
    return column(id, col.name, cards.filter((c) => columnOf(c, cols) === col), { add: col.ch === ' ' || col.ch === '/', state: col.ch === ' ' ? 'todo' : col.ch, col });
  }).join('') + (showArch ? column('archived', 'Archived', archived) : '') + '</div>' +
    (all.length ? '' : `<p class="note">No checklist items in ${esc(basename(path))}${range ? ' under that heading' : ''} yet. Use + Add to start one.</p>`);
  body.querySelectorAll('input[data-progress]').forEach((x) => (x.indeterminate = true));
  if (kbAdding?.key === key) openKbAdd(body.querySelector(`.kb-add[data-ch="${kbAdding.ch}"]`), true);
}
/** Change a board's note: the open note goes through the editor (so it saves like any edit), another note through the server. */
function editBoard(path, fn) {
  if (S.mode === 'note' && path === S.path) {
    const next = fn(el.editor.value);
    if (next !== el.editor.value) applyEdit(next);
    return;
  }
  return editEmbedded(path, fn);
}
/** Where a new item goes: after the board's last open (not filed) item, else above its Complete /
 * Cancelled / Archive headings, else at the end of its section or note. */
function kanbanInsert(text, range, line) {
  const lines = text.split('\n');
  const cards = kanbanCards(text, range);
  const open = cards.filter((c) => !c.filed);
  let at;
  if (open.length) at = open.at(-1).end + 1;
  else {
    const from = range?.from ?? 0, to = range?.to ?? lines.length;
    const firstFiled = cards.find((c) => c.filed);
    let h = null;
    if (firstFiled) for (let i = firstFiled.line - 1; i >= from; i--) if (/^#{1,6}\s/.test(lines[i])) { h = i; break; }
    at = h ?? to;
    const floor = range ? from + 1 : 0;
    while (at > floor && !lines[at - 1].trim()) at--;
    if (at > 0 && /^#{1,6}\s/.test(lines[at - 1]) === false && lines[at - 1].trim() && !KB_ITEM.test(lines[at - 1])) { lines.splice(at, 0, ''); at++; }
  }
  // Keep a blank line between the new item and a heading right after it.
  const tail = at < lines.length && /^#{1,6}\s/.test(lines[at]) ? [''] : [];
  lines.splice(at, 0, line, ...tail);
  return { text: lines.join('\n'), line: at };
}
function openKbAdd(btn, refocus = false) {
  if (!btn) return;
  const board = btn.closest('.kanban');
  const ch = btn.dataset.ch; // the column's id
  // Reopened after the board re-rendered (a sync or another device changed the note): keep the draft.
  const draft = refocus && kbAdding?.key === board.dataset.key && kbAdding.ch === ch ? kbAdding : null;
  kbAdding = { key: board.dataset.key, ch, text: draft?.text || '', at: draft?.at ?? null };
  const box = document.createElement('div');
  box.className = 'kb-add-box';
  box.innerHTML = `<textarea rows="2" placeholder="New item… (Enter adds, Esc closes)" aria-label="New item"></textarea>`;
  btn.replaceWith(box);
  const ta = box.firstElementChild;
  ta.value = kbAdding.text;
  ta.focus();
  if (kbAdding.at != null) ta.setSelectionRange(kbAdding.at, kbAdding.at);
  if (refocus) ta.scrollIntoView({ block: 'nearest' });
  const remember = () => { if (kbAdding) { kbAdding.text = ta.value; kbAdding.at = ta.selectionStart; } };
  ta.addEventListener('input', remember);
  ta.addEventListener('keyup', remember);
  ta.addEventListener('click', remember);
  const close = () => { kbAdding = null; box.replaceWith(btn); };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    const title = ta.value.replace(/\s+/g, ' ').trim();
    if (!title) return close();
    const path = board.dataset.path;
    const range = board.dataset.from != null ? { from: +board.dataset.from, to: +board.dataset.to } : null;
    if (kbAdding) { kbAdding.text = ''; kbAdding.at = null; } // added: a re-render must not bring it back
    editBoard(path, (text) => {
      // A board whose items carry a sync tag (#task) gets it on new items too.
      const cards = kanbanCards(text, range).filter((c) => !c.filed);
      const tags = tagOpts().itemTags.map(normTag);
      const ref = cards.at(-1) || kanbanCards(text, range).at(-1);
      const tag = ref && [...ref.body.matchAll(/(^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[2]).find((t) => tags.includes(normTag(t)));
      const has = tag && new RegExp(`(^|\\s)#${tag.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(\\s|$)`, 'i').test(title);
      // Added in an extra column (Review, say): it gets that column's tag, so it shows up there.
      const cols = boardColumns(text), col = cols.find((c) => colId(c) === ch) || cols[0];
      const body = retagBody(`${title}${tag && !has ? ' #' + tag : ''}`, col, cols);
      return kanbanInsert(text, range, `- [${col.ch}] ${body}`).text;
    });
    ta.value = '';
  });
  ta.addEventListener('blur', () => setTimeout(() => { if (!box.contains(document.activeElement) && box.isConnected && !ta.value.trim()) close(); }, 150));
}
/** Move a card to a column (its id: todo, /, x, -, tag:review) and/or above another card, in the note.
 * The column sets its state, by the rules of a click, and its tag (extra columns). */
function kanbanMove(path, line, to, beforeLine = null) {
  editBoard(path, (text) => {
    const cols = boardColumns(text);
    const col = to == null ? null : cols.find((c) => colId(c) === to);
    const ch = col?.ch ?? null;
    let t = text, at = line;
    if (beforeLine != null && beforeLine !== line) {
      const cards = kanbanCards(t);
      const card = cards.find((c) => c.line === line), target = cards.find((c) => c.line === beforeLine);
      if (card && target) {
        const lines = t.split('\n');
        const block = lines.splice(card.line, card.end - card.line + 1);
        const dest = target.line > card.line ? target.line - block.length : target.line;
        lines.splice(dest, 0, ...block.map((l) => ' '.repeat(target.indent) + l.slice(card.indent)));
        t = lines.join('\n');
        at = dest;
      }
    }
    // The tag first (same line, same length of note), then the state, which may move it under Complete.
    if (col) {
      const lines = t.split('\n'), m = lines[at]?.match(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?)(.*)$/);
      if (m) { const body = retagBody(m[2], col, cols); if (body !== m[2]) { lines[at] = m[1] + body; t = lines.join('\n'); } }
    }
    const cur = t.split('\n')[at]?.match(KB_ITEM)?.[2];
    if (ch != null && cur != null && (cur === 'X' ? 'x' : cur) !== ch) {
      const next = changeTask(t, at, ch);
      if (next === t) return text; // refused (open sub-items): leave its tag alone too
      t = next;
    }
    return t;
  });
}
/** Archive every finished card on a board, top to bottom (each pass re-reads the note, so line numbers stay right). */
function kanbanArchiveAll(path, range) {
  editBoard(path, (text) => {
    let t = text;
    for (let guard = 0; guard < 1000; guard++) {
      const c = kanbanCards(t, range).find((x) => !x.archived && (x.ch === 'x' || x.ch === '-'));
      if (!c) break;
      const next = archiveItem(t, c.line);
      if (next === t) break;
      // The section can grow by the new heading: widen the range with it.
      if (range) range = { from: range.from, to: range.to + next.split('\n').length - t.split('\n').length };
      t = next;
    }
    return t;
  });
}
el.preview.addEventListener('dragstart', (e) => {
  const card = e.target.closest?.('.kb-card');
  if (!card) return;
  e.dataTransfer.setData('application/x-tickmark-card', JSON.stringify({ path: card.closest('.kanban').dataset.path, line: +card.dataset.line }));
  e.dataTransfer.effectAllowed = 'move';
  card.classList.add('dragging');
});
el.preview.addEventListener('dragend', (e) => {
  e.target.closest?.('.kb-card')?.classList.remove('dragging');
  el.preview.querySelectorAll('.kb-over, .kb-before').forEach((x) => x.classList.remove('kb-over', 'kb-before'));
});
el.preview.addEventListener('dragover', (e) => {
  const col = e.target.closest?.('.kb-col');
  if (!col || !e.dataTransfer.types.includes('application/x-tickmark-card')) return;
  e.preventDefault();
  el.preview.querySelectorAll('.kb-over, .kb-before').forEach((x) => x.classList.remove('kb-over', 'kb-before'));
  col.classList.add('kb-over');
  const over = e.target.closest('.kb-card');
  if (over && ['todo', '/'].includes(col.dataset.state)) over.classList.add('kb-before');
});
el.preview.addEventListener('drop', (e) => {
  const col = e.target.closest?.('.kb-col');
  const raw = e.dataTransfer?.getData('application/x-tickmark-card');
  if (!col || !raw) return;
  e.preventDefault();
  const { path, line } = JSON.parse(raw);
  if (col.closest('.kanban').dataset.path !== path) return toast('Cards move within their own board');
  if (col.dataset.ch === 'archived') {
    editBoard(path, (t) => {
      const next = archiveItem(t, line);
      if (next === t && !isArchivedLine(t, line)) toast('Only done or cancelled cards can be archived');
      return next;
    });
    return;
  }
  const over = e.target.closest('.kb-card');
  kanbanMove(path, line, col.dataset.ch, over && ['todo', '/'].includes(col.dataset.state) ? +over.dataset.line : null);
});
const isArchivedLine = (text, line) => kanbanCards(text).some((c) => c.line === line && c.archived);
el.preview.addEventListener('click', (e) => {
  const sub = e.target.closest?.('.kb-sub');
  const board = e.target.closest?.('.kanban');
  if (!board) return;
  const range = board.dataset.from != null ? { from: +board.dataset.from, to: +board.dataset.to } : null;
  if (sub) { e.preventDefault(); e.stopPropagation(); editBoard(board.dataset.path, (t) => toggleTask(t, +sub.dataset.line)); return; }
  const colBtn = e.target.closest('button.kb-col-name');
  if (colBtn) { e.preventDefault(); e.stopPropagation(); columnMenu(board, colBtn.closest('.kb-col').dataset.ch, colBtn); return; }
  const btn = e.target.closest('.kb-add, .kb-archive-all, .kb-show-arch, .kb-reset-w');
  if (btn) {
    e.preventDefault(); e.stopPropagation();
    const key = board.dataset.key;
    if (btn.classList.contains('kb-add')) openKbAdd(btn);
    else if (btn.classList.contains('kb-archive-all')) kanbanArchiveAll(board.dataset.path, range);
    else if (btn.classList.contains('kb-reset-w')) { store.del(kbWidthKey(key)); renderPreview(); }
    else { if (kbShowArchived.has(key)) kbShowArchived.delete(key); else kbShowArchived.add(key); renderPreview(); }
    return;
  }
  const more = e.target.closest('.kb-more');
  const card = e.target.closest('.kb-card');
  if (!card) return;
  const line = +card.dataset.line, path = board.dataset.path;
  if (more) { e.preventDefault(); cardMenu(card, more); return; }
  // A click on the card (not its sub-item boxes or a #tag) edits it in a dialog; ⋯ → Open in its note goes to the line.
  if (!e.target.closest('.kb-sub, .kb-tag, .kb-resize, a, input')) { e.preventDefault(); openCardEditor(path, line); }
}, true);

// ---- a board's columns (click a column's name): rename, colour, add one after it, move, remove.
// They're kept in the board note's frontmatter (kanban-columns:, see shared/kanban.js), so every
// device and every embed of that note shows the same columns.
function saveColumns(path, fn) {
  return editBoard(path, (text) => {
    const cols = fn(boardColumns(text));
    if (!cols) return text;
    const fm = parseFrontmatter(text);
    const entries = fm.entries.filter((e) => e.key?.toLowerCase() !== COLUMNS_KEY);
    // Back to the four plain columns: no need to keep the list.
    if (cols.map(formatColumn).join('\n') !== boardColumns('').map(formatColumn).join('\n')) entries.push({ key: COLUMNS_KEY, kind: 'list', value: cols.map(formatColumn), indent: '  ' });
    return writeFrontmatter(fm.body, entries);
  });
}
async function columnMenu(board, id, anchor) {
  const path = board.dataset.path;
  let text;
  try { text = S.mode === 'note' && path === S.path ? el.editor.value : (await api('GET', `/api/file?path=${enc(path)}`)).content; } catch (e) { return toast(e.message); }
  const cols = boardColumns(text), i = cols.findIndex((c) => colId(c) === id);
  if (i < 0) return;
  const col = cols[i];
  const move = (d) => saveColumns(path, (cs) => { const j = cs.findIndex((c) => colId(c) === id); if (j < 0 || !cs[j + d]) return null; [cs[j], cs[j + d]] = [cs[j + d], cs[j]]; return cs; });
  showMenu(anchor, [
    { label: 'Rename or colour…', run: () => editColumn(path, col) },
    { label: 'Add a column after this…', run: () => editColumn(path, null, id) },
    ...(i > 0 ? [{ label: 'Move left', run: () => move(-1) }] : []),
    ...(i < cols.length - 1 ? [{ label: 'Move right', run: () => move(1) }] : []),
    ...(col.tag ? [{ label: 'Remove column', danger: true, run: async () => {
      const n = kanbanCards(text).filter((c) => !c.archived && columnOf(c, cols) === col).length;
      if (n && !(await confirmDlg(`Remove “${col.name}”? Its ${n} card${n > 1 ? 's' : ''} move to ${cols.find((c) => !c.tag && c.ch === col.ch).name} (they keep the #${col.tag} tag).`, { ok: 'Remove', danger: true }))) return;
      saveColumns(path, (cs) => cs.filter((c) => colId(c) !== id));
    } }] : []),
    ...(hasCustomColumns(text) ? [{ label: 'Reset all columns', danger: true, run: () => saveColumns(path, () => boardColumns('')) }] : []),
  ]);
}
/** The column dialog: edit `col`, or (col null) add a new column after the one with id `after`. */
function editColumn(path, col, after = null) {
  const dlg = $('#dlg-kbcol');
  const adding = !col;
  $('#kbcol-h').textContent = adding ? 'Add a column' : `Column “${col.name}”`;
  $('#kbcol-name').value = col?.name || '';
  $('#kbcol-state').value = col ? STATE_COL[col.ch] : 'doing';
  $('#kbcol-state').disabled = !adding;
  $('#kbcol-tag').value = col?.tag || '';
  $('#kbcol-tag').disabled = !adding;
  $('#kbcol-tag-row').hidden = !adding && !col.tag;
  $('#kbcol-msg').textContent = '';
  evSwatches($('#kbcol-color'), col?.color || '');
  let tagTouched = false;
  $('#kbcol-tag').oninput = () => { tagTouched = true; };
  $('#kbcol-name').oninput = () => { if (adding && !tagTouched) $('#kbcol-tag').value = $('#kbcol-name').value.trim().toLowerCase().replace(/[^\p{L}\p{N}_/-]+/gu, '-').replace(/^-+|-+$/g, ''); };
  $('#kbcol-form').onsubmit = (e) => {
    e.preventDefault();
    const name = $('#kbcol-name').value.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
    const tag = normTag($('#kbcol-tag').value).replace(/^#/, '');
    const color = $('#kbcol-color').dataset.value || null;
    if (!name) { $('#kbcol-msg').textContent = 'Give it a name'; return; }
    if (adding && !/^[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*$/u.test(tag)) { $('#kbcol-msg').textContent = 'Its tag needs a letter, and no spaces: cards in this column get #tag'; return; }
    let clash = false;
    saveColumns(path, (cs) => {
      if (adding) {
        const ch = { todo: ' ', doing: '/', done: 'x', cancelled: '-' }[$('#kbcol-state').value];
        if (cs.some((c) => c.tag === tag && c.ch === ch)) { clash = true; return null; }
        const j = cs.findIndex((c) => colId(c) === after);
        cs.splice(j < 0 ? cs.length : j + 1, 0, { name, ch, tag, color });
      } else {
        const c = cs.find((x) => colId(x) === colId(col));
        if (!c) return null;
        Object.assign(c, { name, color });
      }
      return cs;
    });
    if (clash) { $('#kbcol-msg').textContent = `There's already a #${tag} column for that state`; return; }
    dlg.close();
  };
  dlg.showModal();
  $('#kbcol-name').focus();
}

// ---- a board card's editor: its name, description (the lines under it, its task description in
// CalDAV) and due date/time, changed only on Save. Built with the same code sync uses, so tags,
// priority, repeats and the ^id stay as they are.
const cardEd = { path: null, line: null, orig: null, start: null };
const cardFields = () => JSON.stringify([$('#card-title').value.trim(), normNotesUI($('#card-notes').value), $('#card-date').value, $('#card-time').value, $('#card-repeat').value, $('#card-repeat-text').value.trim(), $('#card-repeat-done').checked]);
// Repeats: a few common rules in the menu, anything else as words in Custom (the same words a 🔁 in a
// note takes), and "Count from when it's done" for rules that restart from the day you finish.
const withoutWhenDone = (rule) => rule.split(';').filter((p) => p !== 'X-WHEN=DONE').join(';');
/** The rule the Repeats fields describe: null for none, false if Custom isn't understood. */
function cardRepeatRule() {
  const pick = $('#card-repeat').value;
  if (!pick) return null;
  const words = pick === 'custom' ? $('#card-repeat-text').value.trim().replace(/^🔁\s*/u, '').replace(/\s+when done$/i, '') : pick;
  if (!words) return false;
  return parseRecurrence(words + ($('#card-repeat-done').checked ? ' when done' : '')) || false;
}
function renderCardRepeat() {
  const pick = $('#card-repeat').value, rule = cardRepeatRule();
  $('#card-repeat-custom').hidden = pick !== 'custom';
  $('#card-repeat-done-row').hidden = !pick;
  const hint = $('#card-repeat-hint');
  hint.classList.toggle('err', rule === false && !!$('#card-repeat-text').value.trim());
  hint.textContent = rule ? `Repeats ${describeRecurrence(rule)}${$('#card-date').value ? '' : ' (with no due date, the first one is due when you finish it)'}`
    : rule === false ? ($('#card-repeat-text').value.trim() ? 'Not a rule Tickmark understands. Try: every 3 days, every week on monday, friday, every month on the last day, every year on march 3' : '') : '';
}
for (const id of ['#card-repeat', '#card-repeat-text', '#card-repeat-done', '#card-date']) $(id).addEventListener('input', renderCardRepeat);
function fillCardRepeat(rule) {
  $('#card-repeat-done').checked = !!rule && rule.split(';').includes('X-WHEN=DONE');
  $('#card-repeat-text').value = '';
  if (!rule) { $('#card-repeat').value = ''; return renderCardRepeat(); }
  const base = withoutWhenDone(rule);
  const preset = [...$('#card-repeat').options].find((o) => o.value && o.value !== 'custom' && parseRecurrence(o.value) === base);
  $('#card-repeat').value = preset ? preset.value : 'custom';
  if (!preset) $('#card-repeat-text').value = describeRecurrence(base);
  renderCardRepeat();
}
const normNotesUI = (t) => t.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).join('\n');
async function openCardEditor(path, line) {
  let text;
  try { text = S.mode === 'note' && path === S.path ? el.editor.value : (await api('GET', `/api/file?path=${enc(path)}`)).content; }
  catch (e) { return toast(e.message); }
  const t = parseTasks(text, tagOpts()).find((x) => x.line === line);
  if (!t) return toast('That item changed meanwhile: try again');
  const [date, time] = (t.due || '').split(' ');
  Object.assign(cardEd, { path, line, orig: text.split('\n')[line] });
  $('#card-title').value = t.title;
  $('#card-notes').value = itemNotes(text.split('\n'), line).text;
  $('#card-date').value = date || '';
  $('#card-time').value = time || '';
  fillCardRepeat(t.recur);
  $('#card-msg').textContent = '';
  cardEd.start = cardFields();
  $('#dlg-card').showModal();
  $('#card-title').focus();
}
async function closeCardEditor() {
  if (cardFields() !== cardEd.start) {
    // Esc, Cancel or a click outside with changes pending: save them, throw them away, or keep editing.
    const r = await confirmDlg('Save the changes to this item?', { ok: 'Save', extra: 'Discard', cancel: 'Keep editing' });
    if (r === true) return $('#card-form').requestSubmit();
    if (r !== 'extra') return;
  }
  $('#dlg-card').close();
}
$('#dlg-card').addEventListener('cancel', (e) => { e.preventDefault(); closeCardEditor(); });
closeOnBackdrop($('#dlg-card'));
$('#dlg-card').querySelector('[data-close]').onclick = closeCardEditor;
$('#card-clear-due').onclick = () => { $('#card-date').value = ''; $('#card-time').value = ''; };
$('#card-open').onclick = () => { const { path, line } = cardEd; $('#dlg-card').close(); open(path, { line }); };
$('#card-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#card-title').value.replace(/\s+/g, ' ').trim(), date = $('#card-date').value, time = $('#card-time').value;
  if (!title) { $('#card-msg').textContent = 'Give it a name'; return; }
  if (time && !date) { $('#card-msg').textContent = 'Pick a day for that time, or clear the time'; return; }
  const recur = cardRepeatRule();
  if (recur === false) { $('#card-msg').textContent = 'Say how it repeats, or pick Doesn\'t repeat'; $('#card-repeat-text').focus(); return; }
  if (cardFields() === cardEd.start) { $('#dlg-card').close(); return; }
  let stale = false;
  await editBoard(cardEd.path, (text) => {
    const lines = text.split('\n');
    const t = lines[cardEd.line] === cardEd.orig && parseTasks(text, tagOpts()).find((x) => x.line === cardEd.line);
    if (!t) { stale = true; return text; }
    // A new name rebuilds the line (as sync does); otherwise only the date and repeat change in place.
    // Either way the priority stays as typed (🔺 and ⏬ have no model value of their own).
    const due = date ? (time ? `${date} ${time}` : date) : null;
    const m = lines[cardEd.line].match(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?)(.*)$/);
    const prio = m[2].match(/(?:^|\s)(🔺|⏫|🔼|🔽|⏬)(?=\s|$)/u)?.[1] || null;
    let rest = title !== t.title ? buildTaskLine(t, { ...taskModel(t), title }).match(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?(.*)$/)[1] : m[2];
    if (prio) rest = setBodyField(rest, 'priority', prio);
    if (due !== (t.due || null)) rest = setBodyField(rest, 'due', due && '📅 ' + due);
    if ((recur || null) !== (t.recur || null)) rest = setBodyField(rest, 'recur', recur && '🔁 ' + describeRecurrence(recur));
    const line = m[1] + rest;
    const nb = itemNotes(lines, cardEd.line);
    lines.splice(cardEd.line, nb.end - cardEd.line, line, ...notesLines(line, $('#card-notes').value));
    return lines.join('\n');
  });
  if (stale) { $('#card-msg').textContent = 'That item changed meanwhile: close this and open it again'; return; }
  $('#dlg-card').close();
  toast('Saved');
});
/** A card's menu (its ⋯ button, or a right-click): move, archive, remove, open. */
function cardMenu(card, anchor) {
  const board = card.closest('.kanban'), path = board.dataset.path, line = +card.dataset.line;
  const cur = card.closest('.kb-col').dataset.ch, st = card.dataset.st;
  const archived = card.hasAttribute('data-archived');
  const others = [...board.querySelectorAll('.kb-col')].filter((c) => c.dataset.ch !== cur && c.dataset.ch !== 'archived');
  showMenu(anchor, [
    ...others.map((c) => ({ label: `Move to ${c.querySelector('.kb-col-name')?.textContent || c.getAttribute('aria-label')}`, run: () => kanbanMove(path, line, c.dataset.ch) })),
    ...(archived ? [{ label: 'Unarchive', run: () => editBoard(path, (t) => unarchiveItem(t, line)) }]
      : st === 'x' || st === '-' ? [{ label: 'Archive', run: () => editBoard(path, (t) => archiveItem(t, line)) }] : []),
    { label: 'Open in its note', run: () => open(path, { line }) },
    { label: 'Remove', danger: true, run: () => removeTask(path, line) },
  ]);
}
el.preview.addEventListener('contextmenu', (e) => {
  const card = e.target.closest?.('.kb-card');
  if (!card || e.target.closest('.kb-sub')) return;
  e.preventDefault();
  e.stopPropagation();
  cardMenu(card, atPointer(e));
});
/** Take a checklist item (and its sub-items) out of its note, with Undo. A synced one is deleted
 * from the task list at the next sync, and can be brought back from Deleted tasks. */
async function removeTask(path, line) {
  let removed = null, title = '';
  await editBoard(path, (text) => {
    const c = kanbanCards(text).find((x) => x.line === line);
    if (!c) { toast('That item has moved: try again'); return text; }
    const lines = text.split('\n');
    removed = lines.splice(c.line, c.end - c.line + 1);
    title = cardBits(c.body).title || 'item';
    return lines.join('\n');
  });
  if (!removed) return;
  const back = removed;
  toast(`Removed “${title}”`, { label: 'Undo', run: () => editBoard(path, (text) => { const l = text.split('\n'); l.splice(Math.min(line, l.length), 0, ...back); return l.join('\n'); }) });
}
// Resizing a column: drag its right edge; widths are remembered per board on this device.
el.preview.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest?.('.kb-resize');
  if (!grip || e.button !== 0) return;
  e.preventDefault();
  const col = grip.closest('.kb-col'), board = grip.closest('.kanban');
  const x0 = e.clientX, w0 = col.getBoundingClientRect().width;
  grip.setPointerCapture(e.pointerId);
  board.classList.add('kb-resizing');
  const move = (ev) => { col.style.flex = `0 0 ${Math.max(120, Math.min(900, w0 + ev.clientX - x0))}px`; col.classList.add('kb-sized'); };
  const up = () => {
    grip.removeEventListener('pointermove', move);
    board.classList.remove('kb-resizing');
    const widths = store.get(kbWidthKey(board.dataset.key), {}) || {};
    widths[col.dataset.ch] = col.getBoundingClientRect().width;
    store.set(kbWidthKey(board.dataset.key), widths);
    if (!board.querySelector('.kb-reset-w')) board.querySelector('.kb-bar')?.insertAdjacentHTML('beforeend', '<button type="button" class="kb-reset-w" title="Back to equal column widths">Reset widths</button>');
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up, { once: true });
  grip.addEventListener('pointercancel', up, { once: true });
});
el.preview.addEventListener('dblclick', (e) => {
  const grip = e.target.closest?.('.kb-resize');
  if (!grip) return;
  const col = grip.closest('.kb-col'), board = grip.closest('.kanban');
  const widths = store.get(kbWidthKey(board.dataset.key), {}) || {};
  delete widths[col.dataset.ch];
  if (Object.keys(widths).length) store.set(kbWidthKey(board.dataset.key), widths); else store.del(kbWidthKey(board.dataset.key));
  col.style.flex = '';
  col.classList.remove('kb-sized');
});
el.preview.addEventListener('keydown', (e) => {
  const card = e.target.closest?.('.kb-card');
  if (card && (e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); openCardEditor(card.closest('.kanban').dataset.path, +card.dataset.line); }
});

// ---- collapsible headings in the preview (remembered per note, on this device)
const foldKey = (h) => `${h.tagName}:${h.textContent.trim()}`;
/** Where a container's folds are remembered: the note's preview, or an embed inside it. */
const foldStore = (root) => (root === el.preview ? 'fold:' + S.path : root.dataset.foldKey);
/** Hide what's under each collapsed heading, up to the next heading of the same or a higher level. */
function applyFolds(addButtons = false, root = el.preview) {
  const folded = new Set(store.get(foldStore(root), []));
  let hideBelow = 0; // while > 0, hide everything until a heading of this level or higher
  for (const node of root.children) {
    const lvl = /^H([1-6])$/.exec(node.tagName)?.[1];
    if (lvl && addButtons && !node.querySelector(':scope > .fold')) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fold';
      b.setAttribute('aria-label', 'Collapse or expand this section');
      b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
      node.prepend(b);
    }
    if (lvl && hideBelow && +lvl <= hideBelow) hideBelow = 0;
    node.classList.toggle('folded-away', !!hideBelow);
    if (lvl && !hideBelow) {
      const closed = folded.has(foldKey(node));
      node.classList.toggle('folded', closed);
      node.querySelector(':scope > .fold')?.setAttribute('aria-expanded', String(!closed));
      if (closed) hideBelow = +lvl;
    }
  }
}
function toggleFold(h) {
  const root = h.parentElement, key = foldStore(root);
  if (!key) return;
  const k = foldKey(h);
  const folded = new Set(store.get(key, []));
  if (folded.has(k)) folded.delete(k); else folded.add(k);
  if (folded.size) store.set(key, [...folded]); else store.del(key);
  applyFolds(false, root);
}

/** Change a line in an embedded note (a checkbox clicked in its embed), then show the result. */
// Offline (or while an earlier offline change waits), the change joins that note's offline queue,
// like edits to the open note: it shows at once and uploads with the others (3-way merged) when the
// server is reachable again.
async function editEmbedded(path, fn) {
  try {
    const pend = store.get(pendingKey(path));
    let f = null;
    try { f = await api('GET', `/api/file?path=${enc(path)}`); } catch (e) { if (e.status || !pend) throw e; }
    const cur = pend ? pend.content : f.content;
    const next = fn(cur);
    if (next === cur) return;
    queuePending(path, next, pend ? pend.baseContent : f.content);
    embedCache.delete(path);
    renderPreview();
    if (await flushPending({ only: path })) scheduleSync(1500);
    else toast(`Offline: the change to ${basename(path)} is kept on this device and uploads when you're back online`);
  } catch (e) { toast(`Couldn't change ${basename(path)}: ${e.message}`); }
}
const schedulePreview = (() => { let raf = 0; return () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(renderPreview); }; })();

const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const TASK_STATES = [[' ', 'todo', 'to do'], ['/', 'progress', 'in progress'], ['x', 'done', 'done'], ['-', 'cancelled', 'cancelled']];
/** The bar under the note: words and characters, lines (with line numbers on), its checklist items by state, and its public link. */
function renderWordCount() {
  if (S.mode !== 'note') return;
  const text = el.editor.value;
  const { words, chars } = textStats(text);
  $('#wc-words').textContent = `${plural(words, 'word')} · ${plural(chars, 'character')}`;
  const lines = text.split('\n');
  $('#wc-lines').hidden = !S.lineNumbers;
  if (S.lineNumbers) $('#wc-lines').textContent = plural(lines.length, 'line');
  const count = { ' ': 0, '/': 0, x: 0, '-': 0 };
  for (const ln of checkboxLines(text)) { const ch = lines[ln].match(/\[([ xX/-])\]/)?.[1]; if (ch) count[ch === 'X' ? 'x' : ch]++; }
  // to do and in progress always show (to filter on) unless zero counts are turned off; a filtered state stays clickable at 0
  const shown = TASK_STATES.filter(([ch, cls]) => count[ch] || S.taskFilter.has(cls) || (S.zeroCounts && (cls === 'todo' || cls === 'progress')));
  const tasks = $('#wc-tasks');
  tasks.hidden = !shown.length;
  tasks.innerHTML = shown.map(([ch, cls, name]) => `<button type="button" class="st-count${S.taskFilter.has(cls) ? ' on' : ''}" data-st="${cls}" aria-pressed="${S.taskFilter.has(cls)}" title="${S.taskFilter.has(cls) ? `Showing ${name} items: click to show all` : `Show only ${name} items (click more to add them)`}"><span class="st st-${cls}"></span>${count[ch]} ${name}</button>`).join('');
  tasks.title = 'Checklist items in this note: click a state to filter';
  renderShareBadge();
}
// ---- filter the note's checklist by state: click the counts in the bar under the note
// (S.taskFilter holds 'todo' / 'progress' / 'done' / 'cancelled'; empty shows everything). The
// preview hides the other items; a parent stays when one of its sub-items matches.
function applyTaskFilter() {
  const on = [...S.taskFilter];
  el.preview.classList.toggle('task-filtered', on.length > 0);
  for (const [, cls] of TASK_STATES) el.preview.classList.toggle('f-' + cls, S.taskFilter.has(cls));
  let bar = el.preview.querySelector(':scope > .filter-banner');
  if (!on.length) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.className = 'filter-banner'; el.preview.prepend(bar); }
  const names = TASK_STATES.filter(([, cls]) => S.taskFilter.has(cls)).map(([, , n]) => n);
  bar.innerHTML = `Showing only ${esc(names.join(' and '))} items <button type="button" class="link-btn" data-clear-filter>Show all</button>`;
}
function setTaskFilter(cls) {
  if (cls == null) S.taskFilter.clear();
  else if (S.taskFilter.has(cls)) S.taskFilter.delete(cls);
  else S.taskFilter.add(cls);
  applyTaskFilter();
  renderWordCount();
  if (S.taskFilter.size && effectiveView() === 'edit') toast('The filter shows in the preview (Split or Preview)');
}
$('#wc-tasks').addEventListener('click', (e) => { const b = e.target.closest('button[data-st]'); if (b) setTaskFilter(b.dataset.st); });
el.preview.addEventListener('click', (e) => { if (e.target.closest('[data-clear-filter]')) setTaskFilter(null); });

const scheduleWordCount = (() => { let t = 0; return () => { clearTimeout(t); t = setTimeout(renderWordCount, 150); }; })();

function resolveLink(target) {
  const t = target.replace(/[#^].*$/, '').trim().toLowerCase().replace(/\.md$/, '');
  if (!t) return null;
  return S.files.find((f) => f.path.toLowerCase().replace(/\.md$/, '') === t) ||
    S.files.find((f) => basename(f.path).toLowerCase() === t.split('/').pop()) || null;
}

/** The headings of a note's text, outside code blocks, by name (tags left out, as [[Note#Heading]] uses them). */
function headingsIn(text) {
  const out = [];
  let fence = false;
  for (const ln of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(ln)) { fence = !fence; continue; }
    const h = !fence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(ln);
    const name = h && h[2].replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '').trim();
    if (name) out.push({ level: h[1].length, name });
  }
  return out;
}
/** Go to a heading in the open note: the caret to its line, the preview scrolled to it. */
function goHeading(name) {
  const sec = sectionOf(el.editor.value, name);
  if (!sec) return toast(`No heading “${name}” in ${basename(S.path)}`);
  const v = el.editor.value;
  let pos = 0;
  for (let i = 0; i < sec.start; i++) pos = v.indexOf('\n', pos) + 1;
  el.editor.setSelectionRange(pos, pos);
  el.editor.scrollTop = Math.max(0, caretXY(el.editor, pos).top - el.editor.clientHeight / 3);
  const want = name.trim().toLowerCase();
  const h = [...el.preview.querySelectorAll('h1, h2, h3, h4, h5, h6')].find((x) => {
    if (x.closest('.embed')) return false;
    const c = x.cloneNode(true);
    c.querySelectorAll('.tag, .sync-mark, button').forEach((n) => n.remove());
    return c.textContent.replace(/\s+/g, ' ').trim().toLowerCase() === want;
  });
  setTimeout(() => h?.scrollIntoView({ block: 'start' }), 80); // after the split view's scroll-sync
}
async function openLink(target) {
  const f = resolveLink(target);
  const heading = /#([^#^]+)/.exec(target)?.[1]?.trim();
  if (f) { if (f.path !== S.path) await open(f.path); if (heading && S.path === f.path) goHeading(heading); return; }
  const name = target.replace(/[#^].*$/, '').trim();
  if (!name && heading && S.mode === 'note') return goHeading(heading); // [[#Heading]]: in this note
  if (!name) return;
  const file = (/\.md$/i.test(name) ? name : name + '.md');
  // [[Name]] makes the note next to the one linking to it; [[Folder/Name]] and [[/Name]] are from the vault's root.
  const path = /\//.test(file) || !S.path ? file.replace(/^\/+/, '') : joinPath(dirname(S.path), file);
  try { await api('POST', '/api/file', { path, content: '' }); } catch (e) {
    if (!e.status) createOffline(path);
    else if (e.status !== 409) return toast(e.message);
  }
  await loadTree();
  open(path);
}

// ---------------------------------------------------------------- editor
function setEditorText(text) {
  // Replace only the changed span so the cursor and scroll position survive external updates.
  const ed = el.editor, old = ed.value;
  if (old === text) return;
  let a = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  let b = 0;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
  ed.setRangeText(text.slice(a, text.length - b), a, old.length - b, 'preserve');
  scheduleWordCount();
}

/** Set an item's state from the checkbox menu, with the same sub-item rule and "Complete" filing as a click. */
const setTaskStateFiled = (text, lineNo, ch) => changeTask(text, lineNo, ch);

/** Check or uncheck an item; with "move completed" on, it also moves under/out of the "Complete" heading. */
const toggleTask = (text, lineNo) => changeTask(text, lineNo, null);

function changeTask(text, lineNo, ch) {
  // An item can't be completed while it has unchecked sub-items; cancelling it cancels them too.
  const r = changeItem(text, lineNo, ch, { moveCompleted: S.config?.moveCompleted !== false });
  if (r.open) toast(`Finish its ${r.open} sub-item${r.open === 1 ? '' : 's'} first`);
  return r.text;
}

function applyEdit(text) {
  setEditorText(text);
  onEdited({ now: true }); // a click (checkbox, shortcut), not typing: save straight away
}

function replaceRange(start, end, text) {
  const ed = el.editor;
  // An edit that reaches into a folded section opens it instead, so nothing changes out of sight.
  if (folds.touches(start, end)) { toast('Opened the folded section'); return; }
  ed.focus();
  ed.setSelectionRange(start, end);
  const ok = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
  if (!ok) { ed.setRangeText(text, start, end, 'end'); onEdited(); }
}

// ---- board view (⋯ → Show as board): `kanban: true` in the frontmatter
function isBoardNote(text) {
  const fm = parseFrontmatter(text);
  return fm.has && fm.entries.some((e) => e.key?.toLowerCase() === 'kanban' && /^["']?(true|yes|on)["']?$/i.test(String(e.value ?? '').trim()));
}
function setBoardNote(on) {
  if (S.mode !== 'note') return;
  const fm = parseFrontmatter(el.editor.value);
  const entries = fm.entries.filter((e) => e.key?.toLowerCase() !== 'kanban');
  if (on) entries.push({ key: 'kanban', kind: 'text', value: 'true' });
  applyEdit(writeFrontmatter(fm.body, entries));
  if (on && S.view === 'edit') { S.view = mobile.matches ? 'read' : 'split'; store.set('view', S.view); applyView(); }
  toast(on ? 'This note shows as a board in the preview (kanban: true)' : 'Back to showing the note as text');
}
// ---- sorting checklist items (⋯ → Sort tasks…): once, or kept sorted via `sort-tasks:` in the frontmatter
function sortNote(keys) {
  if (S.mode !== 'note') return;
  const next = sortTasks(el.editor.value, keys);
  if (next === el.editor.value) return toast('Already in that order');
  applyEdit(next);
  toast(`Sorted by ${keys.map((k) => SORT_KEYS[k].toLowerCase()).join(', then ')}`);
}
function keepSorted(keys) {
  const fm = parseFrontmatter(el.editor.value);
  const entries = fm.entries.filter((e) => e.key?.toLowerCase() !== 'sort-tasks');
  if (keys.length) entries.push({ key: 'sort-tasks', kind: 'text', value: keys.join(', ') });
  const text = writeFrontmatter(fm.body, entries);
  applyEdit(keys.length ? sortTasks(text, keys) : text);
  toast(keys.length ? `This note's tasks stay sorted by ${keys.map((k) => SORT_KEYS[k].toLowerCase()).join(', then ')}` : 'No longer kept sorted');
}
// ---- due-date headings (⋯ → Sort tasks…): once, or kept via `due-headers:` in the frontmatter
const dueSpec = (b) => Object.entries(b).map(([k, n]) => (n === DUE_BUCKETS[k] ? k : `${k}=${n}`)).join(', ');
function fileDueOnce() {
  if (S.mode !== 'note') return;
  const set = dueHeadersFrom(el.editor.value);
  const buckets = Object.keys(set).length ? set : { today: DUE_BUCKETS.today };
  const next = fileByDue(el.editor.value, buckets, localDate(new Date()));
  if (next === el.editor.value) return toast('Nothing to move');
  applyEdit(next);
  toast(`Filed tasks under ${Object.values(buckets).map((n) => `"${n}"`).join(', ')}`);
}
function keepDueHeaders(spec) {
  const fm = parseFrontmatter(el.editor.value);
  const entries = fm.entries.filter((e) => e.key?.toLowerCase() !== 'due-headers');
  if (spec) entries.push({ key: 'due-headers', kind: 'text', value: spec });
  const text = writeFrontmatter(fm.body, entries);
  applyEdit(spec ? fileByDue(text, dueHeadersFrom(text), localDate(new Date())) : text);
  toast(spec ? 'Tasks stay filed by due date: rename the heading in Properties (due-headers: today=Your name)' : 'No longer filed by due date');
}
function openSortPicker() {
  const kept = sortKeysFrom(el.editor.value);
  const due = dueHeadersFrom(el.editor.value);
  const dueOn = Object.keys(due).length > 0;
  const items = [
    { label: dueOn ? 'File tasks by due date now' : 'File tasks due today under "Today"', detail: dueOn ? Object.values(due).join(', ') : 'once (overdue ones too)', run: fileDueOnce },
    ...(dueOn
      ? [{ label: 'Stop filing tasks by due date', detail: `now: ${dueSpec(due)}`, run: () => keepDueHeaders(null) }]
      : [{ label: 'Keep tasks filed by due date', detail: 'due-headers in the frontmatter: today, tomorrow, week… =Heading name', run: () => keepDueHeaders('today') }]),
    ...Object.entries(SORT_KEYS).map(([k, name]) => ({ label: `Sort by ${name.toLowerCase()}`, detail: k === 'due' ? 'undated last' : k === 'priority' ? 'highest first' : k === 'state' ? 'in progress, to do, done, cancelled' : 'A to Z', run: () => sortNote([k]) })),
    { label: 'Sort by due date, then priority', run: () => sortNote(['due', 'priority']) },
    ...Object.entries(SORT_KEYS).filter(([k]) => kept.join() !== k).map(([k, name]) => ({ label: `Keep sorted by ${name.toLowerCase()}`, detail: 'sort-tasks in the frontmatter', run: () => keepSorted([k]) })),
    ...(kept.length ? [{ label: 'Stop keeping it sorted', detail: `now: ${kept.join(', ')}`, run: () => keepSorted([]) }] : []),
  ];
  openPicker((q) => items.filter((it) => !q || it.label.toLowerCase().includes(q.toLowerCase())), 'Sort this note\'s tasks…');
}

// ---- attachments: paste or drop a file (a screenshot, a PDF…) into the editor, or ⋯ → Attach file.
// It's saved in the vault's hidden .attachments folder and linked where the cursor is.
const readAsDataUrl = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(f); });
async function attachFiles(files, at = null) {
  if (S.mode !== 'note' || !files.length) return;
  const links = [];
  for (const f of files) {
    if (f.size > 200 * 1024 * 1024) { toast(`${f.name} is too large to attach`); continue; } // the server's limit is usually lower, and says so
    // Pasted screenshots are all called image.png: name them by the time instead.
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const stamp = `${localDate(d)}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    const name = /^image\.\w+$/i.test(f.name) || !f.name ? `pasted-${stamp}.${(f.type.split('/')[1] || 'bin').replace('jpeg', 'jpg').replace(/\W.*$/, '')}` : f.name;
    toast(`Attaching ${name}…`);
    try {
      const r = await api('POST', '/api/attachments', { name, note: S.path, data: (await readAsDataUrl(f)).replace(/^data:[^,]*,/, '') });
      const label = name.replace(/\.[^.]*$/, '').replace(/[[\]]/g, '');
      links.push(`![${label}](${r.url})`);
    } catch (e) { toast(`${name}: ${e.message}`); }
  }
  if (!links.length) return;
  const ed = el.editor;
  const start = at ?? ed.selectionStart, end = at ?? ed.selectionEnd;
  const before = ed.value.slice(0, start);
  const text = (before && !before.endsWith('\n') ? '\n' : '') + links.join('\n') + '\n';
  replaceRange(start, end, text);
  onEdited({ now: true }); // saved straight away, so the file shows as used
  toast(links.length > 1 ? `Attached ${links.length} files` : 'Attached');
}
function pickAttachment() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.multiple = true;
  inp.onchange = () => attachFiles([...inp.files]);
  inp.click();
}
el.editor.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return; // plain text pastes as usual
  e.preventDefault();
  attachFiles(files);
});
el.editor.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); el.editor.classList.add('drop-file'); } });
el.editor.addEventListener('dragleave', () => el.editor.classList.remove('drop-file'));
el.editor.addEventListener('drop', (e) => {
  el.editor.classList.remove('drop-file');
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  el.editor.focus();
  attachFiles(files);
});

function onEdited({ now = false } = {}) {
  if (!now) { S.lastInputAt = Date.now(); holdNote(); } else releaseHold(); // typing waits for Save; a click syncs as before
  updateSaveState();
  if (now) saveSoon(); else scheduleSave();
  schedulePreview();
  scheduleWordCount();
}
el.editor.addEventListener('input', () => onEdited());
// Leaving the editor saves at once rather than waiting for the pause.
el.editor.addEventListener('blur', () => { if (el.editor.value !== S.base) flushSave(); });

// ---- [[wikilink]] suggestions: typing [[ lists matching notes; ↑/↓ to pick, Enter or Tab to insert.
const suggest = { box: null, items: [], i: 0, start: 0 };
function closeSuggest() { suggest.box?.remove(); suggest.box = null; suggest.items = []; }

// ---- :shortcodes: for task metadata. Typing ":cal" offers 📅 and friends; ":calendar:" turns into it.
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localDate(d); };
const SHORTCODES = [
  { code: 'calendar', alias: ['due', 'date'], emoji: '📅', label: 'Due today', text: () => `📅 ${today()}`, select: 'date' },
  { code: 'tomorrow', emoji: '📅', label: 'Due tomorrow', text: () => `📅 ${addDays(1)}`, select: 'date' },
  { code: 'nextweek', emoji: '📅', label: 'Due in a week', text: () => `📅 ${addDays(7)}`, select: 'date' },
  { code: 'recur', alias: ['repeat', 'every'], emoji: '🔁', label: 'Repeats…', text: () => '🔁 every ' },
  { code: 'highest', emoji: '🔺', label: 'Highest priority', text: () => '🔺' },
  { code: 'high', alias: ['priority'], emoji: '⏫', label: 'High priority', text: () => '⏫' },
  { code: 'medium', emoji: '🔼', label: 'Medium priority', text: () => '🔼' },
  { code: 'low', emoji: '🔽', label: 'Low priority', text: () => '🔽' },
  { code: 'lowest', emoji: '⏬', label: 'Lowest priority', text: () => '⏬' },
  { code: 'done', emoji: '✅', label: 'Done today', text: () => `✅ ${today()}`, select: 'date' },
];
const SHORT_RE = /(^|[\s(])(:([a-z]{1,12}))$/i;
function insertShortcode(sc, start, end) {
  const ed = el.editor;
  const t = sc.text(), after = ed.value[end];
  const pad = sc.select || t.endsWith(' ') || after === ' ' ? '' : ' ';
  replaceRange(start, end, t + pad);
  // A date comes out selected, so typing replaces it.
  if (sc.select === 'date') { const d = start + t.lastIndexOf(' ') + 1; ed.setSelectionRange(d, d + 10); }
}
// Typing the closing colon of a full code converts it straight away.
el.editor.addEventListener('input', (e) => {
  if (!e.data?.endsWith(':')) return;
  const ed = el.editor, pos = ed.selectionStart;
  const m = /(^|[\s(]):([a-z]{2,12}):$/i.exec(ed.value.slice(Math.max(0, pos - 16), pos));
  const sc = m && SHORTCODES.find((x) => x.code === m[2].toLowerCase() || x.alias?.includes(m[2].toLowerCase()));
  if (sc) { closeSuggest(); insertShortcode(sc, pos - m[2].length - 2, pos); }
});

function updateSuggest() {
  const ed = el.editor;
  if (ed.selectionStart !== ed.selectionEnd) return closeSuggest();
  const pos = ed.selectionStart;
  const before = ed.value.slice(ed.value.lastIndexOf('\n', pos - 1) + 1, pos);
  const sm = !/\[\[[^\]]*$/.test(before) && SHORT_RE.exec(before);
  if (sm) {
    const q = sm[3].toLowerCase();
    const hits = SHORTCODES.filter((x) => x.code.startsWith(q) || x.alias?.some((a) => a.startsWith(q)));
    if (!hits.length) return closeSuggest();
    suggest.mode = 'code';
    suggest.items = hits;
    suggest.start = pos - sm[2].length;
    suggest.i = Math.min(suggest.i, hits.length - 1);
    renderSuggestBox(hits.map((x) => `${x.emoji} ${esc(x.label)} <span class="dir">:${x.code}:</span>`));
    return;
  }
  // [[Note#…: that note's headings ([[#… for this note's own).
  const hm = /\[\[([^\]|#^\n]*)#([^\]|#^\n]*)$/.exec(before);
  if (hm) {
    const f = hm[1].trim() ? resolveLink(hm[1]) : { path: S.path };
    const list = !f ? [] : f.path === S.path ? headingsIn(ed.value) : headingCache.get(f.path);
    if (!list) { loadHeadings(f.path); return closeSuggest(); }
    const q = hm[2].trim().toLowerCase();
    const seen = new Set();
    const hits = list.filter((h) => h.name.toLowerCase().includes(q) && !seen.has(h.name.toLowerCase()) && seen.add(h.name.toLowerCase()))
      .sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q))).slice(0, 10);
    if (!hits.length) return closeSuggest();
    suggest.mode = 'heading';
    suggest.items = hits.map((h) => h.name);
    suggest.start = pos - hm[2].length;
    suggest.i = Math.min(suggest.i, hits.length - 1);
    renderSuggestBox(hits.map((h) => `<span class="dir">${'#'.repeat(h.level)}</span> ${esc(h.name)}`));
    return;
  }
  const m = /\[\[([^\]|#^\n]*)$/.exec(before);
  if (!m) return closeSuggest();
  const q = m[1].trim().toLowerCase();
  const scored = S.files.filter((f) => f.path !== S.path && !isTemplate(f.path)).map((f) => {
    const name = basename(f.path).toLowerCase(), full = f.path.toLowerCase();
    const score = !q ? 3 : name.startsWith(q) ? 0 : name.includes(q) ? 1 : full.includes(q) ? 2 : -1;
    return { f, score };
  }).filter((x) => x.score >= 0).sort((a, b) => a.score - b.score || basename(a.f.path).localeCompare(basename(b.f.path))).slice(0, 8);
  if (!scored.length) return closeSuggest();
  suggest.mode = 'link';
  suggest.items = scored.map((x) => x.f.path);
  suggest.start = pos - m[1].length;
  suggest.i = Math.min(suggest.i, suggest.items.length - 1);
  renderSuggestBox(suggest.items.map((p) => `${esc(basename(p))}${dirname(p) ? ` <span class="dir">${esc(dirname(p))}</span>` : ''}`));
}
// Other notes' headings, fetched on the first [[Note# and kept a little while.
const headingCache = new Map();
async function loadHeadings(path) {
  if (headingCache.has(path) || loadHeadings.busy === path) return;
  loadHeadings.busy = path;
  try {
    const f = await api('GET', `/api/file?path=${enc(path)}`);
    headingCache.set(path, headingsIn(f.content));
    setTimeout(() => headingCache.delete(path), 60_000);
  } catch { headingCache.set(path, []); setTimeout(() => headingCache.delete(path), 60_000); }
  finally { loadHeadings.busy = null; }
  if (document.activeElement === el.editor) updateSuggest();
}
function renderSuggestBox(rows) {
  const ed = el.editor;
  if (!suggest.box) {
    suggest.box = document.createElement('div');
    suggest.box.className = 'menu suggest';
    suggest.box.setAttribute('role', 'listbox');
    suggest.box.addEventListener('mousedown', (e) => { // mousedown, so the editor keeps focus
      const b = e.target.closest('button');
      if (b) { e.preventDefault(); pickSuggest(+b.dataset.i); }
    });
    document.body.append(suggest.box);
  }
  suggest.box.innerHTML = rows.map((html, i) => `<button type="button" role="option" data-i="${i}" aria-selected="${i === suggest.i}">${html}</button>`).join('');
  const c = caretXY(ed, suggest.start);
  const top = c.y + c.h + 4, below = top + suggest.box.offsetHeight < innerHeight;
  Object.assign(suggest.box.style, { left: `${Math.min(c.x, innerWidth - suggest.box.offsetWidth - 8)}px`, top: `${below ? top : c.y - suggest.box.offsetHeight - 4}px` });
}
function pickSuggest(i) {
  if (suggest.mode === 'code') {
    const sc = suggest.items[i];
    if (sc) { const end = el.editor.selectionStart; closeSuggest(); insertShortcode(sc, suggest.start, end); }
    return;
  }
  if (suggest.mode === 'heading') {
    const name = suggest.items[i];
    if (!name) return;
    const ed = el.editor, end = ed.selectionStart;
    const closing = ed.value.slice(end, end + 2) === ']]' ? '' : ']]';
    replaceRange(suggest.start, end, name + closing);
    if (!closing) ed.setSelectionRange(suggest.start + name.length + 2, suggest.start + name.length + 2);
    closeSuggest();
    return;
  }
  const path = suggest.items[i];
  if (!path) return;
  const ed = el.editor, name = basename(path);
  // A name that more than one note has gets its folder too.
  const target = S.files.filter((f) => basename(f.path).toLowerCase() === name.toLowerCase()).length > 1 ? path.replace(/\.md$/i, '') : name;
  const end = ed.selectionStart;
  const closing = ed.value.slice(end, end + 2) === ']]' ? '' : ']]';
  replaceRange(suggest.start, end, target + closing);
  if (!closing) ed.setSelectionRange(suggest.start + target.length + 2, suggest.start + target.length + 2);
  closeSuggest();
}
el.editor.addEventListener('keydown', (e) => {
  if (!suggest.box) return;
  const n = suggest.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { suggest.i = (suggest.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; }
  else if (e.key === 'Enter' || e.key === 'Tab') { pickSuggest(suggest.i); }
  else if (e.key === 'Escape') { closeSuggest(); }
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (suggest.box) updateSuggest();
}, true);
el.editor.addEventListener('input', () => { suggest.i = 0; updateSuggest(); });
el.editor.addEventListener('click', updateSuggest);
el.editor.addEventListener('blur', closeSuggest);
el.editor.addEventListener('scroll', closeSuggest);

function lineBounds(v, pos) {
  const s = v.lastIndexOf('\n', pos - 1) + 1;
  let e = v.indexOf('\n', pos);
  if (e < 0) e = v.length;
  return [s, e];
}

const BID_AFTER = /^\s*\^[A-Za-z0-9-]+\s*$/; // only a block id between the caret and the end of the line
const LIST_RE = /^(\s*(?:>\s*)*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/;
el.editor.addEventListener('keydown', (e) => {
  const ed = el.editor, mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && !e.isComposing) {
    let { selectionStart: s, selectionEnd: se, value: v } = ed;
    if (s !== se) return;
    const [ls, le] = lineBounds(v, s);
    // Sync may have added a block id after the caret while you typed; Enter shouldn't split it off.
    const keepId = s < le && BID_AFTER.test(v.slice(s, le));
    if (keepId) s = le;
    const before = v.slice(ls, s);
    const m = before.match(LIST_RE);
    if (!m) { if (keepId) { e.preventDefault(); replaceRange(le, le, '\n'); } return; }
    e.preventDefault();
    if (before.length === m[0].length && !v.slice(s, le).trim()) {
      replaceRange(ls, s, ''); // Enter on an empty item ends the list
      return;
    }
    const bullet = m[3] ? `${+m[3] + 1}${m[4]}` : m[2];
    replaceRange(s, s, '\n' + m[1] + bullet + m[5] + (m[6] ? '[ ] ' : ''));
  } else if (e.key === 'Tab' && !mod && !e.altKey) {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: se, value: v } = ed;
    const [ls] = lineBounds(v, s);
    const [, le] = lineBounds(v, se);
    const block = v.slice(ls, le);
    if (s === se && !e.shiftKey && !LIST_RE.test(block)) { replaceRange(s, s, '\t'); return; }
    const out = block.split('\n').map((l) => (e.shiftKey ? l.replace(/^(\t| {1,4})/, '') : '\t' + l)).join('\n');
    replaceRange(ls, le, out);
    ed.setSelectionRange(s === se ? Math.max(ls, s + out.length - block.length) : ls, s === se ? Math.max(ls, s + out.length - block.length) : ls + out.length);
  } else if (mod && e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
    e.preventDefault(); // fold / open the section the caret is in
    folds.atCaret(e.code === 'BracketLeft');
  } else if (mod && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    const { selectionStart: s, value: v } = ed;
    const [ls, le] = lineBounds(v, s);
    const line = v.slice(ls, le);
    // A checklist item stops being one (back to the plain line); anything else becomes one.
    const cb = line.match(/^(\s*(?:>\s*)*)(?:[-*+]|\d+[.)])\s+\[[ xX/-]\]\s?/);
    if (cb) replaceRange(ls + cb[1].length, ls + cb[0].length, '');
    else {
      const m = line.match(/^(\s*(?:>\s*)*)([-*+]|\d+[.)])\s+/);
      if (m) replaceRange(ls + m[0].length, ls + m[0].length, '[ ] ');
      else { const ind = line.match(/^\s*/)[0]; replaceRange(ls + ind.length, ls + ind.length, '- [ ] '); }
    }
  }
});

el.editor.addEventListener('scroll', () => {
  if (S.view !== 'split' || mobile.matches) return;
  const ed = el.editor, pw = el.previewWrap;
  const ratio = ed.scrollTop / Math.max(1, ed.scrollHeight - ed.clientHeight);
  pw.scrollTop = ratio * (pw.scrollHeight - pw.clientHeight);
});

// ---- line numbers (Settings → Editor): a gutter beside the text, one number per line however it wraps
const gutter = $('#gutter'), gutterIn = gutter.firstElementChild;
S.zeroCounts = store.get('zeroCounts', true) !== false;
function setZeroCounts(on) {
  S.zeroCounts = !!on;
  store.set('zeroCounts', S.zeroCounts);
  savePref('zeroCounts', S.zeroCounts);
  if ($('#opt-zero')) $('#opt-zero').checked = S.zeroCounts;
  renderWordCount();
}
S.wide = !!store.get('wide', false);
function setWide(on) {
  S.wide = !!on;
  store.set('wide', S.wide);
  savePref('wide', S.wide);
  if ($('#opt-wide')) $('#opt-wide').checked = S.wide;
  el.app.classList.toggle('wide', S.wide);
  renderGutter();
}
el.app.classList.toggle('wide', S.wide);
S.lineNumbers = !!store.get('lineNumbers', false);
function setLineNumbers(on) {
  S.lineNumbers = !!on;
  store.set('lineNumbers', S.lineNumbers);
  savePref('lineNumbers', S.lineNumbers);
  if ($('#opt-lines')) $('#opt-lines').checked = S.lineNumbers;
  el.app.classList.toggle('line-numbers', S.lineNumbers);
  renderGutter();
  renderWordCount();
}
el.app.classList.toggle('line-numbers', S.lineNumbers);

// ---- zen mode (Settings → Editor, command palette): just the text; the top bar comes back when you point at it
S.zen = !!store.get('zen', false);
function setZen(on) {
  S.zen = !!on;
  store.set('zen', S.zen);
  savePref('zen', S.zen);
  el.app.classList.toggle('zen', S.zen);
  el.app.classList.remove('sidebar-open');
  if ($('#opt-zen')) $('#opt-zen').checked = S.zen;
  requestAnimationFrame(() => { renderGutter(); renderCursors(); });
}
el.app.classList.toggle('zen', S.zen);
$('#btn-zen-exit').onclick = () => setZen(false);
// Esc leaves zen mode, unless Vim mode wants Esc or something else already used it.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !S.zen || e.defaultPrevented || S.vim || document.querySelector('dialog[open]')) return;
  setZen(false);
});
function renderGutter() {
  const ed = el.editor;
  if (S.mode !== 'note' || effectiveView() === 'read' || ed.hidden) { gutter.hidden = true; return; }
  // Line numbers (if on) and a fold arrow beside each heading that has something under it.
  const info = folds.lines();
  if (!S.lineNumbers && !info.some((x) => x.key)) { gutter.hidden = true; return; }
  gutter.hidden = false;
  gutter.classList.toggle('arrows-only', !S.lineNumbers);
  const cs = getComputedStyle(ed), m = textMirror(ed);
  const lines = folds.display().split('\n');
  m.innerHTML = lines.map((l) => `<div>${esc(l) || ' '}</div>`).join('');
  // How many rows each line wraps to, from the mirror; their height from the editor itself. The browser
  // stacks a textarea's rows a hair tighter than the line height (24.65px became ~24.64), and per-line
  // heights from the mirror (rounded, or not) drifted by that much per row: a whole line off by line 600
  // of a long note. The editor's own scrollHeight gives the true row pitch.
  const lh = parseFloat(cs.lineHeight) || 20;
  const rows = [...m.children].map((d) => Math.max(1, Math.round(d.getBoundingClientRect().height / lh)));
  m.textContent = '';
  const total = rows.reduce((a, r) => a + r, 0);
  const content = ed.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const pitch = ed.scrollHeight > ed.clientHeight + 1 && Math.abs(content / total - lh) < lh * 0.05 ? content / total : lh;
  // Layout works in 1/64 px steps, so a fractional height is rounded on every row and ~600 rows lose
  // ~9px. Heights taken from the rounded running total land each row exactly where its text is.
  let at = 0;
  const heights = rows.map((r) => { const from = Math.round(at * 64); at += r * pitch; return (Math.round(at * 64) - from) / 64; });
  const padL = parseFloat(cs.paddingLeft), W = S.lineNumbers ? 44 : 14;
  Object.assign(gutter.style, { top: ed.offsetTop + 'px', left: Math.max(0, ed.offsetLeft + padL - W - (S.lineNumbers ? 14 : 2)) + 'px', width: W + 'px', height: ed.clientHeight + 'px' });
  gutterIn.style.paddingTop = cs.paddingTop;
  gutterIn.style.lineHeight = cs.lineHeight;
  gutterIn.innerHTML = heights.map((h, i) => {
    const x = info[i] || {};
    const arrow = x.key ? `<button class="fold-btn" data-key="${esc(x.key)}" aria-label="${x.fold === 'closed' ? 'Unfold' : 'Fold'} section" title="${x.fold === 'closed' ? 'Unfold' : 'Fold'} (Ctrl+Shift+${x.fold === 'closed' ? ']' : '['})">${x.fold === 'closed' ? '▸' : '▾'}</button>` : '';
    const num = !S.lineNumbers ? '' : x.fold === 'hidden' ? '⋯' : x.n + 1;
    return `<div style="height:${h}px"${x.fold === 'closed' ? ' class="folded"' : ''}>${arrow}${num}</div>`;
  }).join('');
  gutterIn.style.transform = `translateY(${-ed.scrollTop}px)`;
  markGutterLine();
}
function markGutterLine() {
  if (gutter.hidden) return;
  const ln = folds.displayLine();
  gutterIn.querySelector('.cur')?.classList.remove('cur');
  gutterIn.children[ln]?.classList.add('cur');
}
const scheduleGutter = debounce(renderGutter, 120);
gutter.addEventListener('mousedown', (e) => { // mousedown, so the editor keeps the caret and focus
  const b = e.target.closest('.fold-btn');
  if (!b) return;
  e.preventDefault();
  folds.toggle(b.dataset.key);
});
el.editor.addEventListener('scroll', () => { if (!gutter.hidden) gutterIn.style.transform = `translateY(${-el.editor.scrollTop}px)`; renderCursorsSoon(); });
el.editor.addEventListener('input', () => { scheduleGutter(); renderCursorsSoon(); });
document.addEventListener('selectionchange', () => { if (document.activeElement === el.editor) markGutterLine(); });
addEventListener('resize', debounce(() => { renderGutter(); renderCursors(); sizeTitle(); }, 150));

// ---- other people's cursors (live collaboration): a coloured caret with their name, where they are in the text
function renderCursors() {
  const box = $('#cursors');
  const others = othersHere();
  if (!others.length || S.mode !== 'note' || effectiveView() === 'read' || el.editor.hidden) { box.innerHTML = ''; return; }
  box.innerHTML = cursorsHTML(el.editor, $('#workspace'), others);
}
const renderCursorsSoon = (() => { let raf = 0; return () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(renderCursors); }; })();

// ---- Vim mode (Settings → Editor, saved on the server with your other prefs)
const vim = new Vim(el.editor, {
  replace: (s0, e0, t) => replaceRange(s0, e0, t),
  // :w saves and then syncs straight away (no waiting for the typing pause), like Sync now.
  save: () => saveAndSync(),
  quit: () => closeNote(),
  open: (name) => openLink(name),
  help: () => openKeys('vim'),
  prompt: (prefix, value) => vimPrompt(prefix, value),
  onMode: (label) => { const m = $('#vim-mode'); m.hidden = !label; m.textContent = label; m.dataset.mode = vim?.mode || ''; },
  toast: (msg) => toast(msg),
  caretTop: (p) => caretXY(el.editor, p).top,
  lineHeight: () => parseFloat(getComputedStyle(el.editor).lineHeight) || 24,
  setOption: (k, v) => { if (k === 'number') setLineNumbers(v); },
  stepLine: (ln, d) => folds.step(ln, d),
  foldedAt: (p) => folds.foldedAt(p),
  fold: (z) => (z === 'M' || z === 'R' ? folds.all(z === 'M') : folds.atCaret(z === 'a' ? undefined : z === 'c')),
});
S.vim = !!store.get('vim', false);
if (S.vim) vim.enable();
function setVim(on) {
  S.vim = !!on;
  store.set('vim', S.vim);
  savePref('vim', S.vim);
  if ($('#opt-vim')) $('#opt-vim').checked = S.vim;
  if (S.vim) vim.enable(); else vim.disable();
  if (!S.vim) $('#vim-mode').hidden = true;
}
/** The : and / line of Vim mode, in the bottom bar. Resolves with what was typed, or null for Esc. */
function vimPrompt(prefix, value = '') {
  const form = $('#vim-prompt'), input = form.querySelector('input');
  form.querySelector('.vim-prefix').textContent = prefix;
  input.value = value;
  form.hidden = false;
  input.focus();
  return new Promise((res) => {
    const done = (v) => { form.hidden = true; form.onsubmit = input.onkeydown = input.onblur = null; res(v); };
    form.onsubmit = (e) => { e.preventDefault(); done(input.value); };
    input.onkeydown = (e) => {
      if (e.key === 'Escape' || (e.key === 'Backspace' && !input.value)) { e.preventDefault(); e.stopPropagation(); done(null); }
    };
    input.onblur = () => setTimeout(() => { if (!form.hidden) done(null); }, 0);
  });
}

// ---------------------------------------------------------------- preview interaction
// Right-click a checkbox in the preview to pick its state.
el.preview.addEventListener('contextmenu', (e) => {
  const cb = e.target.closest('input.task-cb');
  const line = cb && Number(cb.dataset.line);
  if (!cb || cb.disabled || Number.isNaN(line)) return;
  e.preventDefault();
  const epath = cb.dataset.epath;
  const pick = (ch) => () => (epath ? editEmbedded(epath, (t) => setTaskStateFiled(t, line, ch)) : applyEdit(setTaskStateFiled(el.editor.value, line, ch)));
  showMenu(cb, [
    { label: 'To do  [ ]', run: pick(' ') }, { label: 'In progress  [/]', run: pick('/') },
    { label: 'Done  [x]', run: pick('x') }, { label: 'Cancelled  [-]', run: pick('-') },
  ]);
});
el.preview.addEventListener('click', (e) => {
  const fold = e.target.closest('.fold');
  if (fold) { e.preventDefault(); toggleFold(fold.parentElement); return; }
  const cb = e.target.closest('input.task-cb');
  if (cb) {
    e.preventDefault();
    const line = Number(cb.dataset.line);
    if (Number.isNaN(line)) return;
    if (cb.dataset.epath) editEmbedded(cb.dataset.epath, (t) => toggleTask(t, line));
    else applyEdit(toggleTask(el.editor.value, line));
    return;
  }
  const wl = e.target.closest('a.wikilink');
  if (wl) { e.preventDefault(); openLink(wl.dataset.target); return; }
  const tag = e.target.closest('.tag');
  if (tag) { el.search.value = tag.textContent; runSearch(); if (mobile.matches) el.app.classList.add('sidebar-open'); return; }
  const a = e.target.closest('a[href]');
  if (a) {
    const href = a.getAttribute('href');
    if (/^https?:|^mailto:|^\/attachments\//i.test(href)) { a.target = '_blank'; a.rel = 'noopener'; return; }
    if (!href.startsWith('#') && /\.md(#.*)?$/i.test(href)) {
      e.preventDefault();
      const rel = decodeURI(href.replace(/#.*$/, ''));
      const parts = (rel.startsWith('/') ? rel.slice(1) : joinPath(dirname(S.path || ''), rel)).split('/');
      const stack = [];
      for (const p of parts) { if (p === '..') stack.pop(); else if (p && p !== '.') stack.push(p); }
      open(stack.join('/'));
    }
  }
});
el.preview.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.tag')) e.target.click(); });

// ---------------------------------------------------------------- saving (with offline queue)
const pendingKey = (p) => 'pending:' + p;
function updateSaveState(kind) {
  const s = el.saveState;
  s.className = '';
  if (S.mode !== 'note') { s.textContent = ''; return; }
  if (kind === 'offline' || store.get(pendingKey(S.path))) { s.textContent = 'Offline: saved on this device'; s.className = 'warn'; }
  else if (kind === 'error') { s.textContent = 'Save failed'; s.className = 'err'; }
  else if (S.saving) { s.textContent = 'Saving…'; s.className = 'saving'; }
  else s.textContent = savedLabel(S.savedAt);
  s.title = s.textContent; // phones show just a ✓ (see style.css); tapping it says the rest
  s.title = S.savedAt && !s.className ? new Date(S.savedAt).toLocaleString() : '';
  renderConflictBar();
}
/** "Saved just now" / "Saved 5 min ago" / "Saved at 9:41 AM" / "Saved Nov 20": when the note last hit the disk. */
function savedLabel(t) {
  if (!t) return '';
  const s = (Date.now() - t) / 1000, d = new Date(t);
  if (s < 45) return 'Saved just now';
  if (s < 3600) return `Saved ${Math.round(s / 60)} min ago`;
  if (d.toDateString() === new Date().toDateString()) return `Saved at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  return `Saved ${d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })}`;
}
setInterval(() => { if (!S.saving) updateSaveState(); }, 30000);
el.saveState.addEventListener('click', () => { if (mobile.matches && el.saveState.textContent) toast(el.saveState.textContent); });

// Typing saves once you pause (TYPING_PAUSE), the same pause sync waits for, and sync follows the
// save. One write per pause means the file on disk and the editor don't trade half-typed versions
// with sync. Leaving the note, the editor or the page saves straight away.
const TYPING_PAUSE = 8000;
const slowSave = debounce(() => save(), TYPING_PAUSE);
const liveSave = debounce(() => save(), 800); // someone else has the note open: share edits quickly
const scheduleSave = () => (othersHere().length ? liveSave() : slowSave());
const saveSoon = debounce(() => save(), 300);

/** What keeps a note's tasks in order (sort-tasks: and due-headers: in its frontmatter), to notice a change. */
const sortSpecOf = (text) => { const k = sortKeysFrom(text).join(), d = JSON.stringify(dueHeadersFrom(text)); return k || d !== '{}' ? `${k}|${d}` : ''; };
/** Changed sort-tasks: or due-headers: (typed, or via Properties) re-sorts / re-files the note when it's saved. */
function applySortSpec() {
  const spec = sortSpecOf(el.editor.value);
  if (spec === S.sortSpec) return;
  S.sortSpec = spec;
  if (!spec) return;
  const next = autoSort(el.editor.value, today());
  if (next !== el.editor.value) { setEditorText(next); schedulePreview(); }
}
async function save() {
  if (S.mode !== 'note' || !S.path) return;
  if (S.saving) { S.saveAgain = true; return S.saving; }
  applySortSpec();
  const path = S.path, content = el.editor.value, baseContent = S.base;
  if (content === baseContent) return updateSaveState();
  if (store.get(pendingKey(path))?.create) { // made offline, not on the server yet: it uploads as a new note
    queuePending(path, content, '');
    S.saving = flushPending({ only: path })
      .then((done) => { if (done && S.path === path && el.editor.value === content) { S.base = content; S.savedAt = Date.now(); } if (done) scheduleSync(250); return done; })
      .finally(() => { S.saving = null; updateSaveState(store.get(pendingKey(path)) ? 'offline' : undefined); });
    return S.saving;
  }
  S.saving = (async () => {
    updateSaveState();
    try {
      const r = await api('PUT', `/api/file?path=${enc(path)}`, { content, baseContent });
      store.del(pendingKey(path));
      if (S.path !== path) return;
      S.hash = r.hash;
      if (r.merged) {
        if (el.editor.value === content) { S.base = r.content; setEditorText(r.content); schedulePreview(); }
        else S.base = content; // still typing: the next save merges again against the disk copy
        if (r.conflicts) toast('Some edits clashed with changes made elsewhere', { label: 'Resolve…', run: openConflicts });
      } else {
        S.base = content;
      }
      S.savedAt = Date.now();
      updateSaveState();
      if (S.hold !== path) scheduleSync(250); // a note being typed in syncs on Save (or when you leave it)
    } catch (e) {
      if (e.status && e.status !== 401) { updateSaveState('error'); toast(`Couldn't save: ${e.message}`); }
      else { // offline, or signed out: keep the edit on this device until it can be saved
        queuePending(path, content, baseContent);
        updateSaveState('offline');
      }
    } finally {
      S.saving = null;
      if (S.saveAgain) { S.saveAgain = false; scheduleSave(); }
      else updateSaveState();
    }
  })();
  return S.saving;
}

/** Keep `content` for `path` on this device until it can be uploaded. The base is the server text the
 *  first offline change started from (kept across later changes), so the upload merges properly. */
function queuePending(path, content, baseContent, { create = false } = {}) {
  const prev = store.get(pendingKey(path));
  store.set(pendingKey(path), { content, baseContent: prev ? prev.baseContent : baseContent, ...((create || prev?.create) && { create: true }) });
}
function pendingPaths() {
  const prefix = store.key(pendingKey(''));
  try { return Object.keys(localStorage).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)); } catch { return []; }
}
/** Notes made offline that the server doesn't have yet: listed in the tree (marked) until they're uploaded. */
const offlineCreates = () => pendingPaths().filter((p) => store.get(pendingKey(p))?.create);
function addOfflineFiles() {
  for (const p of offlineCreates()) if (!S.files.some((f) => f.path.toLowerCase() === p.toLowerCase())) S.files.push({ path: p, offline: true });
}
/** A note made offline: it opens like any note, and its text waits in the queue until it's uploaded. */
function createOffline(path, content = '') {
  queuePending(path, content, '', { create: true });
  addOfflineFiles();
  renderTree();
  toast(`Offline: ${basename(path)} is kept on this device and uploads when you're back online`);
}
/** Upload what's waiting (or just `only`). True when that's all uploaded, false while still offline. */
let flushing = null;
async function flushPending({ only = null } = {}) {
  while (flushing) await flushing.catch(() => {});
  flushing = (async () => {
    let created = false;
    for (const path of only ? [only] : pendingPaths()) {
      const p = store.get(pendingKey(path));
      if (!p) continue;
      try {
        if (p.create) { await uploadCreated(path, p); created = true; }
        else {
          const r = await api('PUT', `/api/file?path=${enc(path)}`, { content: p.content, baseContent: p.baseContent });
          dropPending(path, p);
          if (path === S.path && el.editor.value === p.content) { S.base = r.merged ? r.content : p.content; S.hash = r.hash; setEditorText(S.base); schedulePreview(); }
          if (r.conflicts) toast(`Offline edits to ${basename(path)} clashed with other changes. Check the conflict markers.`);
        }
        if (path === S.path) S.savedAt = Date.now();
        embedCache.delete(path);
      } catch (e) {
        if (!e.status) return false; // still offline
        store.del(pendingKey(path));
        toast(`Couldn't upload offline edits to ${basename(path)}: ${e.message}`);
      }
    }
    if (created) await loadTree();
    return true;
  })();
  try { return (await flushing) && !(only ? store.get(pendingKey(only)) : pendingPaths().length); }
  finally { flushing = null; updateSaveState(); }
}
/** Uploaded: drop the queued copy, unless a newer change was queued while the upload was on its way
 *  (that one stays, based on what was just uploaded). */
function dropPending(path, sent) {
  const now = store.get(pendingKey(path));
  if (!now || now.content === sent.content) store.del(pendingKey(path));
  else store.set(pendingKey(path), { content: now.content, baseContent: sent.content });
}
/** Upload a note made offline. If a note of that name appeared on the server meanwhile (another
 *  device), it's kept and this one is saved beside it as "Name (offline copy)". */
async function uploadCreated(path, p) {
  let to = path;
  for (let i = 1; ; i++) {
    try { await api('POST', '/api/file', { path: to, content: p.content }); break; } catch (e) {
      if (e.status !== 409) throw e;
      if (to === path) { // already there with the same text: an upload whose reply got lost
        let same = false;
        try { same = (await api('GET', `/api/file?path=${enc(path)}`)).content === p.content; } catch (g) { if (!g.status) throw g; }
        if (same) break;
      }
      to = path.replace(/\.md$/i, '') + (i === 1 ? ' (offline copy).md' : ` (offline copy ${i}).md`);
    }
  }
  if (to === path) dropPending(path, p);
  else {
    store.del(pendingKey(path));
    toast(`A note called ${basename(path)} was made elsewhere while you were offline, so yours is saved as ${basename(to)}`);
  }
  S.files = S.files.filter((f) => !(f.offline && f.path === path));
  if (S.path === path) {
    if (to !== path) { S.path = null; await loadTree(); await open(to); }
    else if (el.editor.value === p.content) S.base = p.content;
  }
  return to;
}
addEventListener('online', () => flushPending());
setInterval(() => flushPending(), 15000);

async function flushSave() {
  if (S.mode === 'note' && el.editor.value !== S.base) await save();
  if (S.saving) await S.saving;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
  else {
    checkForUpdate();
    if (syncConfigured() && Date.now() - S.lastSyncAt > 60000) runSync();
  }
});

// ---- staying current: an installed app (on a phone especially) can sit open for days. When you come
// back to it, ask the server which version it runs, and reload into it if that's not this one.
const BUILD = document.querySelector('meta[name="tickmark-build"]')?.content || 'dev';
async function checkForUpdate() {
  if (BUILD === 'dev' || Date.now() - (checkForUpdate.at || 0) < 30000) return;
  checkForUpdate.at = Date.now();
  let build;
  try { build = (await (await fetch('/api/version', { cache: 'no-store' })).json()).build; } catch { return; } // offline
  if (!build || build === BUILD) return;
  navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
  // Reload once per new version; if the page still comes back old, offer it rather than loop.
  let tried = null;
  try { tried = sessionStorage.getItem('tickmark:reloadedFor'); } catch {}
  if (tried === build) return toast('A new version of Tickmark is available', { label: 'Reload', run: () => location.reload() });
  await flushSave();
  if (S.mode === 'note' && el.editor.value !== S.base) return; // couldn't save (offline): try again later
  try { sessionStorage.setItem('tickmark:reloadedFor', build); } catch {}
  location.reload();
}
addEventListener('pagehide', () => {
  if (S.mode === 'note' && S.path && el.editor.value !== S.base) {
    fetch(`/api/file?path=${enc(S.path)}`, {
      method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: el.editor.value, baseContent: S.base }),
    }).catch(() => store.set(pendingKey(S.path), { content: el.editor.value, baseContent: S.base }));
  }
});

// ---------------------------------------------------------------- opening notes
async function open(path, { line = null, push = true, find = null } = {}) {
  if (!path) return;
  if (path !== S.path && !(await closeProps())) return;
  await flushSave();
  if (path !== S.path) releaseHold({ left: true });
  let file;
  try { file = await api('GET', `/api/file?path=${enc(path)}`); } catch (e) {
    const pend = store.get(pendingKey(path));
    if (!pend) { toast(e.status === 404 ? `${basename(path)} no longer exists` : `Couldn't open: ${e.message}`); return; }
    file = { path, content: pend.baseContent, hash: null };
  }
  const pend = store.get(pendingKey(path));
  if (S.path !== path) S.taskFilter.clear();
  S.path = path;
  S.base = file.content;
  S.sortSpec = sortSpecOf(file.content);
  S.hash = file.hash;
  S.savedAt = file.mtime || null;
  S.mode = 'note';
  el.editor.value = pend ? pend.content : file.content;
  store.set('last', path);
  if (push && location.hash !== '#' + enc(path)) history.pushState(null, '', '#' + enc(path));
  el.title.value = basename(path);
  el.title.disabled = false;
  sizeTitle();
  el.crumbs.textContent = dirname(path) ? dirname(path).replaceAll('/', ' / ') + ' /' : '';
  document.title = `${basename(path)} · ${S.brand?.name || 'Tickmark'}`;
  vim.reset();
  applyView();
  renderPreview();
  renderWordCount();
  renderTree();
  updateSaveState();
  reportPresence();
  renderPresence();
  if (mobile.matches) el.app.classList.remove('sidebar-open');
  if (line != null) {
    const v = el.editor.value;
    let pos = 0;
    for (let i = 0; i < line && pos >= 0; i++) pos = v.indexOf('\n', pos) + 1;
    if (effectiveView() === 'read') { S.view = mobile.matches ? 'edit' : 'split'; applyView(); }
    el.editor.focus();
    el.editor.setSelectionRange(pos, pos);
    const lh = parseFloat(getComputedStyle(el.editor).lineHeight) || 24;
    el.editor.scrollTop = Math.max(0, line * lh - el.editor.clientHeight / 3);
  } else {
    // Start at the top: a new value leaves the caret at the end, and focusing would scroll down to it.
    el.editor.setSelectionRange(0, 0);
    el.editor.scrollTop = 0;
    el.previewWrap.scrollTop = 0;
  }
  if (find) revealText(find);
  loadBacklinks();
}

/** Show where `q` (a search) first appears in the open note: selected in the editor, marked in the preview. */
function revealText(q) {
  const v = el.editor.value, lower = v.toLowerCase();
  const terms = [q, ...q.split(/\s+/)].map((t) => t.replace(/^[-+"'(]+|["')*]+$/g, '').trim()).filter((t) => t && !/^(and|or|not|near)$/i.test(t));
  let at = -1, len = 0;
  for (const t of terms) { const i = lower.indexOf(t.toLowerCase()); if (i >= 0) { at = i; len = t.length; break; } }
  if (at < 0) return;
  const view = effectiveView();
  if (view !== 'read') {
    if (!mobile.matches) el.editor.focus({ preventScroll: true });
    el.editor.setSelectionRange(at, at + len);
    el.editor.scrollTop = Math.max(0, caretXY(el.editor, at).top - el.editor.clientHeight / 3);
  }
  if (view !== 'edit') {
    const term = lower.slice(at, at + len);
    setTimeout(() => { // after the split view's scroll-sync has moved the preview
      const walk = document.createTreeWalker(el.preview, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode());) {
        const i = n.data.toLowerCase().indexOf(term);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + term.length);
        const mark = document.createElement('mark');
        mark.className = 'find-hit';
        r.surroundContents(mark);
        mark.scrollIntoView({ block: 'center' });
        setTimeout(() => { if (mark.isConnected) mark.replaceWith(...mark.childNodes); }, 2500);
        break;
      }
    }, 80);
  }
}

// ---- Save (and sync): typing saves as you pause, as always, but the note's tasks only go to your
// task app when you press Save (Ctrl+S, the floating button on a phone) or leave the note. Meanwhile
// the server holds the note back from every sync (POST /api/hold, renewed every two minutes while it's
// open; it runs out by itself), so you can stop mid-sentence as long as you like.
S.hold = null;
let holdTimer = null;
function holdNote() {
  if (S.mode !== 'note' || !S.path || !syncConfigured()) return;
  if (S.hold === S.path) return;
  releaseHold({ sync: true });
  S.hold = S.path;
  api('POST', '/api/hold', { path: S.hold, on: true }).catch(() => {});
  holdTimer = setInterval(() => { if (S.hold) api('POST', '/api/hold', { path: S.hold, on: true }).catch(() => {}); }, 120000);
  renderSaveButtons();
}
/** Let sync have the held note again; with `sync`, sync it soon (leaving the note, a click). */
function releaseHold({ sync = true, keepalive = false, left = false, send = true } = {}) {
  if (!S.hold) return Promise.resolve();
  if (left) S.lastInputAt = 0; // you've left the note, so you're not typing in it: no need to wait for a pause
  const path = S.hold;
  S.hold = null;
  clearInterval(holdTimer);
  if (!send) { renderSaveButtons(); return Promise.resolve(path); } // the caller sends it with its sync
  const body = JSON.stringify({ path, on: false });
  const done = keepalive
    ? fetch('/api/hold', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body }).catch(() => {})
    : api('POST', '/api/hold', { path, on: false }).catch(() => {});
  if (sync) scheduleSync(800);
  renderSaveButtons();
  return done;
}
async function saveAndSync() {
  if (S.mode !== 'note' || !S.path) return;
  // The release has to reach the server with (not after) the sync, or the sync still sees the note as
  // held, skips it and says everything is up to date: so it rides along in the sync request.
  const release = S.hold;
  if (!syncConfigured()) { releaseHold({ sync: false }); await flushSave(); return toast('Saved'); }
  releaseHold({ sync: false, send: false });
  await flushSave();
  await runSync({ manual: true, release });
}
/** The Save button beside "Saved …", and on a phone a floating one in the source view. Marked while
 *  the note has changes that haven't gone to the task app yet. */
function renderSaveButtons() {
  const note = S.mode === 'note' && !!S.path;
  $('#btn-save').hidden = !note;
  $('#btn-save-fab').hidden = !(note && mobile.matches && effectiveView() === 'edit');
  for (const b of [$('#btn-save'), $('#btn-save-fab')]) {
    b.classList.toggle('pending', !!S.hold);
    b.title = S.hold ? 'Save and sync (Ctrl+S): your changes here go to your task app when you save or leave the note' : 'Save and sync (Ctrl+S)';
  }
}
$('#btn-save').onclick = () => saveAndSync();
$('#btn-save-fab').onclick = () => saveAndSync();
addEventListener('pagehide', () => releaseHold({ sync: false, keepalive: true }));

// ---- merge conflicts: when edits from here and elsewhere touched the same lines, the note holds both
// versions between <<<<<<< / ======= / >>>>>>> markers (see shared/conflicts.js) and its tasks wait.
// A bar says so in every view, and Resolve… lists each conflict with both versions side by side: keep
// one, keep both, or edit it by hand. Choices apply through the editor, so the note saves and syncs
// as after any edit; a conflict left unchosen keeps its markers.
function renderConflictBar() {
  const bar = $('#conflict-bar');
  const n = S.mode === 'note' ? countConflicts(el.editor.value) : 0;
  // The preview has its own banner; the bar is for the source view.
  bar.hidden = !n || (mobile.matches && S.view === 'split' ? 'read' : S.view) !== 'edit'; // effectiveView(), which isn't defined yet at start-up
  if (n) bar.querySelector('span').textContent = n === 1 ? '1 conflict in this note' : `${n} conflicts in this note`;
}
const cf = { text: null, choices: [] };
const conflictLabel = (l) => l.charAt(0).toUpperCase() + l.slice(1);
function openConflicts() {
  if (S.mode !== 'note') return;
  const text = el.editor.value, hunks = parseConflicts(text);
  if (!hunks.length) { renderConflictBar(); return toast('No conflicts left in this note'); }
  cf.text = text;
  cf.choices = hunks.map(() => null);
  $('#conflicts-h').textContent = hunks.length === 1 ? 'Resolve a conflict' : `Resolve ${hunks.length} conflicts`;
  $('#conflicts-list').innerHTML = hunks.map((h, i) => {
    const side = (lab, lines) => `<div class="cf-side"><div class="cf-label">${esc(conflictLabel(lab))}</div><pre>${lines.length ? esc(lines.join('\n')) : '<em>(nothing)</em>'}</pre></div>`;
    return `<section class="cf-hunk" data-i="${i}"><h4>${hunks.length > 1 ? `Conflict ${i + 1} · ` : ''}line ${h.start + 1}</h4>` +
      `<div class="cf-sides">${side(h.aLabel, h.a)}${side(h.bLabel, h.b)}</div>` +
      `<div class="seg cf-pick" role="radiogroup" aria-label="Which to keep">` +
      `<button type="button" data-c="a" role="radio" aria-checked="false">Keep ${esc(h.aLabel)}</button>` +
      `<button type="button" data-c="b" role="radio" aria-checked="false">Keep ${esc(h.bLabel)}</button>` +
      `<button type="button" data-c="both" role="radio" aria-checked="false">Keep both</button>` +
      `<button type="button" data-c="edit">Edit by hand</button></div></section>`;
  }).join('');
  $('#conflicts-msg').textContent = '';
  renderConflictApply();
  $('#dlg-conflicts').showModal();
}
function renderConflictApply() {
  const n = cf.choices.filter(Boolean).length;
  $('#conflicts-apply').disabled = !n;
  $('#conflicts-apply').textContent = n && n < cf.choices.length ? `Apply ${n} of ${cf.choices.length}` : 'Apply';
}
$('#conflicts-list').addEventListener('click', (e) => {
  const b = e.target.closest('.cf-pick button');
  if (!b) return;
  const i = +b.closest('.cf-hunk').dataset.i;
  if (b.dataset.c === 'edit') {
    $('#dlg-conflicts').close();
    const h = parseConflicts(el.editor.value)[i];
    if (!h) return;
    const v = el.editor.value;
    const at = (line) => { let p = 0; for (let k = 0; k < line && p >= 0; k++) p = v.indexOf('\n', p) + 1; return p; };
    if (effectiveView() === 'read') { S.view = mobile.matches ? 'edit' : 'split'; applyView(); }
    const from = at(h.start), to = at(h.end) + v.slice(at(h.end)).indexOf('\n');
    el.editor.focus({ preventScroll: true });
    el.editor.setSelectionRange(from, to < from ? v.length : to);
    el.editor.scrollTop = Math.max(0, caretXY(el.editor, from).top - el.editor.clientHeight / 3);
    return;
  }
  cf.choices[i] = cf.choices[i] === b.dataset.c ? null : b.dataset.c; // a second click un-picks it
  b.parentElement.querySelectorAll('[role="radio"]').forEach((x) => { const on = x.dataset.c === cf.choices[i]; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
  renderConflictApply();
});
$('#conflicts-apply').onclick = () => {
  if (el.editor.value !== cf.text) {
    // The note changed while the dialog was open (a sync, another device): start again from what's there now.
    toast('The note changed meanwhile: showing its conflicts again');
    return openConflicts();
  }
  const n = cf.choices.filter(Boolean).length;
  applyEdit(resolveConflicts(cf.text, cf.choices));
  cf.text = null;
  $('#dlg-conflicts').close();
  const left = countConflicts(el.editor.value);
  toast(left ? `Resolved ${n}; ${left} left` : `Resolved: the note saves and syncs as usual`);
  renderConflictBar();
};
async function closeConflicts() {
  if (cf.text && cf.choices.some(Boolean) && !(await confirmDlg('Close without applying your choices?', { ok: 'Close', danger: true }))) return;
  cf.text = null;
  $('#dlg-conflicts').close();
}
$('#dlg-conflicts').addEventListener('cancel', (e) => { e.preventDefault(); closeConflicts(); });
$('#dlg-conflicts').querySelector('[data-close]').onclick = closeConflicts;
// A click on the dimmed backdrop closes it like Esc (asking first if choices were made); only when
// the press started outside too.
{
  const dlg = $('#dlg-conflicts');
  let downOutside = false;
  const outside = (e) => { const r = dlg.getBoundingClientRect(); return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
  dlg.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
  dlg.addEventListener('click', (e) => { if (downOutside && outside(e)) { downOutside = false; closeConflicts(); } });
}
$('#conflict-bar button').onclick = openConflicts;
el.preview.addEventListener('click', (e) => { if (e.target.closest?.('.conflict-resolve')) { e.preventDefault(); openConflicts(); } });

/** No note open (Vim's :q), also how the Calendar is left. */
async function closeNote({ push = true } = {}) {
  if (S.mode === 'note') { if (!(await closeProps())) return; await flushSave(); releaseHold({ left: true }); }
  else if (S.mode !== 'calendar') return;
  S.path = null; S.mode = 'empty';
  el.title.value = ''; el.crumbs.textContent = '';
  if (push) history.pushState(null, '', location.pathname + location.search);
  document.title = S.brand?.name || 'Tickmark';
  applyView(); updateSaveState(); renderTree(); reportPresence();
}

/** The note-name box is as wide as the name (it's also how you rename). */
function sizeTitle() {
  const t = el.title, cs = getComputedStyle(t);
  const ctx = (sizeTitle.ctx ||= document.createElement('canvas').getContext('2d'));
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const w = ctx.measureText(t.value || ' ').width;
  t.style.width = Math.ceil(w + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 6) + 'px';
}
el.title.addEventListener('input', sizeTitle);
document.fonts?.ready.then(sizeTitle);

async function reloadIfClean() {
  if (S.mode !== 'note' || !S.path || S.saving || el.editor.value !== S.base) return;
  try {
    const f = await api('GET', `/api/file?path=${enc(S.path)}`);
    if (el.editor.value !== S.base || f.path !== S.path) return;
    S.base = f.content;
    S.sortSpec = sortSpecOf(f.content);
    S.hash = f.hash;
    S.savedAt = f.mtime || S.savedAt;
    setEditorText(f.content);
    renderPreview();
    updateSaveState();
  } catch {}
}

async function loadBacklinks() {
  if (!S.path) return;
  try {
    const list = await api('GET', `/api/backlinks?path=${enc(S.path)}`);
    el.backlinks.innerHTML = list.length ? `<h4>Linked from</h4>` + list.map((p) => `<a href="#" data-path="${esc(p)}">${esc(basename(p))}</a>`).join('') : '';
  } catch { el.backlinks.innerHTML = ''; }
}
el.backlinks.addEventListener('click', (e) => { const a = e.target.closest('a[data-path]'); if (a) { e.preventDefault(); open(a.dataset.path); } });

addEventListener('popstate', () => routeFromHash());
function routeFromHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === ':calendar') { if (feat('calendar')) openCalendar({ push: false }); }
  else if (h) open(h, { push: false });
  else if (S.mode === 'calendar') closeNote({ push: false }); // Back out of the Calendar
}

// ---------------------------------------------------------------- views
const effectiveView = () => (mobile.matches && S.view === 'split' ? 'read' : S.view);
function applyView() {
  const cls = el.app.className.split(' ').filter((c) => !c.startsWith('view-'));
  cls.push(`view-${effectiveView()}`);
  el.app.className = cls.join(' ');
  const note = S.mode === 'note';
  el.editor.hidden = !note;
  el.previewWrap.hidden = !note;
  el.wordCount.hidden = !note;
  el.empty.hidden = S.mode !== 'empty';
  $('#cal-view').hidden = S.mode !== 'calendar';
  el.app.classList.toggle('mode-calendar', S.mode === 'calendar');
  $('#btn-calendar').classList.toggle('active', S.mode === 'calendar');
  $('#btn-calendar').setAttribute('aria-pressed', S.mode === 'calendar');
  $('#btn-more').hidden = !note; // its menu is only about the open note
  if (S.hold && S.hold !== S.path) releaseHold({ left: true }); // left the note (the Calendar, say): it syncs now
  renderSaveButtons();
  renderConflictBar();
  requestAnimationFrame(() => { renderGutter(); renderCursors(); });
  document.querySelectorAll('#topbar .seg button').forEach((b) => b.classList.toggle('on', b.dataset.view === effectiveView()));
  if (note && effectiveView() !== 'edit') schedulePreview();
}
document.querySelectorAll('#topbar .seg button').forEach((b) => (b.onclick = () => { S.view = b.dataset.view; store.set('view', S.view); applyView(); }));
mobile.addEventListener('change', applyView);

function cycleView() {
  const order = mobile.matches ? ['edit', 'read'] : ['edit', 'split', 'read'];
  S.view = order[(order.indexOf(effectiveView()) + 1) % order.length];
  store.set('view', S.view);
  applyView();
}

function toggleSidebar() {
  if (S.zen) { setZen(false); if (!mobile.matches && !el.app.classList.contains('no-sidebar')) return; }
  if (mobile.matches) el.app.classList.toggle('sidebar-open');
  else { el.app.classList.toggle('no-sidebar'); store.set('noSidebar', el.app.classList.contains('no-sidebar')); }
}
$('#btn-menu').onclick = toggleSidebar;

// The sidebar's width: drag its right edge (double-click puts it back), or use ← → on the handle.
const SIDE_MIN = 180, SIDE_MAX = 560;
function setSideWidth(w, keep = false) {
  if (w == null) { el.app.style.removeProperty('--side-w'); store.del('sideWidth'); return; }
  w = Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, w, innerWidth - 320)));
  el.app.style.setProperty('--side-w', w + 'px');
  if (keep) store.set('sideWidth', w);
}
if (store.get('sideWidth')) setSideWidth(store.get('sideWidth'));
{
  const h = $('#side-resize');
  h.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    el.app.classList.add('resizing');
    const move = (ev) => setSideWidth(ev.clientX);
    const up = (ev) => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); el.app.classList.remove('resizing'); setSideWidth(ev.clientX, true); renderGutter(); };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
  });
  h.addEventListener('dblclick', () => { setSideWidth(null); renderGutter(); });
  h.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setSideWidth($('#sidebar').offsetWidth + (e.key === 'ArrowRight' ? 16 : -16), true);
  });
}
$('#scrim').onclick = () => el.app.classList.remove('sidebar-open');
if (store.get('noSidebar')) el.app.classList.add('no-sidebar');

// ---------------------------------------------------------------- file tree
/** The note list from the server (or, offline, the copy kept on this device). False if there's neither. */
async function loadTree() {
  let ok = true;
  try {
    const t = await api('GET', '/api/tree');
    S.files = t.files;
    S.folders = t.folders;
    S.inbox = t.inbox;
    store.set('tree', t);
  } catch {
    const t = store.get('tree');
    if (t) { S.files = t.files; S.folders = t.folders; } else ok = false;
  }
  addOfflineFiles();
  renderTree();
  updateTrashCount();
  loadShareIndex();
  return ok;
}
const scheduleTree = debounce(loadTree, 200);

function buildTree() {
  const root = { folders: new Map(), files: [] };
  const node = (path) => {
    let n = root;
    if (!path) return n;
    for (const part of path.split('/')) {
      if (!n.folders.has(part)) n.folders.set(part, { folders: new Map(), files: [], path: n.path ? `${n.path}/${part}` : part });
      n = n.folders.get(part);
    }
    return n;
  };
  // The Templates folder is managed in Settings → Templates, not the sidebar.
  for (const f of S.folders) if (!isTemplateDir(f)) node(f);
  for (const f of S.files) if (!isTemplate(f.path)) node(dirname(f.path)).files.push(f);
  return root;
}

const CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
const FILE_ICON = '<svg viewBox="0 0 24 24" style="width:15px;height:15px;color:var(--muted)"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
const MORE = '<button class="icon-btn t-more" aria-label="Actions"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg></button>';
const cmp = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

function renderTree() {
  renderCollapseBtn();
  const html = (n) => {
    let out = '';
    for (const [name, f] of [...n.folders].sort((a, b) => cmp(a[0], b[0]))) {
      const isOpen = S.openFolders.has(f.path);
      out += `<div class="t-row folder${isOpen ? ' open' : ''}${S.sel.has('d:' + f.path) ? ' selected' : ''}" data-folder="${esc(f.path)}" draggable="true">${CHEV}<span class="name">${esc(name)}</span>${MORE}</div>`;
      if (isOpen) out += `<div class="t-children">${html(f)}</div>`;
    }
    for (const f of n.files.sort((a, b) => cmp(a.path, b.path))) {
      out += `<div class="t-row file${f.path === S.path && S.mode === 'note' ? ' active' : ''}${S.sel.has('f:' + f.path) ? ' selected' : ''}${f.offline ? ' offline' : ''}" data-path="${esc(f.path)}" draggable="true"${f.offline ? ' title="Made offline: uploads when you\'re back online"' : ''}>${FILE_ICON}<span class="name">${esc(basename(f.path))}</span>${f.offline ? '<span class="t-offline">not uploaded</span>' : ''}${MORE}</div>`;
    }
    return out;
  };
  // Drop selected rows that no longer exist (moved, deleted elsewhere).
  for (const k of S.sel) if (!(k[0] === 'f' ? S.files.some((f) => f.path === k.slice(2)) : S.folders.includes(k.slice(2)))) S.sel.delete(k);
  renderSelBar();
  el.tree.innerHTML = html(buildTree()) || '<p class="note" style="padding:8px">No notes yet. Use the new note button on the Vault row to create one.</p>';
}

el.tree.addEventListener('click', (e) => {
  const row = e.target.closest('.t-row');
  if (!row) return;
  if (e.target.closest('.t-more')) { e.stopPropagation(); return treeMenu(row, e.target.closest('.t-more')); }
  // Ctrl/Cmd+click picks rows one by one, Shift+click a run of them; in selection mode a plain click does too.
  // The open note counts as already picked: Ctrl+click adds to it, Shift+click runs from it.
  const openRow = S.mode === 'note' && S.path && !S.sel.size ? 'f:' + S.path : null;
  if (e.shiftKey && (selAnchor || openRow)) { if (openRow) S.sel.add(openRow); selectRange(selAnchor || openRow, rowKey(row)); return; }
  if (e.ctrlKey || e.metaKey || S.selecting) { if (openRow && (e.ctrlKey || e.metaKey) && openRow !== rowKey(row)) S.sel.add(openRow); toggleSel(row); return; }
  if (S.sel.size) clearSel();
  selAnchor = rowKey(row);
  if (row.dataset.folder != null) {
    const p = row.dataset.folder;
    S.openFolders.has(p) ? S.openFolders.delete(p) : S.openFolders.add(p);
    store.set('openFolders', [...S.openFolders]);
    renderTree();
  } else open(row.dataset.path);
});
// Right-click in the file tree: a row's menu, or (on empty space) new note / folder and folding.
el.tree.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const row = e.target.closest('.t-row');
  if (row) return treeMenu(row, atPointer(e));
  const anyOpen = S.openFolders.size > 0;
  showMenu(atPointer(e), [
    { label: 'New note', run: () => newNote('') },
    { label: 'New folder', run: () => newFolder('') },
    ...(allFolders().length ? [{ label: anyOpen ? 'Collapse all folders' : 'Expand all folders', run: () => toggleAllFolders(!anyOpen) }] : []),
    ...(S.sel.size ? [{ label: 'Clear selection', run: clearSel }] : [{ label: 'Select…', run: () => { S.selecting = true; renderTree(); } }]),
  ]);
});
/** A copy of a note next to it ("Name copy"). */
async function duplicateNote(path) {
  try {
    await flushSave();
    const f = await api('GET', `/api/file?path=${enc(path)}`);
    const base = path.replace(/\.md$/i, '');
    let to = `${base} copy.md`;
    for (let i = 2; S.files.some((x) => x.path.toLowerCase() === to.toLowerCase()); i++) to = `${base} copy ${i}.md`;
    await api('POST', '/api/file', { path: to, content: f.content });
    await loadTree();
    open(to);
  } catch (e) { toast(e.message); }
}
const linkTo = (path) => (S.files.filter((f) => basename(f.path).toLowerCase() === basename(path).toLowerCase()).length > 1 ? path.replace(/\.md$/i, '') : basename(path));

function treeMenu(row, anchor) {
  if (S.sel.size > 1 && S.sel.has(rowKey(row))) return showMenu(anchor, selMenuItems());
  const folder = row.dataset.folder;
  const path = folder ?? row.dataset.path;
  const items = [];
  if (folder == null) {
    items.push({ label: 'Open', run: () => open(path) });
    items.push({ label: 'Copy link', run: () => copyText(`[[${linkTo(path)}]]`, 'Link copied') });
    items.push({ label: 'Duplicate', run: () => duplicateNote(path) });
  }
  items.push({ label: 'Move to folder…', run: () => moveToFolder(path) });
  if (folder != null) {
    items.push({ label: 'New folder here', run: () => newFolder(folder) });
    items.push({ label: 'New note here', run: () => newNote(folder) });
  }
  items.push({ label: 'Rename…', run: () => renamePath(path, folder != null) });
  items.push({ label: 'Select', run: () => { S.selecting = true; if (!S.sel.has(rowKey(row))) toggleSel(row); else renderTree(); } });
  items.push({ label: 'Share…', demoOff: true, feature: 'publicLinks', run: () => openShare(path, folder != null) });
  items.push({ label: 'Move to trash', danger: true, run: () => trashPath(path, folder != null) });
  showMenu(anchor, items);
}

// drag & drop to move notes/folders between folders
let dragPath = null;
let dragMany = null; // dragging a selected row drags the whole selection
el.tree.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.t-row');
  dragPath = row?.dataset.folder ?? row?.dataset.path ?? null;
  dragMany = row && S.sel.size > 1 && S.sel.has(rowKey(row)) ? selPaths() : null;
  e.dataTransfer.effectAllowed = 'move';
});
el.tree.addEventListener('dragover', (e) => {
  if (!dragPath) return;
  e.preventDefault();
  el.tree.querySelectorAll('.drop').forEach((r) => r.classList.remove('drop'));
  (e.target.closest('.t-row.folder') || el.tree).classList.add('drop');
});
el.tree.addEventListener('dragleave', (e) => { if (!el.tree.contains(e.relatedTarget)) el.tree.querySelectorAll('.drop').forEach((r) => r.classList.remove('drop')); el.tree.classList.remove('drop'); });
el.tree.addEventListener('drop', async (e) => {
  e.preventDefault();
  el.tree.querySelectorAll('.drop').forEach((r) => r.classList.remove('drop'));
  el.tree.classList.remove('drop');
  const target = e.target.closest('.t-row.folder')?.dataset.folder ?? '';
  const from = dragPath, many = dragMany;
  dragPath = null; dragMany = null;
  if (many) return moveMany(many, target);
  if (!from || dirname(from) === target || target === from || target.startsWith(from + '/')) return;
  await movePath(from, joinPath(target, from.split('/').pop()));
});

/** A note made offline isn't on the server yet, so it can't be renamed or moved there. */
const notUploaded = (path) => !!store.get(pendingKey(path))?.create;
/** Trashing a note that was never uploaded just forgets it on this device. */
function forgetOffline(path) {
  store.del(pendingKey(path));
  S.files = S.files.filter((f) => f.path !== path);
  if (S.path === path) { S.path = null; S.mode = 'empty'; el.title.value = ''; el.crumbs.textContent = ''; applyView(); updateSaveState(); }
  renderTree();
}
async function movePath(from, to, { reload = true } = {}) {
  if (notUploaded(from)) {
    if (S.path === from) { el.title.value = basename(from); sizeTitle(); }
    return toast(`${basename(from)} was made offline and isn't uploaded yet: rename or move it once you're back online`);
  }
  try {
    await flushSave();
    const r = await api('POST', '/api/rename', { from, to });
    if (r.updated?.length) toast(`Updated links in ${r.updated.length} note${r.updated.length === 1 ? '' : 's'}`);
    if (S.path === from || S.path?.startsWith(from + '/')) {
      S.path = to + S.path.slice(from.length);
      history.replaceState(null, '', '#' + enc(S.path));
      el.title.value = basename(S.path);
      sizeTitle();
      el.crumbs.textContent = dirname(S.path) ? dirname(S.path).replaceAll('/', ' / ') + ' /' : '';
    }
    if (r.updated?.includes(S.path)) reloadIfClean();
    if (reload) await loadTree();
    return true;
  } catch (e) { toast(e.message); return false; }
}

// ---- several notes and folders at once (multi-select in the file tree)
let selAnchor = null;
const rowKey = (row) => (row.dataset.folder != null ? 'd:' + row.dataset.folder : 'f:' + row.dataset.path);
/** Selected paths as [{ path, isFolder }], leaving out anything inside a selected folder (it goes with it). */
function selPaths() {
  const all = [...S.sel].map((k) => ({ path: k.slice(2), isFolder: k[0] === 'd' }));
  return all.filter((x) => !all.some((y) => y.isFolder && y !== x && x.path.startsWith(y.path + '/')));
}
function toggleSel(row) {
  const k = rowKey(row);
  if (S.sel.has(k)) S.sel.delete(k); else S.sel.add(k);
  selAnchor = k;
  renderTree();
}
function selectRange(a, b) {
  const keys = [...el.tree.querySelectorAll('.t-row')].map(rowKey);
  let i = keys.indexOf(a), j = keys.indexOf(b);
  if (i < 0 || j < 0) return;
  if (i > j) [i, j] = [j, i];
  for (const k of keys.slice(i, j + 1)) S.sel.add(k);
  renderTree();
}
function clearSel() { S.sel.clear(); S.selecting = false; selAnchor = null; renderTree(); }
const selLabel = () => { const n = selPaths().length; return `${n} item${n === 1 ? '' : 's'}`; };
const selMenuItems = () => [
  { label: `Move ${selLabel()} to folder…`, run: () => moveSelTo() },
  { label: 'Clear selection', run: () => clearSel() },
  { label: `Move ${selLabel()} to trash`, danger: true, run: () => trashMany(selPaths()) },
];
function renderSelBar() {
  const bar = $('#sel-bar');
  const n = S.sel.size;
  bar.hidden = !n && !S.selecting;
  if (bar.hidden) return;
  bar.querySelector('.sel-count').textContent = n ? `${selPaths().length} selected` : 'Tap to select';
  bar.querySelectorAll('.sel-act').forEach((b) => (b.disabled = !n));
}
async function moveSelTo() {
  const items = selPaths();
  if (!items.length) return;
  const dest = await ask(`Move ${selLabel()} to folder (blank = vault root)`, '');
  if (dest === null) return;
  await moveMany(items, dest.replace(/^\/+|\/+$/g, ''));
}
async function moveMany(items, dir) {
  let moved = 0;
  for (const { path } of items) {
    if (dirname(path) === dir) continue;
    if (dir === path || dir.startsWith(path + '/')) { toast(`“${path}” can't go inside itself`); continue; }
    if (await movePath(path, joinPath(dir, path.split('/').pop()), { reload: false })) moved++;
  }
  S.sel.clear(); S.selecting = false;
  if (dir) { S.openFolders.add(dir); store.set('openFolders', [...S.openFolders]); }
  await loadTree();
  if (moved) toast(`Moved ${moved} item${moved === 1 ? '' : 's'}`);
}
async function trashMany(items) {
  if (!items.length) return;
  const names = items.slice(0, 5).map((x) => `“${x.isFolder ? x.path : basename(x.path)}”`).join(', ') + (items.length > 5 ? ` and ${items.length - 5} more` : '');
  if (!(await confirmDlg(`Move ${items.length} item${items.length === 1 ? '' : 's'} (${names}) to the vault's .trash folder?`, { ok: 'Move to trash', danger: true }))) return;
  let done = 0;
  for (const { path } of items) {
    if (notUploaded(path)) { forgetOffline(path); done++; continue; }
    try {
      await api('DELETE', `/api/file?path=${enc(path)}`);
      done++;
      if (S.path === path || S.path?.startsWith(path + '/')) {
        S.path = null; S.mode = 'empty'; el.title.value = ''; el.crumbs.textContent = '';
        store.del(pendingKey(path));
        applyView(); updateSaveState();
      }
    } catch (e) { toast(`${basename(path)}: ${e.message}`); }
  }
  S.sel.clear(); S.selecting = false;
  await loadTree();
  if (done) toast(`Moved ${done} item${done === 1 ? '' : 's'} to the trash`, { label: 'Open Trash', run: openTrash });
}
$('#sel-bar .sel-move').onclick = () => moveSelTo();
$('#sel-bar .sel-trash').onclick = () => trashMany(selPaths());
$('#sel-bar .sel-done').onclick = () => clearSel();
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || (!S.sel.size && !S.selecting) || document.querySelector('dialog[open]')) return;
  if (document.activeElement === el.editor) return;
  clearSel();
});

async function moveToFolder(path) {
  const dest = await ask('Move to folder (blank = vault root)', dirname(path));
  if (dest === null) return;
  const dir = dest.replace(/^\/+|\/+$/g, '');
  if (dir === path || dir.startsWith(path + '/')) return toast("A folder can't go inside itself");
  if (dir !== dirname(path)) await movePath(path, joinPath(dir, path.split('/').pop()));
}

async function renamePath(path, isFolder) {
  const name = await ask(isFolder ? 'Rename folder' : 'Rename note', isFolder ? path.split('/').pop() : basename(path));
  if (!name || /[/\\]/.test(name)) return;
  await movePath(path, joinPath(dirname(path), isFolder ? name : name + '.md'));
}

async function trashPath(path, isFolder) {
  if (!isFolder && notUploaded(path)) {
    if (await confirmDlg(`“${basename(path)}” was made offline and never uploaded. Remove it from this device?`, { ok: 'Remove', danger: true })) forgetOffline(path);
    return;
  }
  if (!(await confirmDlg(`Move ${isFolder ? 'folder' : 'note'} “${isFolder ? path : basename(path)}” to the vault's .trash folder?`, { ok: 'Move to trash', danger: true }))) return;
  try {
    await api('DELETE', `/api/file?path=${enc(path)}`);
    if (S.path === path || S.path?.startsWith(path + '/')) {
      S.path = null; S.mode = 'empty'; el.title.value = ''; el.crumbs.textContent = '';
      store.del(pendingKey(path));
      applyView(); updateSaveState();
    }
    await loadTree();
    toast(`Moved to the trash`, { label: 'Open Trash', run: openTrash });
  } catch (e) { toast(e.message); }
}

async function newNote(folder = S.path ? dirname(S.path) : '', name) {
  name = name ?? (await ask('New note', 'Untitled'));
  if (!name) return;
  let path = joinPath(folder, name.replace(/\.md$/i, '') + '.md');
  for (let i = 1; S.files.some((f) => f.path.toLowerCase() === path.toLowerCase()); i++) path = joinPath(folder, `${name} ${i}.md`);
  try {
    try { await api('POST', '/api/file', { path, content: '' }); } catch (e) { if (e.status) throw e; createOffline(path); }
    if (folder) { S.openFolders.add(folder); store.set('openFolders', [...S.openFolders]); }
    await loadTree();
    if (effectiveView() === 'read') { S.view = mobile.matches ? 'edit' : 'split'; store.set('view', S.view); }
    await open(path);
    el.editor.focus();
  } catch (e) { toast(e.message); }
}

async function newFolder(parent = '') {
  const name = await ask('New folder');
  if (!name) return;
  try {
    const p = joinPath(parent, name);
    await api('POST', '/api/folder', { path: p });
    S.openFolders.add(p);
    if (parent) S.openFolders.add(parent);
    store.set('openFolders', [...S.openFolders]);
    await loadTree();
  } catch (e) { toast(e.message); }
}
$('#btn-new').onclick = () => { setVaultOpen(true); newNote(); };
$('#btn-new-folder').onclick = () => { setVaultOpen(true); newFolder(S.path ? dirname(S.path) : ''); };
// The "Vault" row: shows or hides the whole tree (remembered on this device); the last button closes every folder.
function setVaultOpen(open) {
  el.treePane.classList.toggle('collapsed', !open);
  $('#vault-toggle').setAttribute('aria-expanded', String(open));
  store.set('vaultOpen', open);
}
$('#vault-toggle').onclick = () => setVaultOpen(el.treePane.classList.contains('collapsed'));
// Collapse every folder, or when they're all collapsed already, expand every one.
function allFolders() {
  const out = new Set(S.folders || []);
  for (const f of S.files || []) for (let d = dirname(f.path); d; d = dirname(d)) out.add(d);
  return [...out];
}
function toggleAllFolders(open = !S.openFolders.size) {
  S.openFolders = new Set(open ? allFolders() : []);
  store.set('openFolders', [...S.openFolders]);
  renderTree();
}
function renderCollapseBtn() {
  const b = $('#btn-collapse-all'), expand = !S.openFolders.size;
  b.title = b.ariaLabel = expand ? 'Expand all folders' : 'Collapse all folders';
  b.classList.toggle('expand', expand);
}
$('#btn-collapse-all').onclick = () => toggleAllFolders();
setVaultOpen(store.get('vaultOpen', true) !== false);

// rename via the title field
async function commitTitle() {
  if (S.mode !== 'note' || !S.path) return;
  const name = el.title.value.trim();
  if (!name || name === basename(S.path)) { el.title.value = basename(S.path); sizeTitle(); return; }
  if (/[/\\]/.test(name)) { toast('Names cannot contain / or \\'); el.title.value = basename(S.path); sizeTitle(); return; }
  await movePath(S.path, joinPath(dirname(S.path), name + '.md'));
}
el.title.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); el.title.blur(); }
  if (e.key === 'Escape') { el.title.value = S.path ? basename(S.path) : ''; sizeTitle(); el.title.blur(); }
});
el.title.addEventListener('blur', commitTitle);

// ⋯: things to do with the open note, and only that (A to Z). Renaming is the name box, syncing the
// sync status, themes and templates live in Settings.
$('#btn-more').onclick = (e) => {
  if (S.mode !== 'note') return;
  showMenu(e.currentTarget, [
    { label: 'Apply template…', expand: (b) => expandTemplatePicker(b) },
    { label: 'Attach file…', run: () => pickAttachment() },
    { label: 'Attachments…', run: () => openAttachments() },
    { label: 'Calendar…', feature: 'calendar', run: () => openCalendar({ note: S.path }) },
    { label: 'Deleted tasks…', run: () => openDeleted({ path: S.path }) },
    { label: 'History…', run: () => openHistory() },
    { label: 'Properties…', run: () => openProps() },
    { label: 'Share…', demoOff: true, feature: 'publicLinks', run: () => openShare(S.path, false) },
    isBoardNote(el.editor.value) ? { label: 'Show as text', run: () => setBoardNote(false) } : { label: 'Show as board', feature: 'kanban', run: () => setBoardNote(true) },
    { label: 'Sort tasks…', run: () => setTimeout(openSortPicker) },
    { label: 'Move to trash', danger: true, run: () => trashPath(S.path, false) },
  ]);
};
$('#btn-help').onclick = (e) => showMenu(e.currentTarget, [
  { label: 'Help', run: () => openHelp() },
  { label: 'Keybindings', run: () => openKeys() },
]);

// ---------------------------------------------------------------- search
const runSearch = debounce(async () => {
  const q = el.search.value.trim();
  if (!q) { el.results.hidden = true; el.treePane.hidden = false; return; }
  const ql = q.toLowerCase();
  const byName = S.files.filter((f) => !isTemplate(f.path) && f.path.toLowerCase().includes(ql)).slice(0, 10);
  let byText = [];
  try { byText = await api('GET', `/api/search?q=${enc(q)}`); } catch {}
  const seen = new Set(byName.map((f) => f.path));
  const items = [
    ...byName.map((f) => ({ path: f.path, snippet: dirname(f.path) ? esc(dirname(f.path)) : '' })),
    ...byText.filter((r) => !seen.has(r.path) && !isTemplate(r.path)).map((r) => ({ path: r.path, snippet: esc(r.snippet).replace(/&lt;(\/?)mark&gt;/g, '<$1mark>') })),
  ];
  el.results.innerHTML = items.length
    ? items.map((r) => `<div class="sr-item" data-path="${esc(r.path)}"><div class="p">${esc(basename(r.path))}</div><div class="s">${r.snippet}</div></div>`).join('')
    : '<p class="note" style="padding:8px">No matches</p>';
  el.results.hidden = false;
  el.treePane.hidden = true;
}, 150);
el.search.addEventListener('input', runSearch);
el.search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { el.search.value = ''; runSearch(); el.search.blur(); }
  if (e.key === 'Enter') el.results.querySelector('.sr-item')?.click();
});
// A result opens its note at the first place the search appears.
el.results.addEventListener('click', (e) => { const r = e.target.closest('.sr-item'); if (r) open(r.dataset.path, { find: el.search.value.trim() }); });

// ---------------------------------------------------------------- quick switcher
const sw = { dlg: $('#dlg-switcher'), input: $('#switcher-input'), list: $('#switcher-list'), items: [], sel: 0 };
function fuzzy(q, s) {
  q = q.toLowerCase(); s = s.toLowerCase();
  let score = 0, j = 0, streak = 0;
  for (let i = 0; i < s.length && j < q.length; i++) {
    if (s[i] === q[j]) { j++; streak++; score += streak * 2 + (i === 0 || '/ -_'.includes(s[i - 1]) ? 5 : 0); } else streak = 0;
  }
  return j === q.length ? score - s.length * 0.05 : -1;
}
/** Notes for the quick switcher: fuzzy by name (then path), recent first when nothing is typed, and "Create". */
function noteItems(q, { create = true, prefix = '' } = {}) {
  const files = S.files.filter((f) => !isTemplate(f.path));
  const list = (q
    ? files.map((f) => ({ f, s: fuzzy(q, basename(f.path)) * 2 + Math.max(0, fuzzy(q, f.path)) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.f)
    : [...files].sort((a, b) => b.mtime - a.mtime)).slice(0, 50);
  const items = list.map((f) => ({ label: prefix + basename(f.path), detail: dirname(f.path), run: () => open(f.path) }));
  if (create && q && !files.some((f) => basename(f.path).toLowerCase() === q.toLowerCase())) items.push({ label: `Create “${q}”`, run: () => newNote('', q) });
  return items;
}
/** The picker dialog: a search box over a list of { label, detail, hint, run } from `source(query)`. */
function openPicker(source, placeholder) {
  sw.source = source;
  sw.input.placeholder = placeholder;
  sw.input.value = ''; sw.sel = 0;
  renderSwitcher();
  if (!sw.dlg.open) sw.dlg.showModal();
  sw.input.focus();
}
function renderSwitcher() {
  sw.items = sw.source(sw.input.value.trim());
  sw.sel = Math.min(sw.sel, Math.max(0, sw.items.length - 1));
  sw.list.innerHTML = sw.items.length ? sw.items.map((it, i) => `<li data-i="${i}" class="${i === sw.sel ? 'sel' : ''}"><span class="txt"><span class="lbl">${esc(it.label)}</span>` +
    (it.detail ? `<span class="dir">${esc(it.detail)}</span>` : '') + '</span>' + (it.hint ? `<span class="hint">${kbdHtml(it.hint)}</span>` : '') + '</li>').join('')
    : '<li class="none">No matches</li>';
}
function openSwitcher() { openPicker((q) => noteItems(q), 'Jump to note…'); }
function pickSwitcher(i) {
  const it = sw.items[i];
  if (!it) return;
  if (!it.keep) sw.dlg.close();
  if (it.recent) rememberCommand(it.recent);
  it.run();
}
sw.input.addEventListener('input', () => { sw.sel = 0; renderSwitcher(); });
sw.input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = sw.items.length;
    sw.sel = (sw.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % Math.max(1, n);
    [...sw.list.children].forEach((li, i) => li.classList.toggle('sel', i === sw.sel));
    sw.list.children[sw.sel]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') { e.preventDefault(); pickSwitcher(sw.sel); }
});
sw.list.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) pickSwitcher(+li.dataset.i); });
sw.dlg.addEventListener('click', (e) => { if (e.target === sw.dlg) sw.dlg.close(); });

// ---- command palette (Ctrl+Shift+P or F1): everything you can do, by name, plus notes to open
const recentCommands = () => store.get('recentCommands', []);
function rememberCommand(id) { store.set('recentCommands', [id, ...recentCommands().filter((x) => x !== id)].slice(0, 8)); }
function commands() {
  const note = S.mode === 'note';
  const view = (v) => () => { S.view = v; store.set('view', v); applyView(); };
  const list = [
    { id: 'goto', label: 'Go to note…', hint: 'Ctrl+P', run: () => setTimeout(openSwitcher) },
    { id: 'new-note', label: 'New note', hint: 'Ctrl+N', run: () => newNote() },
    { id: 'new-folder', label: 'New folder', run: () => newFolder(S.path ? dirname(S.path) : '') },
    { id: 'search', label: 'Search in all notes', hint: 'Ctrl+Shift+F', run: () => { if (mobile.matches) el.app.classList.add('sidebar-open'); el.search.focus(); } },
    ...(note ? [
      { id: 'note-rename', label: 'Note: Rename', run: () => { el.title.focus(); el.title.select(); } },
      { id: 'note-move', label: 'Note: Move to folder…', run: () => moveToFolder(S.path) },
      { id: 'note-template', label: 'Note: Apply template…', run: () => setTimeout(() => openPicker(templateItems, 'Apply template…')) },
      { id: 'note-props', label: 'Note: Properties…', run: () => openProps() },
      { id: 'note-attach', label: 'Note: Attach file…', run: () => pickAttachment() },
      ...Object.entries(SORT_KEYS).map(([k, name]) => ({ id: 'note-sort-' + k, label: `Note: Sort tasks by ${name.toLowerCase()}`, run: () => sortNote([k]) })),
      { id: 'note-history', label: 'Note: History…', run: () => openHistory() },
      { id: 'note-share', label: 'Note: Share…', demoOff: true, feature: 'publicLinks', run: () => openShare(S.path, false) },
      { id: 'note-deleted', label: 'Note: Deleted tasks…', run: () => openDeleted({ path: S.path }) },
      { id: 'note-link', label: 'Note: Copy link to this note', run: () => copyText(`[[${basename(S.path)}]]`, 'Link copied') },
      { id: 'note-reveal', label: 'Note: Show in the sidebar', run: () => revealInTree(S.path) },
      { id: 'note-close', label: 'Note: Close', run: () => closeNote() },
      { id: 'note-trash', label: 'Note: Move to trash', danger: true, run: () => trashPath(S.path, false) },
    ] : []),
    { id: 'view-source', label: 'View: Source', hint: 'Ctrl+E', run: view('edit') },
    ...(mobile.matches ? [] : [{ id: 'view-split', label: 'View: Split', hint: 'Ctrl+E', run: view('split') }]),
    { id: 'view-preview', label: 'View: Preview', hint: 'Ctrl+E', run: view('read') },
    { id: 'view-sidebar', label: 'View: Show or hide the sidebar', hint: 'Ctrl+\\', run: () => toggleSidebar() },
    { id: 'view-collapse', label: 'View: Collapse all folders', run: () => toggleAllFolders(false) },
    { id: 'view-expand', label: 'View: Expand all folders', run: () => toggleAllFolders(true) },
    { id: 'editor-vim', feature: 'vim', label: `Editor: ${S.vim ? 'Turn off' : 'Turn on'} Vim mode`, run: () => { setVim(!S.vim); toast(`Vim mode ${S.vim ? 'on' : 'off'}`); } },
    { id: 'editor-wide', label: `Editor: ${S.wide ? 'Centred' : 'Wide'} notes`, run: () => setWide(!S.wide) },
    { id: 'editor-lines', label: `Editor: ${S.lineNumbers ? 'Hide' : 'Show'} line numbers`, run: () => setLineNumbers(!S.lineNumbers) },
    ...(note ? [
      { id: 'fold-here', label: 'Editor: Fold or unfold the section at the cursor', hint: 'Ctrl+Shift+[', run: () => { el.editor.focus(); folds.atCaret(); } },
      { id: 'fold-all', label: 'Editor: Fold all headings', run: () => folds.all(true) },
      { id: 'unfold-all', label: 'Editor: Unfold all headings', run: () => folds.all(false) },
    ] : []),
    { id: 'editor-zen', label: `Editor: ${S.zen ? 'Leave' : 'Enter'} zen mode`, hint: 'Ctrl+Shift+Enter', run: () => setZen(!S.zen) },
    { id: 'sync-now', label: 'Sync: Sync now', run: () => runSync({ manual: true }) },
    ...(S.config?.accounts || []).filter((a) => a.id).map((a) => ({ id: 'sync-log-' + a.id, label: `Sync: History of ${a.name}…`, run: () => openSyncLog(a.id, a.name) })),
    { id: 'trash', label: 'Trash…', run: () => openTrash() },
    { id: 'calendar', feature: 'calendar', label: 'Calendar…', detail: 'tasks by due date, across all notes', run: () => openCalendar({ note: null }) },
    { id: 'deleted-all', label: 'Deleted tasks (all notes)…', run: () => openSettings('deleted') },
    ...Object.entries(SECTIONS).filter(([k]) => sectionVisible(k)).map(([k, name]) => ({ id: 'set-' + k, label: `Settings: ${name}`, run: () => openSettings(k) })),
    ...allThemes().map(([id, name]) => ({ id: 'theme-' + id, label: `Theme: ${name}`, run: () => { window.tickmarkTheme?.set(id); toast(`Theme: ${name}`); } })),
    { id: 'help', label: 'Help', run: () => openHelp() },
    { id: 'keys', label: 'Keybindings', hint: 'Ctrl+/', run: () => openKeys() },
    ...(isMulti() ? [{ id: 'sign-out', label: 'Sign out', run: () => signOut() }] : []),
  ];
  // A–Z, destructive commands last (same rule as the menus)
  return list.filter((c) => !(c.demoOff && S.me?.demo) && (!c.feature || feat(c.feature))).sort((a, b) => (!!a.danger - !!b.danger) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}
function commandItems(q) {
  const all = commands().map((c) => ({ ...c, recent: c.id }));
  if (!q) {
    const recent = recentCommands().map((id) => all.find((c) => c.id === id)).filter(Boolean);
    return [...recent.map((c) => ({ ...c, detail: 'recent' })), ...all.filter((c) => !recent.includes(c))];
  }
  const hits = all.map((c) => ({ c, s: fuzzy(q, c.label) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.c);
  return [...hits, ...noteItems(q, { create: false, prefix: 'Open: ' }).slice(0, 8)];
}
function openPalette() { openPicker(commandItems, 'Type a command, or a note to open…'); }
function templateItems(q) {
  const list = templates().filter((f) => !q || templateName(f.path).toLowerCase().includes(q.toLowerCase()));
  return list.length ? list.map((f) => ({ label: templateName(f.path), run: () => applyTemplate(f.path) })) : [];
}
async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { toast(text); }
}
function revealInTree(path) {
  const parts = dirname(path).split('/').filter(Boolean);
  parts.forEach((_, i) => S.openFolders.add(parts.slice(0, i + 1).join('/')));
  store.set('openFolders', [...S.openFolders]);
  el.search.value = ''; el.results.hidden = true; el.treePane.hidden = false;
  renderTree();
  if (mobile.matches) el.app.classList.add('sidebar-open');
  else if (el.app.classList.contains('no-sidebar')) toggleSidebar();
  el.tree.querySelector(`.t-row[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------- sync
function relTime(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}
function renderSync() {
  renderSyncButton();
  // The bottom bar's copy (desktop, sidebar hidden: see style.css) shows the same.
  const mini = $('#wc-sync');
  mini.className = el.sync.className;
  mini.querySelector('.label').textContent = el.sync.querySelector('.label').textContent;
  mini.title = el.sync.title;
}
function renderSyncButton() {
  const b = el.sync, st = S.sync;
  b.className = 'sync-btn';
  const label = b.querySelector('.label');
  if (S.me?.demo) { label.textContent = 'Demo: sync is off'; b.title = 'CalDAV sync is turned off in this demo. Your notes here are a private sandbox, wiped after a while unused.'; return; }
  if (!syncConfigured()) { label.textContent = 'Set up CalDAV sync'; b.title = 'Connect a CalDAV task list'; return; }
  if (st.state === 'syncing') { b.classList.add('syncing'); label.textContent = 'Syncing…'; return; }
  // The server checks every minute or so that the CalDAV servers answer (see SyncEngine.ping).
  if (st.reach && !st.reach.ok) {
    b.classList.add('error', 'unreachable');
    const d = st.reach.down || [];
    label.textContent = d.length === 1 && S.config?.accounts?.length > 1 ? `${d[0].name} unreachable` : 'CalDAV unreachable';
    b.title = `Can't reach ${d.length > 1 ? 'these CalDAV servers' : 'the CalDAV server'} (checked ${relTime(st.reach.at)}):\n` +
      d.map((x) => `${x.name}: ${x.error}`).join('\n') + '\n\nYour notes are fine; tasks sync again once it answers. Click to try now.';
    return;
  }
  if (st.state === 'error') { b.classList.add('error'); label.textContent = 'Sync problem'; b.title = (st.lastError ? st.lastError + '\n\n' : '') + nextSyncText(); return; }
  b.classList.add('ok');
  label.textContent = st.lastRun ? `Synced ${relTime(st.lastRun)}` : 'Ready to sync';
  const r = st.lastResult;
  const line = (x) => `${x.created} created, ${x.pushed} sent, ${x.pulled} received, ${x.imported} imported, ${x.deletedRemote + x.deletedLocal} deleted`;
  b.title = r ? (r.accounts?.length > 1 ? 'Last sync:\n' + r.accounts.map((a) => `${a.name}: ${a.error || line(a)}`).join('\n') : `Last sync: ${line(r)}`) +
    (r.errors?.length ? `\n${r.errors.length} error(s):\n${r.errors.join('\n')}` : '') : 'Sync now';
  b.title += '\n\n' + nextSyncText();
}
el.sync.addEventListener('mouseenter', renderSync); // so the countdown is current when the tooltip shows
$('#wc-sync').addEventListener('mouseenter', renderSync);
$('#wc-sync').onclick = (e) => el.sync.onclick(e);
setInterval(renderSync, 30000);

async function runSync({ manual = false, force = false, release = null } = {}) {
  if (!syncConfigured()) { if (manual) openSettings(); return; }
  if (S.sync.state === 'syncing' && !manual) return;
  // Background syncs wait until you pause typing, so a task isn't sent (and given its block id)
  // while you're still writing it.
  const typing = Date.now() - (S.lastInputAt || 0);
  if (!manual && typing < TYPING_PAUSE) { scheduleSync(TYPING_PAUSE - typing + 250); return; }
  S.lastSyncAt = Date.now();
  await flushSave();
  let r;
  try { r = await api('POST', '/api/sync', { force, ...(release ? { release } : {}), ...(manual ? {} : { background: true }) }); } catch (e) {
    if (manual) toast(e.status ? e.message : 'Offline, so sync will run when the server is reachable');
    return;
  }
  if (!r.ok) {
    if (r.needsForce) toast(r.error, { label: 'Sync anyway', run: () => runSync({ manual: true, force: true }) });
    else if (manual) toast(r.error);
  } else if (manual && !trashedCount(r.result) && !r.result.imported) { // new and deleted tasks get their own notice
    const x = r.result;
    const n = x.created + x.pushed + x.pulled + x.imported + x.deletedLocal + x.deletedRemote;
    toast(n ? `Synced: ${x.created + x.pushed} sent, ${x.pulled + x.imported} received${x.deletedLocal + x.deletedRemote ? `, ${x.deletedLocal + x.deletedRemote} deleted` : ''}` : 'Everything is up to date');
  }
  if (r.ok && r.result.errors?.length) toast(`${r.result.errors.length} task(s) failed to sync. Hover the sync status for details.`);
}
const scheduleSync = (() => { let t; return (ms = 3000) => { clearTimeout(t); t = setTimeout(() => runSync(), ms); }; })();

el.sync.onclick = (e) => {
  if (S.me?.demo) return toast('CalDAV sync is off in the demo');
  if (!syncConfigured()) return openSettings();
  if (S.sync.state === 'error') {
    return showMenu(e.currentTarget, [
      { label: 'Settings…', run: openSettings },
      { label: 'Show error', run: () => alert(S.sync.lastError) },
      { label: 'Try again', run: () => runSync({ manual: true }) },
      ...(S.sync.needsForce ? [{ label: 'Sync anyway', danger: true, run: () => runSync({ manual: true, force: true }) }] : []),
    ]);
  }
  runSync({ manual: true });
};

let syncInterval = null;
function setupSyncTimer() {
  clearInterval(syncInterval);
  // The server's own timer keeps everything in sync and the app hears about changes at once, so the
  // app only runs a timer of its own when the server's is off.
  const mins = (S.config?.serverSyncMinutes ?? 0) > 0 ? 0 : (S.config?.clientSyncMinutes ?? 5);
  S.nextTimerAt = mins > 0 ? Date.now() + mins * 60000 : null;
  if (mins > 0) syncInterval = setInterval(() => {
    S.nextTimerAt = Date.now() + mins * 60000;
    if (document.visibilityState === 'visible') runSync();
  }, mins * 60000);
}
/** "Next sync in about 3 min", for the sync button's tooltip. */
function nextSyncText() {
  const server = S.config?.serverSyncMinutes ?? 0;
  if (!S.nextTimerAt && server > 0) return `The server syncs every ${server} min and changes show here as they happen; it also syncs after you save.`;
  if (!S.nextTimerAt) return 'Automatic sync while open is off (Settings → CalDAV accounts); it still syncs after you save.';
  const s = Math.max(0, (S.nextTimerAt - Date.now()) / 1000);
  const when = s < 60 ? 'in under a minute' : `in about ${Math.round(s / 60)} min`;
  return `Next sync ${when}, and after you save.`;
}

// ---------------------------------------------------------------- settings
const form = $('#settings-form');
const accountsEl = $('#accounts');
const field = (box, f) => box.querySelector(`[data-f="${f}"]`);

function addAccountBox(a = {}) {
  const box = $('#tpl-account').content.firstElementChild.cloneNode(true);
  box.dataset.id = a.id || '';
  const first = !accountsEl.children.length;
  field(box, 'name').value = a.name || '';
  field(box, 'url').value = a.url || '';
  field(box, 'username').value = a.username || '';
  field(box, 'password').placeholder = a.hasPassword ? '•••••• (unchanged)' : '';
  field(box, 'calendarUrl').innerHTML = a.calendarUrl
    ? `<option value="${esc(a.calendarUrl)}">${esc(a.calendarName || a.calendarUrl)}</option>`
    : '<option value="">— find calendars first —</option>';
  field(box, 'eventsUrl').innerHTML = '<option value="">None</option>' + (a.eventsUrl ? `<option value="${esc(a.eventsUrl)}" selected>${esc(a.eventsName || a.eventsUrl)}</option>` : '');
  // New accounts after the first get no default tags, so they never steal #task from the first one.
  field(box, 'itemTags').value = (a.itemTags || (first ? ['task'] : [])).join(', ');
  field(box, 'sectionTags').value = (a.sectionTags || (first ? ['sync'] : [])).join(', ');
  field(box, 'inboxFile').value = a.inboxFile || (first ? 'Inbox.md' : '');
  field(box, 'inboxFile').placeholder = first ? 'Inbox.md' : 'Inbox (name).md';
  field(box, 'newOnly').checked = !!a.newOnly;
  field(box, 'eventsNewOnly').checked = !!a.eventsNewOnly;
  // Event colour: a colour input always has a value, so "use the theme's" is kept as data-unset.
  evSwatches(field(box, 'eventsColor'), a.eventsColor || '');
  box.querySelector('[data-act="discover"]').onclick = () => discover(box);
  const hist = box.querySelector('[data-act="history"]');
  hist.hidden = !a.id;
  hist.onclick = () => openSyncLog(a.id, field(box, 'name').value || a.name);
  field(box, 'calendarUrl').addEventListener('change', (e) => {
    if (e.target.value === NEW_LIST) newTaskList(box); else e.target.dataset.last = e.target.value;
  });
  box.querySelector('[data-act="remove"]').onclick = async () => {
    if (box.dataset.id && !(await confirmDlg(`Remove “${field(box, 'name').value || 'this account'}”? Its tasks stay in your notes and on the server; they just stop syncing.`, { ok: 'Remove', danger: true }))) return;
    box.remove();
  };
  accountsEl.append(box);
  return box;
}
// Event colour: one click on a swatch picks it (the browser's own colour dialog has no Done button,
// so it's only behind "Custom…"). The picked one has a ring; the value rides on data-value until Save.
const EV_COLORS = [['#d83a3a', 'Red'], ['#e07b22', 'Orange'], ['#c9a227', 'Yellow'], ['#3a9d5d', 'Green'], ['#2b9aa0', 'Teal'], ['#3a6fd8', 'Blue'], ['#7a4fd8', 'Purple'], ['#d0458f', 'Pink']];
function evSwatches(wrap, value) {
  const custom = value && !EV_COLORS.some(([c]) => c === value);
  wrap.innerHTML = `<button type="button" class="ev-sw theme" data-c="" role="radio" title="Theme colour" aria-label="Theme colour"></button>` +
    EV_COLORS.map(([c, n]) => `<button type="button" class="ev-sw" data-c="${c}" role="radio" title="${n}" aria-label="${n}" style="--sw: ${c}"></button>`).join('') +
    `<label class="ev-sw custom" title="Custom colour…"${custom ? ` style="--sw: ${esc(value)}"` : ''}><input type="color" value="${custom ? esc(value) : '#888888'}" aria-label="Custom colour"><span>${custom ? '' : '+'}</span></label>`;
  const pick = (c) => {
    wrap.dataset.value = c;
    wrap.querySelectorAll('.ev-sw').forEach((b) => {
      const on = b.classList.contains('custom') ? !!c && !EV_COLORS.some(([x]) => x === c) : b.dataset.c === c;
      b.classList.toggle('on', on);
      if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', on);
    });
  };
  wrap.onclick = (e) => { const b = e.target.closest('button.ev-sw'); if (b) pick(b.dataset.c); };
  const input = wrap.querySelector('.custom input');
  input.addEventListener('input', () => { const l = input.closest('.custom'); l.style.setProperty('--sw', input.value); l.querySelector('span').textContent = ''; pick(input.value); });
  pick(value);
}
$('#btn-add-account').onclick = () => {
  const box = addAccountBox({ name: '' });
  field(box, 'name').focus();
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};

const NEW_LIST = '__new__';
/** "+ New task list…" in the Task list menu: name it, create it on the server, and pick it. */
async function newTaskList(box) {
  const sel = field(box, 'calendarUrl'), msg = field(box, 'msg');
  const back = () => { sel.value = sel.dataset.last || ''; };
  const name = await ask('Name of the new task list', 'Tickmark');
  if (!name?.trim()) return back();
  msg.className = 'note';
  msg.textContent = `Creating “${name.trim()}”…`;
  try {
    const c = await api('POST', '/api/caldav/calendars', {
      accountId: box.dataset.id || undefined, name: name.trim(),
      url: field(box, 'url').value.trim(), username: field(box, 'username').value.trim(), password: field(box, 'password').value,
    });
    const opt = new Option(c.name, c.url);
    sel.insertBefore(opt, sel.querySelector(`option[value="${NEW_LIST}"]`));
    sel.value = c.url;
    sel.dataset.last = c.url;
    if (!field(box, 'name').value.trim()) field(box, 'name').value = c.name;
    msg.textContent = `Created “${c.name}”. Save to start syncing with it.`;
  } catch (e) { back(); msg.textContent = e.message; msg.className = 'note err'; }
}

async function discover(box) {
  const msg = field(box, 'msg');
  msg.className = 'note';
  msg.textContent = 'Looking for task lists…';
  try {
    const who = {
      accountId: box.dataset.id || undefined,
      url: field(box, 'url').value.trim(), username: field(box, 'username').value.trim(), password: field(box, 'password').value,
    };
    const [{ calendars }, evs] = await Promise.all([api('POST', '/api/caldav/discover', who), api('POST', '/api/caldav/discover', { ...who, kind: 'VEVENT' }).catch(() => ({ calendars: [] }))]);
    const es = field(box, 'eventsUrl'), ecur = es.value;
    es.innerHTML = '<option value="">None</option>' + evs.calendars.map((c) => `<option value="${esc(c.url)}"${c.url === ecur ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
    if (!calendars.length) { msg.textContent = 'No calendars that support tasks (VTODO) were found at that URL.'; msg.className = 'note err'; return; }
    const sel = field(box, 'calendarUrl');
    const cur = sel.value;
    sel.innerHTML = calendars.map((c) => `<option value="${esc(c.url)}"${c.url === cur ? ' selected' : ''}>${esc(c.name)}</option>`).join('') +
      `<option value="${NEW_LIST}">+ New task list…</option>`;
    sel.dataset.last = sel.value;
    if (!field(box, 'name').value.trim()) field(box, 'name').value = sel.selectedOptions[0]?.textContent || '';
    msg.textContent = `Found ${calendars.length} task list${calendars.length === 1 ? '' : 's'}.`;
  } catch (e) { msg.textContent = e.message; msg.className = 'note err'; }
}

// The settings pane: a menu of sections. CalDAV accounts and Sync share one form and Save button;
// the others act immediately (account, users) or have their own Save (single sign-on).
const SECTIONS = {
  about: 'About', account: 'Account', api: 'API', appearance: 'Appearance', attachments: 'Attachments', backup: 'Backup', caldav: 'CalDAV accounts', deleted: 'Deleted tasks', editor: 'Editor',
  features: 'Features', shares: 'Public links', sso: 'Single sign-on', tasks: 'Tasks', templates: 'Templates', users: 'Users',
};
const setDlg = $('#dlg-settings');

// ---- Settings → Features: Tickmark's core (notes, CalDAV task sync, sign-in) is always there; the
// add-ons below can each be switched on or off, per person. The server refuses a switched-off
// add-on's endpoints too (see featureOn in server/index.js).
/** Is add-on `f` on? (On until the server says otherwise, so nothing flickers away while loading.) */
function feat(f) { return S.config?.features?.[f] !== false && !S.config?.featureNeeds?.[f]; } // off, or can't work here yet
const FEATURE_INFO = [
  ['calendar', 'Calendar', 'A month grid of your dated tasks and your calendars\' events, in the sidebar.'],
  ['kanban', 'Kanban boards', 'Checklists as boards: ![[Note|kanban]] embeds and notes with kanban: true. Off, they show as ordinary lists.'],
  ['vim', 'Vim mode', 'The Vim option in Settings → Editor.'],
  ['themes', 'Theme editor and custom CSS', 'Make your own themes, and style the app with your own CSS (Settings → Appearance).'],
  ['api', 'REST API', 'Personal tokens and /api/v1, for scripts (Settings → API).'],
  ['collab', 'Live collaboration', 'See each other\'s cursors when a note is open in more than one place, and let guests edit through public links.'],
  ['publicLinks', 'Public links', 'Share a note or folder at a public address (needs a domain for this server). Off, every link stops working.'],
];
function renderFeatures() {
  // An add-on that can't work on this server yet (see featureNeeds in server/index.js) is greyed out,
  // with what it needs; it becomes selectable as soon as that's set up.
  const needs = S.config?.featureNeeds || {};
  $('#features-list').innerHTML = FEATURE_INFO.map(([id, name, note]) =>
    `<label class="check${needs[id] ? ' unmet' : ''}"><input type="checkbox" data-feature="${id}"${feat(id) && !needs[id] ? ' checked' : ''}${needs[id] ? ' disabled' : ''}><span><span class="check-title">${esc(name)}</span>` +
    `<span class="note">${esc(note)}</span>${needs[id] ? `<span class="note warn-note">Needs setting up first: ${esc(needs[id])}</span>` : ''}</span></label>`).join('');
}
$('#features-list').addEventListener('change', async (e) => {
  const f = e.target.dataset.feature;
  if (!f) return;
  try {
    S.config = await api('PUT', '/api/config', { features: { [f]: e.target.checked } });
    store.set('config', S.config);
    applyFeatures();
    toast(`${FEATURE_INFO.find((x) => x[0] === f)[1]} ${e.target.checked ? 'on' : 'off'}`);
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
});
/** Show or hide what each add-on adds to the app, after loading or changing the switches. */
function applyFeatures() {
  $('#btn-calendar').hidden = !feat('calendar');
  if (!feat('calendar') && S.mode === 'calendar') closeNote();
  if (!feat('vim') && S.vim) { S.vim = false; vim.disable(); $('#vim-mode').hidden = true; } // the saved choice stays for when it's back
  else if (feat('vim') && !S.vim && S.config?.prefs?.vim) { S.vim = true; vim.enable(); }
  $('.css-card').hidden = !feat('themes');
  if (S.mode === 'note') schedulePreview(); // boards ↔ lists
  if (setDlg.open) { renderThemes(); setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => (b.hidden = !sectionVisible(b.dataset.sec))); }
}
const isMulti = () => S.me?.mode === 'multi' && !!S.me.user;
const isAdmin = () => isMulti() && !!S.me.user.admin;

const DEMO_HIDDEN = new Set(['caldav', 'users', 'sso', 'shares', 'account', 'api', 'backup']);
function sectionVisible(sec) {
  if (S.me?.demo && DEMO_HIDDEN.has(sec)) return false; // the demo server refuses these anyway
  if (sec === 'account') return isMulti() && !!S.me.user.hasPassword; // nothing to manage without a password
  if (sec === 'users' || sec === 'sso') return !isMulti() || isAdmin(); // single-user: offers turning sign-in on
  if (sec === 'api') return feat('api');
  if (sec === 'shares') return feat('publicLinks') || isAdmin(); // admins still see everyone's links
  return true;
}

function showSection(sec) {
  if (!SECTIONS[sec] || !sectionVisible(sec)) sec = S.me?.demo ? 'appearance' : 'caldav';
  S.settingsSection = sec;
  $('#set-title').textContent = SECTIONS[sec];
  setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => {
    b.hidden = !sectionVisible(b.dataset.sec);
    b.classList.toggle('active', b.dataset.sec === sec);
    b.setAttribute('aria-current', b.dataset.sec === sec ? 'page' : 'false');
  });
  form.hidden = sec !== 'caldav';
  form.querySelectorAll(':scope > section').forEach((x) => (x.hidden = x.dataset.sec !== sec));
  setDlg.querySelectorAll('.set-main > [data-sec]').forEach((x) => (x.hidden = x.dataset.sec !== sec));
  if (sec === 'users') loadUsers();
  if (sec === 'sso') loadSso();
  if (sec === 'appearance') {
    renderThemes(); renderCssEditor(); renderBranding();
  }
  if (sec === 'shares') loadShares();
  if (sec === 'deleted') loadDeleted('set');
  if (sec === 'templates') renderTemplates();
  if (sec === 'about') loadAbout();
  if (sec === 'tasks') loadAboutTasks();
  if (sec === 'api') loadApi();
  if (sec === 'attachments') loadAttachments();
  if (sec === 'features') renderFeatures();
  if (sec === 'backup') $('#backup-server-box').hidden = isMulti() && !isAdmin(); // the whole server: admins, or the only user
  if (sec === 'editor') { $('#opt-vim').closest('label').hidden = !feat('vim'); $('#opt-vim').checked = S.vim; $('#opt-lines').checked = S.lineNumbers; $('#opt-zen').checked = S.zen; $('#opt-zero').checked = S.zeroCounts; $('#opt-wide').checked = S.wide; }
  $('#btn-logout').hidden = !isMulti();
  renderSubnav();
  setTimeout(renderSubnav, 400); // sections that load their content (Users, SSO…) may add or hide headings
}

// ---- Settings navigation as a tree: the open section lists its headings (and, for CalDAV, its
// accounts) underneath; picking another section folds this one away. Clicking one scrolls to it,
// and the one in view is marked as you scroll.
const sectionBody = (sec) => (sec === 'caldav' ? form : setDlg.querySelector(`.set-main > [data-sec="${sec}"]`));
const visibleIn = (x) => x.offsetParent !== null || x.getClientRects().length > 0;
function subnavTargets(sec) {
  const body = sectionBody(sec);
  if (!body) return [];
  const root = sec === 'caldav' ? body.querySelector('section[data-sec="caldav"]') : body;
  const out = [];
  for (const x of root.querySelectorAll('h4, .account')) {
    if (!visibleIn(x)) continue;
    if (x.matches('.account')) {
      const name = x.querySelector('[data-f="name"]')?.value.trim() || 'New account';
      out.push({ el: x, label: name, level: 1 });
    } else if (!x.closest('.account')) out.push({ el: x, label: x.textContent.trim(), level: +(x.dataset.navLevel || 1) });
  }
  return out;
}
function renderSubnav() {
  setDlg.querySelectorAll('.set-nav .set-sub').forEach((x) => x.remove());
  const sec = S.settingsSection;
  setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => {
    const has = !!sectionBody(b.dataset.sec)?.querySelector('h4, .account');
    b.classList.toggle('has-sub', has);
    if (has) b.setAttribute('aria-expanded', String(b.dataset.sec === sec)); else b.removeAttribute('aria-expanded');
  });
  const btn = setDlg.querySelector(`.set-nav [data-sec="${sec}"]`);
  const targets = subnavTargets(sec);
  if (!btn || !targets.length) return;
  const box = document.createElement('div');
  box.className = 'set-sub';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `${SECTIONS[sec]} sections`);
  for (const t of targets) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t.label;
    b.className = `lvl-${t.level}`;
    b.onclick = () => {
      t.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      t.el.classList.remove('flash'); void t.el.offsetWidth; t.el.classList.add('flash');
    };
    b._target = t.el;
    box.append(b);
  }
  btn.after(box);
  markSubnav();
}
function markSubnav() {
  const box = setDlg.querySelector('.set-nav .set-sub');
  const body = sectionBody(S.settingsSection);
  if (!box || !body) return;
  const top = body.getBoundingClientRect().top + 40;
  let cur = null;
  for (const b of box.children) if (b._target.getBoundingClientRect().top <= top) cur = b;
  // Scrolled to the very end: the last heading is the one being read, even if it can't reach the top.
  if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) cur = box.lastElementChild;
  for (const b of box.children) b.classList.toggle('here', b === cur);
}
setDlg.querySelectorAll('.set-body').forEach((x) => x.addEventListener('scroll', markSubnav, { passive: true }));
accountsEl.addEventListener('input', (e) => { if (e.target.dataset.f === 'name') renderSubnav(); });
new MutationObserver(() => { if (setDlg.open) renderSubnav(); }).observe(accountsEl, { childList: true });
$('#opt-vim').onchange = (e) => setVim(e.target.checked);
$('#opt-lines').onchange = (e) => setLineNumbers(e.target.checked);
$('#opt-zen').onchange = (e) => setZen(e.target.checked);
$('#opt-zero').onchange = (e) => setZeroCounts(e.target.checked);
$('#opt-wide').onchange = (e) => setWide(e.target.checked);

// ---- attachments lists: ⋯ → Attachments (the open note's files) and Settings → Attachments (unused ones)
let attachList = [];
const ATT_VIEWS = {
  note: { ul: '#attach-list', filter: (a) => a.usedIn.includes(S.path) },
  set: { ul: '#att-list', filter: (a) => !a.usedIn.length },
};
async function loadAttachments(view = 'set') {
  const ul = $(ATT_VIEWS[view].ul);
  try { attachList = await api('GET', '/api/attachments'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  renderAttachments(view);
}
function renderAttachments(view = 'set') {
  const v = ATT_VIEWS[view];
  const ul = $(v.ul);
  const q = view === 'set' ? $('#att-filter').value.trim().toLowerCase() : '';
  const mine = attachList.filter(v.filter);
  const list = mine.filter((a) => !q || a.name.toLowerCase().includes(q));
  const size = fmtSize(mine.reduce((n, a) => n + a.size, 0));
  if (view === 'set') {
    $('#att-summary').textContent = attachList.length
      ? (mine.length ? `${mine.length} unused file${mine.length > 1 ? 's' : ''}, ${size}` : 'Every attachment is used in a note.') + ` (${attachList.length} in all)`
      : '';
    $('#btn-att-clean').disabled = !mine.length;
  } else {
    $('#attach-scope').textContent = mine.length ? `${mine.length} file${mine.length > 1 ? 's' : ''} in ${basename(S.path)}, ${size}.` : '';
  }
  ul.dataset.view = view;
  const others = (a) => a.usedIn.filter((p) => p !== S.path);
  ul.innerHTML = list.length ? list.map((a) => `<li data-name="${esc(a.name)}">` +
    `<a class="att-thumb" href="${esc(a.url)}" target="_blank" rel="noopener">${a.image ? `<img src="${esc(a.url)}" alt="" loading="lazy">` : `<span>${esc((a.name.split('.').pop() || '?').slice(0, 4).toUpperCase())}</span>`}</a>` +
    `<span class="att-info"><b>${esc(a.name)}</b><span class="note">${fmtSize(a.size)} · ${relTime(a.modified)}` +
    (view === 'set' ? ' · <span class="att-unused">not used</span>'
      : others(a).length ? ` · also in ${others(a).map((p) => `<a href="#" data-open="${esc(p)}">${esc(basename(p))}</a>`).join(', ')}` : '') + '</span></span>' +
    `<button type="button" class="icon-btn" data-act="menu" aria-label="Actions for ${esc(a.name)}"><svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/></svg></button></li>`).join('')
    : `<li class="note">${view === 'set'
      ? (mine.length ? 'Nothing matches.' : 'No unused attachments.')
      : 'No attachments in this note yet. Paste or drop a file (a screenshot, a PDF) into it, or use Attach file below.'}</li>`;
}
function openAttachments() {
  if (S.mode !== 'note') return;
  $('#attach-title').textContent = `Attachments in ${basename(S.path)}`;
  $('#attach-list').innerHTML = '<li class="note">Loading…</li>';
  $('#attach-scope').textContent = '';
  const d = $('#dlg-attach');
  if (!d.open) d.showModal();
  loadAttachments('note');
}
$('#btn-attach-add').onclick = () => { $('#dlg-attach').close(); pickAttachment(); };
$('#att-filter').addEventListener('input', () => renderAttachments('set'));
function attachmentClick(e) {
  const ul = e.currentTarget, view = ul.dataset.view || 'set';
  const o = e.target.closest('[data-open]');
  if (o) { e.preventDefault(); ul.closest('dialog')?.close(); open(o.dataset.open); return; }
  const b = e.target.closest('[data-act="menu"]');
  if (!b) return;
  const a = attachList.find((x) => x.name === b.closest('li').dataset.name);
  showMenu(b, [
    { label: 'Copy link', run: () => copyText(`![${a.name.replace(/\.[^.]*$/, '')}](${a.url})`, 'Link copied: paste it into a note') },
    { label: 'Download', run: () => { const x = document.createElement('a'); x.href = a.url + '?download'; x.download = a.name; x.click(); } },
    { label: 'Open', run: () => window.open(a.url, '_blank', 'noopener') },
    { label: 'Rename…', run: async () => {
      const to = await ask('New name', a.name);
      if (!to || to === a.name) return;
      try {
        const r = await api('PUT', '/api/attachments', { from: a.name, to });
        toast(r.notes ? `Renamed; links in ${r.notes} note${r.notes > 1 ? 's' : ''} updated` : 'Renamed');
        loadAttachments(view); // notes that link to it are rewritten on the server, and an open one reloads
      } catch (err) { toast(err.message); }
    } },
    { label: 'Delete…', danger: true, run: async () => {
      if (!(await confirmDlg(`Delete ${a.name} for good?${a.usedIn.length ? `\n\nIt's still used in ${a.usedIn.length} note${a.usedIn.length > 1 ? 's' : ''} (${a.usedIn.map(basename).join(', ')}), which will show a broken link.` : ''}`, { ok: 'Delete', danger: true }))) return;
      try { await api('DELETE', `/api/attachments?name=${enc(a.name)}`); loadAttachments(view); } catch (err) { toast(err.message); }
    } },
  ]);
}
$('#att-list').addEventListener('click', attachmentClick);
$('#attach-list').addEventListener('click', attachmentClick);
$('#btn-att-clean').onclick = async () => {
  const unused = attachList.filter((a) => !a.usedIn.length);
  if (!unused.length || !(await confirmDlg(`Delete the ${unused.length} attachment${unused.length > 1 ? 's' : ''} no note uses (${fmtSize(unused.reduce((n, a) => n + a.size, 0))})? This can't be undone.`, { ok: 'Delete', danger: true }))) return;
  for (const a of unused) { try { await api('DELETE', `/api/attachments?name=${enc(a.name)}`); } catch (e) { toast(e.message); } }
  loadAttachments();
};

// ---- Settings → API: personal tokens, and a form to try each endpoint (with this session)
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
async function loadApi() {
  $('#api-base').textContent = location.origin + '/api/v1';
  const ul = $('#api-tokens');
  try {
    const list = await api('GET', '/api/tokens');
    ul.innerHTML = list.length ? list.map((t) => `<li data-id="${esc(t.id)}"><span class="who"><b>${esc(t.name)}</b> <span class="badge">${t.scope === 'read' ? 'read only' : 'read + change'}</span>` +
      ` <code class="note">${esc(t.hint)}</code><span class="note api-meta">made ${fmtDate(t.created)}` +
      `${t.lastUsed ? ` · used ${relTime(t.lastUsed)}` : ' · never used'}${t.expires ? ` · ${Date.parse(t.expires) < Date.now() ? 'expired' : 'expires ' + fmtDate(t.expires)}` : ''}</span></span>` +
      `<button type="button" class="btn danger" data-act="del">Delete</button></li>`).join('')
      : '<li class="note">No tokens yet.</li>';
  } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; }
  if (!apiTry.eps) {
    try { apiTry.eps = (await api('GET', '/api/v1')).endpoints; } catch (e) { $('#api-ep-summary').textContent = e.message; return; }
    $('#api-ep').innerHTML = apiTry.eps.map((e, i) => `<option value="${i}">${esc(e.method)} ${esc(e.path)}</option>`).join('');
    apiPick();
  }
}
$('#api-tokens').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act="del"]');
  if (!b) return;
  const li = b.closest('li');
  if (!(await confirmDlg(`Delete the token “${li.querySelector('b').textContent}”? Anything using it stops working.`, { ok: 'Delete', danger: true }))) return;
  try { await api('DELETE', `/api/tokens?id=${enc(li.dataset.id)}`); loadApi(); } catch (err) { toast(err.message); }
});
$('#btn-api-token').onclick = async () => {
  const name = $('#api-token-name').value.trim();
  if (!name) { $('#api-token-name').focus(); return toast('Give the token a name'); }
  try {
    const t = await api('POST', '/api/tokens', { name, scope: $('#api-token-scope').value, days: $('#api-token-days').value || null });
    $('#api-token-value').textContent = t.token;
    $('#api-token-new').hidden = false;
    $('#api-token-name').value = '';
    loadApi();
  } catch (e) { toast(e.message); }
};
$('#btn-api-copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#api-token-value').textContent); toast('Token copied'); }
  catch { getSelection().selectAllChildren($('#api-token-value')); toast('Press Ctrl+C to copy it'); }
};
const apiTry = { eps: null };
const apiEp = () => apiTry.eps?.[+$('#api-ep').value];
const API_EXAMPLES = { path: S.path || 'Inbox.md', text: 'Something to do #task', heading: 'Today', state: 'done', q: 'meeting', content: '# New note\n',
  due: localDate(new Date()), priority: 'high', recur: 'every month on the last day', notes: 'More about it', match: 'Something to do' };
function apiPick() {
  const ep = apiEp();
  if (!ep) return;
  $('#api-ep-summary').textContent = ep.summary;
  const params = Object.entries(ep.params || {});
  $('#api-params').innerHTML = params.map(([k, d]) => `<label>${esc(k)} <input data-p="${esc(k)}" placeholder="${esc(d)}" title="${esc(d)}" autocomplete="off" spellcheck="false"></label>`).join('');
  const p = $('#api-params').querySelector('[data-p="path"]');
  if (p) p.value = S.path || '';
  const body = ep.body ? Object.fromEntries(Object.entries(ep.body).filter(([, d]) => !/^Optional|^Or\b|^With line/.test(d)).map(([k]) => [k, API_EXAMPLES[k] ?? ''])) : null;
  $('#api-body-wrap').hidden = !ep.body;
  $('#api-body').value = body ? JSON.stringify(body, null, 2) : '';
  $('#api-body').title = ep.body ? Object.entries(ep.body).map(([k, d]) => `${k}: ${d}`).join('\n') : '';
  // Every field the endpoint takes, as buttons: a click adds it to the body with an example value
  // (the optional ones used to be only in a tooltip, easy to miss).
  const fields = $('#api-fields');
  fields.hidden = !ep.body;
  fields.querySelectorAll('button').forEach((b) => b.remove());
  for (const [k, d] of Object.entries(ep.body || {})) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = k; b.title = d; b.dataset.k = k;
    fields.append(b, ' ');
  }
  $('#api-result').hidden = true;
  $('#api-status').textContent = ep.scope === 'write' ? 'Changes your notes' : '';
  apiCurl();
}
function apiUrl() {
  const ep = apiEp();
  const q = new URLSearchParams();
  for (const x of $('#api-params').querySelectorAll('[data-p]')) if (x.value.trim()) q.set(x.dataset.p, x.value.trim());
  return ep.path + (q.size ? '?' + q : '');
}
function apiCurl() {
  const ep = apiEp();
  if (!ep) return;
  const quote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  let body = '';
  if (ep.body) { try { body = JSON.stringify(JSON.parse($('#api-body').value || '{}')); } catch { body = $('#api-body').value; } }
  $('#api-curl').value = `curl${ep.method === 'GET' ? '' : ' -X ' + ep.method} -H "Authorization: Bearer $TICKMARK_TOKEN"` +
    (ep.body ? ` -H 'Content-Type: application/json' -d ${quote(body)}` : '') + ` ${quote(location.origin + apiUrl())}`;
}
$('#api-ep').onchange = apiPick;
$('#api-fields').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-k]');
  if (!b) return;
  let body;
  try { body = JSON.parse($('#api-body').value || '{}'); } catch { return toast('The body isn\'t valid JSON yet'); }
  if (!(b.dataset.k in body)) body[b.dataset.k] = API_EXAMPLES[b.dataset.k] ?? '';
  $('#api-body').value = JSON.stringify(body, null, 2);
  apiCurl();
});
$('#api-params').addEventListener('input', apiCurl);
$('#api-body').addEventListener('input', apiCurl);
$('#btn-api-send').onclick = async () => {
  const ep = apiEp();
  if (!ep) return;
  let body;
  if (ep.body) { try { body = JSON.parse($('#api-body').value || '{}'); } catch { return toast("The body isn't valid JSON"); } }
  const st = $('#api-status'), out = $('#api-result');
  st.textContent = 'Sending…';
  const t0 = performance.now();
  try {
    const r = await fetch(apiUrl(), { method: ep.method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    let shown = txt;
    try { shown = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
    st.textContent = `${r.status} ${r.statusText || (r.ok ? 'OK' : '')} · ${Math.round(performance.now() - t0)} ms`;
    st.className = 'note ' + (r.ok ? 'ok' : 'err');
    out.textContent = shown.length > 200000 ? shown.slice(0, 200000) + '\n…' : shown;
    out.hidden = false;
  } catch (e) { st.textContent = e.message; st.className = 'note err'; }
};

// ---- Settings → About
async function loadAbout() {
  const dl = $('#about-list');
  let a;
  try { a = await api('GET', '/api/about'); } catch (e) { dl.innerHTML = `<dt class="note err">${esc(e.message)}</dt>`; return; }
  const dur = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const rows = [
    ['Tickmark', a.version],
    ['Server build', a.build],
    ['This app\'s build', BUILD === 'dev' ? 'dev (not served by Tickmark)' : BUILD + (BUILD === a.build ? ' (up to date)' : ' (reload to update)')],
    ...(a.node ? [['Running on', a.os ? `Node.js ${a.node} · ${a.os} (${a.arch})${a.docker ? ' · Docker' : ''}` : `Node.js ${a.node}`],
      ['Up since', `${new Date(a.startedAt).toLocaleString()} (${dur(a.uptime)})`]] : []),
    ['Sign-in', a.mode === 'demo' ? 'Off (demo: a private sandbox per visitor)' : a.mode === 'multi' ? `On${a.users != null ? `, ${plural(a.users, 'user')}` : ''}${a.sso ? ' · SSO' : ''}${a.passwordSignIn === false ? ' · no passwords' : ''}` : 'Off (single user)'],
    ['Public links', a.publicUrl ? 'Available' : 'Need a public URL (TICKMARK_PUBLIC_URL)'],
    ['Note history', a.history ? 'On (git)' : 'Off: git isn\'t installed on the server'],
    ['Your notes', `${plural(a.notes, 'note')} in ${plural(a.folders, 'folder')}`],
    ['CalDAV accounts', a.accounts ? String(a.accounts) : 'None set up'],
    ['This device', `${standalone ? 'Installed app' : 'Browser tab'} · ${navigator.serviceWorker?.controller ? 'works offline' : 'online only'}`],
    ...(a.update ? [['Updates', !a.update.enabled ? 'Not checked (TICKMARK_UPDATE_CHECK=off)'
      : a.update.available ? `${a.update.latest} is available`
        : a.update.latest ? `Up to date${a.update.checkedAt ? ` (checked ${new Date(a.update.checkedAt).toLocaleString()})` : ''}`
          : a.update.error ? `Couldn't check GitHub: ${a.update.error}` : 'Checking…']] : []),
  ];
  // A newer version published: say so at the top, with how to get it.
  const up = a.update?.available ? a.update : null;
  $('#about-update').hidden = !up;
  if (up) {
    $('#about-update').innerHTML = `<b>Tickmark ${esc(up.latest)} is available</b> (this server runs ${esc(up.current)}). ` +
      (!isMulti() || isAdmin() ? `To update a Docker install: <code>docker compose pull &amp;&amp; docker compose up -d</code>. `
        : 'Whoever runs this server can update it. ') +
      `<a href="https://github.com/hempfieldtech/tickmark/tags" target="_blank" rel="noopener">See versions</a>`;
  }
  // Check now asks GitHub straight away (the server otherwise checks every 12 hours).
  const checkBtn = a.update?.enabled ? ' <button type="button" class="link-btn" id="about-check">Check now</button>' : '';
  dl.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}${k === 'Updates' ? checkBtn : ''}</dd>`).join('') +
    `<dt>Source</dt><dd><a href="https://github.com/hempfieldtech/tickmark" target="_blank" rel="noopener">github.com/hempfieldtech/tickmark</a></dd>`;
}
$('#about-list').addEventListener('click', async (e) => {
  const b = e.target.closest('#about-check');
  if (!b) return;
  b.disabled = true; b.textContent = 'Checking…';
  try {
    const u = await api('POST', '/api/about/update-check', {});
    await loadAbout();
    toast(u.error ? `Couldn't check GitHub: ${u.error}` : u.available ? `Tickmark ${u.latest} is available` : `Up to date (newest published: ${u.latest || 'none'})`);
  } catch (err) { toast(err.message); b.disabled = false; b.textContent = 'Check now'; }
});

// ---- Settings → Tasks: every checklist item across your notes, by state
const AT_STATES = [['all', 'All'], ['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done'], ['cancelled', 'Cancelled']];
const atBox = (inner) => `<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3"/>${inner}</svg>`;
const AT_ICON = {
  todo: atBox(''),
  doing: atBox('<path class="fill" d="M4 12V4h4v8z"/>'),
  done: atBox('<path d="M4.5 8.3l2.4 2.4 4.6-5"/>'),
  cancelled: atBox('<path d="M4.5 8h7"/>'),
};
const AT_LABEL = { todo: 'To do', doing: 'In progress', done: 'Done', cancelled: 'Cancelled' };
const at = { tasks: [], filter: 'todo', q: '' };
async function loadAboutTasks() {
  at.filter = store.get('aboutTaskFilter', 'todo');
  $('#at-sort').value = store.get('aboutTaskSort', 'note');
  try { at.tasks = await api('GET', '/api/tasks/all'); } catch (e) { $('#at-list').innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
  renderAboutTasks();
}
function renderAboutTasks() {
  // The counts follow the search too: each chip says how many of the matching tasks are in that state.
  const q = at.q.toLowerCase();
  const matching = q ? at.tasks.filter((t) => t.title.toLowerCase().includes(q) || t.path.toLowerCase().includes(q)) : at.tasks;
  const count = (k) => (k === 'all' ? matching.length : matching.filter((t) => t.state === k).length);
  $('#at-chips').innerHTML = AT_STATES.map(([k, label]) =>
    `<button type="button" role="radio" data-f="${k}" aria-checked="${k === at.filter}">${esc(label)}<b>${count(k)}</b></button>`).join('');
  const shown = matching.filter((t) => at.filter === 'all' || t.state === at.filter);
  if (!shown.length) {
    $('#at-list').innerHTML = `<p class="note">${at.tasks.length ? 'No tasks match.' : 'No checklist items in your notes yet.'}</p>`;
    return;
  }
  const today = localDate(new Date());
  const sort = $('#at-sort').value;
  const row = (t, withNote) => {
    const overdue = t.due && t.due.slice(0, 10) < today && (t.state === 'todo' || t.state === 'doing');
    return `<li><button type="button" class="at-task ${t.state}" data-open="${esc(t.path)}" data-line="${t.line}" title="${esc(AT_LABEL[t.state])}">` +
      `<span class="at-st" aria-label="${esc(AT_LABEL[t.state])}">${AT_ICON[t.state]}</span><span class="t">${esc(t.title || '(empty)')}</span>` +
      (t.priority && t.priority <= 4 ? '<span class="meta" title="High priority">⏫</span>' : t.priority >= 6 ? '<span class="meta" title="Low priority">🔽</span>' : '') +
      (withNote ? `<span class="meta at-in">${esc(basename(t.path))}</span>` : '') +
      (t.due ? `<span class="meta${overdue ? ' overdue' : ''}">${esc(t.due)}</span>` : '') +
      (t.synced ? '<span class="meta" title="Syncs with CalDAV">⇅</span>' : '') + '</button></li>';
  };
  if (sort !== 'note') {
    // One list across notes: by due date (undated last) or priority (highest first), then due date.
    const pr = (t) => (t.priority ? t.priority : 5.5);
    const due = (t) => t.due || '\uffff';
    const sorted = [...shown].sort((a, b) => (sort === 'priority' ? pr(a) - pr(b) : 0) || (due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0) || a.path.localeCompare(b.path) || a.line - b.line);
    $('#at-list').innerHTML = `<div class="at-note"><ul>${sorted.map((t) => row(t, true)).join('')}</ul></div>`;
    return;
  }
  const groups = new Map();
  for (const t of shown) { if (!groups.has(t.path)) groups.set(t.path, []); groups.get(t.path).push(t); }
  $('#at-list').innerHTML = [...groups].map(([path, list]) => `<div class="at-note"><h5><button type="button" data-open="${esc(path)}">${esc(path.replace(/\.md$/i, ''))}</button></h5><ul>` +
    list.map((t) => row(t, false)).join('') + '</ul></div>').join('') +
    (at.tasks.length >= 5000 ? '<p class="note">Showing the first 5,000 tasks.</p>' : '');
}
$('#at-sort').addEventListener('change', (e) => { store.set('aboutTaskSort', e.target.value); renderAboutTasks(); });
$('#at-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  at.filter = b.dataset.f;
  store.set('aboutTaskFilter', at.filter);
  renderAboutTasks();
});
$('#at-search').addEventListener('input', debounce((e) => { at.q = e.target.value.trim(); renderAboutTasks(); }, 150));
$('#at-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-open]');
  if (!b) return;
  setDlg.close();
  open(b.dataset.open, b.dataset.line != null ? { line: Number(b.dataset.line) } : {});
});

setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => (b.onclick = () => showSection(b.dataset.sec)));
// Settings → Backup: plain download links (the server streams the zip); history only when asked for.
$('#backup-history').addEventListener('change', (e) => { $('#backup-server').href = '/api/backup/server' + (e.target.checked ? '?history=1' : ''); });
// On a phone the sections are a drawer (CSS, max-width 760px): the hamburger opens it; picking a
// section or one of its headings, tapping outside, or Esc closes it.
const setWrap = setDlg.querySelector('.set-wrap'), setMenuBtn = setDlg.querySelector('.set-menu-btn');
function setDrawer(open) {
  setWrap.classList.toggle('nav-open', open);
  setMenuBtn.setAttribute('aria-expanded', open);
  if (open) setDlg.querySelector('.set-nav .active')?.focus({ focusVisible: false });
}
setMenuBtn.onclick = () => setDrawer(!setWrap.classList.contains('nav-open'));
setDlg.querySelector('.set-scrim').onclick = () => setDrawer(false);
setDlg.querySelector('.set-nav').addEventListener('click', (e) => { if (e.target.closest('button') && mobile.matches) setTimeout(() => setDrawer(false), 120); });
// Esc with the drawer open closes just the drawer: caught at the key, before the dialog's own close
// request (a browser may close a dialog anyway when its cancel event is refused).
setDlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && setWrap.classList.contains('nav-open')) { e.preventDefault(); e.stopPropagation(); setDrawer(false); } }, true);
setDlg.addEventListener('cancel', (e) => { if (setWrap.classList.contains('nav-open')) { e.preventDefault(); e.stopImmediatePropagation(); setDrawer(false); } });
setDlg.addEventListener('close', () => setDrawer(false));
// A click outside Settings (on the dimmed backdrop) closes it, the way Esc does (the template editor's unsaved check runs).
closeOnBackdrop(setDlg);
setDlg.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); showSection(g.dataset.goto); } });

function openSettings(sec) {
  const c = S.config || {};
  accountsEl.innerHTML = '';
  for (const a of c.accounts || []) addAccountBox(a);
  if (!accountsEl.children.length) addAccountBox({ name: 'CalDAV' });
  $('#enc-note').hidden = !c.encrypted;
  form.clientSyncMinutes.value = c.clientSyncMinutes ?? 5;
  form.moveCompleted.checked = c.moveCompleted !== false;
  form.serverSyncMinutes.value = c.serverSyncMinutes ?? 0;
  renderMe();
  // Settings opens on the first section in its list (About), unless a caller asks for a particular one.
  const first = [...setDlg.querySelectorAll('.set-nav [data-sec]')].map((b) => b.dataset.sec).find((x) => SECTIONS[x] && sectionVisible(x));
  showSection(typeof sec === 'string' ? sec : first);
  if (!setDlg.open) setDlg.showModal();
  setDlg.querySelector('.set-nav .active')?.focus({ focusVisible: false });
}
$('#btn-settings').onclick = () => openSettings();


// ---- Help (the ? menu): the README, with its contents as a tree on the left
const helpDlg = $('#dlg-help');
async function openHelp() {
  if (!helpDlg.open) helpDlg.showModal();
  await loadReadme();
}
async function loadReadme() {
  const box = $('#readme'), toc = $('#help-toc');
  if (box.dataset.loaded) return;
  try {
    const { markdown } = await api('GET', '/api/readme');
    if (!markdown) { box.innerHTML = '<p class="note">The README isn\'t available on this server.</p>'; return; }
    cbIndex = 0;
    box.innerHTML = md(markdown, '#readme');
    box.querySelectorAll('input').forEach((i) => (i.disabled = true));
    const heads = [...box.querySelectorAll('h1, h2, h3')];
    heads.forEach((h) => (h.id = slug(h.textContent)));
    // The tree: ## sections, each opening to its ### subsections.
    let html = '<button type="button" class="toc-toggle" aria-label="Show the contents">Contents</button><input type="search" class="toc-filter" placeholder="Filter" aria-label="Filter the contents" autocomplete="off"><ul class="toc-tree">';
    const h2s = heads.filter((h) => h.tagName === 'H2');
    for (const h of h2s) {
      const subs = [];
      for (let n = h.nextElementSibling; n && n.tagName !== 'H2'; n = n.nextElementSibling) if (n.tagName === 'H3') subs.push(n);
      html += `<li class="${subs.length ? 'has-kids' : ''}"><div class="toc-row">${subs.length ? '<button type="button" class="toc-twist" aria-label="Show subsections" aria-expanded="false">' + CHEV + '</button>' : '<span class="toc-twist"></span>'}` +
        `<a href="#${esc(h.id)}">${esc(h.textContent)}</a></div>` +
        (subs.length ? `<ul hidden>${subs.map((x) => `<li><a href="#${esc(x.id)}">${esc(x.textContent)}</a></li>`).join('')}</ul>` : '') + '</li>';
    }
    toc.innerHTML = html + '</ul>';
    box.querySelectorAll('a[href]').forEach((a) => {
      const h = a.getAttribute('href');
      if (h.startsWith('#')) return;
      if (/^https?:/i.test(h)) { a.target = '_blank'; a.rel = 'noopener'; }
      else a.href = `https://github.com/hempfieldtech/tickmark/blob/master/${h}`;
    });
    box.dataset.loaded = '1';
    markHelpSection();
  } catch (e) { box.innerHTML = `<p class="note err">${esc(e.message)}</p>`; }
}
/** In-page links (the tree, and links inside the README) scroll the README. */
helpDlg.addEventListener('click', (e) => {
  if (e.target.closest('.toc-toggle')) { $('#help-toc').classList.toggle('open'); return; }
  const tw = e.target.closest('button.toc-twist');
  if (tw) { const ul = tw.closest('li').querySelector(':scope > ul'); ul.hidden = !ul.hidden; tw.setAttribute('aria-expanded', String(!ul.hidden)); return; }
  const a = e.target.closest('a[href^="#"]');
  if (!a) return;
  e.preventDefault();
  const id = decodeURIComponent(a.getAttribute('href').slice(1));
  const target = $('#readme').querySelector(`[id="${CSS.escape(id)}"]`) || [...$('#readme').querySelectorAll('h1,h2,h3,h4')].find((x) => slug(x.textContent) === id);
  target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (mobile.matches && a.closest('#help-toc')) $('#help-toc').classList.remove('open');
});
/** Highlight the section being read, and open its branch of the tree. */
function markHelpSection() {
  const box = $('#readme');
  const heads = [...box.querySelectorAll('h2, h3')];
  let cur = null;
  for (const h of heads) { if (h.offsetTop - box.offsetTop <= box.scrollTop + 24) cur = h; else break; }
  const toc = $('#help-toc');
  toc.querySelectorAll('a.cur').forEach((a) => a.classList.remove('cur'));
  if (!cur) return;
  const link = toc.querySelector(`a[href="#${CSS.escape(cur.id)}"]`);
  if (!link) return;
  link.classList.add('cur');
  const branch = link.closest('ul[hidden]');
  if (branch) { branch.hidden = false; branch.closest('li').querySelector('.toc-twist')?.setAttribute('aria-expanded', 'true'); }
  link.scrollIntoView({ block: 'nearest' });
}
$('#readme').addEventListener('scroll', debounce(markHelpSection, 60));
$('#help-toc').addEventListener('input', (e) => {
  if (!e.target.matches('.toc-filter')) return;
  const q = e.target.value.trim().toLowerCase();
  for (const li of $('#help-toc').querySelectorAll('.toc-tree > li')) {
    const kids = [...li.querySelectorAll('ul li')];
    const own = li.querySelector('.toc-row a').textContent.toLowerCase().includes(q);
    kids.forEach((k) => (k.hidden = !!q && !own && !k.textContent.toLowerCase().includes(q)));
    const anyKid = kids.some((k) => !k.hidden);
    li.hidden = !!q && !own && !anyKid;
    const ul = li.querySelector('ul');
    if (ul && q) ul.hidden = !anyKid;
  }
});

// ---- Keybindings (the ? menu): every shortcut, grouped by what it does, with a search
const KEYMAP = [
  { group: 'Notes and navigation', items: [
    ['Ctrl+P', 'Jump to a note (quick switcher); type a new name to create it'], ['Ctrl+O', 'Jump to a note'],
    ['Ctrl+Shift+P', 'Command palette: every action by name, and notes to open'], ['F1', 'Command palette'],
    ['Ctrl+N', 'New note'], ['Ctrl+Shift+F', 'Search the text of all notes'],
    ['Ctrl+Click', 'In the file tree: select several notes and folders (Shift+Click selects a run of them; Esc clears)'], ['Ctrl+S', 'Save now (it also saves by itself)'],
  ] },
  { group: 'Views and panels', items: [
    ['Ctrl+E', 'Switch between Source, Split and Preview'], ['Ctrl+\\', 'Show or hide the sidebar'], ['Ctrl+Shift+Enter', 'Zen mode on or off (Esc also leaves it)'],
    ['Ctrl+/', 'These keybindings'], ['Esc', 'Close a dialog, menu or the Properties panel'],
  ] },
  { group: 'Writing', items: [
    ['Enter', 'Continue a list or checklist; on an empty item, end the list'],
    ['Tab', 'Indent the list item (or the selected lines)'], ['Shift+Tab', 'Outdent the list item (or the selected lines)'],
    ['[[', 'Link to a note: suggestions appear; ↑ ↓ to pick, Enter or Tab to insert, Esc to close'],
    ['Ctrl+Shift+[', 'Fold the section the cursor is in (its heading stays; the rest becomes one ⋯ line)'],
    ['Ctrl+Shift+]', 'Unfold it again (so do clicking the ⋯ line, typing on it, or the arrow beside the heading)'],
    [':cal', 'Shortcodes as you type: :calendar: :tomorrow: :nextweek: :recur: :highest: :high: :medium: :low: :lowest: :done:'],
  ] },
  { group: 'Checklists', items: [
    ['Ctrl+L', 'Make the line a checklist item, or a checklist item a plain line again'],
    ['Click', 'A checkbox in the preview: check or uncheck it (embedded notes too)'],
    ['Right-click', 'A checkbox in the preview: pick its state (to do, in progress, done, cancelled)'],
  ] },
  { group: 'Lists and pickers', items: [
    ['↑ / ↓', 'Move through the switcher, palette, suggestions and template search'], ['Enter', 'Pick the highlighted entry'],
    ['Ctrl+S', 'Save the Properties panel or Custom CSS while you\'re in it'],
  ] },
  { group: 'Vim mode (Settings → Editor)', id: 'vim', items: [
    ['Esc / Ctrl+[', 'Back to normal mode'], ['i a I A o O', 'Insert before, after, at line start/end, on a new line below/above'],
    ['h j k l', 'Left, down, up, right (with a count: 5j)'], ['w b e W B E ge', 'Word motions'], ['0 ^ $ g_', 'Line start, first non-blank, line end'],
    ['gg G 42G :42', 'First line, last line, line 42'], ['{ } %', 'Paragraph back/forward, matching bracket'],
    ['f F t T ; ,', 'Find a character on the line, and repeat'], ['/ ? n N * #', 'Search forward/back, next/previous, the word under the cursor'],
    ['d c y', 'Delete, change, yank with a motion or object: dw, c$, y3j, ci", da(, yip'], ['dd cc yy >> <<', 'The whole line (with a count: 3dd)'],
    ['x X s S D C Y', 'Shortcuts for dl dh cl cc d$ c$ yy'], ['p P', 'Put after/before (lines go below/above)'], ['"a "+', 'Use register a, or the clipboard'],
    ['r R ~ J gJ', 'Replace a character, replace mode, toggle case, join lines'], ['g~ gu gU', 'Toggle/lower/upper case with a motion'],
    ['u Ctrl+R .', 'Undo, redo, repeat the last change'], ['v V gv o', 'Visual and visual-line mode, reselect, other end'],
    ['m{a-z} \'{a-z} `{a-z}', 'Set a mark, jump to its line or its exact place'], ['Ctrl+D Ctrl+U Ctrl+F Ctrl+B', 'Half page / page down and up'],
    ['Ctrl+E Ctrl+Y zz zt zb', 'Scroll a line, centre/top/bottom the cursor'], ['za zc zo zM zR', 'Fold: toggle, close, open the section; close all, open all'], ['Ctrl+A Ctrl+X', 'Add to / subtract from the number at the cursor'],
    [':w :q :wq :x ZZ', 'Save and sync, close the note, both'], [':s/a/b/g :%s :\'<,\'>s', 'Substitute on the line, the note, the selection'],
    [':d :y :sort :noh', 'Delete or yank lines, sort them, clear the search'], [':set nu :set nonu', 'Line numbers on or off'], [':e Name', 'Open (or create) a note'],
  ] },
];
const keysDlg = $('#dlg-keys');
/** "Ctrl+Shift+P" → <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>; "A / B" are alternatives. */
function kbdHtml(keys) {
  return keys.split(' / ').map((alt) => /^[A-Za-z]+\+/.test(alt) && !/\s/.test(alt)
    ? alt.split(/\+(?!$)/).map((k) => `<kbd>${esc(k)}</kbd>`).join('+')
    : alt.split(' ').map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')).join(' <span class="or-key">or</span> ');
}
function renderKeys() {
  const q = $('#keys-search').value.trim().toLowerCase();
  const out = KEYMAP.map((g) => {
    const rows = g.items.filter(([k, d]) => !q || k.toLowerCase().includes(q) || d.toLowerCase().includes(q) || g.group.toLowerCase().includes(q));
    if (!rows.length) return '';
    return `<section${g.id ? ` id="keys-${g.id}"` : ''}><h4>${esc(g.group)}</h4><dl>${rows.map(([k, d]) => `<dt>${kbdHtml(k)}</dt><dd>${esc(d)}</dd>`).join('')}</dl></section>`;
  }).join('');
  $('#keys-list').innerHTML = out || '<p class="note">No shortcuts match.</p>' ;
  if (!q) $('#keys-list').insertAdjacentHTML('afterbegin', '<p class="note">On a Mac, use ⌘ where it says Ctrl.' + (S.vim ? ' Vim mode is on: in the editor\'s normal mode the Vim keys at the end apply, Ctrl+E F B D U Y R A X included.' : '') + '</p>');
}
function openKeys(section) {
  $('#keys-search').value = '';
  renderKeys();
  if (!keysDlg.open) keysDlg.showModal();
  if (section) $(`#keys-${section}`)?.scrollIntoView();
  else $('#keys-search').focus();
}
$('#keys-search').addEventListener('input', renderKeys);

const slug = (t) => t.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

// ---- Properties: the note's frontmatter as a form in a side panel; nothing is written until Save
const props = { el: $('#props'), rows: $('#props-rows'), path: null, hidden: [], start: '' };
const KIND_HINT = { list: 'list', inline: 'list', raw: 'YAML, kept as written' };
// The properties Tickmark itself reads (see README → Frontmatter), offered in each row's name list.
const BUILTIN_PROPS = [
  { key: 'tags', kind: 'inline', example: 'groceries, sync', hint: 'tags for the whole note; a section tag (sync) syncs every checklist in it' },
  { key: 'kanban', example: 'true', hint: 'true shows the note as a kanban board in the preview' },
  { key: 'kanban-columns', kind: 'list', example: 'Review | doing | review | #c9a227', hint: "a board's columns, one per line: name | state (todo, doing, done, cancelled) | tag | colour; clicking a column's name on the board sets it" },
  { key: 'sort-tasks', example: 'due, priority', hint: 'keep checklist items sorted: due, priority, state, name' },
  { key: 'due-headers', example: 'today, tomorrow', hint: 'keep open tasks under due-date headings: overdue, today, tomorrow, week, later (=Heading renames)' },
];
const builtinProp = (k) => BUILTIN_PROPS.find((b) => b.key === String(k).trim().toLowerCase());
function propRow(e = { key: '', kind: 'text', value: '' }) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  row.dataset.kind = e.kind;
  if (e.indent) row.dataset.indent = e.indent;
  const b = builtinProp(e.key);
  const val = e.kind === 'raw' ? `<textarea class="prop-val" spellcheck="false" aria-label="Value">${esc(e.value)}</textarea>`
    : `<input class="prop-val" aria-label="Value" value="${esc(Array.isArray(e.value) ? e.value.join(', ') : e.value)}" spellcheck="false"${b ? ` placeholder="${esc(b.example)}"` : ''}>`;
  // The name: picked from Tickmark's own properties, or "Your own…" to type one.
  const custom = !!e.key && !b;
  row.dataset.pick = b ? b.key : custom ? '*' : '';
  const pick = `<button type="button" class="prop-pick" aria-label="Property" aria-haspopup="listbox"><span></span><svg viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg></button>`;
  row.innerHTML = `<div class="prop-k">${pick}<input class="prop-key" aria-label="Property name" placeholder="name" value="${esc(e.key)}" spellcheck="false"${custom ? '' : ' hidden'}></div>${val}` +
    `<button type="button" class="icon-btn" data-act="del" aria-label="Remove property" title="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` +
    `<span class="prop-kind">${b ? esc(b.hint) : KIND_HINT[e.kind] || ''}</span>`;
  const sel = row.querySelector('.prop-pick'), key = row.querySelector('.prop-key'), v = row.querySelector('.prop-val');
  const label = () => { sel.firstChild.textContent = row.dataset.pick === '*' ? 'Your own…' : row.dataset.pick || 'none'; sel.classList.toggle('empty', !row.dataset.pick); };
  label();
  const choose = (value, typed = '') => {
    const nb = builtinProp(value);
    row.dataset.pick = nb ? nb.key : '*';
    label();
    key.hidden = !!nb;
    if (nb) {
      key.value = nb.key;
      if (row.dataset.kind !== 'raw') row.dataset.kind = nb.kind || 'text';
      v.placeholder = nb.example;
      if (!v.value.trim()) v.value = nb.example;
      v.focus(); v.select?.();
    } else {
      if (typed || builtinProp(key.value)) key.value = typed;
      v.placeholder = '';
      (typed ? v : key).focus();
    }
    row.querySelector('.prop-kind').textContent = nb ? nb.hint : KIND_HINT[row.dataset.kind] || '';
    propsState();
  };
  // The name list: Tickmark's own properties (searchable by name or hint), then your own name.
  sel.onclick = () => searchMenu(sel, 'Search properties', (q) => {
    const lq = q.toLowerCase();
    const used = usedPropKeys(row);
    // Names that match come before hints that do.
    const rank = (x) => (!lq ? 0 : x.key.startsWith(lq) ? 0 : x.key.includes(lq) ? 1 : x.hint.toLowerCase().includes(lq) ? 2 : -1);
    const list = BUILTIN_PROPS.filter((x) => rank(x) >= 0).sort((a, b) => rank(a) - rank(b))
      .map((x) => ({ label: x.key, sub: used.has(x.key) ? 'already in this note' : x.hint, disabled: used.has(x.key), run: () => choose(x.key) }));
    const typed = q && !builtinProp(q) && !/[:#]/.test(q) && !/^-/.test(q) ? q : '';
    list.push(typed ? { label: `Your own: “${typed}”`, sub: 'a property of your own with this name', run: () => choose('*', typed) }
      : { label: 'Your own…', sub: 'type a name of your own', run: () => choose('*') });
    return list;
  });
  row.querySelector('[data-act="del"]').onclick = () => { row.remove(); propsState(); };
  // An untouched list keeps its items exactly (an item may contain a comma).
  row.orig = { shown: row.querySelector('.prop-val').value, value: e.value };
  return row;
}
/** The panel's rows as frontmatter entries (comments and blank lines from the file are kept, at the top). */
function propEntries() {
  const out = [...props.hidden];
  for (const row of props.rows.children) {
    const key = row.querySelector('.prop-key').value.trim();
    const raw = row.querySelector('.prop-val').value;
    if (!key) continue;
    const kind = row.dataset.kind;
    const value = kind === 'list' || kind === 'inline'
      ? (raw === row.orig?.shown ? row.orig.value : raw.split(',').map((x) => x.trim()).filter(Boolean))
      : kind === 'raw' ? raw : raw.trim();
    out.push({ key, kind, value, indent: row.dataset.indent });
  }
  return out;
}
const propsSnapshot = () => JSON.stringify(propEntries());
/** Names other rows already use (a built-in property can't be picked twice). */
const usedPropKeys = (except) => new Set([...props.rows.children].filter((r) => r !== except).map((r) => r.querySelector('.prop-key').value.trim().toLowerCase()).filter(Boolean));
function propsState(msg) {
  const keys = [...props.rows.querySelectorAll('.prop-key')].map((i) => i.value.trim()).filter(Boolean);
  const dupe = keys.find((k, i) => keys.indexOf(k) !== i);
  const bad = keys.find((k) => /[:#]/.test(k) || /^-/.test(k));
  $('#props-state').textContent = msg || (dupe ? `“${dupe}” is there twice` : bad ? `“${bad}” can't be a name` : propsSnapshot() !== props.start ? 'Not saved yet' : '');
  $('#btn-props-save').disabled = !!(dupe || bad) || propsSnapshot() === props.start;
}
function openProps() {
  if (S.mode !== 'note') return;
  const fm = parseFrontmatter(el.editor.value);
  props.path = S.path;
  props.hidden = fm.entries.filter((e) => e.key == null && e.value.trim()); // comments
  props.rows.innerHTML = '';
  for (const e of fm.entries.filter((x) => x.key != null)) props.rows.append(propRow(e));
  props.start = propsSnapshot();
  props.el.hidden = false;
  propsState();
  (props.rows.querySelector('.prop-val') || $('#btn-props-add')).focus();
}
async function closeProps(force = false) {
  if (props.el.hidden) return true;
  if (!force && propsSnapshot() !== props.start && !(await confirmDlg('Discard the changes to these properties?', { ok: 'Discard', danger: true }))) return false;
  props.el.hidden = true;
  return true;
}
props.rows.addEventListener('input', () => propsState());
props.rows.addEventListener('change', () => propsState());
$('#btn-props-add').onclick = () => { const r = propRow(); props.rows.append(r); propsState(); r.querySelector('.prop-pick').click(); };
$('#btn-props-close').onclick = () => closeProps();
$('#btn-props-cancel').onclick = () => closeProps(true);
$('#btn-props-save').onclick = () => {
  if (S.path !== props.path) return toast('That note is no longer open');
  // Rebuilt on the note as it is now, so anything typed in the editor meanwhile is kept.
  const body = parseFrontmatter(el.editor.value).body;
  applyEdit(writeFrontmatter(body, propEntries()));
  props.start = propsSnapshot();
  propsState('Saved');
};
props.el.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeProps(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); if (!$('#btn-props-save').disabled) $('#btn-props-save').click(); }
});

// ---- note history (git on the server)
const histDlg = $('#dlg-history');
const hist = { path: null, hash: null };
async function openHistory() {
  await flushSave();
  hist.path = S.path; hist.hash = null;
  $('#history-title').textContent = `History of “${basename(S.path)}”`;
  $('#history-list').innerHTML = '<li class="note">Loading…</li>';
  $('#history-diff').innerHTML = '';
  $('#history-what').textContent = 'Pick a version to see what has changed since.';
  $('#btn-history-restore').disabled = true;
  if (!histDlg.open) histDlg.showModal();
  let r;
  try { r = await api('GET', `/api/history?path=${enc(hist.path)}`); } catch (e) { $('#history-list').innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  if (!r.available) { $('#history-list').innerHTML = '<li class="note">History needs git on the server (the Docker image has it).</li>'; return; }
  if (!r.versions.length) { $('#history-list').innerHTML = '<li class="note">No versions yet. Changes are recorded about 30 seconds after you stop editing.</li>'; return; }
  $('#history-list').innerHTML = r.versions.map((v, i) => {
    const d = new Date(v.date);
    return `<li><button type="button" role="option" data-hash="${esc(v.hash)}" aria-selected="false">` +
      `<span class="when">${esc(d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</span>` +
      `<span class="ago">${i === 0 ? 'latest · ' : ''}${esc(relTime(v.date))}</span></button></li>`;
  }).join('');
}
$('#history-list').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-hash]');
  if (!b) return;
  $('#history-list').querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  hist.hash = b.dataset.hash;
  let r;
  try { r = await api('GET', `/api/history/version?path=${enc(hist.path)}&hash=${enc(hist.hash)}`); } catch (err) { toast(err.message); return; }
  const changes = r.diff.filter((d) => d.type === '+' || d.type === '-').length;
  $('#history-what').textContent = changes ? 'Red: in this version, gone now. Green: added since.' : 'Same as the note now.';
  $('#btn-history-restore').disabled = !changes;
  $('#history-diff').innerHTML = changes ? r.diff.map((d) => d.type === '…' ? '<div class="gap">⋯</div>'
    : `<div class="${d.type === '+' ? 'add' : d.type === '-' ? 'del' : ''}">${esc(d.type === ' ' ? '  ' : d.type + ' ')}${esc(d.line) || ' '}</div>`).join('') : '';
});
$('#btn-history-restore').onclick = async () => {
  if (!hist.hash || !(await confirmDlg('Put the note back the way it was in this version? The current text stays in its history.', { ok: 'Restore' }))) return;
  try {
    const r = await api('POST', '/api/history/restore', { path: hist.path, hash: hist.hash });
    histDlg.close();
    if (S.path === hist.path) { S.base = r.content; S.hash = r.hash; setEditorText(r.content); renderPreview(); S.savedAt = Date.now(); updateSaveState(); }
    toast('Restored that version');
  } catch (e) { toast(e.message); }
};

// ---- note templates: notes in the Templates folder (their checklist items never sync)
const TEMPLATES = 'Templates';
const isTemplate = (p) => !!p && p.toLowerCase().startsWith(TEMPLATES.toLowerCase() + '/');
const isTemplateDir = (p) => !!p && (p.toLowerCase() === TEMPLATES.toLowerCase() || isTemplate(p));
const templates = () => S.files.filter((f) => isTemplate(f.path)).sort((a, b) => cmp(a.path, b.path));
const templateName = (p) => p.slice(TEMPLATES.length + 1).replace(/\.md$/i, '');

// ---- Settings → Templates: list, create, edit, rename and delete them
const tpl = { editing: null, base: '' }; // editing: the template's path, or '' for a new one
function renderTemplates() {
  const list = templates(), ul = $('#tpl-list');
  const fromNote = $('#btn-tpl-from-note');
  fromNote.hidden = S.mode !== 'note' || isTemplate(S.path);
  if (!fromNote.hidden) fromNote.textContent = `+ From “${basename(S.path)}”`;
  $('#tpl-empty').hidden = list.length > 0;
  ul.hidden = !list.length;
  ul.innerHTML = '';
  for (const f of list) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="who">${esc(templateName(f.path))}</span>` +
      `<button type="button" class="btn" data-act="edit">Edit</button><button type="button" class="btn danger" data-act="del">Delete</button>`;
    li.querySelector('.who').onclick = li.querySelector('[data-act="edit"]').onclick = () => editTemplate(f.path);
    li.querySelector('[data-act="del"]').onclick = async () => {
      if (!(await confirmDlg(`Delete the template “${templateName(f.path)}”? It goes to the trash (Settings → Trash).`, { ok: 'Delete', danger: true }))) return;
      try { await api('DELETE', `/api/file?path=${enc(f.path)}`); if (tpl.editing === f.path) closeTemplateEditor(); await loadTree(); renderTemplates(); } catch (e) { toast(e.message); }
    };
    ul.append(li);
  }
}
async function editTemplate(path) {
  if (!(await closeTemplateEditor())) return;
  let content = '';
  if (path) { try { content = (await api('GET', `/api/file?path=${enc(path)}`)).content; } catch (e) { return toast(e.message); } }
  tpl.editing = path; tpl.base = content;
  $('#tpl-name').value = path ? templateName(path) : '';
  $('#tpl-content').value = content;
  $('#tpl-state').textContent = '';
  tplPreview(false);
  $('#tpl-edit').hidden = false;
  $('#tpl-edit').scrollIntoView({ block: 'nearest' });
  (path ? $('#tpl-content') : $('#tpl-name')).focus();
}
async function closeTemplateEditor() {
  if ($('#tpl-edit').hidden) return true;
  const dirty = $('#tpl-content').value !== tpl.base || (tpl.editing && $('#tpl-name').value.trim() !== templateName(tpl.editing));
  if (dirty && !(await confirmDlg('Discard the changes to this template?', { ok: 'Discard', danger: true }))) return false;
  $('#tpl-edit').hidden = true;
  tpl.editing = null;
  return true;
}
/** The template editor's Preview: the rendered template, variables shown as they'd be filled in. */
function tplPreview(on) {
  const box = $('#tpl-preview'), ta = $('#tpl-content'), b = $('#btn-tpl-preview');
  box.hidden = !on; ta.closest('label').hidden = on;
  b.setAttribute('aria-pressed', on); b.textContent = on ? 'Edit' : 'Preview';
  if (on) {
    const vars = templateVars();
    const text = ta.value.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, '').replace(TPL_VARS, (_, k) => vars[k.toLowerCase()]);
    box.innerHTML = md(text, '#tpl-preview') || '<p class="note">Nothing in it yet.</p>';
    box.querySelectorAll('input[type=checkbox]').forEach((cb) => (cb.disabled = true));
  }
}
$('#btn-tpl-preview').onclick = () => tplPreview($('#tpl-preview').hidden);
$('#btn-tpl-new').onclick = () => editTemplate('');
$('#btn-tpl-from-note').onclick = async () => { await saveAsTemplate(); renderTemplates(); };
$('#btn-tpl-cancel').onclick = () => { tpl.base = $('#tpl-content').value; tpl.editing && ($('#tpl-name').value = templateName(tpl.editing)); closeTemplateEditor(); };
$('#btn-tpl-save').onclick = async () => {
  const name = $('#tpl-name').value.trim();
  if (!name) return $('#tpl-name').focus();
  if (/[\\/]/.test(name) || name.startsWith('.')) return toast('A template name can\'t contain / or \\ or start with a dot');
  const path = `${TEMPLATES}/${name}.md`, content = $('#tpl-content').value;
  try {
    if (!tpl.editing) await api('POST', '/api/file', { path, content });
    else {
      if (tpl.editing !== path) await api('POST', '/api/rename', { from: tpl.editing, to: path });
      await api('PUT', `/api/file?path=${enc(path)}`, { content, baseContent: tpl.base });
    }
    tpl.editing = path; tpl.base = content;
    $('#tpl-state').textContent = 'Saved';
    await loadTree();
    renderTemplates();
  } catch (e) { toast(e.status === 409 ? `There's already a template called “${name}”` : e.message); }
};
// Esc on Settings with an unsaved template: ask first (the dialog can't wait for the answer, so it stays open and closes after).
setDlg.addEventListener('cancel', (e) => { if (!$('#tpl-edit').hidden) { e.preventDefault(); closeTemplateEditor().then((ok) => ok && setDlg.close()); } });
setDlg.addEventListener('close', () => { $('#tpl-edit').hidden = true; tpl.editing = null; });
/** {{date}}, {{time}}, {{datetime}} and {{title}}, as they'd be filled in now (in a template itself, the title is a placeholder). */
function templateVars() {
  const now = new Date();
  return {
    date: localDate(now), time: now.toTimeString().slice(0, 5),
    title: S.path && !isTemplate(S.path) ? basename(S.path) : 'Note title',
    datetime: `${localDate(now)} ${now.toTimeString().slice(0, 5)}`,
  };
}
const TPL_VARS = /\{\{\s*(date|time|datetime|title)\s*\}\}/gi;
/** A wikilink's target with {{date}} and friends filled in (in a template they stay as typed until it's applied). */
const linkVars = (target) => (isTemplate(S.path) ? target : target.replace(TPL_VARS, (_, k) => templateVars()[k.toLowerCase()]));
function fillTemplate(text) {
  const vars = { ...templateVars(), title: basename(S.path || '') };
  return text.replace(/\{\{\s*(date|time|datetime|title)\s*\}\}/gi, (_, k) => vars[k.toLowerCase()]);
}
/** ⋯ → Apply template…: the menu item opens into a search box and the matching templates, in the menu itself. */
function expandTemplatePicker(btn) {
  const list = templates();
  const box = document.createElement('div');
  box.className = 'menu-pick';
  if (!list.length) {
    box.innerHTML = `<p class="note">No templates yet. Make one in Settings → Templates.</p>`;
    btn.replaceWith(box);
    return;
  }
  box.innerHTML = `<input type="search" placeholder="Search templates" aria-label="Search templates" autocomplete="off" spellcheck="false"><div class="menu-pick-list" role="listbox"></div>`;
  btn.replaceWith(box);
  const input = box.querySelector('input'), out = box.querySelector('.menu-pick-list');
  let shown = [], sel = 0;
  const render = () => {
    const q = input.value.trim().toLowerCase();
    shown = list.filter((f) => templateName(f.path).toLowerCase().includes(q));
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    out.innerHTML = shown.length ? shown.map((f, i) => `<button type="button" role="option" data-i="${i}" aria-selected="${i === sel}">${esc(templateName(f.path))}</button>`).join('')
      : '<p class="note">No match</p>';
    placeMenu();
  };
  const pick = (i) => { const f = shown[i]; if (f) { hideMenu(); applyTemplate(f.path); } };
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % Math.max(1, shown.length); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); hideMenu(); }
  });
  out.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) pick(+b.dataset.i); });
  render();
  input.focus();
}
async function applyTemplate(path) {
  let text;
  try { text = fillTemplate((await api('GET', `/api/file?path=${enc(path)}`)).content); } catch (e) { return toast(e.message); }
  const ed = el.editor, cur = ed.value;
  // An empty note (or one with only its title heading) takes the template whole; otherwise it goes in at the cursor.
  if (!cur.trim() || /^#\s[^\n]*\n*$/.test(cur)) {
    const keepTitle = /^#\s/.test(cur) && !/^#\s/.test(text) ? cur.replace(/\n*$/, '\n\n') : '';
    applyEdit(keepTitle + text);
  } else {
    const at = ed.selectionStart ?? cur.length;
    replaceRange(at, ed.selectionEnd ?? at, text);
  }
  toast(`Applied “${basename(path)}”`);
}
async function saveAsTemplate() {
  const name = await ask('Template name', basename(S.path));
  if (!name?.trim() || /[\\/]/.test(name)) return;
  const path = `${TEMPLATES}/${name.trim()}.md`;
  await flushSave();
  try {
    await api('POST', '/api/file', { path, content: el.editor.value });
  } catch (e) {
    if (e.status !== 409) return toast(e.message);
    if (!(await confirmDlg(`Replace the template “${name.trim()}”?`, { ok: 'Replace', danger: true }))) return;
    try { await api('PUT', `/api/file?path=${enc(path)}`, { content: el.editor.value }); } catch (e2) { return toast(e2.message); }
  }
  await loadTree();
  toast(`Saved as template “${name.trim()}” (Settings → Templates). Use {{date}}, {{time}} or {{title}} in it to fill those in.`);
}

// ---- public links
/** Which notes and folders are shared (for the bottom bar's "Public link"). */
async function loadShareIndex() {
  try { S.shares = (await api('GET', '/api/shares')).shares || []; } catch { return; }
  renderShareBadge();
}
const shareOf = (path) => (S.shares || []).find((x) => (x.kind === 'note' && x.path === path) || (x.kind === 'folder' && (path || '').startsWith(x.path + '/')));
function renderShareBadge() {
  const b = $('#wc-share'), sh = S.mode === 'note' ? shareOf(S.path) : null;
  b.hidden = !sh;
  if (!sh) return;
  const folder = sh.kind === 'folder';
  b.innerHTML = `<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>` +
    `Public link${sh.edit && feat('collab') ? ' · anyone can edit' : ''}${folder ? ` · via folder ${esc(sh.path.split('/').pop())}` : ''}`;
  b.title = `${folder ? `The folder “${sh.path}” is` : 'This note is'} shared: ${sh.url}`;
  b.onclick = () => openShare(sh.path, folder);
}
const shareDlg = $('#dlg-share');
const shareState = { path: null, folder: false, share: null };
async function openShare(path, folder) {
  Object.assign(shareState, { path, folder, share: null });
  const name = folder ? path.split('/').pop() : basename(path);
  $('#share-title').textContent = `Share “${name}”`;
  shareWhat();
  $('#share-off').hidden = $('#share-on').hidden = true;
  $('#share-blocked').hidden = true;
  if (!shareDlg.open) shareDlg.showModal();
  let r;
  try { r = await api('GET', '/api/shares'); } catch (e) { toast(e.message); return; }
  if (r.blocker) { $('#share-blocked').textContent = r.blocker; $('#share-blocked').hidden = false; return; }
  shareState.share = r.shares.find((x) => x.path === path && x.kind === (folder ? 'folder' : 'note')) || null;
  renderShare();
}
function shareWhat() {
  const edit = !!shareState.share?.edit && feat('collab'), folder = shareState.folder; // read-only without live collaboration
  $('#share-what').textContent = folder
    ? `Anyone with the link can read${edit ? ' and edit' : ''} every note in this folder, including notes added later. ${edit ? 'They can\'t create, rename or delete notes, or' : 'They can\'t change anything or'} see your other notes.`
    : `Anyone with the link can read${edit ? ' and edit' : ''} this note. ${edit ? 'Their edits merge with yours as they type. They can\'t' : 'They can\'t change it or'} see your other notes.`;
}
function renderShare() {
  const sh = shareState.share;
  $('#share-off').hidden = !!sh;
  $('#share-on').hidden = !sh;
  if (sh) { $('#share-url').value = sh.url; $('#share-open').href = sh.url; $('#share-edit').checked = !!sh.edit; }
  // Guests editing is live collaboration: without it the server serves every link read-only, so the box goes.
  const collab = feat('collab');
  $('#share-edit').closest('label').hidden = !collab;
  $('#share-edit-off').hidden = collab;
  shareWhat();
}
$('#share-edit').onchange = async (e) => {
  const want = e.target.checked;
  try {
    shareState.share = await api('PUT', '/api/shares', { token: shareState.share.token, edit: want });
    renderShare();
    loadShareIndex();
    toast(want ? 'People with the link can now edit' : 'The link is read-only again');
  } catch (err) { e.target.checked = !want; toast(err.message); }
};
$('#btn-share-create').onclick = async () => {
  try {
    shareState.share = await api('POST', '/api/shares', { path: shareState.path });
    renderShare();
    loadShareIndex();
    $('#share-url').select();
    try { await navigator.clipboard.writeText(shareState.share.url); toast('Link created and copied'); } catch { toast('Link created'); }
  } catch (e) { toast(e.message); }
};
$('#btn-share-copy').onclick = async () => {
  $('#share-url').select();
  try { await navigator.clipboard.writeText($('#share-url').value); toast('Link copied'); } catch { document.execCommand('copy'); toast('Link copied'); }
};
$('#btn-share-stop').onclick = async () => {
  if (!(await confirmDlg('Stop sharing? The link stops working, and sharing again makes a new one.', { ok: 'Stop sharing', danger: true }))) return;
  try { await api('DELETE', `/api/shares?token=${enc(shareState.share.token)}`); shareState.share = null; renderShare(); loadShareIndex(); toast('No longer shared'); } catch (e) { toast(e.message); }
};

/** One public link as a Settings row: what it shares, its URL, Copy and Stop. */
function shareRow(sh, onStop) {
  const li = document.createElement('li');
  const label = sh.kind === 'folder' ? `📁 ${sh.path}` : basename(sh.path) + (dirname(sh.path) ? ` (${dirname(sh.path)})` : '');
  li.innerHTML = `<span class="who"><b>${esc(label)}</b>${sh.edit && feat('collab') ? '<span class="badge">can edit</span>' : ''}<span class="shares-list-url">${esc(sh.url)}</span></span>` +
    `<button type="button" class="btn" data-act="copy">Copy</button><button type="button" class="btn danger" data-act="stop">Stop</button>`;
  li.querySelector('[data-act="copy"]').onclick = async () => { try { await navigator.clipboard.writeText(sh.url); toast('Link copied'); } catch { toast(sh.url); } };
  li.querySelector('[data-act="stop"]').onclick = async () => {
    if (!(await confirmDlg(`Stop sharing “${label}”? The link stops working.`, { ok: 'Stop sharing', danger: true }))) return;
    try { await onStop(); } catch (e) { toast(e.message); }
  };
  return li;
}

async function loadShares() {
  const ul = $('#shares-list');
  let r;
  try { r = await api('GET', '/api/shares'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  $('#shares-blocked').hidden = !r.blocker;
  $('#shares-blocked').textContent = r.blocker || '';
  $('#shares-empty').hidden = !!r.blocker || r.shares.length > 0;
  ul.hidden = !r.shares.length;
  ul.innerHTML = '';
  for (const sh of r.shares) {
    ul.append(shareRow(sh, async () => { await api('DELETE', `/api/shares?token=${enc(sh.token)}`); loadShares(); loadShareIndex(); }));
  }
  loadAllShares(!!r.blocker);
}

/** Admins: every user's links, one list per user. */
async function loadAllShares(blocked) {
  const box = $('#shares-all');
  box.hidden = !isAdmin() || blocked;
  if (box.hidden) return;
  const groups = $('#shares-all-groups');
  let r;
  try { r = await api('GET', '/api/shares/all'); } catch (e) { groups.innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
  groups.innerHTML = '';
  $('#shares-all-empty').hidden = r.users.length > 0;
  for (const g of r.users) {
    const h = document.createElement('h5');
    h.className = 'shares-owner';
    h.textContent = g.owner === S.me.user.name ? `${g.owner} (you)` : g.owner;
    const ul = document.createElement('ul');
    ul.className = 'users';
    for (const sh of g.shares) {
      ul.append(shareRow(sh, async () => { await api('DELETE', `/api/shares/all?token=${enc(sh.token)}`); loadShares(); loadShareIndex(); }));
    }
    groups.append(h, ul);
  }
}

// ---- branding: server-wide name, logo and favicon
/** Show the server's branding everywhere it appears (the server also fills it into the page it sends). */
/**
 * The sign-in screen's look (Settings → Appearance → Sign-in screen) on `box`: the real #login, or
 * the small preview in Settings. `look` = { theme, accent, bg, dim, message, image }.
 */
function applyLoginLook(look = {}, box = $('#login')) {
  if (look.theme) box.dataset.theme = look.theme; else delete box.dataset.theme;
  box.style.setProperty('--login-accent', look.accent || '');
  if (look.accent) box.style.setProperty('--accent', look.accent); else box.style.removeProperty('--accent');
  const img = look.image ? `url("${String(look.image).replace(/["\\\n]/g, '')}")` : '';
  const shade = img && look.dim ? 'linear-gradient(rgba(0,0,0,.45), rgba(0,0,0,.45)), ' : '';
  box.style.background = img ? `${shade}${img} center / cover no-repeat, ${look.bg || 'var(--bg)'}` : look.bg || '';
  box.classList.toggle('has-picture', !!img);
  const msg = box.querySelector('.login-message, .ll-msg');
  if (msg) { msg.textContent = look.message || ''; msg.hidden = !look.message; }
}

function applyBranding(b) {
  if (!b) return;
  S.brand = b;
  if (!loginPreview) applyLoginLook(b.login);
  document.querySelectorAll('.brand-name').forEach((x) => (x.textContent = b.name));
  document.querySelectorAll('.brand img').forEach((x) => (x.src = b.logo));
  const fav = document.querySelector('link[rel="icon"]');
  if (fav && fav.getAttribute('href') !== b.favicon) { fav.removeAttribute('type'); fav.href = b.favicon; }
  document.title = S.mode === 'note' && S.path ? `${basename(S.path)} · ${b.name}` : b.name;
}
const brandDraft = {}; // kind → data: URL, or null to go back to the default
const canBrand = () => !S.me?.demo && (!isMulti() || isAdmin());
function renderBranding() {
  const b = S.brand || { name: 'Tickmark', logo: '/icons/icon.svg', favicon: '/icons/icon.svg' };
  for (const k of Object.keys(brandDraft)) delete brandDraft[k];
  $('#brand-name').value = b.customName ? b.name : '';
  const editable = canBrand();
  $('#branding-wrap').hidden = !editable; // only admins see (and change) branding
  $('#brand-admin-note').hidden = editable || !!S.me?.demo;
  for (const x of document.querySelectorAll('.brand-pane input, .brand-pane button')) x.disabled = !editable;
  renderBrandImages();
  $('#btn-brand-reset').disabled = !editable || !(b.customName || b.hasLogo || b.hasFavicon);
  $('#brand-state').textContent = '';
  renderLoginLook();
}
function renderBrandImages() {
  const b = S.brand || {};
  for (const card of document.querySelectorAll('.brand-img')) {
    const k = card.dataset.kind;
    const draft = brandDraft[k];
    const logo = brandDraft.logo !== undefined ? brandDraft.logo || '/icons/icon.svg' : b.logo || '/icons/icon.svg';
    card.querySelector('.brand-preview').src = draft !== undefined ? draft || (k === 'favicon' ? logo : '/icons/icon.svg')
      : k === 'favicon' ? (b.hasFavicon ? b.favicon : logo) : b.logo || '/icons/icon.svg';
    const custom = draft !== undefined ? !!draft : k === 'logo' ? !!b.hasLogo : !!b.hasFavicon;
    card.querySelector('[data-act="clear"]').disabled = !custom || !canBrand();
  }
}
for (const card of document.querySelectorAll('.brand-img')) {
  const input = card.querySelector('input[type=file]');
  card.querySelector('[data-act="pick"]').onclick = () => input.click();
  card.querySelector('[data-act="clear"]').onclick = () => { brandDraft[card.dataset.kind] = null; renderBrandImages(); };
  input.onchange = () => {
    const f = input.files[0];
    input.value = '';
    if (!f) return;
    if (f.size > 1024 * 1024) return toast('Images must be 1 MB or smaller');
    const r = new FileReader();
    r.onload = () => { brandDraft[card.dataset.kind] = r.result; renderBrandImages(); };
    r.readAsDataURL(f);
  };
}
$('#btn-brand-reset').onclick = async () => {
  if (!(await confirmDlg('Put back the Tickmark name, logo and favicon for everyone?', { ok: 'Reset', danger: true }))) return;
  try {
    applyBranding(await api('PUT', '/api/branding', { name: '', logo: null, favicon: null }));
    renderBranding();
    $('#brand-state').textContent = 'Back to the defaults';
  } catch (e) { toast(e.message); }
};
$('#btn-brand-save').onclick = async () => {
  try {
    const b = await api('PUT', '/api/branding', { name: $('#brand-name').value, ...brandDraft });
    applyBranding(b);
    renderBranding();
    $('#brand-state').textContent = 'Saved';
  } catch (e) { toast(e.message); }
};

// ---- Settings → Appearance → Sign-in screen (admins): changes show in the small preview as you
// make them; Save puts them on the real sign-in screen, Full-screen preview shows that before saving.
const llDraft = { look: null, image: undefined }; // image: data: URL, null (remove), undefined (unchanged)
let loginPreview = false;
function llLook() {
  const accentOn = $('#ll-accent-on').checked, bgOn = $('#ll-bg-on').checked;
  const saved = S.brand?.login || {};
  return {
    theme: $('#ll-theme').value || undefined,
    accent: accentOn ? $('#ll-accent').value : undefined,
    bg: bgOn ? $('#ll-bg').value : undefined,
    dim: $('#ll-dim').checked,
    message: $('#ll-message').value.trim(),
    image: llDraft.image !== undefined ? llDraft.image : saved.image || null,
  };
}
function renderLoginLook() {
  const wrap = $('#login-look-wrap');
  wrap.hidden = !canBrand() || S.me?.demo;
  if (wrap.hidden) return;
  $('#login-look-off').hidden = isMulti();
  const sel = $('#ll-theme');
  if (sel.options.length < 2) sel.insertAdjacentHTML('beforeend', THEMES.filter(([id]) => id !== 'system').map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join(''));
  const l = S.brand?.login || {};
  llDraft.image = undefined;
  sel.value = l.theme || '';
  $('#ll-accent-on').checked = !!l.accent; $('#ll-accent').value = l.accent || '#2f7d6d';
  $('#ll-bg-on').checked = !!l.bg; $('#ll-bg').value = l.bg || '#f7f6f3';
  $('#ll-dim').checked = !!l.dim;
  $('#ll-message').value = l.message || '';
  $('#ll-state').textContent = '';
  llPreview();
}
function llPreview() {
  const look = llLook();
  $('#ll-accent').disabled = !$('#ll-accent-on').checked;
  $('#ll-bg').disabled = !$('#ll-bg-on').checked;
  $('#ll-image-clear').disabled = !look.image;
  $('#ll-dim').disabled = !look.image;
  const box = $('#ll-preview');
  applyLoginLook(look, box);
  box.querySelector('#ll-logo').src = S.brand?.logo || '/icons/icon.svg';
  box.querySelector('.ll-name').textContent = S.brand?.name || 'Tickmark';
  if (loginPreview) applyLoginLook(look);
}
for (const id of ['ll-theme', 'll-accent-on', 'll-accent', 'll-bg-on', 'll-bg', 'll-dim', 'll-message']) $('#' + id).addEventListener('input', llPreview);
$('#ll-image-pick').onclick = () => $('#ll-image-file').click();
$('#ll-image-file').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > 3 * 1024 * 1024) return toast('The background picture must be 3 MB or smaller');
  const r = new FileReader();
  r.onload = () => { llDraft.image = r.result; if (!$('#ll-dim').checked && !S.brand?.login?.image) $('#ll-dim').checked = true; llPreview(); };
  r.readAsDataURL(f);
};
$('#ll-image-clear').onclick = () => { llDraft.image = null; llPreview(); };
$('#btn-ll-save').onclick = async () => {
  const { image, ...look } = llLook();
  try {
    const b = await api('PUT', '/api/branding', { login: look, ...(llDraft.image !== undefined ? { loginbg: llDraft.image } : {}) });
    applyBranding(b);
    renderLoginLook();
    $('#ll-state').textContent = 'Saved';
  } catch (e) { toast(e.message); }
};
$('#btn-ll-reset').onclick = async () => {
  if (!(await confirmDlg('Put the sign-in screen back to its default look for everyone?', { ok: 'Reset', danger: true }))) return;
  try {
    applyBranding(await api('PUT', '/api/branding', { login: null, loginbg: null }));
    renderLoginLook();
    $('#ll-state').textContent = 'Back to the default';
  } catch (e) { toast(e.message); }
};
$('#btn-ll-full').onclick = () => {
  loginPreview = true;
  const me = S.me || {};
  $('#login-local').hidden = me.localLogin === false;
  $('#login-sso').hidden = !me.sso;
  $('#login-or').hidden = me.localLogin === false || !me.sso;
  $('#login-msg').textContent = '';
  $('#login-preview-close').hidden = false;
  applyLoginLook(llLook());
  setDlg.close();
  $('#login').hidden = false;
  $('#login-preview-close').focus();
};
$('#login-preview-close').onclick = () => {
  loginPreview = false;
  $('#login').hidden = true;
  $('#login-preview-close').hidden = true;
  applyLoginLook(S.brand?.login);
  openSettings('appearance');
  setTimeout(() => $('#login-look').scrollIntoView({ block: 'start' }), 50);
};


form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const accounts = [...accountsEl.children].map((box) => {
    const sel = field(box, 'calendarUrl');
    return {
      id: box.dataset.id || undefined,
      name: field(box, 'name').value.trim(),
      url: field(box, 'url').value.trim(), username: field(box, 'username').value.trim(), password: field(box, 'password').value,
      calendarUrl: sel.value === NEW_LIST ? '' : sel.value, calendarName: sel.value && sel.value !== NEW_LIST ? sel.selectedOptions[0]?.textContent || '' : '',
      itemTags: field(box, 'itemTags').value, sectionTags: field(box, 'sectionTags').value, inboxFile: field(box, 'inboxFile').value,
      newOnly: field(box, 'newOnly').checked, eventsNewOnly: field(box, 'eventsNewOnly').checked,
      eventsColor: field(box, 'eventsColor').dataset.value || '',
      eventsUrl: field(box, 'eventsUrl').value, eventsName: field(box, 'eventsUrl').value ? field(box, 'eventsUrl').selectedOptions[0]?.textContent || '' : '',
    };
  // An untouched blank account box is not an account.
  }).filter((a) => a.id || a.url || a.calendarUrl);
  const body = { accounts, clientSyncMinutes: form.clientSyncMinutes.value, serverSyncMinutes: form.serverSyncMinutes.value, moveCompleted: form.moveCompleted.checked };
  try {
    S.config = await api('PUT', '/api/config', body);
    store.set('config', S.config);
    // Re-render the account boxes so new accounts pick up their saved ids.
    openSettings(S.settingsSection);
    toast('Settings saved');
    setupSyncTimer();
    renderSync();
    renderPreview();
    if (syncConfigured()) runSync({ manual: true });
  } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- sync history (per account)
const logDlg = $('#dlg-synclog');
const PRIO = { 1: '🔺 high', 5: '🔼 medium', 9: '🔽 low' };
function showValue(field, v) {
  if (v == null || v === '' || v === 0) return field === 'done' ? 'not done' : '—';
  if (field === 'done') return v ? 'done' : 'not done';
  if (field === 'priority') return PRIO[v] || String(v);
  if (field === 'repeats') return describeRecurrence(v);
  if (field === 'title') return `“${v}”`;
  return String(v);
}
async function openSyncLog(id, name) {
  logDlg.dataset.id = id;
  $('#synclog-title').textContent = `Sync history · ${name}`;
  $('#synclog-list').innerHTML = '<li class="note">Loading…</li>';
  if (!logDlg.open) logDlg.showModal();
  try { logDlg.runs = await api('GET', `/api/sync/history?account=${enc(id)}`); } catch (e) { $('#synclog-list').innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  renderSyncLog();
}
function renderSyncLog() {
  const only = $('#synclog-changes').checked;
  const changed = (r) => r.error || r.errors?.length || Object.values(r.counts || {}).some(Boolean);
  const runs = (logDlg.runs || []).filter((r) => !only || changed(r));
  const ul = $('#synclog-list');
  if (!runs.length) { ul.innerHTML = `<li class="note">${only ? 'No syncs changed anything lately.' : 'No syncs yet. They show up here from now on.'}</li>`; return; }
  ul.innerHTML = runs.map((r) => {
    const c = r.counts || {};
    const sent = (c.created || 0) + (c.pushed || 0) + (c.deletedRemote || 0), got = (c.pulled || 0) + (c.imported || 0) + (c.deletedLocal || 0);
    const summary = r.error ? esc(r.error) : sent || got || r.errors?.length
      ? [sent && `↑ ${sent} sent`, got && `↓ ${got} received`, r.errors?.length && `${r.errors.length} failed`].filter(Boolean).join(' · ')
      : 'No changes';
    const items = (r.items || []).map((it) => {
      const what = { created: 'new task', updated: 'changed', deleted: 'deleted', new: 'new task' }[it.kind] || it.kind;
      const ch = (it.changes || []).map((x) => `${esc(x.field)}: ${esc(showValue(x.field, x.from))} → ${esc(showValue(x.field, x.to))}`).join('; ');
      return `<li class="${it.dir}"><span class="arrow" title="${it.dir === 'sent' ? 'Sent to the server' : 'Received from the server'}">${it.dir === 'sent' ? '↑' : '↓'}</span>` +
        `<span><b>${esc(it.title || '(untitled)')}</b> <span class="meta">${esc(what)}${it.path ? ` · ${esc(basename(it.path))}` : ''}</span>${ch ? `<span class="chg">${ch}</span>` : ''}</span></li>`;
    }).join('') + (r.more ? `<li class="note">…and ${r.more} more</li>` : '') + (r.errors || []).map((e) => `<li class="err"><span class="arrow">!</span><span>${esc(e)}</span></li>`).join('');
    const d = new Date(r.at);
    return `<li class="run ${r.error ? 'bad' : changed(r) ? 'changed' : 'quiet'}"><details${items ? '' : ' class="no-items"'}><summary>` +
      `<span class="dot"></span><span class="when" title="${esc(d.toLocaleString())}">${esc(d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }))}</span>` +
      `<span class="sum">${summary}</span></summary>${items ? `<ul class="items">${items}</ul>` : ''}</details></li>`;
  }).join('');
}
$('#synclog-changes').onchange = renderSyncLog;

// ---------------------------------------------------------------- deleted tasks
const SOURCE = { notes: 'removed from your notes', remote: 'deleted in a task app', both: 'deleted in both places' };

/** Tasks a sync put in Deleted tasks. Removing a tag deletes the todo but keeps the line, so it isn't counted. */
const trashedCount = (r) => (r ? r.trashed ?? r.deletedLocal + r.deletedRemote : 0);
/**
 * After any sync (this device's, another's, or the server's timer) that brought in new tasks or
 * deleted some, say so, with a way to look: open the note they arrived in, or Deleted tasks.
 */
function noticeDeletions(st) {
  const r = st.lastResult;
  const gone = trashedCount(r), added = r?.imported || 0;
  if ((!gone && !added) || !st.lastRun || st.lastRun === S.deletionsNoticed) return;
  S.deletionsNoticed = st.lastRun;
  if (Date.now() - new Date(st.lastRun) > 60000) return; // an old result replayed on connect
  const notes = r.importedNotes || [];
  const parts = [], actions = [];
  if (added) {
    parts.push(`${added} new task${added === 1 ? '' : 's'}${notes.length === 1 ? ` in ${basename(notes[0])}` : ''}`);
    if (notes.length) actions.push({ label: gone ? 'Review new' : 'Review', run: () => openNewTasks(notes) });
  }
  if (gone) {
    parts.push(`${gone} synced task${gone === 1 ? ' was' : 's were'} deleted`);
    actions.push({ label: added ? 'Review deleted' : 'Review', run: () => openSettings('deleted') });
  }
  toast(parts.join(' · '), actions);
}
/** Open the note new tasks arrived in (a menu to pick one if they went to several). */
function openNewTasks(notes) {
  if (notes.length === 1) return open(notes[0]);
  showMenu(el.sync, notes.map((p) => ({ label: basename(p), run: () => open(p) })));
}

const delDlg = $('#dlg-deleted');
/** The Deleted tasks dialog: every note's, or (with `path`) just the tasks deleted from that note. */
function openDeleted({ path = null } = {}) {
  S.deletedScope = path;
  loadDeleted();
  if (!delDlg.open) delDlg.showModal();
}

/** The Deleted tasks list, in its dialog ('dlg', which can be one note's) or in Settings ('set'). */
const DEL_VIEWS = {
  dlg: { ul: '#deleted-list', empty: '#deleted-empty', btn: '#btn-empty-deleted' },
  set: { ul: '#set-deleted-list', empty: '#set-deleted-empty', btn: '#btn-set-empty-deleted' },
};
async function loadDeleted(view = 'dlg') {
  const v = DEL_VIEWS[view];
  const ul = $(v.ul);
  let list;
  try { list = await api('GET', '/api/deleted'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  const scope = view === 'dlg' ? S.deletedScope : null;
  if (scope) list = list.filter((d) => d.path === scope);
  if (view === 'dlg') {
    const scopeEl = $('#deleted-scope');
    scopeEl.hidden = !scope;
    if (scope) scopeEl.querySelector('b').textContent = basename(scope);
  }
  $(v.empty).textContent = scope ? 'Nothing deleted from this note recently.' : 'Nothing deleted recently.';
  $(v.empty).hidden = list.length > 0;
  $(v.btn).hidden = !list.length || !!scope;
  ul.hidden = !list.length;
  ul.innerHTML = '';
  for (const d of list) {
    const li = document.createElement('li');
    const account = d.accountName && S.config?.accounts?.length > 1 ? d.accountName : null;
    // Where it was: the note, and the heading it sat under, so similar tasks are easy to tell apart.
    // (A note's own title heading, like "# Work" in Work.md, adds nothing.)
    const section = d.section && d.section.toLowerCase() !== basename(d.path || '').toLowerCase() ? d.section : null;
    const where = d.path ? `<span class="where">${esc(basename(d.path))}${section ? ` <span class="sep">›</span> <span class="section">${esc(section)}</span>` : ''}</span>` : '';
    li.innerHTML = `<span class="what"><b class="${d.model.done ? 'done-title' : ''}">${esc(d.title || '(untitled)')}</b>` +
      (where ? `<span class="meta">${where}</span>` : '') +
      `<span class="meta">${esc(SOURCE[d.source] || 'deleted')} ${esc(relTime(d.deleted_at))}${account ? ' · ' + esc(account) : ''}</span></span>` +
      `<span class="acts"><button type="button" class="btn" data-act="restore">Restore</button>` +
      `<button type="button" class="icon-btn" data-act="forget" aria-label="Delete ${esc(d.title)} forever" title="Delete forever">` +
      `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>`;
    li.querySelector('[data-act="restore"]').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try {
        const r = await api('POST', '/api/deleted/restore', { id: d.id });
        const into = r.section && r.section.toLowerCase() !== basename(r.path).toLowerCase() ? ` › ${r.section}` : '';
        toast(`Restored “${d.title}” to ${basename(r.path)}${into}`, { label: 'Open', run: () => { delDlg.close(); if (setDlg.open) setDlg.close(); open(r.path); } });
        loadDeleted(view);
        if (r.path === S.path) reloadIfClean();
        if (syncConfigured()) scheduleSync(1500);
      } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
    };
    li.querySelector('[data-act="forget"]').onclick = async () => {
      if (!(await confirmDlg(`Delete “${d.title}” forever? It can't be restored after this.`, { ok: 'Delete forever', danger: true }))) return;
      try { await api('DELETE', `/api/deleted?id=${d.id}`); loadDeleted(view); } catch (err) { toast(err.message); }
    };
    ul.append(li);
  }
}
$('#btn-deleted-all').onclick = () => { S.deletedScope = null; loadDeleted(); };
for (const [view, v] of Object.entries(DEL_VIEWS)) {
  $(v.btn).onclick = async () => {
    if (!(await confirmDlg("Delete everything in Deleted tasks forever? None of it can be restored after this.", { ok: 'Delete all', danger: true }))) return;
    try { await api('DELETE', '/api/deleted?id=all'); loadDeleted(view); } catch (e) { toast(e.message); }
  };
}

// ---------------------------------------------------------------- trash (the sidebar's Trash button)
const trashDlg = $('#dlg-trash');
function openTrash() { loadTrash(); if (!trashDlg.open) trashDlg.showModal(); }

$('#btn-trash').onclick = () => openTrash();
/** How many things are in the trash, beside the sidebar's Trash button. */
async function updateTrashCount() {
  try { const n = (await api('GET', '/api/trash')).length; $('#trash-count').textContent = n ? String(n) : ''; } catch {}
}
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
async function loadTrash() {
  const ul = $('#trash-list');
  let list;
  try { list = await api('GET', '/api/trash'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  $('#trash-count').textContent = list.length ? String(list.length) : '';
  $('#trash-empty').hidden = list.length > 0;
  $('#btn-trash-empty').hidden = !list.length;
  ul.hidden = !list.length;
  ul.innerHTML = '';
  for (const t of list) {
    const li = document.createElement('li');
    const name = t.folder ? t.path.split('/').pop() : basename(t.path);
    const where = dirname(t.path);
    li.innerHTML = `<span class="what"><b>${t.folder ? '📁 ' : ''}${esc(name)}</b>` +
      `<span class="meta">${where ? `from <span class="where">${esc(where)}</span> · ` : ''}deleted ${esc(relTime(t.deletedAt))} · ` +
      `${t.folder ? `${t.notes} note${t.notes === 1 ? '' : 's'}, ` : ''}${fmtSize(t.size)}</span></span>` +
      `<span class="acts"><button type="button" class="btn" data-act="restore">Restore</button>` +
      `<button type="button" class="icon-btn" data-act="forget" aria-label="Delete ${esc(name)} forever" title="Delete forever">` +
      `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>`;
    li.querySelector('[data-act="restore"]').onclick = async () => {
      try {
        const r = await api('POST', '/api/trash/restore', { name: t.name });
        await loadTree();
        loadTrash();
        toast(`Restored ${t.folder ? 'folder' : ''} “${name}”${r.path !== t.path ? ` as ${r.path}` : ''}`,
          t.folder ? undefined : { label: 'Open', run: () => { trashDlg.close(); open(r.path); } });
      } catch (e) { toast(e.message); }
    };
    li.querySelector('[data-act="forget"]').onclick = async () => {
      if (!(await confirmDlg(`Delete “${name}” forever? It can't be restored after this.`, { ok: 'Delete forever', danger: true }))) return;
      try { await api('DELETE', `/api/trash?name=${enc(t.name)}`); loadTrash(); } catch (e) { toast(e.message); }
    };
    ul.append(li);
  }
}
$('#btn-trash-empty').onclick = async () => {
  if (!(await confirmDlg('Delete everything in the trash forever? None of it can be restored after this.', { ok: 'Empty trash', danger: true }))) return;
  try { await api('DELETE', '/api/trash?name=all'); loadTrash(); } catch (e) { toast(e.message); }
};

// ---------------------------------------------------------------- your account & users (multi-user mode)
function renderMe() {
  const multi = isMulti();
  $('#setup-admin').hidden = multi;
  $('#users-admin').hidden = !isAdmin();
  if (!multi) return;
  const u = S.me.user;
  $('#me-name').textContent = u.name;
  $('#me-badges').innerHTML = (u.admin ? '<span class="badge">admin</span>' : '') + (u.sso ? '<span class="badge">SSO</span>' : '');
  $('#me-password').hidden = !S.me.localLogin;
  $('#me-password-title').textContent = u.hasPassword ? 'Change password' : 'Set a password';
  $('#me-current-wrap').hidden = !u.hasPassword;
  $('#me-current').value = $('#me-new').value = '';
  $('#btn-change-password').textContent = u.hasPassword ? 'Change' : 'Set password';
  $('#new-user-password').placeholder = S.me.sso ? 'optional with SSO' : '';
  $('#users-note').textContent = 'Each user gets their own notes and CalDAV accounts.' +
    (S.me.sso ? ' People who sign in with SSO get an account automatically, unless the server is set up otherwise.' : '');
}

async function signOut() {
  if (!(await confirmDlg('Sign out of Tickmark on this device?', { ok: 'Sign out' }))) return;
  await flushSave();
  try { await api('POST', '/api/auth/logout'); } catch {}
  await clearApiCache();
  location.replace('/');
}
$('#btn-logout').onclick = () => signOut();

$('#btn-change-password').onclick = async () => {
  const pw = $('#me-new').value;
  if (pw.length < 8) return toast('Use at least 8 characters');
  try {
    await api('PUT', '/api/account/password', { current: $('#me-current').value, password: pw });
    S.me.user.hasPassword = true;
    renderMe();
    toast('Password changed. Other devices were signed out.');
  } catch (e) { toast(e.message); }
};

async function loadUsers() {
  if (!S.me?.user?.admin) return;
  const ul = $('#users-list');
  let list;
  try { list = await api('GET', '/api/users'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
  ul.innerHTML = '';
  for (const u of list) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="who">${esc(u.name)}${u.admin ? '<span class="badge">admin</span>' : ''}` +
      `${u.sso ? `<span class="badge" title="${esc(u.ssoLabel ? 'Signs in with SSO as ' + u.ssoLabel : 'Signs in with SSO')}">SSO</span>` : ''}` +
      `${u.ssoPending ? `<span class="badge pending" title="Will be paired with the SSO account ${esc(u.ssoPending)} when it first signs in">SSO: ${esc(u.ssoPending)}?</span>` : ''}` +
      `${u.sso && u.ssoLabel ? ` <span class="note">${esc(u.ssoLabel)}</span>` : ''}` +
      `${!u.hasPassword && !u.sso ? ' <span class="note">(no password)</span>' : ''}</span>` +
      `<button type="button" class="icon-btn" aria-label="Actions for ${esc(u.name)}"><svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/></svg></button>`;
    const self = u.name === S.me.user.name;
    li.querySelector('button').onclick = (e) => showMenu(e.currentTarget, [
      ...(self ? [] : [{ label: u.admin ? 'Remove admin rights' : 'Make admin', run: () => userAction('PUT', { name: u.name, admin: !u.admin }) }]),
      ...(S.me.localLogin ? [{ label: u.hasPassword ? 'Reset password…' : 'Set password…', run: async () => {
        const pw = await ask(`New password for ${u.name} (at least 8 characters)`);
        if (pw) userAction('PUT', { name: u.name, password: pw }, `${u.name}'s password was changed and their sessions signed out.`);
      } }] : []),
      ...(!u.sso && oidcOn() ? [{ label: u.ssoPending ? 'Change SSO pairing…' : 'Pair with SSO account…', run: () => pairSso(u, list) }] : []),
      ...(u.ssoPending ? [{ label: 'Cancel SSO pairing', run: () => userAction('PUT', { name: u.name, ssoPending: '' }) }] : []),
      ...(u.sso && !self ? [{ label: 'Unlink SSO identity', run: () => userAction('PUT', { name: u.name, unlinkSso: true }) }] : []),
      ...(self ? [] : [{ label: 'Remove user…', danger: true, run: async () => {
        if ((await confirmDlg(`Remove ${u.name}? They can no longer sign in. Their notes and settings stay on the server's disk.`, { ok: 'Remove', danger: true }))) userAction('DELETE', { name: u.name });
      } }]),
    ]);
    ul.append(li);
  }
}
/**
 * Pair a user who signs in with a password (or not at all yet) with an SSO account: one another user
 * already signs in with (an account SSO created by itself, say), or one that hasn't signed in yet.
 */
async function pairSso(u, list) {
  const others = list.filter((x) => x.sso && x.name !== u.name);
  const items = [
    ...others.map((x) => ({ label: `${x.name}'s SSO account`, detail: x.ssoLabel || '', run: async () => {
      if (!(await confirmDlg(`Pair ${u.name} with the SSO account ${x.name} signs in with${x.ssoLabel ? ` (${x.ssoLabel})` : ''}?\n\n` +
        `From then on that SSO sign-in opens ${u.name}'s notes. ${x.name} is signed out and ${x.hasPassword ? 'can still sign in with a password' : "can't sign in any more (remove it if you don't need its notes)"}.`, { ok: 'Pair' }))) return;
      userAction('PUT', { name: u.name, pairWith: x.name }, `${u.name} now signs in with that SSO account.`);
    } })),
    { label: 'An SSO account that hasn’t signed in yet…', detail: 'by username or email', run: async () => {
      const v = await ask(`SSO username or email to pair with ${u.name} (on its first sign-in)`, u.ssoPending || '');
      if (v != null && v.trim()) userAction('PUT', { name: u.name, ssoPending: v.trim() }, `The next SSO sign-in as ${v.trim()} opens ${u.name}'s notes.`);
    } },
  ];
  openPicker((q) => items.filter((it) => !q || (it.label + ' ' + it.detail).toLowerCase().includes(q.toLowerCase())), `Pair ${u.name} with…`);
}
const oidcOn = () => !!S.me?.sso;
async function userAction(method, body, done) {
  try {
    if (method === 'DELETE') await api('DELETE', `/api/users?name=${enc(body.name)}`);
    else await api(method, '/api/users', body);
    if (done) toast(done);
    loadUsers();
  } catch (e) { toast(e.message); }
}
$('#btn-add-user').onclick = async () => {
  const name = $('#new-user-name').value.trim(), password = $('#new-user-password').value;
  if (!name) return $('#new-user-name').focus();
  try {
    await api('POST', '/api/users', { name, password: password || undefined, admin: $('#new-user-admin').checked });
    $('#new-user-name').value = $('#new-user-password').value = '';
    $('#new-user-admin').checked = false;
    toast(`Added ${name.toLowerCase()}`);
    loadUsers();
  } catch (e) { toast(e.message); }
};

// ---------------------------------------------------------------- turning sign-in on (single-user mode)
$('#btn-setup-admin').onclick = async () => {
  const name = $('#setup-name').value.trim(), pw = $('#setup-password').value;
  if (!name) return $('#setup-name').focus();
  if (pw.length < 8) return toast('Use at least 8 characters for the password');
  if (pw !== $('#setup-password2').value) return toast("The passwords don't match");
  if (!(await confirmDlg(`Turn on sign-in with “${name.toLowerCase()}” as admin? Everyone, including you, will need to sign in from now on, starting right after this.`, { ok: 'Turn on sign-in' }))) return;
  await flushSave();
  try {
    const { user } = await api('POST', '/api/setup/admin', { name, password: pw });
    // Start over at the sign-in screen, as everyone else will.
    try {
      sessionStorage.setItem('tickmark:notice', `Sign-in is on. Sign in as ${user.name} to continue.`);
      sessionStorage.setItem('tickmark:username', user.name);
    } catch {}
    await clearApiCache();
    location.replace('/');
  } catch (e) { toast(e.message); }
};

// ---------------------------------------------------------------- single sign-on (admins)
const ssoForm = $('#sso-form');
const ssoFields = () => [...ssoForm.querySelectorAll('[data-k]')];
let ssoState = null;

async function loadSso() {
  $('#sso-needs-admin').hidden = isMulti();
  $('#sso-body').hidden = $('#sso-foot').hidden = !isAdmin();
  if (!isAdmin()) return;
  try { ssoState = await api('GET', '/api/admin/sso'); } catch (e) { toast(e.message); return; }
  renderSso();
}

function renderSso() {
  const st = ssoState;
  const locked = new Set(st.locked);
  $('#sso-status').innerHTML = `<span class="dot${st.enabled ? ' on' : ''}"></span>` + (st.enabled
    ? `SSO is on, via <b>${esc(st.values.TICKMARK_OIDC_ISSUER)}</b>. ${st.encrypted ? 'CalDAV settings are stored encrypted with the client secret.' : 'No client secret, so CalDAV settings are not encrypted.'}`
    : 'SSO is off. Fill in your provider’s details and save to turn it on.');
  $('#sso-problem').hidden = !st.problem;
  $('#sso-problem').textContent = st.problem || '';
  $('#sso-redirect').value = st.redirectUri;
  $('#btn-sso-off').hidden = !st.enabled || locked.has('TICKMARK_OIDC_ISSUER');
  for (const el of ssoFields()) {
    const k = el.dataset.k;
    const isLocked = locked.has(k);
    if (el.type === 'checkbox') {
      const v = st.values[k];
      el.checked = v ? /^(1|true|yes|on)$/i.test(v) : el.dataset.default === 'true';
    } else if (k === 'TICKMARK_OIDC_CLIENT_SECRET') {
      el.value = '';
      el.placeholder = st.secretSet ? '•••••• (unchanged)' : '';
    } else {
      el.value = st.values[k] || '';
    }
    if (k === 'TICKMARK_PUBLIC_URL') el.placeholder = st.suggestedPublicUrl;
    el.disabled = isLocked || (k === 'TICKMARK_OIDC_CLIENT_SECRET' && !st.masterKey);
    const label = el.closest('label');
    label.querySelector('.locked-tag')?.remove();
    if (isLocked) label.insertAdjacentHTML(el.type === 'checkbox' ? 'beforeend' : 'afterbegin', '<span class="locked-tag" title="Set in Tickmark’s environment (.env)">.env</span>');
  }
  $('#sso-locked-note').hidden = !locked.size;
  $('#sso-secret-note').textContent = locked.has('TICKMARK_OIDC_CLIENT_SECRET') ? ''
    : st.masterKey ? 'Stored encrypted in Tickmark’s database, with TICKMARK_SECRET_KEY from .env as the key. It also becomes the key for everyone’s CalDAV settings.'
    : 'To save a client secret here, first set TICKMARK_SECRET_KEY in .env (for example the output of: openssl rand -base64 32) and restart Tickmark.';
  $('#sso-test-msg').textContent = '';
}

$('#btn-copy-redirect').onclick = async () => {
  try { await navigator.clipboard.writeText($('#sso-redirect').value); toast('Redirect URI copied'); }
  catch { $('#sso-redirect').select(); }
};

$('#btn-sso-test').onclick = async () => {
  const msg = $('#sso-test-msg');
  msg.className = 'note';
  msg.textContent = 'Contacting the provider…';
  try {
    const r = await api('POST', '/api/admin/sso/test', { issuer: ssoForm.querySelector('[data-k="TICKMARK_OIDC_ISSUER"]').value });
    if (r.ok) {
      msg.textContent = `✓ Found the provider (${r.issuer}).` + (r.scopes?.includes('groups') ? ' It offers a “groups” scope; add it under Advanced if groups don’t come through.' : '');
    } else { msg.className = 'note err'; msg.textContent = r.error; }
  } catch (e) { msg.className = 'note err'; msg.textContent = e.message; }
};

async function saveSso(patch, done) {
  try {
    ssoState = await api('PUT', '/api/admin/sso', patch);
    renderSso();
    S.me = await api('GET', '/api/auth/me');
    store.set('me', S.me);
    renderMe();
    toast(done);
  } catch (e) { toast(e.message); }
}

ssoForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const patch = {};
  for (const el of ssoFields()) {
    if (el.disabled) continue;
    if (el.type === 'checkbox') patch[el.dataset.k] = el.checked ? 'true' : 'false';
    else if (el.dataset.k === 'TICKMARK_OIDC_CLIENT_SECRET') { if (el.value) patch[el.dataset.k] = el.value; }
    else patch[el.dataset.k] = el.value.trim();
  }
  if (!patch.TICKMARK_OIDC_ISSUER && !ssoState.enabled && !ssoState.locked.includes('TICKMARK_OIDC_ISSUER')) return toast('Enter the issuer URL');
  saveSso(patch, ssoState.enabled || patch.TICKMARK_OIDC_ISSUER ? 'SSO settings saved and applied' : 'Saved');
});

$('#btn-sso-off').onclick = async () => {
  if (!(await confirmDlg('Turn off single sign-on? People who only sign in with SSO won’t be able to get in until it’s back on. The client secret is kept, so encrypted settings stay readable.', { ok: 'Turn off', danger: true }))) return;
  saveSso({ TICKMARK_OIDC_ISSUER: '' }, 'SSO is off');
};

// ---------------------------------------------------------------- sign-in
async function clearApiCache() {
  try {
    for (const k of await caches.keys()) {
      const c = await caches.open(k);
      for (const req of await c.keys()) if (new URL(req.url).pathname.startsWith('/api/')) await c.delete(req);
    }
  } catch {}
}

let loginWaiter = null;
function showLogin(message = '', kind = 'err') {
  const me = S.me || {};
  // Someone else may sign in on this device: the last user's custom CSS doesn't style the sign-in page.
  window.tickmarkCss?.apply('');
  $('#login-local').hidden = me.localLogin === false;
  $('#login-sso').hidden = !me.sso;
  $('#login-sso').textContent = me.sso?.label || 'Sign in with SSO';
  $('#login-or').hidden = me.localLogin === false || !me.sso;
  $('#login-msg').textContent = message;
  $('#login-msg').className = `note ${kind}`;
  applyLoginLook(S.brand?.login);
  $('#login').hidden = false;
  if (me.localLogin !== false) setTimeout(() => $('#login-form').username.focus(), 50);
  return loginWaiter || (loginWaiter = new Promise((res) => { showLogin.done = res; }));
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (loginPreview) return $('#login-msg').textContent = 'This is a preview: sign-in is off here.';
  const f = e.currentTarget;
  $('#login-msg').textContent = '';
  try {
    const { user } = await api('POST', '/api/auth/login', { username: f.username.value.trim(), password: f.password.value });
    f.password.value = '';
    // Signing in as someone else mid-session: start clean rather than mix two people's state.
    if (S.me?.user && S.me.user.name !== user.name) { await clearApiCache(); return location.replace('/'); }
    S.me = { ...S.me, user };
    // Session ended mid-use: reload so live updates reconnect and edits held on the device get saved.
    if (S.booted) return location.reload();
    $('#login').hidden = true;
    loginWaiter = null;
    showLogin.done?.(user);
  } catch (err) { $('#login-msg').textContent = err.message; }
});

// ---------------------------------------------------------------- live updates from the server
function connectEvents() {
  const es = new EventSource(`/api/events?pid=${enc(PID)}`);
  es.addEventListener('file', (e) => {
    const d = JSON.parse(e.data);
    if (d.path !== S.path || d.hash === S.hash) return;
    // Someone else changed the note. Collaborating: send our edits now, and the server's merge comes back.
    if (othersHere().length && el.editor.value !== S.base) flushSave();
    else reloadIfClean();
  });
  es.addEventListener('presence', (e) => { S.presence = JSON.parse(e.data); renderPresence(); });
  es.addEventListener('tree', () => scheduleTree());
  // The server's copy of the events calendars changed (refreshed, or a setting): show the new one.
  es.addEventListener('events', () => { if (S.mode === 'calendar') loadEvents(true); });
  es.addEventListener('prefs', (e) => { const p = JSON.parse(e.data); if (S.config) S.config.prefs = p; applyPrefs(p); });
  es.addEventListener('sync', (e) => {
    S.sync = JSON.parse(e.data);
    renderSync();
    noticeDeletions(S.sync);
  });
  es.onopen = () => flushPending();
}

// ---------------------------------------------------------------- live collaboration (presence)
// Each tab says which note it has open (and the cursor's line). When others are on the same note,
// edits save within a second and theirs merge in as they arrive; chips show who's there.
const PID = Math.random().toString(36).slice(2) + Date.now().toString(36);
S.presence = { people: [], publicViewers: {} };
const othersHere = () => (S.mode === 'note' && S.collab ? S.presence.people.filter((p) => p.path === S.path && p.id !== PID) : []);
const cursorAt = () => lineCol(el.editor);
async function sendPresence() {
  const path = S.mode === 'note' ? S.path : null;
  const at = path ? cursorAt() : { line: null, col: null };
  if (path && path === sendPresence.path && at.line === sendPresence.line && at.col === sendPresence.col && Date.now() - sendPresence.at < 20000) return;
  Object.assign(sendPresence, { path, ...at, at: Date.now() });
  try {
    const r = await api('POST', '/api/presence', { id: PID, path, ...at });
    if (S.collab !== r.allowed) { S.collab = r.allowed; renderPresence(); }
  } catch {}
}
const slowPresence = debounce(sendPresence, 600), quickPresence = debounce(sendPresence, 150);
// With someone else in the note, cursors move for them within a moment.
const reportPresence = () => (!feat('collab') ? null : othersHere().length ? quickPresence() : slowPresence());
setInterval(() => { if (document.visibilityState === 'visible' && S.mode === 'note') reportPresence(); }, 25000);
el.editor.addEventListener('keyup', () => reportPresence());
el.editor.addEventListener('click', () => reportPresence());
el.editor.addEventListener('input', () => reportPresence());
addEventListener('pagehide', () => { fetch(`/api/presence?id=${enc(PID)}`, { method: 'DELETE', keepalive: true }).catch(() => {}); });
function renderPresence() {
  const box = $('#presence');
  const others = othersHere();
  const watching = S.collab && S.mode === 'note' ? S.presence.publicViewers?.[S.path] || 0 : 0;
  box.innerHTML = others.map((p) => {
    const who = p.name || 'You';
    const label = `${who} · ${p.device}${p.line != null ? ` · line ${p.line + 1}` : ''}`;
    return `<span class="pchip" style="--h:${hue(p.id)}" title="${esc(label)}">${esc((p.name || p.device || '?')[0].toUpperCase())}</span>`;
  }).join('') + (watching ? `<span class="pchip watch" title="${watching} ${watching === 1 ? 'person is' : 'people are'} viewing through the public link">👁 ${watching}</span>` : '');
  box.title = others.length ? 'Also editing this note: edits are shared within a second' : '';
  renderCursors();
}

// ---------------------------------------------------------------- global shortcuts
document.addEventListener('keydown', (e) => {
  if (e.key === 'F1') { e.preventDefault(); openPalette(); return; }
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); saveAndSync(); }
  else if (k === 'p' && e.shiftKey) { e.preventDefault(); openPalette(); }
  else if (k === 'p' || k === 'o') { e.preventDefault(); openSwitcher(); }
  else if (k === '/' || k === '?') { e.preventDefault(); openKeys(); }
  else if (k === 'e') { e.preventDefault(); cycleView(); }
  else if (k === 'n' && !e.shiftKey) { e.preventDefault(); newNote(); }
  else if (k === '\\') { e.preventDefault(); toggleSidebar(); }
  else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); setZen(!S.zen); }
  else if (k === 'f' && e.shiftKey) { e.preventDefault(); if (mobile.matches) el.app.classList.add('sidebar-open'); el.search.focus(); }
});

/** Use the theme and editor options saved on the server. Nothing saved yet: send this device's choices up. */
function applyPrefs(p) {
  if (!p || !Object.keys(p).length) {
    if (!S.config) return;
    api('PUT', '/api/config', { prefs: { theme: window.tickmarkTheme?.get() || 'system', vim: S.vim, lineNumbers: S.lineNumbers, zen: S.zen, zeroCounts: S.zeroCounts, wide: S.wide } })
      .then((c) => { S.config = c; store.set('config', c); }).catch(() => {});
    return;
  }
  prefsFromServer = true;
  try {
    if (p.theme && p.theme !== window.tickmarkTheme?.get()) { window.tickmarkTheme?.set(p.theme, { quiet: true }); if ($("#themes")?.childElementCount) renderThemes(); }
    if (p.vim !== undefined && p.vim !== S.vim) setVim(p.vim);
    if (p.lineNumbers !== undefined && p.lineNumbers !== S.lineNumbers) setLineNumbers(p.lineNumbers);
    if (p.zen !== undefined && p.zen !== S.zen) setZen(p.zen);
    if (p.zeroCounts !== undefined && p.zeroCounts !== S.zeroCounts) setZeroCounts(p.zeroCounts);
    if (p.wide !== undefined && p.wide !== S.wide) setWide(p.wide);
  } finally { prefsFromServer = false; }
}
addEventListener('tickmark-theme', (e) => savePref('theme', e.detail));

// ---------------------------------------------------------------- launching from the installed app
// The manifest's shortcuts open /?action=new|search|palette (long-press the app icon), and sharing
// text or a link to Tickmark from another app opens /?share_title=…&share_text=…&share_url=….
async function launchAction(q = new URLSearchParams(location.search), { first = true } = {}) {
  const action = q.get('action');
  const shared = ['share_title', 'share_text', 'share_url'].some((k) => q.has(k));
  const openPath = q.get('open'); // ?open=<note>&line=<n>: a note (at a line), e.g. from a desktop widget
  if (!action && !shared && !openPath) return false;
  if (first) history.replaceState(null, '', location.pathname + location.hash);
  if (openPath) {
    if (!S.files.some((f) => f.path === openPath)) { toast(`No note “${openPath.replace(/\.md$/i, '')}”`); return false; }
    await open(openPath, { line: q.has('line') ? +q.get('line') : null });
    return true;
  }
  if (action === 'new') { setVaultOpen(true); await newNote(''); return true; }
  if (action === 'search') {
    if (mobile.matches) el.app.classList.add('sidebar-open');
    setTimeout(() => el.search.focus(), 50);
    return false; // still open the last note behind it
  }
  if (action === 'palette') { setTimeout(openPalette, 50); return false; }
  if (!shared) return false;
  const title = (q.get('share_title') || '').trim(), text = (q.get('share_text') || '').trim(), link = (q.get('share_url') || '').trim();
  // Some apps put the link in the text; don't write it twice.
  const body = [text, link && !text.includes(link) ? link : ''].filter(Boolean).join('\n\n');
  const firstLine = (title || text.split('\n')[0] || link || '').replace(/https?:\/\/\S+/g, '').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
  const base = (firstLine.slice(0, 60).trim() || `Shared ${new Date().toISOString().slice(0, 10)}`);
  let path = base + '.md';
  for (let i = 1; S.files.some((f) => f.path.toLowerCase() === path.toLowerCase()); i++) path = `${base} ${i}.md`;
  try {
    await api('POST', '/api/file', { path, content: (title ? `# ${title}\n\n` : '') + body + '\n' });
    await loadTree();
    await open(path);
    toast(`Saved what you shared to ${path.replace(/\.md$/, '')}`);
  } catch (e) { toast(e.message); }
  return true;
}

// ---------------------------------------------------------------- themes and custom CSS (public/themes.js)
const { THEMES, allThemes, applyCustomCss, applyCustomThemes, renderCssEditor, renderThemes, swatch } = initThemes({ $, confirmDlg, S, api, debounce, esc, feat, setDlg, store, toast });

// ---------------------------------------------------------------- Calendar (public/calendar.js)
// Set up here, after everything it uses exists (it's handed functions and values, not imported).
const { openCalendar, loadEvents } = initCalendar({ $, confirmDlg, AT_ICON, AT_LABEL, S, api, applyView, ask, at, atPointer, basename, closeNote, closeProps, cmp, dirname, editBoard, el, enc, esc, flushSave, form, isTemplate, kanbanInsert, loadTree, mobile, open, removeTask, renderPresence, renderTree, reportPresence, scheduleSync, searchMenu, setTaskStateFiled, showMenu, sizeTitle, store, toast, today, updateSaveState });

// ---------------------------------------------------------------- boot
async function boot() {
  api('GET', '/api/branding').then(applyBranding).catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try { S.me = await api('GET', '/api/auth/me'); store.set('me', S.me); } catch (e) {
    S.me = store.get('me'); // offline: who signed in here last
    // Not knowing who you are would show the wrong notes and settings: stop and offer a reload instead.
    if (!S.me) throw new Error(`couldn't reach the server: ${e.message}`);
  }
  if (S.me?.mode === 'multi') {
    const err = new URLSearchParams(location.search).get('login_error');
    if (err) history.replaceState(null, '', location.pathname + location.hash);
    if (!S.me.user) {
      await clearApiCache();
      // Just turned sign-in on (Settings → Users): say so, and fill in the new admin's name.
      let notice = null, name = null;
      try {
        notice = sessionStorage.getItem('tickmark:notice'); name = sessionStorage.getItem('tickmark:username');
        sessionStorage.removeItem('tickmark:notice'); sessionStorage.removeItem('tickmark:username');
      } catch {}
      if (name) $('#login-form').username.value = name;
      const waiting = showLogin(err || notice || '', err ? 'err' : 'ok');
      if (name && !err) setTimeout(() => $('#login-form').password.focus(), 60);
      await waiting;
    }
    store.user = S.me.user.name;
    store.set('me', S.me);
    // Re-read per-user state now that we know whose it is.
    S.config = store.get('config');
    S.openFolders = new Set(store.get('openFolders', []));
  }
  try { S.config = await api('GET', '/api/config'); store.set('config', S.config); } catch {}
  if (S.config) { applyCustomCss(); applyCustomThemes(); applyPrefs(S.config.prefs); applyFeatures(); }
  if (S.me?.demo) {
    const d = $('#demo-banner');
    d.hidden = false;
    d.querySelector('.mins').textContent = S.me.demo.idleMinutes >= 120 ? `${Math.round(S.me.demo.idleMinutes / 60)} hours` : `${S.me.demo.idleMinutes} minutes`;
  }
  try { S.sync = await api('GET', '/api/sync'); } catch {}
  if (!(await loadTree())) throw new Error("couldn't load your notes from the server");
  connectEvents();
  setupSyncTimer();
  renderSync();
  applyView();
  const launched = await launchAction(); // a shortcut or share from the installed app
  if (launched) { /* it opened a note */ }
  else if (location.hash.length > 1) routeFromHash();
  else {
    const last = store.get('last');
    if (last && S.files.some((f) => f.path === last)) open(last, { push: false });
  }
  flushPending();
  S.booted = true;
  checkForUpdate();
  if (syncConfigured()) setTimeout(() => runSync(), 1500);
}
window.tickmarkStarted = true; // every file loaded and ran: theme.js's start-up check is satisfied
// Launched again while already open: the manifest's launch_handler (navigate-existing) reuses this
// window and loads the new address, which boot() handles; a browser that instead focuses the window
// and hands the address over (focus-existing) lands here.
if ('launchQueue' in window) {
  window.launchQueue.setConsumer((params) => {
    if (!S.booted || !params?.targetURL) return; // the first launch is this page load: boot() handles it
    const u = new URL(params.targetURL);
    if (u.origin === location.origin) launchAction(u.searchParams, { first: false });
  });
}
// If starting up fails part way (the server stopped answering, say), say so and offer a clean reload,
// rather than leave a half-started app with no notes.
boot().catch((e) => {
  console.error('Tickmark did not start:', e);
  const bar = $('#start-failed');
  bar.querySelector('.why').textContent = e?.message || String(e);
  bar.hidden = false;
});
$('#start-failed button').onclick = () => (window.tickmarkHeal ? window.tickmarkHeal(true) : location.reload());
