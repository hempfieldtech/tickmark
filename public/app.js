import { marked } from './vendor/marked.esm.js';
import { checkboxLines, changeItem, parseTasks, normTag, localDate, sortTasks, sortKeysFrom, SORT_KEYS, autoSort, fileByDue, dueHeadersFrom, DUE_BUCKETS, sortAfterDueChange } from './shared/tasks.js';
import { parseRecurrence, describeRecurrence } from './shared/recur.js';
import { textStats } from './shared/words.js';
import { parseFrontmatter, writeFrontmatter } from './shared/frontmatter.js';
import { parseConflicts, countConflicts, resolveConflicts } from './shared/conflicts.js';
import { highlight } from './shared/highlight.js';
import { safeUrl } from './shared/url.js';
import { cleanHtml, OWN } from './shared/html.js';
import { merge3 } from './shared/merge.js';
import { Vim } from './vim.js';
import { installFolds } from './editor-folds.js';
import { SYNC_ICON } from './shared/kanban.js';
import { textMirror, caretXY, lineCol, hue, cursorsHTML } from './shared/caret.js';
import { initCalendar } from './calendar.js';
import { initHabits, scopePickHTML } from './habits.js';
import { initMeetingNotes } from './meeting-note.js';
import { initWriting } from './writing-tools.js';
import { initBoards } from './boards.js';
import { initThemes } from './themes.js';
import { needsTouchDrag, initTouchDrag } from './touch-drag.js';
import { initPresence } from './presence.js';
import { initAccounts } from './accounts.js';
import { initRecovery } from './recovery.js';
import { initBranding } from './branding.js';
import { initPublicLinks } from './public-links.js';
import { initTemplates } from './templates.js';
import { initNoteHistory } from './note-history.js';
import { initProperties } from './properties.js';
import { initHelp } from './help.js';
import { initAbout } from './about.js';
import { initApiPanel } from './api-panel.js';
import { initShareDialog } from './share-dialog.js';
import { initSharedFolders, isShared } from './shared-folders.js';
import { initAttachments } from './attachments.js';
import { initExport } from './export.js';
import { drawFootnotes, footnoteClick, writingExtensions } from './shared/writing-md.js';
import { mathCode, mathExtensions, setMath } from './shared/math-md.js';
import { drawRich } from './diagrams.js';
import { initPalette } from './palette.js';
import { initWritingEditor } from './writing-editor.js';
import { initFileTree } from './file-tree.js';
import { splitItemNotes } from './shared/item-notes.js';
import { initTaskLists } from './task-lists.js';

// ---------------------------------------------------------------- the right page for this code
// The server stamps each module with the build it belongs to. If this app.js finds itself on a page
// from another build (a cached old page after an update, say), parts it needs are missing and it
// would only half start: no notes, every Settings section. Start over from the server instead.
const SELF_BUILD = '__TICKMARK_BUILD__';
const PAGE_BUILD = document.querySelector('meta[name="tickmark-build"]')?.content;
if (PAGE_BUILD && PAGE_BUILD !== 'dev' && !SELF_BUILD.startsWith('__') && SELF_BUILD !== PAGE_BUILD) window.tickmarkHeal?.(true, `the page (${PAGE_BUILD}) and the app (${SELF_BUILD}) came from different versions`);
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
const DEVICE_KEYS = new Set(['view', 'noSidebar', 'vim', 'lineNumbers', 'zen', 'zenAvail', 'zeroCounts', 'diagrams', 'wide', 'sideWidth', 'tabs']);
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

// This tab's id, sent with every request: the server marks the change notices of this tab's own saves
// with it, so the tab doesn't download what it just wrote (see the 'file' and 'tree' events).
const TAB = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
async function api(method, url, body) {
  const send = () => fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json', 'X-Tickmark-Tab': TAB } : { 'X-Tickmark-Tab': TAB },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  // The service worker answers some reads from its saved copy when the server can't be reached, and says so.
  const missed = (x) => !x || x.headers.get('X-Tickmark-Offline') === '1';
  let r = await send();
  // One request that didn't make it while online is often just that one (a dropped connection, the
  // server restarting): ask the server before saying offline, and try a read once more.
  let blip = false;
  if (missed(r) && !S.offline && await serverAnswers()) {
    blip = true;
    if (method === 'GET') r = (await send()) || r;
  }
  if (!r) { // no answer: callers tell this apart by the missing status (offline queue)
    if (blip) setTimeout(() => flushPending(), 1000); // a save kept on the device goes up after all
    else setOffline(true);
    const e = new Error(blip ? 'The connection to the server dropped for a moment: try again' : OFFLINE_NEEDS_SERVER); e.offline = true; throw e;
  }
  setOffline(missed(r) && !blip);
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
  mode: 'empty', // empty | note | calendar | habits
  openFolders: new Set(store.get('openFolders', [])),
  sync: { state: 'idle' },
  lastSyncAt: 0,
  me: null, // { mode: 'single' } or { mode: 'multi', user, localLogin, sso }
  sel: new Set(), // selected rows in the file tree: 'f:<note path>' / 'd:<folder path>'
  selecting: false, // selection mode (from a row's menu): plain clicks select
};
// Folding headings in the editor (editor-folds.js): el.editor.value and its selection stay the real text.
const folds = installFolds(el.editor, { store, path: () => S.path, onChange: () => { renderGutter(); renderCursors(); } });
let SF = null; // folders shared with other people (public/shared-folders.js), set up with the other parts at the end
/** The folder someone shared that the open note is in, or null for a note of your own. */
const sharedHere = () => (isShared(S.path) ? SF?.folderOf(S.path) || null : null);
/** The note list `path` belongs to: your own notes, or the notes of the shared folder it's in. */
const listOf = (path) => (isShared(path) ? SF?.files(path) || [] : S.files);
/** May this note be changed? Says so when not (someone shared it read-only). */
function mayEdit(path = S.path) {
  if (!isShared(path) || !SF || SF.canEdit(path)) return true;
  toast(`This note is ${SF.folderOf(path)?.owner || 'someone else'}'s, shared with you to read`);
  return false;
}
const tagOpts = () => sharedHere() || ({ itemTags: S.config?.itemTags || ['task'], sectionTags: S.config?.sectionTags || ['sync'] });
/** "Syncs with <account>" for a synced item's mark: an item tag wins over a section tag, earlier accounts
 *  win ties (as accountFor in server/sync.js). */
function syncMarkTitle(t) {
  if (sharedHere()) return `Syncs with ${sharedHere().owner}'s task list, not yours`;
  const accts = S.config?.accounts || [];
  const norm = (x) => String(x).replace(/^#/, '').trim().toLowerCase();
  const a = (t?.syncTags || []).map((g) => accts.find((x) => (x.itemTags || []).map(norm).includes(norm(g)))).find(Boolean)
    || (t?.scopeTags || []).map((g) => accts.find((x) => (x.sectionTags || []).includes(g))).find(Boolean);
  return a?.name ? `Syncs with ${a.name}` : 'Syncs with your CalDAV task list';
}
const syncConfigured = () => !!S.config?.accounts?.some((a) => a.url && a.calendarUrl);

// ---------------------------------------------------------------- offline
// The app is offline when it can't reach the Tickmark server (no network, away from home, server down).
// The sync button says so (red, Offline), so the notices that only repeat it stay quiet meanwhile.
const OFFLINE_NEEDS_SERVER = 'Tickmark is running offline, and this part needs the server. Changes to your notes are kept on this device and sync once the connection is back.';
function setOffline(on) {
  if (!!S.offline === on) return;
  S.offline = on;
  document.documentElement.classList.toggle('offline', on);
  $('#offline-banner').hidden = !on; // the notice at the top of the sidebar
  renderSync(); updateSaveState();
  if (document.getElementById('dlg-settings')?.open) showSection(S.settingsSection); // grey out (or bring back) the sections that need the server
  if (!on && Object.keys(prefQueue).length) sendPrefs(); // theme or editor changes made offline
  if (!on) { flushPending(); if (syncConfigured() && S.booted) scheduleSync(1500); } // back: upload what waited, then sync
}
/** Does the server answer? (/api/version always goes to the network, never to the saved copy.) */
async function serverAnswers() {
  try { return (await fetch('/api/version', { cache: 'no-store', signal: AbortSignal.timeout(4000) })).status < 500; } catch { return false; }
}
/** Is the server there? Asked twice, a moment apart, so one dropped request doesn't flash Offline. */
async function checkOnline() {
  let up = await serverAnswers();
  if (!up && !S.offline) { await new Promise((res) => setTimeout(res, 1000)); up = await serverAnswers(); }
  setOffline(!up);
  return !S.offline;
}
addEventListener('offline', () => setOffline(true));
$('#offline-check').onclick = async () => { if (await checkOnline()) toast('Back online'); else toast('Still offline: the server doesn\'t answer'); };
addEventListener('online', () => checkOnline());
setInterval(() => { if (S.offline) checkOnline(); }, 15000);

/** A short notice; `action` is { label, run } or a list of them (shown as buttons). */
function toast(msg, action) {
  if (S.offline && typeof msg === 'string') {
    // Offline: "kept on this device" notices only repeat what the sync button says; "needs the server"
    // shows at most once a minute, so trying a few things offline doesn't stack up notices.
    if (/^Offline\b/.test(msg)) return;
    if (msg.includes(OFFLINE_NEEDS_SERVER)) {
      if (Date.now() - (toast.offlineAt || 0) < 60000) return;
      toast.offlineAt = Date.now();
      msg = 'Offline: that needs the server. Changes to your notes are kept on this device and sync once the connection is back.';
      return showToast(msg, action);
    }
  }
  return showToast(msg, action);
}
function showToast(msg, action) {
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

/** A file size in B, KB or MB. */
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const cmp = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

const CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';

async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { toast(text); }
}

// ---------------------------------------------------------------- markdown rendering
let cbIndex = 0;
/** Number the next rendered checkbox from 0 again (each render of a whole note starts over). */
const resetCheckboxes = () => { cbIndex = 0; };
const today = () => localDate(new Date());
// One formatter each, kept: toLocaleDateString builds a new one per call, which made dates the slowest
// part of drawing a note with many dated items.
const dueFmt = { year: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }), short: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }) };
function fmtDue(date, time) {
  const d = new Date(date + 'T00:00');
  const label = (d.getFullYear() === new Date().getFullYear() ? dueFmt.short : dueFmt.year).format(d);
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
      const rich = mathCode(text, lang); // ```mermaid and ```math, when switched on
      if (rich) return rich;
      const h = highlight(text.replace(/\n$/, ''), lang);
      // ```tasks: the note preview turns it into a list of tasks (task-lists.js); elsewhere it's code.
      const list = /^tasks$/i.test((lang || '').trim()) ? ` data-task-list="${esc(text)}"` : '';
      return `<div class="codeblock"${list} data-family="${esc(h.family)}"${h.label ? ` data-lang="${esc(h.label)}"` : ''}><pre><code>${h.html}</code></pre></div>\n`;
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
    ...writingExtensions, // footnotes and callouts (shared/writing-md.js)
    ...mathExtensions, // $maths$ (shared/math-md.js)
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
      renderer(t) { return `<span class="due ${dueClass(t.date)}">📅 ${esc(fmtDue(t.date, t.time))}</span>`; },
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
      renderer(t) { const d = describeRecurrence(t.rule); return `<span class="due recur">🔁 ${esc(d)}</span>`; },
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
    t.textContent = ' ' + t.textContent.slice(m[0].length); // the space after the box, as [ ] items have
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'task-cb';
    cb.dataset.state = m[1] === '/' ? 'progress' : 'cancelled';
    if (m[1] === '-') cb.checked = true;
    host.insertBefore(cb, host.firstChild);
  });
  splitItemNotes(root); // a task's notes go on their own lines under it
  drawFootnotes(root); // numbered, and gathered at the end
}

/** Markdown to clean HTML for a container matching `scope`. */
const md = (text, scope) => { const h = cleanHtml(marked.parse(text), scope); return S.mode === 'note' && isShared(S.path) && SF ? SF.fileUrls(h, S.path) : h; };

/**
 * An Edit / Preview switch for a dialog's Markdown description (the card editor's, a new event's).
 * It opens on Preview when there is text and on Edit when there's none: call `ta.mdReset()` after
 * filling the field. A click on the preview (not on a link) goes back to editing.
 */
let descSeq = 0;
function mdToggle(ta) {
  const label = ta.closest('label');
  if (label && ta.id) label.htmlFor = ta.id; // the switch's buttons must not become the label's control
  const seg = document.createElement('span');
  seg.className = 'seg md-mode';
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', 'Show the description as');
  seg.innerHTML = '<button type="button" role="radio" data-m="edit">Edit</button><button type="button" role="radio" data-m="preview">Preview</button>';
  ta.before(seg);
  const view = document.createElement('div');
  view.className = 'md md-desc';
  view.dataset.scope = 'd' + ++descSeq;
  view.hidden = true;
  (label || ta).after(view);
  const set = (m) => {
    const pv = m === 'preview';
    if (pv) {
      const save = cbIndex;
      view.innerHTML = ta.value.trim() ? md(ta.value, `.md-desc[data-scope="${view.dataset.scope}"]`) : '<p class="note">No description yet.</p>';
      cbIndex = save;
      drawStates(view);
      drawRich(view);
      view.querySelectorAll('input').forEach((i) => (i.disabled = true));
    }
    ta.hidden = pv; view.hidden = !pv;
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.m === m)));
  };
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    set(b.dataset.m);
    if (b.dataset.m === 'edit') ta.focus();
  });
  view.addEventListener('click', (e) => { if (e.target.closest('a')) return; set('edit'); ta.focus(); });
  ta.mdReset = () => set(ta.value.trim() ? 'preview' : 'edit');
  ta.mdReset();
}
mdToggle($('#card-notes'));
mdToggle($('#cal-new-desc'));
mdToggle($('#hb-new-desc'));


// The preview is redrawn by parts: each new draw is built off the page, and only the top-level blocks
// whose HTML changed replace the old ones (the rest stay as they are, with their images, embeds and
// boards). A block's "signature" is its HTML as drawn before anything that depends on its place in
// the note (checkbox numbers, sync marks) or arrives later (embeds) is added.
const previewSig = new WeakMap(); // top-level preview node → its signature
let previewKey = ''; // what else a draw depends on: the note, its sync tags, add-ons; a change redraws all
/** How long the last preview draw took (ms): typing in a slow note waits for a pause (see onEdited). */
let previewMs = 0;
const BIG_NOTE = 600; // lines: a note this long shows its first part at once and the rest just after
const SLOW_PREVIEW = 40; // ms
const PREVIEW_PAUSE = 200; // ms

