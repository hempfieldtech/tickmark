// Habits (an add-on, Settings → Features): every repeating task (🔁) as a habit, with its streak, its
// best run, how many of its days in the last 30 were kept, and a grid of the last 15 weeks. It sits
// in the editor area like the Calendar (sidebar → Habits, #:habits).
//
// Completions come from the server's log (see public/shared/habits.js): checking the task anywhere
// (here, its note, a board, the task app) counts. A day in the grid can also be ticked or unticked by
// hand, for days done but never checked off. "Done" here checks the task in its note, so it moves on
// to its next date exactly as a click on its checkbox would.
//
// app.js calls initHabits() once with what it needs (the `ctx` names below) and gets back openHabits.

import { habitStats, addDays } from './shared/habits.js';

const FLAME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 3.2-.6 4.9-2 6.6C8.6 11.3 7.5 12.9 7.5 15a4.5 4.5 0 0 0 9 0c0-1.6-.6-2.9-1.4-4 .1 1.3-.4 2.3-1.3 2.8.3-3.4-.6-7.6-1.8-10.8z"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const WEEKS = 15;
const MILESTONES = { 3: 'Three in a row. It\'s becoming a thing.', 7: 'A whole week in a row!', 14: 'Two weeks straight!', 21: 'Three weeks: that\'s a habit now.', 30: 'Thirty in a row!', 50: 'Fifty! Keep it rolling.', 100: 'One hundred in a row!', 365: 'A full year. Amazing.' };

