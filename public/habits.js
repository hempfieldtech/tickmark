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
    $('#habit-view-pick').value = viewName();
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
    return `<article class="habit-card${st.doneToday ? ' done-today' : ''}${h.hidden ? ' is-hidden' : ''}" data-hi="${hb.list.indexOf(h)}">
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

  // ---- The other views (a trial: the dropdown in the header picks one; see VIEWS). Each habit's
  // element carries data-hi, and the same classes as the card's controls (.hb-title, .hb-done,
  // button.hb-cell[data-day], .hb-more), so the click handler below serves every view.
  const MORE = '<button type="button" class="icon-btn hb-more" aria-label="More" title="More"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>';
  const timeOf = (h) => /\d{2}:\d{2}/.exec(h.due?.slice(10) || '')?.[0];
  const ruleText = (h) => `🔁 ${esc(h.repeats)}${timeOf(h) ? ` @ ${esc(timeOf(h))}` : ''}`;
  const hi = (h) => hb.list.indexOf(h);
  const statsOf = (h) => (h.st = habitStats(h, hb.today, { from: gridFrom(hb.today) }));
  function cell(h, d, extra = '') {
    if (d > hb.today) return `<span class="hb-cell future${extra}" aria-hidden="true"></span>`;
    const s = h.st.days[d] || 'off';
    return `<button type="button" class="hb-cell ${s}${d === hb.today ? ' today' : ''}${extra}" data-day="${d}" title="${esc(fmtDay(d))}: ${STATE_LABEL[s]}${s === 'done' ? ' (click to untick)' : ' (click to tick)'}" aria-label="${esc(fmtDay(d))}, ${STATE_LABEL[s]}"></button>`;
  }
  const lastDays = (n) => Array.from({ length: n }, (_, i) => addDays(hb.today, i - n + 1));
  const streakBadge = (st) => `<span class="hb-streak${st.streak >= 3 ? ' hot' : st.streak ? ' warm' : ''}" title="Current streak: ${st.streak} ${esc(unitWord(st.unit))}">${FLAME}<b>${st.streak}</b></span>`;

  /** List: one quiet row per habit, a round check, the last week as dots, the streak. */
  function listView(shown) {
    return `<div class="hv-list">${shown.map((h) => {
      const st = statsOf(h), line = stateLine(h, st);
      const check = line.ready
        ? `<button type="button" class="hv-check hb-done" title="Done" aria-label="Done: ${esc(h.title)}"></button>`
        : `<span class="hv-check${st.doneToday ? ' on' : ''}" aria-hidden="true">${st.doneToday ? CHECK : ''}</span>`;
      return `<div class="hv-row${h.hidden ? ' is-hidden' : ''}${st.doneToday ? ' done-today' : ''}" data-hi="${hi(h)}">${check}
        <div class="hv-name"><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${ruleText(h)} · <span class="hb-state ${line.cls}">${esc(line.text)}</span></span></div>
        <div class="hv-dots" role="group" aria-label="Last 7 days">${lastDays(7).map((d) => cell(h, d, ' dot')).join('')}</div>
        ${streakBadge(st)}${MORE}</div>`;
    }).join('')}</div>`;
  }

  /** Week: a table, habits down the side and this week's days across, like a paper tracker. */
  function weekView(shown) {
    const first = addDays(gridFrom(hb.today), 7 * (WEEKS - 1));
    const days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
    const head = days.map((d) => `<th class="${d === hb.today ? 'is-today' : ''}"><span>${esc(fmtDay(d, { weekday: 'short' }))}</span><b>${+d.slice(8)}</b></th>`).join('');
    return `<div class="hv-week-wrap"><table class="hv-week"><thead><tr><th class="hv-wname">Habit</th>${head}<th title="Current streak">Streak</th><th></th></tr></thead><tbody>
      ${shown.map((h) => { const st = statsOf(h); return `<tr data-hi="${hi(h)}" class="${h.hidden ? 'is-hidden' : ''}"><td class="hv-wname"><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${ruleText(h)}</span></td>
        ${days.map((d) => `<td class="${d === hb.today ? 'is-today' : ''}">${cell(h, d, ' big')}</td>`).join('')}<td>${streakBadge(st)}</td><td>${MORE}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  /** Today: only what's due now, as big tiles to tap; everything else in a short "Coming up" list. */
  const dueNow = (h) => h.st.doneToday || (h.due && h.due.slice(0, 10) <= hb.today);
  function todayView(shown) {
    for (const h of shown) statsOf(h);
    const now = shown.filter(dueNow);
    const later = shown.filter((h) => !now.includes(h));
    return `<div class="hv-today">${now.length ? `<div class="hv-tiles">${now.map(tile).join('')}</div>` : `<p class="hv-none">${CHECK} Nothing due today.</p>`}
      ${later.length ? `<h4 class="hv-h">Coming up</h4><ul class="hv-later">${later.map((h) => `<li data-hi="${hi(h)}"><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span>${h.due ? esc(fmtDay(h.due.slice(0, 10))) : 'No date'}${timeOf(h) ? ` @ ${esc(timeOf(h))}` : ''}</span>${streakBadge(h.st)}</li>`).join('')}</ul>` : ''}</div>`;
  }
  function tile(h) {
      const line = stateLine(h, h.st);
      const ring = line.ready
        ? `<button type="button" class="hv-ring hb-done" aria-label="Done: ${esc(h.title)}"><span>Done</span></button>`
        : `<span class="hv-ring on" aria-hidden="true">${CHECK}</span>`;
      return `<div class="hv-tile${h.st.doneToday ? ' done-today' : ''}${line.cls === 'late' ? ' late' : ''}${h.hidden ? ' is-hidden' : ''}" data-hi="${hi(h)}">${ring}
        <a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${line.cls === 'late' ? esc(line.text) : ruleText(h)}</span>${streakBadge(h.st)}</div>`;
  }

  /** Overview: every habit together. One heatmap of how much got done each day, then a ranking. */
  /** One cell per day for every habit together; `weeks` back from this week (stats taken that far). */
  function heatmap(shown, weeks = WEEKS) {
    const from = addDays(gridFrom(hb.today), -7 * (weeks - WEEKS));
    const days = weeks === WEEKS ? (h) => h.st.days : (h) => (h.stLong ||= habitStats(h, hb.today, { from })).days;
    const cells = [], weekAgo = addDays(hb.today, -6);
    let wkDone = 0, wkDue = 0;
    for (let d = from, i = 0; i < weeks * 7; d = addDays(d, 1), i++) {
      if (d > hb.today) { cells.push('<span class="hv-heat future"></span>'); continue; }
      let done = 0, due = 0, tracked = false;
      for (const h of shown) { const s = days(h)[d]; if (s && s !== 'before') tracked = true; if (s === 'done') { done++; due++; } else if (s === 'missed' || s === 'due') due++; }
      if (d >= weekAgo) { wkDone += done; wkDue += due; }
      if (!tracked) { cells.push(`<span class="hv-heat none" title="${esc(fmtDay(d))}: before tracking began"></span>`); continue; }
      const lvl = !due ? (done ? 4 : 0) : Math.ceil((done / due) * 4);
      cells.push(`<span class="hv-heat l${lvl}${d === hb.today ? ' today' : ''}" title="${esc(fmtDay(d))}: ${done} of ${due || done} done"></span>`);
    }
    return { cells, wkDone, wkDue };
  }
  const heatLegend = `<div class="hv-legend"><span>Less</span>${[0, 1, 2, 3, 4].map((l) => `<span class="hv-heat l${l}"></span>`).join('')}<span>More</span></div>`;

  function overviewView(shown) {
    for (const h of shown) statsOf(h);
    const { cells, wkDone, wkDue } = heatmap(shown);
    const ranked = [...shown].sort((a, b) => b.st.streak - a.st.streak || b.st.best - a.st.best);
    const kept = shown.reduce((a, h) => a + (h.st.kept || 0), 0), sched = shown.reduce((a, h) => a + (h.st.scheduled || 0), 0);
    const big = (n, label) => `<div class="hv-big"><b>${n}</b><span>${label}</span></div>`;
    return `<div class="hv-over">
      <div class="hv-top">
        <div class="hv-heatbox"><div class="hv-heatmap" aria-label="All habits, last ${WEEKS} weeks">${cells.join('')}</div>
          ${heatLegend}</div>
        <div class="hv-bigs">${big(wkDue ? `${Math.round((wkDone / wkDue) * 100)}%` : '–', 'kept this week')}${big(sched ? `${Math.round((kept / sched) * 100)}%` : '–', 'kept in 30 days')}${big(Math.max(0, ...shown.map((h) => h.st.best)), 'best run')}</div>
      </div>
      <table class="hv-rank"><thead><tr><th>Habit</th><th>Streak</th><th>Best</th><th>Last 30 days</th><th></th></tr></thead><tbody>
      ${ranked.map((h) => { const st = h.st, rate = st.scheduled ? Math.round((st.kept / st.scheduled) * 100) : null; const line = stateLine(h, st);
        return `<tr data-hi="${hi(h)}" class="${h.hidden ? 'is-hidden' : ''}"><td><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${ruleText(h)}</span></td>
        <td>${streakBadge(st)}</td><td>${st.best}</td>
        <td>${rate == null ? '<span class="hv-sub">not yet</span>' : `<span class="hv-meter"><i style="width:${Math.min(100, rate)}%"></i></span> ${st.flexible ? `${st.kept}×` : `${rate}%`}`}</td>
        <td class="hv-act">${line.ready ? `<button type="button" class="btn small hb-done">${CHECK}Done</button>` : `<span class="hb-state ${line.cls}">${line.cls === 'ok' ? CHECK : ''}${line.cls === 'ok' ? 'Done' : esc(line.text)}</span>`}${MORE}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  }
  /** Mix (the friend's design): the all-habits heatmap across the top, today's Done buttons under
   *  it, then this week as quiet List-style rows. The tiles only act (no menu): each habit's row
   *  below carries its menu, so every habit is one [data-hi] row plus at most one tile. */
  const MIX_WEEKS = 52; // a year of squares fills the width (phones show the last 20: see style.css)
  function mixView(shown) {
    for (const h of shown) statsOf(h);
    const { cells, wkDone, wkDue } = heatmap(shown, MIX_WEEKS);
    const now = shown.filter(dueNow);
    const days = Array.from({ length: 7 }, (_, i) => addDays(addDays(gridFrom(hb.today), 7 * (WEEKS - 1)), i));
    const head = days.map((d) => `<span class="${d === hb.today ? 'is-today' : ''}"><small>${esc(fmtDay(d, { weekday: 'narrow' }))}</small>${+d.slice(8)}</span>`).join('');
    return `<div class="hv-combo">
      <div class="hv-heatbox wide"><div class="hv-heatmap" aria-label="All habits, last ${MIX_WEEKS} weeks">${cells.join('')}</div>
        <div class="hv-mixfoot"><span class="hv-sub">${wkDue ? `${Math.round((wkDone / wkDue) * 100)}% kept this week` : 'Nothing due this week yet'}</span>${heatLegend}</div></div>
      ${now.length ? `<div class="hv-tiles mini">${now.map((h) => tile(h).replace(/ data-hi="/, ' data-ti="')).join('')}</div>` : `<p class="hv-none">${CHECK} Nothing due today.</p>`}
      <div class="hv-list hv-mixweek"><div class="hv-mixhead"><span>This week</span>${head}<span></span></div>
      ${shown.map((h) => `<div class="hv-row${h.hidden ? ' is-hidden' : ''}${h.st.doneToday ? ' done-today' : ''}" data-hi="${hi(h)}">
        <div class="hv-name"><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${ruleText(h)}</span></div>
        ${days.map((d) => cell(h, d, ' round')).join('')}<span class="hv-tail">${streakBadge(h.st)}${MORE}</span></div>`).join('')}</div>
    </div>`;
  }
  const VIEWS = { cards: (shown) => shown.map(card).join(''), list: listView, week: weekView, today: todayView, overview: overviewView, mix: mixView };
  const viewName = () => (VIEWS[store.get('habitView', 'cards')] ? store.get('habitView', 'cards') : 'cards');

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
      grid.className = 'habit-grid hv-cards';
      grid.innerHTML = `<div class="habit-empty"><div class="hb-empty-icon">${FLAME}</div><h4>No habits yet</h4>
        <p>Every checklist item that repeats shows up here. Give one a rule, for example <code>🔁 every day</code> (type <code>:recur</code> in the editor), and check it off when it's done.</p></div>`;
      $('#habit-summary').innerHTML = '';
      return;
    }
    const v = viewName();
    grid.className = `habit-grid hv-${v}`;
    grid.innerHTML = shown.length ? VIEWS[v](shown) : '<p class="note">Every habit is hidden. Tick Hidden to see them.</p>';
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
  // (Mix's tiles say data-ti: the habit's row below is its [data-hi] entry.)
  const habitOf = (node) => { const e = node.closest('[data-hi], [data-ti]'); const i = e?.dataset.hi ?? e?.dataset.ti; return i == null ? null : hb.list[+i]; };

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
      const c = now && view.querySelector(`[data-hi="${hb.list.indexOf(now)}"]`);
      c?.classList.add('pop');
      const s = now?.st?.streak || 0;
      if (s > before && MILESTONES[s]) toast(`${MILESTONES[s]} ${h.title}`);
    }, 900);
  }

  async function toggleDay(h, day, cell) {
    const done = !cell.classList.contains('done');
    const keep = ['dot', 'big', 'round'].filter((c) => cell.classList.contains(c)).map((c) => ' ' + c).join('');
    cell.className = `hb-cell ${done ? 'done' : 'off'}${day === hb.today ? ' today' : ''}${keep}`; // straight away; the reload settles it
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
  $('#habit-view-pick').onchange = (e) => { store.set('habitView', e.target.value); render(); };
  $('#btn-habits').onclick = () => (S.mode === 'habits' ? leaveHabits() : openHabits());
  addEventListener('focus', () => { if (S.mode === 'habits') load(); });

  let soon = 0;
  /** Reload if Habits is open (a note or the tree changed); bursts of changes reload once. */
  const loadHabits = () => { if (S.mode !== 'habits') return; clearTimeout(soon); soon = setTimeout(() => { if (S.mode === 'habits' && !hb.busy.size) load(); }, 400); };
  return { openHabits, loadHabits };
}