/** Where a long note's first part can end: a heading after line 150 (outside code), or nowhere. */
function firstPartEnd(body) {
  const lines = body.split('\n');
  if (lines.length < BIG_NOTE) return -1;
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (!fence && i >= 150 && /^#{1,6}\s/.test(lines[i]) && !lines[i - 1].trim()) return lines.slice(0, i).join('\n').length;
  }
  return -1;
}

/**
 * Draw the preview. `{ full: true }`: replace every block (for a change the blocks' HTML doesn't show,
 * such as a board's own settings). `{ first: true }`: a long note draws its first part now and the
 * rest in the next moment, so it shows at once.
 */
function renderPreview(opts) {
  if (S.mode !== 'note') return;
  const t0 = performance.now();
  const text = el.editor.value;
  let body = text, head = '';
  // The frontmatter isn't part of the text: Properties and Source show it.
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  if (fm) body = text.slice(fm[0].length);
  const nConf = countConflicts(text);
  if (nConf) {
    head = `<div class="conflict-banner"><span>This note has ${nConf === 1 ? 'a merge conflict' : `${nConf} merge conflicts`}: edits made here and elsewhere touched the same lines. Its tasks don't sync until it's settled.</span> <button type="button" class="btn small conflict-resolve">Resolve…</button></div>` + head;
  }
  cbIndex = 0;
  // `kanban: true` in the frontmatter: the preview is the note's checklist as a board.
  if (fm && isBoardNote(text) && feat('kanban')) {
    previewKey = '';
    el.preview.innerHTML = head + '<div class="board-note"></div>';
    renderKanban(el.preview.querySelector('.board-note'), S.path, text, null, S.path + '#');
    return;
  }
  const cut = opts?.first === true ? firstPartEnd(body) : -1;
  if (cut > 0) {
    body = body.slice(0, cut);
    const path = S.path;
    requestAnimationFrame(() => setTimeout(() => { if (S.path === path) renderPreview(); }, 0));
  }
  const fresh = document.createElement('div');
  fresh.innerHTML = head + md(body, '#preview');
  // Markdown only knows [ ] and [x]: turn "[/] …" and "[-] …" list items into checkboxes too.
  drawStates(fresh);
  // What each item's own text says (its state); the number markdown gave it is set below, on the page.
  fresh.querySelectorAll('input.task-cb').forEach((cb) => {
    cb.removeAttribute('data-i');
    const li = cb.closest('li');
    if (cb.dataset.state === 'progress') { cb.indeterminate = true; li?.classList.add('progress-item'); }
    if (cb.dataset.state === 'cancelled') li?.classList.add('cancelled-item');
    if (li) li.dataset.st = cb.dataset.state === 'progress' ? 'progress' : cb.dataset.state === 'cancelled' ? 'cancelled' : cb.checked ? 'done' : 'todo';
    if (cb.checked && li) {
      li.classList.add('done-item');
      li.querySelectorAll(':scope > .due, :scope > p > .due').forEach((d) => d.classList.remove('overdue', 'today'));
    }
  });
  if (!isTemplate(S.path)) markSyncScopes(fresh, text);

  const key = [S.path, !!sharedHere()?.edit, JSON.stringify([tagOpts().itemTags, tagOpts().sectionTags]), JSON.stringify((S.config?.accounts || []).map((a) => [a.name, a.sectionTags])), feat('kanban')].join('\0');
  const reuse = opts?.full !== true && key === previewKey;
  previewKey = key;
  el.preview.querySelector(':scope > .filter-banner')?.remove(); // applyTaskFilter puts it back
  const next = [...fresh.childNodes];
  const sigs = next.map((n) => (n.nodeType === 1 ? n.outerHTML : `#${n.nodeType}:${n.textContent}`));
  if (!reuse) el.preview.replaceChildren(...next);
  else {
    // Keep the unchanged blocks at the start and the end; replace what's between.
    const old = [...el.preview.childNodes];
    const same = (n, s) => previewSig.get(n) === s && !(n.nodeType === 1 && staleEmbeds(n));
    let a = 0, b = 0;
    while (a < old.length && a < next.length && same(old[a], sigs[a])) a++;
    while (b < old.length - a && b < next.length - a && same(old[old.length - 1 - b], sigs[next.length - 1 - b])) b++;
    const anchor = b ? old[old.length - b] : null;
    for (const n of old.slice(a, old.length - b)) n.remove();
    const add = next.slice(a, next.length - b);
    if (add.length) { const frag = document.createDocumentFragment(); frag.append(...add); el.preview.insertBefore(frag, anchor); }
  }
  next.forEach((n, i) => { if (n.parentNode === el.preview) previewSig.set(n, sigs[i]); });
  drawRich(el.preview); // maths and diagrams (diagrams.js); blocks that stayed keep theirs

  // Number the note's own checkboxes in document order (the order checkboxLines() lists their source
  // lines; an embed's checkboxes belong to the other note), and mark the ones that sync.
  const own = [...el.preview.querySelectorAll('input.task-cb')].filter((cb) => !cb.closest('.embed'));
  const lines = checkboxLines(text);
  const parsed = isTemplate(S.path) ? [] : parseTasks(text, tagOpts());
  const synced = new Set(parsed.filter((t) => t.synced).map((t) => t.line));
  // The 📅 mark: only on items already linked to a CalDAV task (they have their ^id); new ones get it
  // after their first sync.
  const linked = new Set(parsed.filter((t) => t.synced && t.blockId).map((t) => t.line));
  own.forEach((cb, i) => {
    cb.dataset.i = i;
    const line = lines[i];
    const li = cb.closest('li');
    cb.disabled = line == null || !!(sharedHere() && !sharedHere().edit);
    if (line == null) { delete cb.dataset.line; return; }
    cb.dataset.line = line;
    const on = synced.has(line), link = on && linked.has(line);
    cb.classList.toggle('synced', on);
    // Linked items say which account on their sync mark, not on the box.
    const title = on ? (link ? '' : 'Goes to your CalDAV task list at the next sync')
      : cb.dataset.state === 'progress' ? 'In progress' : cb.dataset.state === 'cancelled' ? 'Cancelled' : '';
    if (cb.title !== title) cb.title = title;
    const host = cb.parentElement.tagName === 'P' ? cb.parentElement : li;
    const mark = host?.querySelector(':scope > .sync-mark');
    if (link && !mark && host) {
      const m = document.createElement('span');
      m.className = 'sync-mark';
      m.title = syncMarkTitle(parsed.find((t) => t.line === line));
      m.innerHTML = SYNC_ICON;
      if (host !== li) host.append(m);
      else li.insertBefore(m, li.querySelector(':scope > .item-notes, :scope > ul, :scope > ol'));
    } else if (!link && mark) mark.remove();
  });
  el.preview.querySelectorAll('a.wikilink').forEach((a) => a.classList.toggle('missing', !a.dataset.target.startsWith('#') && !resolveLink(a.dataset.target)));
  applyFolds(true);
  applyTaskFilter();
  taskLists.fill(el.preview);
  fillEmbeds(el.preview, [S.path]);
  if (cut < 0) previewMs = performance.now() - t0;
}

/** The preview's sync scopes: a 📅 on each heading with a section tag (#sync), and a line at the
 * top when the note's own tags include one (then every checklist item in it syncs). */
/** The name of the CalDAV connection a section tag routes to (Settings → CalDAV), or a generic one. */
function accountNameFor(tag) {
  if (sharedHere()) return `${sharedHere().owner}'s task list`;
  const a = (S.config?.accounts || []).find((x) => (x.sectionTags || []).map(normTag).includes(normTag(tag)));
  return a?.name?.trim() || 'your CalDAV task list';
}
function markSyncScopes(root, text) {
  const sect = new Set(tagOpts().sectionTags.map(normTag));
  const mark = (title) => { const m = document.createElement('span'); m.className = 'sync-mark'; m.title = title; m.innerHTML = SYNC_ICON; return m; };
  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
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
    const banner = root.querySelector(':scope > .conflict-banner');
    if (banner) banner.after(note); else root.prepend(note);
  }
}

// ---- embedded notes: ![[Note]] and ![[Note#Heading]], read-only, up to three levels deep
const embedCache = new Map(); // path → { mtime, content }
// Which version of its note each embed shows (see staleEmbeds): a kept preview block whose embed is
// out of date is redrawn. dropEmbed() is called whenever an embedded note is known to have changed.
const embedVer = new Map(); // path → count of known changes
let embedGen = 0; // every embed at once (after time offline or in the background)
function dropEmbed(path) {
  if (path) { embedCache.delete(path); embedVer.set(path, (embedVer.get(path) || 0) + 1); } else { embedCache.clear(); embedGen++; }
}
function embedStamp(target) {
  const f = resolveLink(target.split('#')[0]);
  if (!f) return `-${embedGen}`;
  return `${f.path}|${f.mtime}|${embedVer.get(f.path) || 0}|${embedGen}|${localStorage.getItem(store.key(pendingKey(f.path))) ? 1 : 0}`;
}
/** This tab saved `content` to `path` (reply `r` of PUT/POST /api/file): keep the note list's date and the
 *  embed copy up to date from that, instead of downloading both again. */
function ownWrite(path, r, content) {
  const f = listOf(path).find((x) => x.path === path);
  if (f && r?.mtime) f.mtime = r.mtime;
  if (r?.mtime) embedCache.set(path, { mtime: r.mtime, content, hash: r.hash }); else dropEmbed(path);
  remember(path, content, r?.hash, r?.mtime);
}
// ---- notes opened recently, kept in memory so opening one again draws at once (see open())
const NOTE_MEM = 20;
const noteMem = new Map(); // path → { content, hash, mtime }, most recently used last
/** Keep the server's copy of a note (`content` and the `hash` the server gave that exact text). */
function remember(path, content, hash, mtime) {
  if (!path || !hash || content == null) return;
  noteMem.delete(path);
  noteMem.set(path, { content, hash, mtime });
  while (noteMem.size > NOTE_MEM) noteMem.delete(noteMem.keys().next().value);
}
/**
 * A note changed on the server (change notice `d`: path, hash, mtime): keep the note list's date for it
 * (no need to download the whole list for that) and forget a remembered copy that's now out of date.
 */
function noteChanged(d) {
  const f = listOf(d.path).find((x) => x.path === d.path);
  if (f && d.mtime) { f.mtime = d.mtime; if (d.size != null) f.size = d.size; saveTreeCopy(); }
  if (noteMem.get(d.path)?.hash !== d.hash) noteMem.delete(d.path);
}
const saveTreeCopy = debounce(() => store.set('tree', { files: S.files.filter((f) => !f.offline), folders: S.folders, inbox: S.inbox, sig: S.treeSig }), 1000);
/** The embeds of `path` already show its current text: mark them current, so the next redraw keeps them. */
function restampEmbeds(path) {
  for (const b of el.preview.querySelectorAll('span.embed[data-stamp]')) if (b.dataset.path === path) b.dataset.stamp = embedStamp(b.dataset.target);
}
const staleEmbeds = (node) => [...node.querySelectorAll('span.embed[data-stamp]')].some((b) => b.dataset.stamp !== embedStamp(b.dataset.target));
async function embedText(path) {
  const pend = store.get(pendingKey(path)); // changed offline and not uploaded yet: show that
  if (pend) return pend.content;
  const mtime = listOf(path).find((f) => f.path === path)?.mtime;
  const hit = embedCache.get(path);
  if (hit && hit.mtime === mtime) return hit.content;
  return (await fetchEmbed(path)).content;
}
const embedLoads = new Map(); // path → the download under way, so two embeds of one note share it
/** Download `path` for its embeds and cache it under the note list's date for it. */
function fetchEmbed(path) {
  if (embedLoads.has(path)) return embedLoads.get(path);
  const p = api('GET', `/api/file?path=${enc(path)}`).then((f) => {
    const mtime = listOf(path).find((x) => x.path === path)?.mtime;
    embedCache.set(path, { mtime, content: f.content, hash: f.hash });
    return f;
  }).finally(() => embedLoads.delete(path));
  embedLoads.set(path, p);
  return p;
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
/**
 * Another note changed on the server (a CalDAV sync, another device, another editor): if the open note
 * shows it as an embed or board, drop its cached copy and redraw. `path` null: every embed (after time
 * offline or in the background, when change notices may have been missed). Waits while a card or column
 * is being dragged, so a redraw never pulls it out from under the pointer.
 */
// The new copy is downloaded first and swapped in in one step, so an embed never goes empty (the text
// below it would jump), and a notice whose text the embed already shows redraws nothing. `d`: the change
// notice (its hash and modified time), when there is one.
async function refreshEmbedsOf(path, d = null) {
  const shownPaths = S.mode === 'note' && effectiveView() !== 'edit' ? embedPaths() : [];
  const paths = path ? (shownPaths.includes(path) ? [path] : []) : shownPaths;
  if (!paths.length) { if (d) noteChanged(d); dropEmbed(path); return; }
  if (el.preview.querySelector('.dragging')) {
    clearTimeout(refreshEmbedsOf.later);
    refreshEmbedsOf.later = setTimeout(() => refreshEmbedsOf(path, d), 800);
    return;
  }
  if (!path) for (const k of [...embedCache.keys()]) if (!paths.includes(k)) embedCache.delete(k); // not shown: just forget
  const path0 = S.path;
  let changed = false;
  await Promise.all(paths.map(async (p) => {
    const before = embedCache.get(p)?.hash;
    if (d && d.hash && d.hash === before) { noteChanged(d); restampCache(p); return; }
    try {
      embedCache.delete(p);
      if (d) noteChanged(d); // its new date, so the copy below is cached under it
      const f = await fetchEmbed(p);
      if (f.hash === before) { restampCache(p); return; }
    } catch { embedCache.delete(p); }
    embedVer.set(p, (embedVer.get(p) || 0) + 1);
    changed = true;
  }));
  if (changed && S.path === path0 && S.mode === 'note') schedulePreview();
  else if (S.path === path0) for (const p of paths) restampEmbeds(p);
}
/** The notes the open note's preview shows as embeds or boards. */
const embedPaths = () => [...new Set([...el.preview.querySelectorAll('span.embed[data-path]')].map((b) => b.dataset.path))];
/** The cached copy is still the one on screen, under the note list's (new) date for it. */
function restampCache(p) {
  const hit = embedCache.get(p), mtime = listOf(p).find((x) => x.path === p)?.mtime;
  if (hit) hit.mtime = mtime;
}
async function fillEmbeds(root, chain) {
  const path0 = S.path;
  for (const box of root.querySelectorAll('span.embed:not([data-done])')) {
    box.dataset.done = '1';
    box.dataset.stamp = embedStamp(box.dataset.target);
    const [name, heading] = box.dataset.target.split('#');
    const f = resolveLink(name);
    const title = `${f ? basename(f.path) : name}${heading ? ' › ' + heading : ''}`;
    box.innerHTML = `<a href="#" class="embed-title wikilink" data-target="${esc(box.dataset.target)}">${esc(title)}</a><span class="embed-body"></span>`;
    const body = box.querySelector('.embed-body');
    body.dataset.scope = ++embedSeq; // its own CSS styles only this embed (see shared/html.js)
    if (!f) { box.classList.add('missing'); body.textContent = 'No such note yet.'; continue; }
    box.dataset.path = f.path; // so a change to that note (a sync, another device) can redraw it: see refreshEmbedsOf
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
      drawRich(body);
      body.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
        const li = cb.closest('li');
        cb.className = 'task-cb embed-task';
        if (lines[i] == null) { cb.disabled = true; return; }
        cb.dataset.epath = f.path;
        cb.dataset.line = lines[i];
        if (cb.dataset.state === 'progress') { cb.indeterminate = true; li?.classList.add('progress-item'); }
        if (cb.dataset.state === 'cancelled') li?.classList.add('cancelled-item');
        if (cb.checked) li?.classList.add('done-item');
      });
      body.dataset.foldKey = `fold:${S.path}>${box.dataset.target}`;
      applyFolds(true, body);
      taskLists.fill(body);
      body.querySelectorAll('a.wikilink').forEach((a) => { if (!a.dataset.target.startsWith('#') && !resolveLink(a.dataset.target)) a.classList.add('missing'); });
      await fillEmbeds(body, [...chain, f.path]);
    } catch (e) { body.textContent = `Couldn't load it: ${e.message}`; }
  }
}