export function initHabits(ctx) {
  const { $, S, api, applyView, basename, closeNote, closeProps, editBoard, el, esc, flushSave, mobile, open, renderPresence, renderTree, reportPresence, showMenu, sizeTitle, store, toast, toggleTask, updateSaveState } = ctx;
  const view = $('#habit-view');
  const hb = { list: [], today: null, busy: new Set() };

  async function openHabits({ push = true } = {}) {
    if (S.mode === 'note') { if (!(await closeProps())) return; await flushSave(); }
    if (S.mode === 'note') S.habitFrom = S.path; else if (S.mode !== 'habits') S.habitFrom = null;
    S.path = null; S.mode = 'habits';
    el.title.value = 'Habits'; el.title.disabled = true; el.crumbs.textContent = '';
    sizeTitle();
    document.title = `Habits · ${S.brand?.name || 'Tickmark'}`;
    if (push && location.hash !== '#:habits') history.pushState(null, '', '#:habits');
    $('#habit-show-hidden').checked = !!store.get('habitShowHidden', false);
    if (mobile.matches) el.app.classList.remove('sidebar-open');
    applyView(); updateSaveState(); renderTree(); reportPresence(); renderPresence();
    load();
  }
  function leaveHabits() {
    const back = S.habitFrom && S.files.some((f) => f.path === S.habitFrom) ? S.habitFrom : null;
    return back ? open(back) : closeNote();
  }

  async function load() {
    try {
      const r = await api('GET', '/api/habits');
      hb.list = r.habits; hb.today = r.today;
    } catch (e) { $('#habit-grid').innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
    render();
  }

  const fmtDay = (d, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, o);
  function weekStart() {
    try { const l = new Intl.Locale(navigator.language); return ((l.getWeekInfo?.() || l.weekInfo)?.firstDay ?? 1) % 7; } catch { return 1; }
  }
  /** The grid's first day: the start of the week WEEKS-1 weeks before this one. */
  function gridFrom(today) {
    const dow = new Date(`${today}T12:00:00`).getDay();
    return addDays(today, -(((dow - weekStart() + 7) % 7) + 7 * (WEEKS - 1)));
  }
  const unitWord = (u) => (u === 'time' ? 'in a row' : `${u} streak`);
  const STATE_LABEL = { done: 'done', missed: 'missed', due: 'due today', off: 'not scheduled', before: 'before tracking began' };

  function stateLine(h, st) {
    const due = h.due ? h.due.slice(0, 10) : null, t = hb.today;
    if (st.doneToday && (!due || due > t)) return { cls: 'ok', text: `Done today${due ? ` · next ${fmtDay(due, { weekday: 'short', day: 'numeric', month: 'short' })}` : ''}`, ready: false };
    if (!due) return { cls: '', text: 'No date yet', ready: true };
    if (due < t) return { cls: 'late', text: `Overdue since ${fmtDay(due)}`, ready: true };
    if (due === t) return { cls: 'now', text: 'Due today', ready: true };
    return { cls: '', text: `Next ${fmtDay(due)}`, ready: false };
  }

  function card(h) {
    const from = gridFrom(hb.today);
    const st = habitStats(h, hb.today, { from });
    h.st = st;
    const line = stateLine(h, st);
    const cells = [];
    for (let d = from, i = 0; i < WEEKS * 7; d = addDays(d, 1), i++) {
      if (d > hb.today) { cells.push('<span class="hb-cell future" aria-hidden="true"></span>'); continue; }
      const s = st.days[d] || 'off';
      cells.push(`<button type="button" class="hb-cell ${s}${d === hb.today ? ' today' : ''}" data-day="${d}" title="${esc(fmtDay(d))}: ${STATE_LABEL[s]}${s === 'done' ? ' (click to untick)' : ' (click to tick)'}" aria-label="${esc(fmtDay(d))}, ${STATE_LABEL[s]}"></button>`);
    }
    const rate = st.scheduled ? Math.round((st.kept / st.scheduled) * 100) : null;
    const hot = st.streak >= 3 ? ' hot' : st.streak ? ' warm' : '';
    const time = /\d{2}:\d{2}/.exec(h.due?.slice(10) || '')?.[0];
    const kept = rate == null ? '' : st.flexible
      ? `<span title="Times done in the last 30 days">${st.kept} in 30 days</span>`
      : `<span title="Days kept of the ones due in the last 30 days">${rate}% kept</span>`;
    // Name and rule, then the streak; the day boxes; then where it stands, the numbers and Done.
    return `<article class="habit-card${st.doneToday ? ' done-today' : ''}${h.hidden ? ' is-hidden' : ''}" data-i="${hb.list.indexOf(h)}">
      <header class="hb-top">
        <div class="hb-name"><a href="#" class="hb-title" title="Open in its note">${esc(h.title || '(untitled)')}</a>
          <span class="hb-sub" title="${esc(`Repeats ${h.repeats}${time ? ` at ${time}` : ''}, in ${basename(h.path)}`)}">🔁 ${esc(h.repeats)}${time ? ` @ ${esc(time)}` : ''} · ${esc(basename(h.path))}</span></div>
        <div class="hb-streak${hot}" title="Current streak: ${st.streak} ${esc(unitWord(st.unit))}">${FLAME}<b>${st.streak}</b></div>
        <button type="button" class="icon-btn hb-more" aria-label="More" title="More"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>
      </header>
      <div class="hb-grid" role="group" aria-label="Last ${WEEKS} weeks">${cells.join('')}</div>
      <footer class="hb-foot"><span class="hb-state ${line.cls}">${line.cls === 'ok' ? CHECK : ''}${esc(line.text)}</span>
        <span class="hb-stats"><span title="Longest streak">Best ${st.best}</span>${kept}</span>
        ${line.ready ? `<button type="button" class="btn small hb-done">${CHECK}Done</button>` : ''}</footer>
    </article>`;
  }

  function render() {
    const showHidden = $('#habit-show-hidden').checked;
    // Soonest due first (a due time counts; undated last), so a card moves the same way after a tick
    // here, in its note, on a board or in the task app: by its new date, not its place in the note.
    const shown = hb.list.filter((h) => showHidden || !h.hidden)
      .sort((a, b) => (a.due || '\uffff').localeCompare(b.due || '\uffff') || (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' }));
    const hiddenN = hb.list.filter((h) => h.hidden).length;
    $('#habit-hidden-wrap').hidden = !hiddenN;
    $('#habit-hidden-wrap').querySelector('span').textContent = `Hidden (${hiddenN})`;
    const grid = $('#habit-grid');
    if (!hb.list.length) {
      grid.innerHTML = `<div class="habit-empty"><div class="hb-empty-icon">${FLAME}</div><h4>No habits yet</h4>
        <p>Every checklist item that repeats shows up here. Give one a rule, for example <code>🔁 every day</code> (type <code>:recur</code> in the editor), and check it off when it's done.</p></div>`;
      $('#habit-summary').innerHTML = '';
      return;
    }
    grid.innerHTML = shown.map(card).join('') || '<p class="note">Every habit is hidden. Tick Hidden to see them.</p>';
    // The summary: what's left for today, and the best run going.
    const live = hb.list.filter((h) => !h.hidden);
    for (const h of live) h.st ||= habitStats(h, hb.today, { from: gridFrom(hb.today) });
    const dueToday = live.filter((h) => h.due && h.due.slice(0, 10) <= hb.today);
    const doneToday = live.filter((h) => h.st.doneToday);
    const total = dueToday.length + doneToday.filter((h) => !dueToday.includes(h)).length;
    const top = live.reduce((a, h) => (h.st.streak > (a?.st.streak || 0) ? h : a), null);
    $('#habit-summary').innerHTML = (total ? `<span class="hb-chip${doneToday.length >= total ? ' all' : ''}">${doneToday.length >= total ? CHECK : ''}Today <b>${doneToday.length}</b> of <b>${total}</b></span>` : '<span class="hb-chip all">' + CHECK + 'Nothing due today</span>') +
      (top ? `<span class="hb-chip">${FLAME}Longest going <b>${top.st.streak}</b> · ${esc(top.title)}</span>` : '');
  }

  // Cards say which habit by its place in the list: a key can hold a NUL (note + title), which HTML can't.
  const habitOf = (node) => { const i = node.closest('.habit-card')?.dataset.i; return i == null ? null : hb.list[+i]; };

  async function markDone(h, btn) {
    if (hb.busy.has(h.key)) return;
    hb.busy.add(h.key);
    btn.disabled = true;
    const before = h.st?.streak || 0;
    let changed = false;
    await editBoard(h.path, (text) => {
      const lines = text.split('\n');
      if (lines[h.line] !== h.raw) { toast('That task changed meanwhile: try again'); return text; }
      const next = toggleTask(text, h.line);
      changed = next !== text;
      return next;
    });
    // The server logs the completion when it sees the note change; give it a moment.
    setTimeout(async () => {
      await load();
      hb.busy.delete(h.key);
      if (!changed) return;
      const now = hb.list.find((x) => x.key === h.key);
      const c = now && view.querySelector(`.habit-card[data-i="${hb.list.indexOf(now)}"]`);
      c?.classList.add('pop');
      const s = now?.st?.streak || 0;
      if (s > before && MILESTONES[s]) toast(`${MILESTONES[s]} ${h.title}`);
    }, 900);
  }

  async function toggleDay(h, day, cell) {
    const done = !cell.classList.contains('done');
    cell.className = `hb-cell ${done ? 'done' : 'off'}${day === hb.today ? ' today' : ''}`; // straight away; the reload settles it
    try {
      await api('POST', '/api/habits/mark', { key: h.key, day, done });
    } catch (e) { toast(e.message); }
    load();
  }

  view.addEventListener('click', (e) => {
    const h = habitOf(e.target);
    if (!h) return;
    const title = e.target.closest('.hb-title');
    if (title) { e.preventDefault(); open(h.path, { line: h.line }); return; }
    const done = e.target.closest('.hb-done');
    if (done) { markDone(h, done); return; }
    const cell = e.target.closest('button.hb-cell');
    if (cell) { toggleDay(h, cell.dataset.day, cell); return; }
    const more = e.target.closest('.hb-more');
    if (more) {
      showMenu(more, [
        { label: 'Open in its note', run: () => open(h.path, { line: h.line }) },
        h.hidden
          ? { label: 'Show in Habits', run: () => hide(h, false) }
          : { label: 'Hide from Habits', run: () => hide(h, true) },
      ]);
    }
  });
  async function hide(h, hidden) {
    try { await api('POST', '/api/habits/hide', { key: h.key, hidden }); } catch (e) { toast(e.message); return; }
    toast(hidden ? `${h.title}: hidden from Habits (Hidden shows it again)` : `${h.title}: back in Habits`);
    load();
  }
  $('#habit-show-hidden').onchange = (e) => { store.set('habitShowHidden', e.target.checked); render(); };
  $('#btn-habits').onclick = () => (S.mode === 'habits' ? leaveHabits() : openHabits());
  addEventListener('focus', () => { if (S.mode === 'habits') load(); });

  let soon = 0;
  /** Reload if Habits is open (a note or the tree changed); bursts of changes reload once. */
  const loadHabits = () => { if (S.mode !== 'habits') return; clearTimeout(soon); soon = setTimeout(() => { if (S.mode === 'habits' && !hb.busy.size) load(); }, 400); };
  return { openHabits, loadHabits };
}
