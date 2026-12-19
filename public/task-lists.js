// Task lists: a ```tasks block in a note shows the tasks its lines ask for, from every note, in the
// preview (the lines themselves: shared/task-list-query.js). Ticking one changes it in its own note,
// the same way a click there does; the list follows changes made anywhere.
//
// The Markdown renderer in app.js draws the block as code with the lines in data-task-list; only the note
// preview and its embeds turn that into a list (fill), so Help, exports and public pages never do.
// app.js calls initTaskLists() once with what this needs (the `ctx` names below are its whole interface).

import { parseTaskList, findTaskLine, LIST_HELP, STATE_NAME, TASK_LIST_STARTERS } from './shared/task-list-query.js';
import { describeRecurrence } from './shared/recur.js';
import { priorityEmoji } from './shared/tasks.js';
import { SYNC_ICON } from './shared/kanban.js';
import { merge3 } from './shared/merge.js';
import { viewCache, sameData } from './view-cache.js';

const KEEP = 20; // lists whose last answer is kept, to draw at once next time

export function initTaskLists(ctx) {
  const { $, S, api, applyEdit, basename, dueClass, editBoard, effectiveView, el, enc, esc, flushSave, fmtDue, mdInline, open, searchMenu,
    setTaskStateFiled, showMenu, store, syncMarkTitle, toast, today, toggleTask } = ctx;

  const last = viewCache(store);
  let kept = null; // { block text: the server's last answer }
  const answers = () => (kept ??= last.get('taskLists') || {});
  function keep(q, r) {
    const k = answers();
    delete k[q]; k[q] = r;
    for (const old of Object.keys(k).slice(0, -KEEP)) delete k[old];
    last.set('taskLists', k);
  }

  const blocks = new WeakMap(); // block element → { q, data (what it shows), gen, seq }
  let gen = 1; // goes up with every change in any note: a block drawn before that loads again
  let saving = 0; // changes made from a list that are still on their way: no redraw until they're in
  const shown = () => [...el.preview.querySelectorAll('.task-list')].filter((b) => blocks.has(b));

  function weekStart() {
    try { const l = new Intl.Locale(navigator.language); return ((l.getWeekInfo?.() || l.weekInfo)?.firstDay ?? 1) % 7; } catch { return 1; }
  }

  /** Turn the ```tasks blocks under `root` into lists, and reload the ones that are out of date. */
  function fill(root) {
    for (const box of root.querySelectorAll('.codeblock[data-task-list]')) {
      const q = box.dataset.taskList;
      box.removeAttribute('data-task-list');
      box.className = 'task-list';
      delete box.dataset.family; delete box.dataset.lang;
      const { errors } = parseTaskList(q);
      if (errors.length) {
        box.innerHTML = `<div class="tl-error" role="note"><b>This task list has ${errors.length === 1 ? 'a line' : 'lines'} Tickmark can't read</b>` +
          errors.map((e) => `<div>Line ${e.line}: ${e.text ? `<code>${esc(e.text)}</code> ` : ''}${esc(e.message)}</div>`).join('') + `<p>${esc(LIST_HELP)}</p></div>`;
        continue;
      }
      blocks.set(box, { q, data: null, gen: 0, seq: 0 });
      const had = answers()[q];
      if (had) draw(box, had); else box.innerHTML = '<p class="tl-foot">Loading tasks…</p>';
    }
    refresh();
  }

  let retry = 0;
  const RETRY_MS = 15000;
  function refresh() {
    if (saving || S.mode !== 'note' || effectiveView() === 'edit') return;
    for (const box of shown()) if (blocks.get(box).gen !== gen) load(box);
  }
  async function load(box) {
    const b = blocks.get(box), seq = ++b.seq;
    b.gen = gen;
    let r;
    try { r = await api('GET', `/api/tasks/list?today=${today()}&week=${weekStart()}&q=${enc(b.q)}`); } catch (e) {
      if (b.seq !== seq || !box.isConnected) return;
      b.gen = 0; // try again at the next chance, or in a while if nothing else changes meanwhile
      clearTimeout(retry); retry = setTimeout(refresh, RETRY_MS);
      if (b.data) box.querySelector('.tl-foot').textContent = e.offline ? 'Offline: as it was last time' : `Couldn't update it: ${e.message}`;
      else box.innerHTML = `<p class="tl-foot">${esc(e.offline ? 'This list needs the server: it shows once you\'re back online.' : `Couldn't load the tasks: ${e.message}`)}</p>`;
      return;
    }
    keep(b.q, r);
    if (b.seq !== seq || !box.isConnected || saving) return;
    if (!b.stale && sameData(b.data, r) && !/^(Offline|Couldn't)/.test(box.querySelector('.tl-foot')?.textContent)) return;
    draw(box, r);
  }

  const rowHTML = (t, i, by) => {
    const p = priorityEmoji(t.priority), finished = t.state === 'done' || t.state === 'cancelled';
    const title = t.title || '(empty)';
    return `<div class="tl-row" data-i="${i}" data-state="${t.state}"><input type="checkbox" class="tl-cb"${finished ? ' checked' : ''} aria-label="${esc(title)}"${t.state === 'doing' || t.state === 'cancelled' ? ` title="${STATE_NAME[t.state]}"` : ''}>` +
      `<div class="tl-body"><span class="tl-text">${mdInline(title)}</span> ` +
      (p ? `<span class="tl-prio" title="Priority">${p}</span> ` : '') +
      (t.recur ? `<span class="due recur">🔁 ${esc(describeRecurrence(t.recur))}</span> ` : '') +
      (t.due ? `<span class="due ${finished ? '' : dueClass(t.due.slice(0, 10))}">📅 ${esc(fmtDue(t.due.slice(0, 10), t.due.slice(11, 16)))}</span> ` : '') +
      (t.linked ? `<span class="sync-mark" title="${esc(syncMarkTitle({ syncTags: t.tags }) || '')}">${SYNC_ICON}</span> ` : '') +
      `<a href="#" class="tl-note" title="Open ${esc(t.path.replace(/\.md$/i, ''))} at this task">${esc(by === 'note' ? 'Open' : basename(t.path))}</a></div></div>`;
  };
  function draw(box, r) {
    const b = blocks.get(box);
    const focus = box.contains(document.activeElement) ? document.activeElement.closest('.tl-row')?.dataset.i : null;
    b.data = r; b.stale = false;
    b.rows = r.groups.flatMap((g) => g.tasks);
    const by = parseTaskList(b.q).group;
    let i = 0;
    box.innerHTML = r.groups.map((g) => (g.name ? `<div class="tl-group">${esc(g.name)} <b>${g.tasks.length}</b></div>` : '') + g.tasks.map((t) => rowHTML(t, i++, by)).join('')).join('') +
      `<p class="tl-foot">${!r.total ? 'No tasks match.' : r.shown < r.total ? `Showing ${r.shown} of ${r.total} tasks` : `${r.total} task${r.total === 1 ? '' : 's'}`}</p>`;
    box.querySelectorAll('.tl-row[data-state="doing"] > .tl-cb').forEach((cb) => (cb.indeterminate = true));
    // An embed in a task's text stays its name here: a list never pulls whole notes in.
    box.querySelectorAll('.tl-text span.embed').forEach((x) => x.replaceWith(x.dataset.target || ''));
    if (focus != null) box.querySelector(`.tl-row[data-i="${Math.min(+focus, b.rows.length - 1)}"] > .tl-cb`)?.focus();
  }

  /** Tick (ch null) or set a state: shown at once, then changed in the task's own note. */
  async function change(box, row, ch = null) {
    const t = blocks.get(box).rows[+row.dataset.i];
    if (!t || row.dataset.busy) return;
    row.dataset.busy = '1';
    const finished = (s) => s === 'done' || s === 'cancelled';
    const next = ch == null ? (finished(t.state) ? 'todo' : 'done') : { ' ': 'todo', '/': 'doing', x: 'done', '-': 'cancelled' }[ch];
    const cb = row.querySelector('.tl-cb');
    const show = (s) => { row.dataset.state = s; cb.checked = finished(s); cb.indeterminate = s === 'doing'; };
    show(next);
    let before = null, after = null;
    saving++;
    try {
      await editBoard(t.path, (text) => {
        const at = findTaskLine(text, t);
        if (at < 0) { toast('That task changed meanwhile: try again'); return text; }
        before = text;
        return (after = ch == null ? toggleTask(text, at) : setTaskStateFiled(text, at, ch));
      });
      if (S.path === t.path) await flushSave(); // the open note saves like any edit; the list waits for it
    } finally {
      saving--;
      // The redraw below replaces the row, but offline (or on an error) there may be none: free it here.
      if (after != null && after !== before) t.state = next; // what's on screen is what the note says now
      else show(t.state); // nothing changed in the note: the box goes back
      delete row.dataset.busy;
    }
    blocks.get(box).stale = true; // what's on screen is ahead of `data`: draw the answer whatever it is
    gen++; refresh();
    // Ticked off, it leaves most lists: offer the way back. (A repeating one only moves to its next date.)
    if (after != null && after !== before && finished(next) && !t.recur) {
      toast(`${STATE_NAME[next]}: ${t.title}`, { label: 'Undo', run: async () => {
        await editBoard(t.path, (text) => {
          const m = merge3(after, text, before);
          if (m.conflicts) { toast(`${basename(t.path)} changed meanwhile: open it to undo this`); return text; }
          return m.text;
        });
        changed();
      } });
    }
  }

  // The same gestures as a checkbox in the note: click ticks, right-click (or hold) picks a state.
  const STATES = [['To do  [ ]', ' '], ['In progress  [/]', '/'], ['Done  [x]', 'x'], ['Cancelled  [-]', '-']];
  let menuAt = { cb: null, t: 0 }, hold = null;
  const at = (e) => { const row = e.target.closest?.('.tl-row'), box = row?.closest('.task-list'); return box && blocks.has(box) ? { row, box } : null; };
  function stateMenu(hit, cb) {
    menuAt = { cb, t: Date.now() };
    showMenu(cb, STATES.map(([label, ch]) => ({ label, run: () => change(hit.box, hit.row, ch) })));
  }
  el.preview.addEventListener('click', (e) => {
    const hit = at(e);
    if (!hit) return;
    const cb = e.target.closest('.tl-cb');
    if (cb) {
      e.preventDefault();
      if (menuAt.cb === cb && Date.now() - menuAt.t < 1500) return; // the click that follows its menu
      // After the click is over: a cancelled click puts the box back as it was.
      setTimeout(() => change(hit.box, hit.row));
    } else if (e.target.closest('.tl-note')) {
      e.preventDefault();
      openTask(blocks.get(hit.box).rows[+hit.row.dataset.i]);
    }
  });
  async function openTask(t) {
    await open(t.path);
    if (S.path !== t.path) return; // stayed on the note (Keep editing)
    const line = findTaskLine(el.editor.value, t);
    if (line >= 0) open(t.path, { line, push: false });
  }
  el.preview.addEventListener('contextmenu', (e) => {
    const cb = e.target.closest?.('.tl-cb'), hit = cb && at(e);
    if (!hit) return;
    e.preventDefault();
    if (el.menu.hidden || el.menu.anchor !== cb) stateMenu(hit, cb);
  });
  const holdEnd = () => { clearTimeout(hold?.timer); hold = null; };
  el.preview.addEventListener('pointerdown', (e) => {
    holdEnd();
    const cb = e.pointerType === 'touch' && e.target.closest?.('.tl-cb'), hit = cb && at(e);
    if (hit) hold = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { hold = null; stateMenu(hit, cb); navigator.vibrate?.(10); }, 500) };
  });
  el.preview.addEventListener('pointermove', (e) => { if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) holdEnd(); });
  for (const ev of ['pointerup', 'pointercancel', 'scroll']) el.preview.addEventListener(ev, holdEnd, true);

  // ---- following changes: any note saved, synced, added, moved or removed, and a new day
  let timer = null;
  function changed() {
    gen++;
    clearTimeout(timer);
    timer = setTimeout(refresh, 300);
  }
  let day = today();
  const newDay = () => { if (today() !== day) { day = today(); changed(); } };
  setInterval(newDay, 60_000);
  addEventListener('focus', newDay);

  // ---- putting one in a note (⋯ → Insert task list…, or the command palette)
  function insert(starter) {
    if (S.mode !== 'note') return;
    const block = '```tasks\n' + starter.lines + '\n```';
    const v = el.editor.value;
    // In Preview there's no cursor to see: it goes at the end of the note. Else after the cursor's line.
    let pos = v.length;
    if (effectiveView() !== 'edit' && effectiveView() !== 'split') pos = v.length;
    else { const nl = v.indexOf('\n', el.editor.selectionEnd); if (nl >= 0) pos = nl; }
    const fm = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/.exec(v);
    if (fm && pos < fm[0].length) pos = fm[0].length; // never inside the frontmatter
    const pre = v.slice(0, pos).replace(/\n+$/, ''), post = v.slice(pos).replace(/^\n+/, '');
    applyEdit((pre ? pre + '\n\n' : '') + block + '\n' + (post ? '\n' + post : ''));
  }
  const insertMenu = () => searchMenu($('#btn-more'), 'Insert task list…', (q) =>
    TASK_LIST_STARTERS.filter((s) => s.label.toLowerCase().includes(q.toLowerCase())).map((s) => ({ label: s.label, sub: s.sub, run: () => insert(s) })));
  const commands = () => (S.mode !== 'note' ? [] : TASK_LIST_STARTERS.map((s) => ({ id: 'task-list-' + s.id, label: `Insert task list: ${s.label}`, detail: s.sub, run: () => insert(s) })));

  return { fill, changed, commands, insertMenu };
}