// ---- kanban boards: in boards.js (initBoards, set up near the end of this file).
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
// The change starts from the copy already on screen (the embed's), when there is one, so it shows at once;
// the upload carries that copy as its base, so the server merges it with anything changed meanwhile.
// Changes to one note are applied one after another: a second change made while the first is still
// fetching its starting copy waits for it, so it builds on the first instead of on the same old copy
// (two quick Calendar changes in one note lost the first that way). Only the uploads overlap.
const embedEditChain = new Map();
function editEmbedded(path, fn, { fresh = false } = {}) {
  if (!mayEdit(path)) return Promise.resolve();
  const prev = embedEditChain.get(path) || Promise.resolve();
  const step = prev.then(() => applyEmbeddedEdit(path, fn, fresh));
  const queued = step.then((changed) => changed, () => false);
  embedEditChain.set(path, queued);
  queued.then(() => { if (embedEditChain.get(path) === queued) embedEditChain.delete(path); });
  return step.then(async (changed) => {
    if (!changed) return;
    if (await flushPending({ only: path })) scheduleSync(1500);
    else if (S.offline) toast(`Offline: the change to ${basename(path)} is kept on this device and uploads when you're back online`);
    // Not offline: a newer change to the note is still on its way and uploads with its own flush.
  }).catch((e) => toast(`Couldn't change ${basename(path)}: ${e.message}`));
}
/** Apply one change to a note's queued copy (or the copy on screen) and show it; true if it changed. */
// `fresh` (Remove) always starts from the server's copy: deleting from a copy that's out of date could
// take out an item changed elsewhere meanwhile.
async function applyEmbeddedEdit(path, fn, fresh = false) {
  const pend = store.get(pendingKey(path));
  let base = null;
  if (!pend) {
    const hit = embedCache.get(path), mtime = listOf(path).find((f) => f.path === path)?.mtime;
    if (hit && hit.mtime === mtime && !fresh) base = hit.content;
    else base = (await fetchEmbed(path)).content;
  }
  const cur = pend ? pend.content : base;
  const next = fn(cur);
  if (next === cur) return false;
  queuePending(path, next, pend ? pend.baseContent : base);
  dropEmbed(path);
  renderPreview();
  return true;
}
/** Redraw the preview at the next frame, or after `wait` ms without another call (typing in a slow note). */
const schedulePreview = (() => {
  let raf = 0, timer = 0;
  return (wait = 0) => {
    cancelAnimationFrame(raf); clearTimeout(timer);
    if (wait) timer = setTimeout(() => (raf = requestAnimationFrame(renderPreview)), wait);
    else raf = requestAnimationFrame(renderPreview);
  };
})();

let W = null; // the writing tools (public/writing-tools.js), set up with the other parts at the end
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const TASK_STATES = [[' ', 'todo', 'to do'], ['/', 'progress', 'in progress'], ['x', 'done', 'done'], ['-', 'cancelled', 'cancelled']];
/** The bar under the note: words and characters, lines (with line numbers on), its checklist items by state, and its public link. */
function renderWordCount() {
  if (S.mode !== 'note') return;
  const text = el.editor.value;
  const { words, chars } = textStats(text);
  $('#wc-words').textContent = `${plural(words, 'word')} · ${plural(chars, 'character')}`;
  W?.wordBar(text, words); // reading time, selection, word goal, outline, daily note arrows
  const lines = text.split('\n');
  $('#wc-lines').hidden = !S.lineNumbers;
  if (S.lineNumbers) $('#wc-lines').textContent = plural(lines.length, 'line');
  const count = { ' ': 0, '/': 0, x: 0, '-': 0 };
  for (const ln of checkboxLines(text)) { const ch = lines[ln].match(/\[([ xX/-])\]/)?.[1]; if (ch) count[ch === 'X' ? 'x' : ch]++; }
  // A note without checklist items shows no counts at all. With some, to do and in progress always show (to
  // filter on) unless zero counts are turned off; a filtered state stays clickable at 0.
  const any = Object.values(count).some(Boolean);
  const shown = TASK_STATES.filter(([ch, cls]) => count[ch] || S.taskFilter.has(cls) || (any && S.zeroCounts && (cls === 'todo' || cls === 'progress')));
  const tasks = $('#wc-tasks');
  tasks.hidden = !shown.length;
  tasks.innerHTML = shown.map(([ch, cls, name]) => `<button type="button" class="st-count${S.taskFilter.has(cls) ? ' on' : ''}" data-st="${cls}" aria-pressed="${S.taskFilter.has(cls)}" title="${S.taskFilter.has(cls) ? 'Click to show all items' : `Click to filter by ${name}`}"><span class="st st-${cls}"></span>${count[ch]} ${name}</button>`).join('');
  tasks.removeAttribute('title');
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
  // In a shared note, links are to notes of that shared folder: never to your own notes by the same name.
  const list = listOf(S.path), root = isShared(S.path) ? S.path.split('/').slice(0, 2).join('/').toLowerCase() + '/' : '';
  return list.find((f) => f.path.toLowerCase().replace(/\.md$/, '') === root + t) ||
    list.find((f) => basename(f.path).toLowerCase() === t.split('/').pop()) || null;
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
  if (isShared(S.path)) return SF.newShared(/\//.test(name) ? joinPath(S.path.split('/').slice(0, 2).join('/'), dirname(name.replace(/^\/+/, ''))).replace(/\/$/, '') : dirname(S.path), basename(name));
  const file = (/\.md$/i.test(name) ? name : name + '.md');
  // [[Name]] makes the note next to the one linking to it; [[Folder/Name]] and [[/Name]] are from the vault's root.
  const path = /\//.test(file) || !S.path ? file.replace(/^\/+/, '') : joinPath(dirname(S.path), file);
  return createNoteFast(path);
}

// ---------------------------------------------------------------- editor
function setEditorText(text) {
  // Replace only the changed span so the cursor and scroll position survive external updates.
  const ed = el.editor, old = ed.value;
  if (old === text) return;
  rebaseClean(old, text);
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
const toggleTask = (text, lineNo, opts) => changeTask(text, lineNo, null, opts);

function changeTask(text, lineNo, ch, opts = {}) {
  // An item can't be completed while it has unchecked sub-items; cancelling it cancels them too.
  const r = changeItem(text, lineNo, ch, { ...opts, moveCompleted: (sharedHere() || S.config)?.moveCompleted !== false });
  if (r.open) toast(`Finish its ${r.open} sub-item${r.open === 1 ? '' : 's'} first`);
  return r.text;
}

function applyEdit(text) {
  if (!mayEdit()) return;
  setEditorText(text);
  onEdited({ now: true }); // a click (checkbox, shortcut), not typing: save straight away
}

function replaceRange(start, end, text) {
  if (!mayEdit()) return;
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

// ---- Leaving a note you typed in: Save, Discard or Keep editing. Typing still saves as you pause (so
// nothing is lost if the page closes), but until you press Save, S.clean keeps the note as it was
// before you started typing. Discard puts that back. Changes that aren't typing (a tick, a board move,
// an update from elsewhere) are carried into S.clean too, so Discard only takes back what was typed.
S.clean = null; // the note before the typing since it was opened or last saved; null: nothing typed
S.lastText = '';
function rebaseClean(before, after) {
  if (S.clean != null) {
    const m = merge3(before, S.clean, after);
    S.clean = m.conflicts ? null : m.text; // can't tell the typing apart any more: keep it all
  }
  S.lastText = after;
}
const typedChanges = () => S.mode === 'note' && S.clean != null && S.clean !== el.editor.value;
/** Ask before leaving a note with typed changes; false: stay. */
async function confirmLeave() {
  if (!typedChanges()) { S.clean = null; return true; }
  const r = await confirmDlg(`Save the changes to ${basename(S.path)}?`, { ok: 'Save', extra: 'Discard', cancel: 'Keep editing' });
  if (!r) return false;
  if (r === true) sortTyped();
  const clean = S.clean;
  S.clean = null;
  if (r === 'extra') { setEditorText(clean); toast('Changes discarded'); } // every caller saves (flushSave) next
  return true;
}
/** Saving what was typed: a note kept in due-date order is re-sorted if a typed change moved a due date. */
function sortTyped() {
  if (S.clean == null) return;
  const next = sortAfterDueChange(S.clean, el.editor.value, today());
  if (next !== el.editor.value) { setEditorText(next); schedulePreview(); }
}
/** Everything that has to agree before leaving the open note: the Properties panel, then typed changes. */
async function leaveNote() {
  if (S.mode !== 'note') return true;
  if (!(await closeProps())) return false;
  if (tabsActive() && tabOf(S.path)) { stashTab(); return true; } // its tab keeps what was typed: nothing to ask
  return confirmLeave();
}

// ---- Tabs (Settings → Features → Editor → Tabs, per device; not on phones). A row of open notes above the note.
// Opening a note replaces the current tab, unless that tab has typed changes (then it opens in a new
// one); a middle-click or "Open in new tab" always opens a new one. Switching tabs never asks; each
// tab keeps its place, its cursor and what was typed (S.clean, for Discard). Closing a tab with typed
// changes asks Save, Discard or Keep editing. The Calendar and Habits stay outside the tabs.
S.tabsOn = !!store.get('tabs', false);
S.tabs = []; // [{ path, clean, text, sel: [from, to], top, ptop }]
S.lastTab = null; // the tab last shown, for opening a note from the Calendar or Habits
const tabsActive = () => S.tabsOn && !mobile.matches;
const tabOf = (p) => S.tabs.find((t) => t.path === p);
const tabTyped = (t) => (S.mode === 'note' && t.path === S.path ? typedChanges() : t.clean != null && t.text != null && t.clean !== t.text);
/** Keep the open note's place and typed changes in its tab before it's swapped out. */
function stashTab() {
  const t = S.mode === 'note' && tabOf(S.path);
  if (!t) return;
  Object.assign(t, { clean: S.clean, text: el.editor.value, sel: [el.editor.selectionStart, el.editor.selectionEnd], top: el.editor.scrollTop, ptop: el.previewWrap.scrollTop });
}
function saveTabs() { store.set('openTabs', { paths: S.tabs.map((t) => t.path), last: S.lastTab }); }
/** Which tab `path` opens in (making or reusing one); null when tabs are off. */
function tabFor(path, newTab) {
  if (!tabsActive()) return null;
  let t = tabOf(path);
  if (!t) {
    const cur = tabOf(S.mode === 'note' ? S.path : S.lastTab);
    if (cur && !newTab && !tabTyped(cur)) { t = { path }; S.tabs[S.tabs.indexOf(cur)] = t; }
    else { t = { path }; S.tabs.splice(cur ? S.tabs.indexOf(cur) + 1 : S.tabs.length, 0, t); }
  }
  S.lastTab = path;
  saveTabs();
  return t;
}
async function closeTab(path) {
  const t = tabOf(path);
  if (!t) return;
  if (!(S.mode === 'note' && S.path === path)) {
    if (tabTyped(t)) { await open(path); if (S.path === path) return closeTab(path); return; } // show it, then ask
    S.tabs.splice(S.tabs.indexOf(t), 1);
  } else {
    if (!(await closeProps())) return;
    if (!(await confirmLeave())) return;
    const i = S.tabs.indexOf(t);
    S.tabs.splice(i, 1);
    const next = S.tabs[i] || S.tabs[i - 1];
    if (next) await open(next.path);
    else { S.lastTab = null; await closeNote(); }
  }
  saveTabs();
  renderTabs();
}
/** A note renamed or moved (or a folder it's in): its tab follows. */
function tabsMoved(from, to) {
  for (const t of S.tabs) if (t.path === from || t.path.startsWith(from + '/')) t.path = to + t.path.slice(from.length);
  if (S.lastTab && (S.lastTab === from || S.lastTab.startsWith(from + '/'))) S.lastTab = to + S.lastTab.slice(from.length);
  saveTabs();
  renderTabs();
}
function renderTabs() {
  const bar = $('#tabbar');
  if (!S.tabs) return; // drawn before the tabs are set up
  const known = (p) => (isShared(p) ? !SF || SF.known(p) : S.files.some((f) => f.path === p));
  if (S.files.length) { const n = S.tabs.length; S.tabs = S.tabs.filter((t) => known(t.path) || t.path === S.path); if (S.tabs.length !== n) saveTabs(); } // trashed elsewhere
  bar.hidden = !tabsActive() || !S.tabs.length;
  el.app.classList.toggle('has-tabs', !bar.hidden);
  if (bar.hidden) { bar.innerHTML = ''; return; }
  bar.innerHTML = S.tabs.map((t) => {
    const on = S.mode === 'note' && t.path === S.path;
    return `<div class="tab${on ? ' on' : ''}" role="tab" aria-selected="${on}" tabindex="${on ? 0 : -1}" data-path="${esc(t.path)}" draggable="true" title="${esc(isShared(t.path) && SF ? `${SF.where(t.path)} ${basename(t.path)}` : t.path.replace(/\.md$/i, ''))}">`
      + `<span class="tab-name">${esc(basename(t.path))}</span>${tabTyped(t) ? '<span class="tab-dot" aria-label="Typed changes"></span>' : ''}`
      + `<button type="button" class="tab-x" aria-label="Close ${esc(basename(t.path))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`;
  }).join('');
}
$('#tabbar').addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  if (e.target.closest('.tab-x')) closeTab(tab.dataset.path);
  else if (!(S.mode === 'note' && S.path === tab.dataset.path)) open(tab.dataset.path);
});
$('#tabbar').addEventListener('auxclick', (e) => { const tab = e.target.closest('.tab'); if (tab && e.button === 1) { e.preventDefault(); closeTab(tab.dataset.path); } });
$('#tabbar').addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll on a middle-click
// Drag a tab to put it somewhere else in the row; a line shows where it will go.
const TAB_DRAG = 'application/x-tickmark-tab';
let tabDrag = null;
const tabDropMarks = () => $('#tabbar').querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
function tabDropAt(e) { // [tab element, before?] for the pointer, or null over the dragged tab itself
  const bar = $('#tabbar'), tabs = [...bar.querySelectorAll('.tab')];
  let tab = e.target.closest?.('.tab');
  if (!tab) tab = e.clientX < (tabs[0]?.getBoundingClientRect().left ?? 0) ? tabs[0] : tabs[tabs.length - 1]; // the empty end of the row
  if (!tab || tab.dataset.path === tabDrag) return null;
  const r = tab.getBoundingClientRect();
  return [tab, e.clientX < r.left + r.width / 2];
}
$('#tabbar').addEventListener('dragstart', (e) => {
  const tab = e.target.closest?.('.tab');
  if (!tab) return;
  tabDrag = tab.dataset.path;
  e.dataTransfer.setData(TAB_DRAG, tabDrag);
  e.dataTransfer.effectAllowed = 'move';
  tab.classList.add('dragging');
});
$('#tabbar').addEventListener('dragover', (e) => {
  if (!tabDrag) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  tabDropMarks();
  const at = tabDropAt(e);
  if (at) at[0].classList.add(at[1] ? 'drop-before' : 'drop-after');
});
$('#tabbar').addEventListener('dragleave', (e) => { if (!$('#tabbar').contains(e.relatedTarget)) tabDropMarks(); });
$('#tabbar').addEventListener('drop', (e) => {
  if (!tabDrag) return;
  e.preventDefault();
  const at = tabDropAt(e), from = tabOf(tabDrag);
  tabDropMarks();
  if (!at || !from) return;
  S.tabs.splice(S.tabs.indexOf(from), 1);
  const to = tabOf(at[0].dataset.path);
  S.tabs.splice(S.tabs.indexOf(to) + (at[1] ? 0 : 1), 0, from);
  saveTabs();
  renderTabs();
});
$('#tabbar').addEventListener('dragend', () => { tabDrag = null; tabDropMarks(); $('#tabbar').querySelector('.dragging')?.classList.remove('dragging'); });
function setTabs(on) {
  S.tabsOn = !!on;
  store.set('tabs', S.tabsOn);
  if ($('#opt-tabs')) $('#opt-tabs').checked = S.tabsOn;
  if (S.tabsOn && !S.tabs.length && S.mode === 'note' && S.path) { S.tabs = [{ path: S.path }]; S.lastTab = S.path; saveTabs(); }
  renderTabs();
}
mobile.addEventListener?.('change', () => renderTabs());
function onEdited({ now = false } = {}) {
  if (isShared(S.path) && !mayEdit()) { el.editor.value = S.base; S.clean = null; S.lastText = S.base; return; } // Vim and the like write past a read-only box
  if (!now) {
    S.lastInputAt = Date.now(); holdNote(); // typing waits for Save; a click syncs as before
    if (S.clean == null) S.clean = S.lastText; // the note before this typing
    S.lastText = el.editor.value;
    if (S.tabs?.length && typedChanges() !== S.tabDot) { S.tabDot = typedChanges(); renderTabs(); } // the tab's typed-changes dot
  } else releaseHold();
  updateSaveState();
  if (now) saveSoon(); else scheduleSave();
  // Typing in a note whose preview is slow to draw: wait for a short pause, so keys never queue up.
  schedulePreview(!now && previewMs > SLOW_PREVIEW ? PREVIEW_PAUSE : 0);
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
  const scored = listOf(S.path).filter((f) => f.path !== S.path && !isTemplate(f.path)).map((f) => {
    const name = basename(f.path).toLowerCase(), full = f.path.toLowerCase();
    const score = !q ? 3 : name.startsWith(q) ? 0 : name.includes(q) ? 1 : full.includes(q) ? 2 : -1;
    return { f, score };
  }).filter((x) => x.score >= 0).sort((a, b) => a.score - b.score || basename(a.f.path).localeCompare(basename(b.f.path))).slice(0, 8);
  if (!scored.length) return closeSuggest();
  suggest.mode = 'link';
  suggest.items = scored.map((x) => x.f.path);
  suggest.start = pos - m[1].length;
  suggest.i = Math.min(suggest.i, suggest.items.length - 1);
  renderSuggestBox(suggest.items.map((p) => `${esc(basename(p))}${dirname(p) ? ` <span class="dir">${esc(isShared(p) ? SF.where(p) : dirname(p))}</span>` : ''}`));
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
  const target = listOf(path).filter((f) => basename(f.path).toLowerCase() === name.toLowerCase()).length > 1 ? path.replace(/\.md$/i, '').replace(/^\.shared\/[^/]+\//, '') : name;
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
/** Enter in a list item starts the next item (an empty one ends the list), and never splits a block id
 *  off its line. True when it made the line break itself. */
function enterInList() {
  let { selectionStart: s, selectionEnd: se, value: v } = el.editor;
  if (s !== se) return false;
  const [ls, le] = lineBounds(v, s);
  // Sync may have added a block id after the caret while you typed; Enter shouldn't split it off.
  const keepId = s < le && BID_AFTER.test(v.slice(s, le));
  if (keepId) s = le;
  const before = v.slice(ls, s);
  const m = before.match(LIST_RE);
  if (!m) { if (keepId) { replaceRange(le, le, '\n'); return true; } return false; }
  if (before.length === m[0].length && !v.slice(s, le).trim()) {
    replaceRange(ls, s, ''); // Enter on an empty item ends the list
    return true;
  }
  const bullet = m[3] ? `${+m[3] + 1}${m[4]}` : m[2];
  replaceRange(s, s, '\n' + m[1] + bullet + m[5] + (m[6] ? '[ ] ' : ''));
  return true;
}
// Phone keyboards (Firefox for Android above all) often send Enter with no usable keydown: as key
// "Unidentified", or while a word is still being composed. The line break itself still comes as a
// beforeinput, so lists carry on there too. (When keydown handled it, no beforeinput follows.)
let plainBreak = false; // Shift+Enter (or another modified Enter) stays a plain line break
el.editor.addEventListener('beforeinput', (e) => {
  if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
  if (plainBreak) { plainBreak = false; return; }
  if (enterInList()) e.preventDefault();
});
el.editor.addEventListener('keydown', (e) => {
  const ed = el.editor, mod = e.ctrlKey || e.metaKey;
  plainBreak = e.key === 'Enter' && (mod || e.shiftKey || e.altKey);
  if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && !e.isComposing) {
    if (enterInList()) e.preventDefault();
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

// ---- line numbers (Settings → Features → Editor): a gutter beside the text, one number per line however it wraps
const gutter = $('#gutter'), gutterIn = gutter.firstElementChild;
S.zeroCounts = store.get('zeroCounts', true) !== false;
function setZeroCounts(on) {
  S.zeroCounts = !!on;
  store.set('zeroCounts', S.zeroCounts);
  savePref('zeroCounts', S.zeroCounts);
  if ($('#opt-zero')) $('#opt-zero').checked = S.zeroCounts;
  renderWordCount();
}
// Diagrams and maths in notes (```mermaid, $x^2$): off until switched on, so a $ in a note stays a $.
S.diagrams = !!store.get('diagrams', false);
setMath(S.diagrams);
function setDiagrams(on) {
  S.diagrams = !!on;
  store.set('diagrams', S.diagrams);
  savePref('diagrams', S.diagrams);
  setMath(S.diagrams);
  if ($('#opt-diagrams')) $('#opt-diagrams').checked = S.diagrams;
  renderPreview({ full: true });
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

// ---- zen mode: just the text; the top bar comes back when you point at it. Settings → Features → Editor → Zen mode
// makes it available (S.zenAvail): a button at the top right, Ctrl+Shift+Enter and the command palette
// then switch it. Off, there's no button and Zen can't be entered. Devices from before the switch, that
// were in Zen, start with it available.
S.zen = !!store.get('zen', false);
S.zenAvail = !!store.get('zenAvail', S.zen);
if (!S.zenAvail) S.zen = false;
function zenButton() {
  const b = $('#btn-zen');
  const t = S.zen ? `Exit Zen Mode (${S.vim ? 'Ctrl+Shift+Enter' : 'Esc'})` : 'Enter Zen Mode (Ctrl+Shift+Enter)';
  b.title = t;
  b.setAttribute('aria-label', t.replace(/ \(.*/, ''));
  b.setAttribute('aria-pressed', String(S.zen));
}
function setZen(on) {
  S.zen = !!on && S.zenAvail;
  store.set('zen', S.zen); // being in Zen stays on this device (the Zen mode setting follows the account)
  el.app.classList.toggle('zen', S.zen);
  el.app.classList.remove('sidebar-open');
  zenButton();
  requestAnimationFrame(() => { renderGutter(); renderCursors(); });
}
function setZenAvail(on) {
  S.zenAvail = !!on;
  store.set('zenAvail', S.zenAvail);
  savePref('zenAvail', S.zenAvail);
  el.app.classList.toggle('zen-avail', S.zenAvail);
  if ($('#opt-zen')) $('#opt-zen').checked = S.zenAvail;
  for (const id of ['#opt-zen-focus', '#opt-zen-type']) if ($(id)) $(id).disabled = !S.zenAvail;
  if (!S.zenAvail && S.zen) setZen(false);
}
el.app.classList.toggle('zen', S.zen);
el.app.classList.toggle('zen-avail', S.zenAvail);
for (const id of ['#opt-zen-focus', '#opt-zen-type']) if ($(id)) $(id).disabled = !S.zenAvail;
zenButton();
$('#btn-zen').onclick = () => setZen(!S.zen);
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

// ---- Vim mode (Settings → Features → Editor, saved on the server with your other prefs)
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
  // Vim lives in Settings → Features → Editor only: switching it on there turns its add-on back on if it was off.
  if (S.vim && S.config?.features?.vim === false) api('PUT', '/api/config', { features: { vim: true } }).then((c) => { S.config = c; store.set('config', c); }).catch((err) => toast(err.message));
  store.set('vim', S.vim);
  savePref('vim', S.vim);
  if ($('#opt-vim')) $('#opt-vim').checked = S.vim;
  if (S.vim) vim.enable(); else vim.disable();
  if (!S.vim) $('#vim-mode').hidden = true;
  zenButton();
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
// Right-click a checkbox in the preview to pick its state (or hold it, on a touch screen).
// Safari on a Mac sends a click after a Control-click's menu, which would tick the box under the
// menu: a click on the same box right after its menu opened is dropped. iPhone and iPad Safari send
// no contextmenu at all, so a held finger (half a second, not moving) opens it there.
let cbMenuAt = { cb: null, t: 0 };
function checkboxMenu(cb) {
  const line = cb && Number(cb.dataset.line);
  if (!cb || cb.disabled || Number.isNaN(line)) return false;
  if (!el.menu.hidden && el.menu.anchor === cb) return true; // the held finger opened it already
  cbMenuAt = { cb, t: Date.now() };
  const epath = cb.dataset.epath;
  const pick = (ch) => () => (epath ? editEmbedded(epath, (t) => setTaskStateFiled(t, line, ch)) : applyEdit(setTaskStateFiled(el.editor.value, line, ch)));
  showMenu(cb, [
    { label: 'To do  [ ]', run: pick(' ') }, { label: 'In progress  [/]', run: pick('/') },
    { label: 'Done  [x]', run: pick('x') }, { label: 'Cancelled  [-]', run: pick('-') },
  ]);
  return true;
}
el.preview.addEventListener('contextmenu', (e) => {
  const cb = e.target.closest('input.task-cb');
  if (cb && checkboxMenu(cb)) e.preventDefault();
});
let cbHold = null;
const cbHoldEnd = () => { if (cbHold) { clearTimeout(cbHold.timer); cbHold = null; } };
el.preview.addEventListener('pointerdown', (e) => {
  cbHoldEnd();
  const cb = e.pointerType === 'touch' && e.target.closest('input.task-cb');
  if (!cb || cb.disabled) return;
  cbHold = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { cbHold = null; if (checkboxMenu(cb)) navigator.vibrate?.(10); }, 500) };
});
el.preview.addEventListener('pointermove', (e) => { if (cbHold && Math.hypot(e.clientX - cbHold.x, e.clientY - cbHold.y) > 10) cbHoldEnd(); });
for (const ev of ['pointerup', 'pointercancel', 'scroll']) el.preview.addEventListener(ev, cbHoldEnd, true);
el.preview.addEventListener('click', (e) => {
  if (footnoteClick(e)) return;
  const fold = e.target.closest('.fold');
  if (fold) { e.preventDefault(); toggleFold(fold.parentElement); return; }
  const cb = e.target.closest('input.task-cb');
  if (cb) {
    e.preventDefault();
    if (e.button || (cbMenuAt.cb === cb && Date.now() - cbMenuAt.t < 1500)) return; // the click that follows its menu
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
    if (/^https?:|^mailto:|^\/attachments\/|^\/api\/folder-shares\//i.test(href)) { a.target = '_blank'; a.rel = 'noopener'; return; }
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
  if (kind === 'offline' || store.get(pendingKey(S.path))) { s.textContent = S.offline ? 'Saved on this device' : 'Offline: saved on this device'; s.className = 'warn'; }
  else if (S.saveFailed === S.path && el.editor.value !== S.base) { s.textContent = 'Save failed'; s.className = 'err'; }
  // Something typed waits for Save: the Save button says so, and the saving in between is quiet.
  else if (savePending()) s.textContent = '';
  else if (S.saving) { s.textContent = 'Saving…'; s.className = 'saving'; }
  else s.textContent = savedLabel(S.savedAt);
  s.title = !S.savedAt || !s.textContent || s.className ? '' : new Date(S.savedAt).toLocaleString();
  renderSaveButtons();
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
      if (S.saveFailed === path) S.saveFailed = null;
      ownWrite(path, r, r.merged ? r.content : content);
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
      if (S.hold !== path && !isShared(path)) scheduleSync(250); // a note being typed in syncs on Save (or when you leave it)
    } catch (e) {
      if (e.status && e.status !== 401) { S.saveFailed = path; updateSaveState(); toast(`Couldn't save: ${e.message}`); }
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
/**
 * A new empty note at `path`: listed and opened at once, made on the server behind it (no waiting for the
 * server first). Typing meanwhile waits for it to be made, then saves as usual. Offline, it's kept on this
 * device like any note made offline; if a note of that name turns out to exist already, that one opens.
 */
async function createNoteFast(path) {
  if (!S.files.some((f) => f.path === path)) S.files.push({ path, mtime: Date.now() });
  renderTree();
  const made = api('POST', '/api/file', { path, content: '' });
  await open(path, { file: { path, content: '', hash: null } });
  if (S.path !== path) return;
  const wait = S.saving = made.then(
    (r) => { const f = S.files.find((x) => x.path === path); if (f && r.mtime) f.mtime = r.mtime; if (S.path === path) S.hash = r.hash; return 'made'; },
    (e) => (!e.status ? 'offline' : e.status === 409 ? 'exists' : (toast(e.message), 'failed')));
  const how = await wait;
  if (S.saving === wait) S.saving = null;
  if (how === 'offline') {
    const f = S.files.find((x) => x.path === path);
    if (f) f.offline = true;
    createOffline(path, S.path === path ? el.editor.value : '');
    if (S.path === path) S.base = el.editor.value;
  } else if (how === 'exists' || how === 'failed') {
    await loadTree();
    if (how === 'exists' && S.path === path && !el.editor.value) { toast(`${basename(path)} already exists: opened it`); S.path = null; await open(path); return; }
  }
  if (S.saveAgain || (S.path === path && el.editor.value !== S.base)) { S.saveAgain = false; scheduleSave(); }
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
          ownWrite(path, r, r.merged ? r.content : p.content);
          if (path === S.path && el.editor.value === p.content) { S.base = r.merged ? r.content : p.content; S.hash = r.hash; setEditorText(S.base); schedulePreview(); }
          // An embed already shows what was sent; redraw it only if the server merged in other changes.
          else if (path !== S.path) { if (r.merged) schedulePreview(); else restampEmbeds(path); }
          if (r.conflicts) toast(`Offline edits to ${basename(path)} clashed with other changes. Check the conflict markers.`);
        }
        if (path === S.path) S.savedAt = Date.now();
        if (p.create) dropEmbed(path);
      } catch (e) {
        if (!e.status) return false; // still offline
        // No longer shared (or read-only now): kept as a note of your own. Until that works, it stays queued.
        if (isShared(path) && e.status < 500) { if (await SF.rescue(path, p.content)) dropPending(path, p); continue; }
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
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); flushSave(); }
  else {
    if (hiddenAt && Date.now() - hiddenAt > 20000 && S.booted) { connectEvents(); catchUp(); } // back after a while: fresh connection, then catch up
    hiddenAt = 0;
    checkForUpdate();
    if (syncConfigured() && Date.now() - S.lastSyncAt > 60000) runSync();
  }
});

// ---- staying current: an installed app (on a phone especially) can sit open for days. When you come
// back to it, ask the server which version it runs, and reload into it if that's not this one.
const BUILD = document.querySelector('meta[name="tickmark-build"]')?.content || 'dev';
const reloadFor = (reason) => (window.tickmarkReload ? window.tickmarkReload(reason) : location.reload());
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
  reloadFor(`the server runs a newer version (${build}, this page is ${BUILD})`);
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
async function open(path, { line = null, push = true, find = null, file = null, newTab = false } = {}) {
  if (!path) return;
  if (path !== S.path && S.mode === 'note' && !(await leaveNote())) {
    if (S.path && location.hash !== '#' + enc(S.path)) history.replaceState(null, '', '#' + enc(S.path)); // Back, then Keep editing
    return;
  }
  await flushSave();
  if (path !== S.path) releaseHold({ left: true });
  // Opened recently: draw the copy kept in memory at once, then check with the server (below).
  let fromMem = false;
  const mem = !file && noteMem.get(path);
  if (mem && listOf(path).some((f) => f.path === path && !f.offline)) { file = { path, content: mem.content, hash: mem.hash, mtime: mem.mtime }; fromMem = true; }
  if (!file) try { file = await api('GET', `/api/file?path=${enc(path)}`); } catch (e) {
    const pend = store.get(pendingKey(path));
    if (!pend) { toast(e.status === 404 ? (isShared(path) ? `“${basename(path)}” isn't shared with you any more` : `${basename(path)} no longer exists`) : `Couldn't open: ${e.message}`); return; }
    file = { path, content: pend.baseContent, hash: null };
  }
  const pend = store.get(pendingKey(path));
  const samePath = S.path === path && S.mode === 'note';
  const tab = tabFor(path, newTab && !samePath);
  if (S.path !== path) S.taskFilter.clear();
  S.path = path;
  S.base = file.content;
  S.sortSpec = sortSpecOf(file.content);
  S.hash = file.hash;
  S.savedAt = file.mtime || null;
  S.mode = 'note';
  if (!fromMem) remember(path, file.content, file.hash, file.mtime);
  const prevText = el.editor.value;
  el.editor.value = pend ? pend.content : file.content;
  if (samePath) rebaseClean(prevText, el.editor.value); else { S.clean = null; S.lastText = el.editor.value; }
  // Back to a tab with typed changes: they're still Discard-able (carried over anything changed since).
  if (!samePath && tab?.clean != null && tab.text != null) { S.clean = tab.clean; S.lastText = tab.text; rebaseClean(tab.text, el.editor.value); }
  store.set('last', path);
  if (push && location.hash !== '#' + enc(path)) history.pushState(null, '', '#' + enc(path));
  el.title.value = basename(path);
  showWhere();
  sizeTitle();
  document.title = `${basename(path)} · ${S.brand?.name || 'Tickmark'}`;
  vim.reset();
  applyView();
  renderPreview({ first: line == null && !find });
  renderWordCount();
  renderTree();
  SF?.renderShared();
  renderTabs();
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
  } else if (!samePath && tab?.sel && !find) {
    // Back to a tab: where it was left.
    const len = el.editor.value.length;
    el.editor.setSelectionRange(Math.min(tab.sel[0], len), Math.min(tab.sel[1], len));
    el.editor.scrollTop = tab.top || 0;
    const ptop = tab.ptop || 0;
    el.previewWrap.scrollTop = ptop;
    requestAnimationFrame(() => { el.previewWrap.scrollTop = ptop; });
  } else {
    // Start at the top: a new value leaves the caret at the end, and focusing would scroll down to it.
    el.editor.setSelectionRange(0, 0);
    el.editor.scrollTop = 0;
    el.previewWrap.scrollTop = 0;
  }
  if (find) revealText(find);
  loadBacklinks();
  if (fromMem) reloadIfClean(); // redraws only if the server's copy differs from the remembered one
}

/** The folder in front of the note's name; whose it is for a shared note, which may be read-only. */
function showWhere() {
  const edit = !isShared(S.path) || !SF || SF.canEdit(S.path);
  el.title.disabled = !edit || (isShared(S.path) && !!SF && !SF.canMove(S.path));
  el.editor.readOnly = !edit;
  el.app.classList.toggle('read-only-note', !edit);
  el.crumbs.textContent = isShared(S.path) ? (edit ? '' : 'Read-only: ') + (SF?.where(S.path) || '') : dirname(S.path) ? dirname(S.path).replaceAll('/', ' / ') + ' /' : '';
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
  if (S.mode !== 'note' || !S.path || !(isShared(S.path) ? sharedHere()?.syncs : syncConfigured())) return;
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
  if (sync && !isShared(path)) scheduleSync(800); // a shared note syncs with its owner's tasks, on the server
  renderSaveButtons();
  return done;
}
async function saveAndSync() {
  if (S.mode !== 'note' || !S.path) return;
  sortTyped();
  S.clean = null; // saved: nothing to discard any more
  S.tabDot = false; renderTabs();
  // The release has to reach the server with (not after) the sync, or the sync still sees the note as
  // held, skips it and says everything is up to date: so it rides along in the sync request.
  if (isShared(S.path)) {
    const to = sharedHere()?.syncs ? `Saved. Its tasks go to ${sharedHere().owner}'s task list.` : 'Saved';
    await flushSave(); await releaseHold({ sync: false });
    updateSaveState();
    return toast(S.saveFailed === S.path ? "Couldn't save" : to);
  }
  const release = S.hold;
  if (!syncConfigured()) { releaseHold({ sync: false }); await flushSave(); updateSaveState(); return toast(S.saveFailed === S.path ? "Couldn't save" : 'Saved'); }
  releaseHold({ sync: false, send: false });
  await flushSave();
  updateSaveState(); // already saved by itself, perhaps: the corner still has to say so
  await runSync({ manual: true, release });
}
/** Is something typed still waiting for Save? (A tick or a new task in Preview saves at once, so it isn't.) */
const savePending = () => S.mode === 'note' && !!S.path && !el.editor.readOnly && (!!S.hold || typedChanges());
/** The Save button beside "Saved …", and on a phone a floating one: there only while something typed
 *  waits for it (to go to the task app, or to be kept for good), in every view. */
function renderSaveButtons() {
  const pending = savePending();
  $('#btn-save').hidden = !pending;
  $('#btn-save-fab').hidden = !pending || !mobile.matches;
}
$('#btn-save').onclick = () => saveAndSync();
$('#btn-save-fab').onclick = () => saveAndSync();
addEventListener('pagehide', () => releaseHold({ sync: false, keepalive: true }));

// ---- merge conflicts: when edits from here and elsewhere touched the same lines, the note holds both
// versions between // A bar says so in every view, and Resolve… lists each conflict with both versions side by side: keep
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

/** No note open (Vim's :q), also how the Calendar and Habits are left. */
async function closeNote({ push = true } = {}) {
  if (S.mode === 'note') { if (!(await leaveNote())) return; await flushSave(); releaseHold({ left: true }); }
  else if (S.mode !== 'calendar' && S.mode !== 'habits') return;
  S.path = null; S.mode = 'empty';
  el.title.value = ''; el.crumbs.textContent = '';
  if (push) history.pushState(null, '', location.pathname + location.search);
  document.title = S.brand?.name || 'Tickmark';
  applyView(); updateSaveState(); renderTree(); renderTabs(); reportPresence();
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
    remember(f.path, f.content, f.hash, f.mtime);
    if (el.editor.value !== S.base || f.path !== S.path) return;
    if (f.hash === S.hash && f.content === S.base) { S.savedAt = f.mtime || S.savedAt; return; } // already shown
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
  if (isShared(S.path)) { el.backlinks.innerHTML = ''; $('#mentions').hidden = true; return; } // only its owner knows what links to it
  try {
    const list = await api('GET', `/api/backlinks?path=${enc(S.path)}`);
    el.backlinks.innerHTML = list.length ? `<h4>Linked from</h4>` + list.map((p) => `<a href="#" data-path="${esc(p)}">${esc(basename(p))}</a>`).join('') : '';
  } catch { el.backlinks.innerHTML = ''; }
  W?.loadMentions();
}
el.backlinks.addEventListener('click', (e) => { const a = e.target.closest('a[data-path]'); if (a) { e.preventDefault(); open(a.dataset.path); } });

addEventListener('popstate', () => routeFromHash());
// ---- where the app starts (Settings → Features → Editor → Start on): the note open last (default), nothing,
// one chosen note, the Calendar or Habits. An address with a note or view in it still wins.
// Each device has its own choice (a phone may start on Habits, the computer on a note), saved on the
// server under this device's id so a renamed note stays chosen; until a device picks, it uses the
// choice from before it was per device (prefs.home), else the note open last.
function deviceId() {
  let id = store.get('deviceId');
  if (!/^[a-z0-9]{8,24}$/.test(id || '')) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join('') + Date.now().toString(36).slice(-4);
    store.set('deviceId', id);
  }
  return id;
}
const homePref = () => S.config?.prefs?.homes?.[deviceId()] || S.config?.prefs?.home || 'last';
function openHome() {
  const h = homePref();
  if (h === 'calendar' && feat('calendar')) return openCalendar({ push: false });
  if (h === 'habits' && feat('habits')) return openHabits({ push: false });
  if (h === 'none') return;
  const has = (p) => p && S.files.some((f) => f.path === p);
  if (h.startsWith('note:') && has(h.slice(5))) return open(h.slice(5), { push: false });
  const last = store.get('last'); // also when the chosen note or add-on is gone
  if (has(last) || isShared(last) && SF?.files(last).some((f) => f.path === last)) open(last, { push: false });
}
/** The note a typed name or path means: exact path, then path without .md, then a unique name. */
function noteByName(s) {
  const t = s.trim().replace(/\.md$/i, '').toLowerCase();
  if (!t) return null;
  const hit = S.files.find((f) => f.path.replace(/\.md$/i, '').toLowerCase() === t);
  if (hit) return hit.path;
  const named = S.files.filter((f) => basename(f.path).toLowerCase() === t);
  return named.length === 1 ? named[0].path : null;
}
function renderHome() {
  const h = homePref(), pick = $('#opt-home');
  pick.querySelector('[value="calendar"]').hidden = !feat('calendar');
  pick.querySelector('[value="habits"]').hidden = !feat('habits');
  pick.value = h.startsWith('note:') ? 'note' : (pick.querySelector(`[value="${h}"]:not([hidden])`) ? h : 'last');
  $('#opt-home-note-wrap').hidden = pick.value !== 'note';
  if (h.startsWith('note:')) $('#opt-home-note').value = h.slice(5).replace(/\.md$/i, '');
  $('#home-notes').innerHTML = S.files.filter((f) => /\.md$/i.test(f.path)).map((f) => `<option value="${esc(f.path.replace(/\.md$/i, ''))}">`).join('');
  homeMsg();
}
function homeMsg(err = '') {
  const m = $('#opt-home-msg');
  m.classList.toggle('err', !!err);
  m.textContent = err || "What the app shows when it starts on this device; each phone or computer has its own choice. A link to a note, the Calendar or Habits still opens that.";
}
function setHome(v) {
  const id = deviceId();
  if (S.config) S.config.prefs = { ...(S.config.prefs || {}), homes: { ...(S.config.prefs?.homes || {}), [id]: v } };
  store.set('config', S.config);
  savePref('homes', { ...(prefQueue.homes || {}), [id]: v });
}
$('#opt-home').onchange = (e) => {
  const v = e.target.value;
  $('#opt-home-note-wrap').hidden = v !== 'note';
  homeMsg();
  if (v !== 'note') return setHome(v);
  const p = noteByName($('#opt-home-note').value);
  if (p) setHome('note:' + p); else $('#opt-home-note').focus();
};
$('#opt-home-note').onchange = (e) => {
  const p = noteByName(e.target.value);
  if (!p) return homeMsg(e.target.value.trim() ? `No note called "${e.target.value.trim()}": pick one from the list.` : 'Type or pick the note to start on.');
  e.target.value = p.replace(/\.md$/i, '');
  homeMsg();
  setHome('note:' + p);
};

function routeFromHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === ':calendar') { if (feat('calendar')) openCalendar({ push: false }); }
  else if (h === ':habits') { if (feat('habits')) openHabits({ push: false }); }
  else if (h) open(h, { push: false });
  else if (S.mode === 'calendar' || S.mode === 'habits') closeNote({ push: false }); // Back out of the Calendar or Habits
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
  $('#habit-view').hidden = S.mode !== 'habits';
  el.app.classList.toggle('mode-habits', S.mode === 'habits');
  $('#btn-habits').classList.toggle('active', S.mode === 'habits');
  $('#btn-habits').setAttribute('aria-pressed', S.mode === 'habits');
  $('#btn-more').hidden = !note; // its menu is only about the open note
  if (S.hold && S.hold !== S.path) releaseHold({ left: true }); // left the note (the Calendar, say): it syncs now
  renderSaveButtons();
  renderTabs(); // the Calendar and Habits: no tab is the current one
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

// ---------------------------------------------------------------- search
// Notes whose name matches show at once, as you type (the app has the note list already); matches inside
// notes come from the server after a short pause and join them.
let searchSeq = 0;
function showResults(q, byText = null) {
  const ql = q.toLowerCase();
  const byName = S.files.filter((f) => !isTemplate(f.path) && f.path.toLowerCase().includes(ql)).slice(0, 10);
  const seen = new Set(byName.map((f) => f.path));
  const items = [
    ...byName.map((f) => ({ path: f.path, snippet: dirname(f.path) ? esc(dirname(f.path)) : '' })),
    ...(byText || []).filter((r) => !seen.has(r.path) && !isTemplate(r.path)).map((r) => ({ path: r.path, snippet: esc(r.snippet).replace(/&lt;(\/?)mark&gt;/g, '<$1mark>') })),
  ];
  el.results.innerHTML = items.length
    ? items.map((r) => `<div class="sr-item" data-path="${esc(r.path)}"><div class="p">${esc(basename(r.path))}</div><div class="s">${r.snippet}</div></div>`).join('')
    : byText ? '<p class="note" style="padding:8px">No matches</p>' : '<p class="note sr-wait" style="padding:8px">Searching…</p>';
  el.results.hidden = false;
  el.treePane.hidden = true;
}
const searchText = debounce(async (q, seq) => {
  let byText = [];
  try { byText = await api('GET', `/api/search?q=${enc(q)}`); } catch {}
  if (seq === searchSeq && el.search.value.trim() === q) showResults(q, byText);
}, 150);
function runSearch() {
  const q = el.search.value.trim(), seq = ++searchSeq;
  if (!q) { el.results.hidden = true; el.treePane.hidden = false; return; }
  showResults(q);
  searchText(q, seq);
}
el.search.addEventListener('input', runSearch);
el.search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { el.search.value = ''; runSearch(); el.search.blur(); }
  if (e.key === 'Enter') el.results.querySelector('.sr-item')?.click();
});
// A result opens its note at the first place the search appears.
el.results.addEventListener('click', (e) => { const r = e.target.closest('.sr-item'); if (r) open(r.dataset.path, { find: el.search.value.trim() }); });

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
  b.removeAttribute('title');
  if (S.me?.demo) { label.textContent = 'Demo: sync is off'; return; }
  if (!syncConfigured()) { label.textContent = 'Set up CalDAV sync'; return; }
  if (S.offline) {
    b.classList.add('error', 'offline'); label.textContent = 'Offline'; // the notice at the top of the sidebar says the rest
    return;
  }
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
    if (manual && e.status) toast(e.message); // offline: the sync button says so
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
  if (S.offline) return checkOnline(); // back? then it syncs by itself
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
  about: 'About', account: 'Account', api: 'API', appearance: 'Appearance', attachments: 'Attachments', backup: 'Backup', caldav: 'CalDAV accounts', deleted: 'Deleted tasks',
  features: 'Features', shares: 'Sharing', sso: 'Single sign-on', tasks: 'Tasks', users: 'Users',
};
// Parts of Features that can be opened by name, like a section (openSettings, the command palette).
const SECTION_PARTS = { editor: 'Editor', templates: 'Templates' };
const setDlg = $('#dlg-settings');

// ---- Settings → Features: Tickmark's core (notes, CalDAV task sync, sign-in) is always there; the
// add-ons below can each be switched on or off, per person. The server refuses a switched-off
// add-on's endpoints too (see featureOn in server/index.js).
/** Is add-on `f` on? (On until the server says otherwise, so nothing flickers away while loading.) */
function feat(f) {
  if (f === 'sharing') return feat('publicLinks') || (isMulti() && feat('folderShare')); // Share… has something to offer
  if (f === 'collab' && !feat('publicLinks')) return false; // part of public links
  return S.config?.features?.[f] !== false && !S.config?.featureNeeds?.[f]; // off, or can't work here yet
}
const FEATURE_INFO = [
  ['calendar', 'Calendar', 'A month grid of your dated tasks and your calendars\' events, in the sidebar.'],
  ['meetingNotes', 'Meeting notes', 'Click an event in the Calendar to open its note, or make one. The note is named by the event\'s day and title, and stays its note when either is renamed or moved. Nothing is written to your calendar.'],
  ['habits', 'Habits', 'Your repeating tasks as habits: streaks, the days kept, and a grid of the last 15 weeks, in the sidebar.'],
  ['kanban', 'Kanban boards', 'Checklists as boards: ![[Note|kanban]] embeds and notes with kanban: true. Off, they show as ordinary lists.'],
  ['outline', 'Outline', 'A panel with the open note\'s headings: jump to a section, or drag it somewhere else (Ctrl+Shift+O).'],
  ['wordGoal', 'Word goals', 'Set how many words a note should get, by when if you like. Progress shows under the note and in the sidebar.'],
  ['writingStats', 'Writing stats', 'Words written per day, streaks and your busiest notes.'],
  ['dailyNote', 'Daily note', 'A note for each day, from the sidebar, the Calendar or Alt+Shift+D.'],
  ['mentions', 'Unlinked mentions', 'Under a note\'s backlinks: other notes that name it without linking to it.'],
  ['collab', 'Live collaboration', 'Let people with a public link edit the note, and see each other\'s cursors as you type. People you share with here always can, without this.'],
  ['vim', 'Vim mode', 'The Vim option under Editor.'],
  ['api', 'REST API', 'Personal tokens and /api/v1, for scripts (Settings → API).'],
  ['folderShare', 'Shared folders and notes', 'Share a folder or a note with someone else who signs in here, to read or to edit together (Share… in its menu). While it\'s on, others who have it on can pick your name.'],
  ['publicLinks', 'Public links', 'Also share with anyone, signed in or not, by a link (Share… too; needs a domain for this server). Works by itself as well. Off, every link stops working.'],
];
// How Settings → Features is laid out: groups of add-ons, each a heading like the other Settings pages
// (so the left pane lists them under Features) with a line on what's in it. An add-on with options of
// its own shows them under its switch while it's on. Vim isn't listed: its switch is under Editor,
// which with Templates is a heading of its own below these (index.html).
const FEATURE_GROUPS = [
  { id: 'tasks', name: 'Task management', desc: 'More ways to see and work with your tasks, besides the notes themselves.', items: ['calendar', 'habits', 'kanban'] },
  { id: 'writing', name: 'Writing', desc: 'Help with longer writing and daily notes.', items: ['outline', 'wordGoal', 'writingStats', 'dailyNote', 'mentions'] },
  { id: 'sharing', name: 'Sharing', desc: 'Notes for other people, here or anywhere.', items: ['folderShare'] },
  { id: 'api', name: 'API', desc: 'Access to your notes and tasks for scripts and other programs.', items: ['api'] },
];
// Meeting notes are an option of the Calendar: a switch under its own.
// Public links go further than sharing with people here: listed under it, but each works without the other.
const FEATURE_UNDER = { folderShare: 'publicLinks' };
const FEATURE_OPTIONS = { calendar: () => featureRow('meetingNotes'), meetingNotes: () => meetings.settingsHTML(), habits: () => habitScopeHTML(), dailyNote: () => '<div id="daily-slot"></div>', publicLinks: () => featureRow('collab') };
function featureRow(id) {
  const [, name, note] = FEATURE_INFO.find((x) => x[0] === id);
  const needs = S.config?.featureNeeds || {};
  const row = `<label class="check feat-row${needs[id] ? ' unmet' : ''}"><input type="checkbox" data-feature="${id}"${feat(id) && !needs[id] ? ' checked' : ''}${needs[id] ? ' disabled' : ''}><span><span class="check-title">${esc(name)}</span>` +
    `<span class="note">${esc(note)}</span>${needs[id] ? `<span class="note warn-note">Needs setting up first: ${esc(needs[id])}</span>` : ''}</span></label>`;
  const opts = feat(id) && FEATURE_OPTIONS[id]?.();
  return `<div class="feat-item">${row}${opts ? `<div class="feat-opts" data-opts="${id}">${opts}</div>` : ''}${FEATURE_UNDER[id] ? `<div class="feat-opts">${featureRow(FEATURE_UNDER[id])}</div>` : ''}</div>`;
}
function renderFeatures() {
  // An add-on that can't work on this server yet (see featureNeeds in server/index.js) is greyed out,
  // with what it needs; it becomes selectable as soon as that's set up.
  const daily = $('#daily-set');
  $('#features-list').innerHTML = FEATURE_GROUPS.map((g) =>
    `<div class="feat-group" data-group="${g.id}"><h4 class="sub-head">${esc(g.name)}</h4><p class="note">${esc(g.desc)}</p>${g.items.map(featureRow).join('')}</div>`).join('');
  // The daily note's folder and template keep their own element and buttons.
  const slot = $('#daily-slot');
  if (slot && daily) slot.replaceWith(daily); else if (daily) $('#features-parking').append(daily);
}
// Where Habits looks for repeating tasks: every note, or the notes and folders picked (config.habitScope).
// Shown under the Habits switch while it's on. Goal habits count wherever they are.
function habitScopeHTML() {
  if (!feat('habits')) return '';
  const scope = S.config?.habitScope || [];
  return `<div class="feat-sub" id="habit-scope"><label>Look for habits in <select id="habit-scope-where">`
    + `<option value="all"${scope.length ? '' : ' selected'}>All notes</option><option value="some"${scope.length ? ' selected' : ''}>Notes and folders I pick</option></select></label>`
    + `<div class="hb-goal-pick" id="habit-scope-pick" role="group" aria-label="Notes and folders Habits looks in"${scope.length ? '' : ' hidden'}>${scopePickHTML({ files: S.files, folders: S.folders, isTemplate, esc, checked: scope })}</div>`
    + `<p class="note">Repeating tasks elsewhere don't show in Habits. Goal habits always count, wherever they are.</p></div>`;
}
async function saveHabitScope() {
  const some = $('#habit-scope-where').value === 'some';
  $('#habit-scope-pick').hidden = !some;
  const picked = some ? [...$('#habit-scope-pick').querySelectorAll('input:checked')].map((i) => i.value) : [];
  if (some && !picked.length) return; // waiting for a pick; nothing changes until one is ticked
  try {
    S.config = await api('PUT', '/api/config', { habitScope: picked });
    store.set('config', S.config);
    loadHabits();
  } catch (err) { toast(err.message); renderFeatures(); }
}
async function setFeature(f, on) {
  S.config = await api('PUT', '/api/config', { features: { [f]: on } });
  store.set('config', S.config);
  applyFeatures();
}
$('#features-list').addEventListener('change', async (e) => {
  if (e.target.closest('#habit-scope')) return saveHabitScope();
  const f = e.target.dataset.feature;
  if (!f) return;
  try {
    await setFeature(f, e.target.checked);
    if (f === 'meetingNotes') followCalendar(); // an open Calendar shows or drops the note marks
    if (FEATURE_OPTIONS[f]) { renderFeatures(); renderSubnav(); } // shows or hides their options
    toast(`${FEATURE_INFO.find((x) => x[0] === f)[1]} ${e.target.checked ? 'on' : 'off'}`);
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
});
/** Show or hide what each add-on adds to the app, after loading or changing the switches. */
function applyFeatures() {
  $('#btn-calendar').hidden = !feat('calendar');
  if (!feat('calendar') && S.mode === 'calendar') closeNote();
  $('#btn-habits').hidden = !feat('habits');
  if (!feat('habits') && S.mode === 'habits') closeNote();
  if (!feat('vim') && S.vim) { S.vim = false; vim.disable(); $('#vim-mode').hidden = true; } // the saved choice stays for when it's back
  else if (feat('vim') && !S.vim && S.config?.prefs?.vim) { S.vim = true; vim.enable(); }
  reportPresence();
  if (S.booted) SF?.loadShared();
  W?.applyWriting();
  if (S.mode === 'note') schedulePreview(); // boards ↔ lists
  if (setDlg.open) { renderThemes(); setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => (b.hidden = !sectionVisible(b.dataset.sec))); }
}
const isMulti = () => S.me?.mode === 'multi' && !!S.me.user;
const isAdmin = () => isMulti() && !!S.me.user.admin;

const DEMO_HIDDEN = new Set(['caldav', 'users', 'sso', 'shares', 'account', 'api', 'backup']);
function sectionVisible(sec) {
  if (S.me?.demo && DEMO_HIDDEN.has(sec)) return false; // the demo server refuses these anyway
  if (sec === 'account') return isMulti();
  if (sec === 'users' || sec === 'sso') return !isMulti() || isAdmin(); // single-user: offers turning sign-in on
  if (sec === 'api') return feat('api');
  if (sec === 'shares') return feat('sharing') || isAdmin(); // admins still see everyone's links
  return true;
}

// Offline, these work on the device alone (About shows what the server said last); the others need the server.
// In Features that's only the Editor part: the switches and the templates are greyed out.
const LOCAL_SECTIONS = new Set(['about', 'appearance', 'features']);
function showSection(sec) {
  if (!SECTIONS[sec] || !sectionVisible(sec)) sec = S.me?.demo ? 'appearance' : 'caldav';
  if (S.offline && !LOCAL_SECTIONS.has(sec)) sec = 'about';
  if (S.settingsSection !== sec) navShut = null;
  S.settingsSection = sec;
  $('#set-title').textContent = SECTIONS[sec];
  setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => {
    b.hidden = !sectionVisible(b.dataset.sec);
    b.disabled = !!S.offline && !LOCAL_SECTIONS.has(b.dataset.sec);
    b.classList.toggle('active', b.dataset.sec === sec);
    b.setAttribute('aria-current', b.dataset.sec === sec ? 'page' : 'false');
  });
  form.hidden = sec !== 'caldav';
  form.querySelectorAll(':scope > section').forEach((x) => (x.hidden = x.dataset.sec !== sec));
  setDlg.querySelectorAll('.set-main > [data-sec]').forEach((x) => (x.hidden = x.dataset.sec !== sec));
  if (sec === 'account') loadProfile();
  if (sec === 'users') loadUsers();
  if (sec === 'sso') loadSso();
  if (sec === 'appearance') {
    renderThemes(); renderCssEditor(); renderBranding();
  }
  if (sec === 'shares') loadShares();
  if (sec === 'deleted') loadDeleted('set');
  if (sec === 'about') loadAbout();
  if (sec === 'tasks') loadAboutTasks();
  if (sec === 'api') loadApi();
  if (sec === 'attachments') loadAttachments();
  if (sec === 'features') {
    renderFeatures(); renderEditorOptions(); renderTemplates();
    for (const id of ['#features-list', '#set-templates']) $(id).inert = !!S.offline;
    $('#features-offline').hidden = !S.offline;
  }
  if (sec === 'backup') $('#backup-server-box').hidden = isMulti() && !isAdmin(); // the whole server: admins, or the only user
  $('#btn-logout').hidden = !isMulti();
  renderSubnav();
  setTimeout(renderSubnav, 400); // sections that load their content (Users, SSO…) may add or hide headings
}
function renderEditorOptions() {
  renderHome();
  const on = { vim: S.vim, lines: S.lineNumbers, zen: S.zenAvail, zero: S.zeroCounts, diagrams: S.diagrams, wide: S.wide, tabs: S.tabsOn };
  for (const [k, v] of Object.entries(on)) $(`#opt-${k}`).checked = v;
}

// ---- Settings navigation as a tree: the open section lists its headings (and, for CalDAV, its
// accounts) underneath, and any other does once its arrow is pressed. Clicking one scrolls to it,
// and the one in view is marked as you scroll.
const sectionBody = (sec) => (sec === 'caldav' ? form : setDlg.querySelector(`.set-main > [data-sec="${sec}"]`));
// Whether a heading would show once its section is open: nothing between it and the section is hidden.
// (Sections other than the open one are hidden themselves, so its size on screen says nothing.)
function shownIn(x, body) {
  for (let e = x; e && e !== body; e = e.parentElement) if (e.hidden || getComputedStyle(e).display === 'none') return false;
  return true;
}
function subnavTargets(sec) {
  const body = sectionBody(sec);
  if (!body) return [];
  const root = sec === 'caldav' ? body.querySelector('section[data-sec="caldav"]') : body;
  const out = [];
  for (const x of root.querySelectorAll('h4, .account')) {
    if (!shownIn(x, root)) continue;
    if (x.matches('.account')) {
      const name = x.querySelector('[data-f="name"]')?.value.trim() || 'New account';
      out.push({ el: x, label: name, level: 1 });
    } else if (!x.closest('.account')) out.push({ el: x, label: x.textContent.trim(), level: +(x.dataset.navLevel || 1) });
  }
  return out;
}
const navOpen = new Set(); // sections unfolded with their arrow
let navShut = null; // the open section, folded with its arrow
const navUnfolded = (sec) => (sec === S.settingsSection ? navShut !== sec : navOpen.has(sec));
// Each section's arrow is a button of its own beside it: it lists the headings without going there.
setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => {
  const row = document.createElement('div'), tw = document.createElement('button');
  row.className = 'set-row';
  tw.type = 'button'; tw.className = 'set-twist'; tw.hidden = true;
  tw.innerHTML = CHEV;
  b.replaceWith(row);
  row.append(b, tw);
  tw.onclick = () => {
    const sec = b.dataset.sec, open = navUnfolded(sec);
    if (sec === S.settingsSection) navShut = open ? sec : null;
    if (open) navOpen.delete(sec); else navOpen.add(sec);
    renderSubnav();
  };
});
function renderSubnav() {
  setDlg.querySelectorAll('.set-nav .set-sub').forEach((x) => x.remove());
  setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => {
    const sec = b.dataset.sec, tw = b.nextElementSibling;
    // The arrow only on sections with headings to list (some have headings only shown in some setups).
    const targets = b.hidden ? [] : subnavTargets(sec), open = targets.length > 0 && navUnfolded(sec);
    b.classList.toggle('has-sub', targets.length > 0);
    tw.hidden = !targets.length;
    tw.disabled = b.disabled;
    tw.setAttribute('aria-expanded', String(open));
    tw.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} what's in ${SECTIONS[sec]}`);
    if (open && !b.disabled) b.parentElement.after(subnavBox(sec, targets));
  });
  markSubnav();
}
function subnavBox(sec, targets) {
  const box = document.createElement('div');
  box.className = 'set-sub';
  box.dataset.of = sec;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `${SECTIONS[sec]} sections`);
  targets.forEach((t, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t.label;
    b.className = `lvl-${t.level}`;
    b.onclick = () => goToHeading(sec, t.label, i);
    b._target = t.el;
    box.append(b);
  });
  return box;
}
/** Show a heading of a section (opening the section first if needed), and light it up for a moment. */
function goToHeading(sec, label, i) {
  const moved = S.settingsSection !== sec;
  if (moved) { navOpen.add(sec); showSection(sec); }
  const find = () => { const all = subnavTargets(sec); return (all[i]?.label === label ? all[i] : all.find((x) => x.label === label))?.el; };
  const show = (behavior) => {
    const x = find();
    if (!x || S.settingsSection !== sec) return;
    x.scrollIntoView({ behavior, block: 'start' });
    x.classList.remove('flash'); void x.offsetWidth; x.classList.add('flash');
  };
  if (!moved) return show('smooth');
  // A section just opened may still load its lists and push the heading down: go again once it has.
  show('instant');
  const at = find()?.getBoundingClientRect().top;
  setTimeout(() => { const x = find(); if (x && Math.abs(x.getBoundingClientRect().top - at) > 4) show('instant'); }, 450);
}
function markSubnav() {
  const box = setDlg.querySelector(`.set-nav .set-sub[data-of="${S.settingsSection}"]`);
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
$('#opt-zen').onchange = (e) => setZenAvail(e.target.checked);
$('#opt-zero').onchange = (e) => setZeroCounts(e.target.checked);
$('#opt-diagrams').onchange = (e) => setDiagrams(e.target.checked);
$('#opt-wide').onchange = (e) => setWide(e.target.checked);
$('#opt-tabs').onchange = (e) => setTabs(e.target.checked);

const setWrap = setDlg.querySelector('.set-wrap'), setMenuBtn = setDlg.querySelector('.set-menu-btn');
function setDrawer(open) {
  setWrap.classList.toggle('nav-open', open);
  setMenuBtn.setAttribute('aria-expanded', open);
  if (open) setDlg.querySelector('.set-nav .active')?.focus({ focusVisible: false });
}
setMenuBtn.onclick = () => setDrawer(!setWrap.classList.contains('nav-open'));
setDlg.querySelector('.set-scrim').onclick = () => setDrawer(false);
setDlg.querySelector('.set-nav').addEventListener('click', (e) => { if (e.target.closest('button') && !e.target.closest('.set-twist') && mobile.matches) setTimeout(() => setDrawer(false), 120); });
// Esc with the drawer open closes just the drawer: caught at the key, before the dialog's own close
// request (a browser may close a dialog anyway when its cancel event is refused).
setDlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && setWrap.classList.contains('nav-open')) { e.preventDefault(); e.stopPropagation(); setDrawer(false); } }, true);
setDlg.addEventListener('cancel', (e) => { if (setWrap.classList.contains('nav-open')) { e.preventDefault(); e.stopImmediatePropagation(); setDrawer(false); } });
setDlg.addEventListener('close', () => setDrawer(false));
// A click outside Settings (on the dimmed backdrop) closes it, the way Esc does (the template editor's unsaved check runs).
closeOnBackdrop(setDlg);
// The dialogs that only show things (lists, help, history) close on a click outside too. Ones with a
// form to fill in (new habit/event, theme, share link, board column) don't: a stray click would lose it.
for (const id of ['dlg-trash', 'dlg-deleted', 'dlg-help', 'dlg-changelog', 'dlg-keys', 'dlg-synclog', 'dlg-attach', 'dlg-history', 'dlg-switcher']) {
  const d = document.getElementById(id);
  if (d) closeOnBackdrop(d);
}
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
  // Set for the whole server (TICKMARK_SYNC_MINUTES): shown, not changeable here.
  form.serverSyncMinutes.disabled = !!c.serverSyncGlobal;
  $('#sync-global').hidden = !c.serverSyncGlobal;
  $('#sync-global').textContent = `Server background sync is set globally, for everyone on this server: ${c.serverSyncMinutes > 0 ? `every ${c.serverSyncMinutes} min` : 'off'}. It comes from TICKMARK_SYNC_MINUTES in the server's settings and can't be changed here.`;
  renderMe();
  renderFeatures(); // drawn now, so the left pane knows Features has headings before it's opened
  $('#backup-server-box').hidden = isMulti() && !isAdmin(); // likewise for Backup's and Single sign-on's
  $('#sso-body').hidden = !isAdmin();
  // Settings opens on the first section in its list (About), unless a caller asks for a particular one.
  const first = [...setDlg.querySelectorAll('.set-nav [data-sec]')].map((b) => b.dataset.sec).find((x) => SECTIONS[x] && sectionVisible(x));
  const part = typeof sec === 'string' && SECTION_PARTS[sec];
  showSection(part ? 'features' : typeof sec === 'string' ? sec : first);
  if (!setDlg.open) setDlg.showModal();
  setDlg.querySelector('.set-nav .active')?.focus({ focusVisible: false });
  if (part) goToHeading('features', part);
}
$('#btn-settings').onclick = () => openSettings();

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
  const body = { accounts, clientSyncMinutes: form.clientSyncMinutes.value, ...(!S.config?.serverSyncGlobal && { serverSyncMinutes: form.serverSyncMinutes.value }), moveCompleted: form.moveCompleted.checked };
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

// ---------------------------------------------------------------- live updates from the server
// The stream only carries what happens while it's connected: nothing is replayed. So whenever it comes
// back after a drop (a phone app back from the background, a server restart), catch up on what may have
// been missed: the open note and the note list. A phone may also hand back a connection that looks open
// but went dead in the background, so coming back after a while starts a fresh one.
let liveEvents = null;
// Catching up asks the server once for the current version of what's on screen (the open note, its
// embeds, the note list's shape) and downloads and redraws only what differs.
async function catchUp() {
  S.live = { ...S.live, caughtUpAt: Date.now() };
  const note = S.mode === 'note' && S.path ? S.path : null;
  const embeds = S.mode === 'note' && effectiveView() !== 'edit' ? embedPaths() : [];
  let v;
  try { v = await api('POST', '/api/versions', { paths: [...new Set([note, ...embeds].filter(Boolean))] }); } catch {
    noteMem.clear(); reloadIfClean(); refreshEmbedsOf(null); scheduleTree(); return;
  }
  // Notices may have been missed: remembered notes can't be trusted, except the ones just checked.
  for (const k of [...noteMem.keys()]) if (!v.files[k] || noteMem.get(k).hash !== v.files[k].hash) noteMem.delete(k);
  if (!v.tree || v.tree !== S.treeSig) scheduleTree();
  if (note && v.files[note] && S.path === note) {
    noteChanged({ path: note, ...v.files[note] });
    if (v.files[note].hash !== S.hash) reloadIfClean();
  }
  for (const p of embeds) {
    const f = v.files[p];
    if (!f) refreshEmbedsOf(p);
    else if (embedCache.get(p)?.hash !== f.hash) refreshEmbedsOf(p, { path: p, ...f });
    else { noteChanged({ path: p, ...f }); restampCache(p); restampEmbeds(p); }
  }
  loadHabits();
  followCalendar();
  taskLists.changed();
  SF?.scheduleShared();
}
function connectEvents() {
  liveEvents?.close();
  const es = liveEvents = new EventSource(`/api/events?pid=${enc(PID)}`);
  let dropped = false;
  es.addEventListener('file', (e) => {
    const d = JSON.parse(e.data);
    taskLists.changed();
    // This tab's own save: the save's reply already brought what changed (and Habits and the Calendar
    // reload after their own saves).
    // A word goal added, changed or taken out (the open note's own follows as you type).
    if ('goal' in d && d.path !== S.path) W?.goalChanged(d.path, d.goal);
    if (d.by === TAB) return;
    loadHabits(); // a note changed: maybe a habit was ticked there
    followCalendar();
    if (d.path !== S.path) { refreshEmbedsOf(d.path, d); return; }
    noteChanged(d);
    if (d.hash === S.hash) return;
    // Someone else changed the note. Collaborating: send our edits now, and the server's merge comes back.
    if (othersHere().length && el.editor.value !== S.base) flushSave();
    else reloadIfClean();
  });
  es.addEventListener('folder-shares', () => { SF?.scheduleShared(); reportPresence({ again: true }); });
  es.addEventListener('presence', (e) => { S.presence = JSON.parse(e.data); renderPresence(); });
  // Sent only when notes or folders are added, renamed, moved or removed (a changed note's date comes with its own notice).
  es.addEventListener('tree', (e) => { taskLists.changed(); if (JSON.parse(e.data || '{}').by === TAB) return; scheduleTree(); loadHabits(); followCalendar(); });
  // The server's copy of the events calendars changed (refreshed, or a setting): show the new one.
  es.addEventListener('events', () => { if (S.mode === 'calendar') loadEvents(true); });
  es.addEventListener('prefs', (e) => {
    const p = JSON.parse(e.data);
    const pinsChanged = JSON.stringify(S.config?.prefs?.pinned || []) !== JSON.stringify(p.pinned || []);
    if (S.config) S.config.prefs = p;
    applyPrefs(p);
    if (pinsChanged) renderTree(); // pinned or unpinned on another device, or a pinned note renamed
  });
  es.addEventListener('sync', (e) => {
    S.sync = JSON.parse(e.data);
    renderSync();
    noticeDeletions(S.sync);
  });
  es.onopen = () => { S.live = { ...S.live, state: 'connected', at: Date.now() }; setOffline(false); flushPending(); if (dropped) { dropped = false; catchUp(); } };
  es.addEventListener('error', () => {
    dropped = true;
    S.live = { ...S.live, state: es.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting', at: Date.now() };
    if (es.readyState === EventSource.CLOSED && es === liveEvents) setTimeout(() => es === liveEvents && connectEvents(), 5000); // gave up: start over
    setTimeout(checkOnline, 2000); // is the server gone?
  });
}

// ---------------------------------------------------------------- global shortcuts
document.addEventListener('keydown', (e) => {
  if (e.key === 'F1') { e.preventDefault(); openPalette(); return; }
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); saveAndSync(); }
  else if (k === 'p' && e.shiftKey) { e.preventDefault(); openPalette(); }
  else if (k === 'p' || (k === 'o' && !e.shiftKey)) { e.preventDefault(); openSwitcher(); } // Ctrl+Shift+O: the outline (writing-tools.js)
  else if (k === '/' || k === '?') { e.preventDefault(); openKeys(); }
  else if (k === 'e') { e.preventDefault(); cycleView(); }
  else if (k === 'n' && !e.shiftKey) { e.preventDefault(); newNote(); }
  else if (k === '\\') { e.preventDefault(); toggleSidebar(); }
  else if (e.key === 'Enter' && e.shiftKey) { if (S.zenAvail) { e.preventDefault(); setZen(!S.zen); } }
  else if (k === 'f' && e.shiftKey) { e.preventDefault(); if (mobile.matches) el.app.classList.add('sidebar-open'); el.search.focus(); }
});

/** Use the theme and editor options saved on the server. Nothing saved yet: send this device's choices up. */
function applyPrefs(p) {
  if (!p || !Object.keys(p).length) {
    if (!S.config) return;
    api('PUT', '/api/config', { prefs: { themes: window.tickmarkTheme?.pair(), vim: S.vim, lineNumbers: S.lineNumbers, zenAvail: S.zenAvail, zeroCounts: S.zeroCounts, diagrams: S.diagrams, wide: S.wide } })
      .then((c) => { S.config = c; store.set('config', c); }).catch(() => {});
    return;
  }
  prefsFromServer = true;
  try {
    // A theme for light and one for dark; which of them shows is this device's own choice (theme.js).
    if (p.themes) { if (JSON.stringify(p.themes) !== JSON.stringify(window.tickmarkTheme?.pair())) window.tickmarkTheme?.setPair(p.themes, { quiet: true }); }
    else if (p.theme) window.tickmarkTheme?.adopt(p.theme);
    if (p.vim !== undefined && p.vim !== S.vim) setVim(p.vim);
    if (p.lineNumbers !== undefined && p.lineNumbers !== S.lineNumbers) setLineNumbers(p.lineNumbers);
    if (p.zenAvail !== undefined && p.zenAvail !== S.zenAvail) setZenAvail(p.zenAvail);
    if (p.zeroCounts !== undefined && p.zeroCounts !== S.zeroCounts) setZeroCounts(p.zeroCounts);
    if (p.diagrams !== undefined && p.diagrams !== S.diagrams) setDiagrams(p.diagrams);
    if (p.wide !== undefined && p.wide !== S.wide) setWide(p.wide);
  } finally { prefsFromServer = false; }
}
addEventListener('tickmark-themes-picked', (e) => savePref('themes', e.detail));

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

// ---------------------------------------------------------------- the parts in their own files
// Each part is set up once, here, and handed what it uses from this file and from the parts above it.
// What it needs from a part set up further down is handed over as a function that calls it later.

// public/themes.js
const { THEMES, allThemes, applyCustomCss, applyCustomThemes, renderCssEditor, renderThemes, swatch, switchMode } = initThemes({
  $, confirmDlg, S, api, debounce, esc, feat, setDlg, store, toast });
// public/presence.js
const { othersHere, PID, renderPresence, reportPresence } = initPresence({ $, api, debounce, el, enc, esc, feat, hue,
  lineCol, renderCursors, S });
// public/properties.js
const { closeProps, openProps } = initProperties({ $, applyEdit, confirmDlg, el, esc, parseFrontmatter, S,
  searchMenu, toast, writeFrontmatter });
// public/about.js
const { at, AT_ICON, AT_LABEL, loadAbout, loadAboutTasks } = initAbout({ $, api, basename, BUILD, debounce, esc,
  isAdmin, isMulti, localDate, open, plural, setDlg, showSection, store, toast, copyText, live: () => S.live,
  syncTitle: (t) => { const a = t.account && (S.config?.accounts || []).find((x) => x.id === t.account); return a?.name ? `Syncs with ${a.name}` : syncMarkTitle({ syncTags: t.tags }); } });
// public/branding.js
const { applyBranding, applyLoginLook, isLoginPreview, renderBranding } = initBranding({ $, api, basename,
  confirmDlg, esc, form, isAdmin, isMulti, openSettings, S, setDlg, THEMES, toast });
// public/public-links.js
const { loadShareIndex, loadShares, renderShareBadge } = initPublicLinks({ $, api, basename, confirmDlg,
  dirname, enc, esc, feat, isAdmin, openShare: (...a) => openShare(...a), S, SF: () => SF, toast });
// public/share-dialog.js
const { openShare, renderSharePeople } = initShareDialog({ $, api, basename, confirmDlg, enc, esc, feat, loadShareIndex, S, SF: () => SF, toast });
// public/note-history.js
const { openHistory } = initNoteHistory({ $, api, basename, confirmDlg, enc, esc, flushSave, relTime, renderPreview,
  S, setEditorText, toast, updateSaveState });
// public/help.js
const { kbdHtml, openChangelog, openHelp, openKeys } = initHelp({ $, api, CHEV, debounce, esc, md, mobile, resetCheckboxes, S });
// public/api-panel.js
const { loadApi } = initApiPanel({ $, api, confirmDlg, enc, esc, localDate, relTime, S, toast });
// public/attachments.js
const { loadAttachments, openAttachments } = initAttachments({ $, api, ask, basename, confirmDlg, copyText, enc, esc,
  fmtSize, open, pickAttachment, relTime, S, showMenu, toast });
// public/export.js
const { exportAs, printNote } = initExport({ api, basename, cmp, drawRich, drawStates, el, enc, esc, flushSave,
  isTemplate: (...a) => isTemplate(...a), lex: (t) => marked.lexer(t), md, renderPreview, S, toast });
// public/file-tree.js
const { loadTree, moveToFolder, newFolder, newNote, renamePath, renderTree, scheduleTree, setVaultOpen, toggleAllFolders, trashPath } = initFileTree({
  isShared, SF: () => SF, showWhere, $, addOfflineFiles, api, applyView, ask, atPointer, basename, CHEV, cmp, confirmDlg, copyText, createNoteFast, createOffline,
  debounce, dirname, effectiveView, el, enc, esc, pickTemplate: (...a) => pickTemplate(...a), exportAs,
  flushSave, isBoardNote, isTemplate: (...a) => isTemplate(...a), isTemplateDir: (...a) => isTemplateDir(...a),
  joinPath, loadShareIndex, mobile, open, openAttachments, openCalendar: (...a) => openCalendar(...a),
  openDeleted: (...a) => openDeleted(...a), openHelp, openHistory, openKeys, openProps, openShare, openSortPicker, insertTaskList: () => taskLists.insertMenu(),
  openTrash: (...a) => openTrash(...a), pendingKey, pickAttachment, printNote, reloadIfClean, S, setBoardNote, showMenu, tabsActive, tabsMoved,
  sizeTitle, store, toast, toggleOutline: () => W?.toggleOutline(), treeBadge: (p) => W?.treeBadge(p) || '', updateSaveState, updateTrashCount: (...a) => updateTrashCount(...a) });
// public/templates.js
const { applyTemplate, pickTemplate, isTemplate, isTemplateDir, linkVars, renderTemplates, templateName, templates } = initTemplates({
  $, api, applyEdit, ask, basename, cmp, confirmDlg, el, enc, esc, flushSave, loadTree, md,
  replaceRange, S, searchMenu, setDlg, toast });
// public/boards.js
const { renderKanban, editBoard, kanbanInsert, removeTask } = initBoards({ $, S, api, applyEdit, atPointer, basename,
  changeTask, closeOnBackdrop, confirmDlg, editEmbedded, el, enc, esc, evSwatches, isTemplate, open, renderPreview,
  showMenu, store, syncMarkTitle, tagOpts, toast, today, toggleTask });
// public/task-lists.js
const taskLists = initTaskLists({ $, S, api, applyEdit, basename, dueClass, editBoard, effectiveView, el, enc, esc, flushSave, fmtDue,
  mdInline: (t) => cleanHtml(marked.parseInline(t), '.tl-text'), open, searchMenu, setTaskStateFiled, showMenu, store, syncMarkTitle, toast, today, toggleTask });
// public/calendar.js
// public/meeting-note.js (the Calendar asks it for an event's note)
const meetings = initMeetingNotes({ $, S, api, closeOnBackdrop, confirmDlg, enc, esc, feat, loadTree, open, renderFeatures, searchMenu, store,
  templateName, templates, toast });
const { openCalendar, loadEvents, followCalendar } = initCalendar({ $, confirmDlg, AT_ICON, AT_LABEL, S, api, applyView, ask, at,
  atPointer, basename, closeNote, closeProps, leaveNote, cmp, dirname, editBoard, el, enc, esc, flushSave, form, isTemplate,
  kanbanInsert, loadTree, mobile, open, removeTask, renderPresence, renderTree, reportPresence, scheduleSync,
  searchMenu, setTaskStateFiled, showMenu, sizeTitle, store, toast, today, updateSaveState,
  dailyOn: () => feat('dailyNote'), hasDaily: (d) => !!W?.hasDaily(d), openDaily: (d) => W?.openDaily(d), meetings });
// public/habits.js
const { openHabits, loadHabits } = initHabits({ $, S, api, applyView, basename, closeNote, closeProps, leaveNote, editBoard, el, esc,
  flushSave, isTemplate, kanbanInsert, loadTree, mobile, open, renderPresence, renderTree, reportPresence, scheduleSync,
  showMenu, sizeTitle, store, toast, toggleTask, updateSaveState });
// public/writing-tools.js
W = initWriting({ $, S, api, applyEdit, ask, basename, closeOnBackdrop, editEmbedded, effectiveView, el, enc, esc, feat,
  loadBacklinks, loadTree, localDate, mobile, open, openProps, replaceRange, store, templateName, templates, toast });
// public/recovery.js
const { loadDeleted, noticeDeletions, openDeleted, openSyncLog, openTrash, trashedCount, updateTrashCount } = initRecovery({
  $, fmtSize, api, basename, confirmDlg, describeRecurrence, dirname, el, enc, esc, loadTree, open, openSettings,
  reloadIfClean, relTime, S, scheduleSync, setDlg, showMenu, syncConfigured, toast });
// public/shared-folders.js
SF = initSharedFolders({ $, api, ask, atPointer, basename, CHEV, closeNote, cmp, confirmDlg, dirname, el, enc, esc, feat, loadTree, open, renderSharePeople,
  openTab: (p) => open(p, { newTab: true }), pendingKey, refreshNote: () => { showWhere(); renderPreview({ full: true }); renderSaveButtons(); }, renamePath, S, showMenu, store, tabsActive, toast, trashPath });
// public/writing-editor.js
const writing = initWritingEditor({ $, applyView, effectiveView, el, folds, mobile, renderGutter, replaceRange, S, store, toast, vim });
// public/palette.js
const { openPalette, openPicker, openSwitcher } = initPalette({ switchMode, $, writing, extraCommands: () => [...(W?.commands() || []), ...taskLists.commands()], allThemes, applyTemplate, applyView, basename, closeNote, copyText, dirname, el, esc, exportAs, feat, folds, isBoardNote, isMulti, isTemplate, kbdHtml, mobile, moveToFolder, newFolder, newNote, open, openCalendar, openDeleted, openHabits, openChangelog, openHelp, openHistory, openKeys, openProps, openSettings, openShare, openSyncLog, openTrash, pickAttachment, printNote, renderTree, runSync, S, SECTIONS, SECTION_PARTS, sectionVisible, setBoardNote, setLineNumbers, setVim, setWide, setZen, signOut: (...a) => signOut(...a), SORT_KEYS, sortNote, store, templateName, templates, toast, toggleAllFolders, toggleSidebar, trashPath });
// public/accounts.js
const { clearApiCache, loadProfile, loadSso, loadUsers, renderMe, showLogin, signOut } = initAccounts({ $, api, applyLoginLook,
  ask, confirmDlg, enc, esc, flushSave, isAdmin, isLoginPreview, isMulti, openPicker, reloadFor, S, showMenu, store,
  toast });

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
  await SF.loadShared();
  // The tabs left open on this device (notes since trashed drop out when the row is drawn).
  { const saved = store.get('openTabs'); if (saved?.paths?.length) { S.tabs = saved.paths.map((path) => ({ path })); S.lastTab = saved.last || null; } }
  connectEvents();
  setupSyncTimer();
  renderSync();
  applyView();
  const launched = await launchAction(); // a shortcut or share from the installed app
  if (launched) { /* it opened a note */ }
  else if (location.hash.length > 1) routeFromHash();
  else openHome();
  flushPending();
  S.booted = true;
  checkForUpdate();
  if (syncConfigured()) setTimeout(() => runSync(), 1500);
}
// Firefox for Android drags nothing with a finger: boards, the Calendar and the sidebar get it from touch-drag.js.
if (needsTouchDrag()) initTouchDrag();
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
$('#start-failed button').onclick = () => (window.tickmarkHeal ? window.tickmarkHeal(true, 'you pressed Reload after the app didn\'t start') : location.reload());
