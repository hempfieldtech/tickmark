// Habits (an add-on, Settings → Features): every repeating task (🔁) as a habit, with its streak and
// its days, in one of four views (Overview, List, Week, Today: the View dropdown). It sits in the
// editor area like the Calendar (sidebar → Habits, #:habits).
//
// Completions come from the server's log (see public/shared/habits.js): checking the task anywhere
// (here, its note, a board, the task app) counts. A day in the grid can also be ticked or unticked by
// hand, for days done but never checked off. "Done" here checks the task in its note, so it moves on
// to its next date exactly as a click on its checkbox would.
//
// app.js calls initHabits() once with what it needs (the `ctx` names below) and gets back openHabits.

import { habitStats, addDays, goalToken, GOAL_METRICS, isFlexible, editHabitLine } from './shared/habits.js';
import { changeItem, notesLines, itemNotes, parseTasks } from './shared/tasks.js';
import { parseRecurrence, describeRecurrence } from './shared/recur.js';
import { fillMonthly } from './repeat-choices.js';
import { viewCache, sameData } from './view-cache.js';

const FLAME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 3.2-.6 4.9-2 6.6C8.6 11.3 7.5 12.9 7.5 15a4.5 4.5 0 0 0 9 0c0-1.6-.6-2.9-1.4-4 .1 1.3-.4 2.3-1.3 2.8.3-3.4-.6-7.6-1.8-10.8z"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const WEEKS = 15;
const MILESTONES = { 3: 'Three in a row. It\'s becoming a thing.', 7: 'A whole week in a row!', 14: 'Two weeks straight!', 21: 'Three weeks: that\'s a habit now.', 30: 'Thirty in a row!', 50: 'Fifty! Keep it rolling.', 100: 'One hundred in a row!', 365: 'A full year. Amazing.' };

/**
 * A checklist of folders (ending in "/") and notes, for picking where something looks: a goal's
 * notes, and Settings → Features → where Habits looks. `checked` names are ticked; one the list
 * doesn't have (a folder not made yet) is kept as an extra ticked box.
 */
export function scopePickHTML({ files, folders, isTemplate, esc, checked = [] }) {
  const notes = files.filter((f) => !isTemplate(f.path)).map((f) => f.path);
  const fold = new Set(folders.map((f) => (typeof f === 'string' ? f : f.path)).filter(Boolean));
  for (const p of notes) for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) fold.add(p.slice(0, i));
  const sort = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const want = new Set(checked.map((c) => c.toLowerCase())), used = new Set();
  const on = (v) => {
    const l = v.toLowerCase(), bare = l.replace(/\.md$/, '');
    const hit = want.has(l) ? l : want.has(bare) ? bare : null;
    if (hit) used.add(hit);
    return hit ? ' checked' : '';
  };
  const box = (v, label, cls = '') => `<label class="check${cls}"><input type="checkbox" value="${esc(v)}"${on(v)}> <span>${esc(label)}</span></label>`;
  const html = [...fold].filter((f) => !/^templates(\/|$)/i.test(f)).sort(sort).map((f) => box(`${f}/`, `${f}/`, ' folder')).join('')
    + notes.sort(sort).map((p) => box(p, p.replace(/\.md$/i, ''))).join('');
  const extra = checked.filter((c) => !used.has(c.toLowerCase())).map((c) => `<label class="check"><input type="checkbox" value="${esc(c)}" checked> <span>${esc(c)}</span></label>`).join('');
  return extra + html || '<p class="note">No notes yet.</p>';
}

export function initHabits(ctx) {
  const { $, S, api, applyView, basename, closeNote, closeProps, leaveNote, editBoard, el, esc, flushSave, mobile, isTemplate, kanbanInsert, loadTree, open, renderPresence, renderTree, reportPresence, scheduleSync, showMenu, sizeTitle, store, toast, toggleTask, updateSaveState } = ctx;
  const view = $('#habit-view');
  const hb = { list: [], today: null, busy: new Set(), drawn: null };
  const last = viewCache(store);

  async function openHabits({ push = true } = {}) {
    if (S.mode === 'note') { if (!(await leaveNote())) return; await flushSave(); }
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
    // Draw what it showed last (this session, or the copy kept from the last visit) at once; the
    // server's answer redraws it only if something changed.
    if (!hb.today) { const c = last.get('habits'); if (c && Array.isArray(c.habits)) { hb.list = c.habits; hb.today = c.today; } }
    if (hb.today) render();
    load({ ifChanged: true });
  }
  function leaveHabits() {
    const back = S.habitFrom && S.files.some((f) => f.path === S.habitFrom) ? S.habitFrom : null;
    return back ? open(back) : closeNote();
  }

  /** `ifChanged`: leave the page alone when the server sends what's already drawn (opening, focus, notices). */
  async function load({ ifChanged = false } = {}) {
    let r;
    try { r = await api('GET', '/api/habits'); } catch (e) { if (!hb.drawn) $('#habit-grid').innerHTML = `<p class="note err">${esc(e.message)}</p>`; else toast(e.message); return; }
    const same = ifChanged && r.today === hb.today && sameData(r.habits, hb.drawn);
    last.set('habits', { habits: r.habits, today: r.today });
    if (same) return;
    hb.list = r.habits; hb.today = r.today;
    if (S.mode === 'habits') render();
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
  const STATE_LABEL = { done: 'done', skip: 'skipped', missed: 'missed', due: 'due today', off: 'not scheduled', before: 'before tracking began' };

  function stateLine(h, st) {
    const due = h.due ? h.due.slice(0, 10) : null, t = hb.today;
    if (st.skippedToday && !st.doneToday && (!due || due > t)) return { cls: '', text: `Skipped today${due ? ` · next ${fmtDay(due)}` : ''}`, ready: false };
    if (st.doneToday && (!due || due > t)) return { cls: 'ok', text: `Done today${due ? ` · next ${fmtDay(due, { weekday: 'short', day: 'numeric', month: 'short' })}` : ''}`, ready: false };
    if (!due) return { cls: '', text: 'No date yet', ready: true };
    if (due < t) return { cls: 'late', text: `Overdue since ${fmtDay(due)}`, ready: true };
    if (due === t) return { cls: 'now', text: 'Due today', ready: true };
    return { cls: '', text: `Next ${fmtDay(due)}`, ready: false };
  }

  // ---- The views (the dropdown in the header picks one; see VIEWS). Each habit's element carries
  // data-hi and the same control classes (.hb-title, .hb-done, button.hb-cell[data-day], .hb-more,
  // whose menu hides or shows the habit), so the click handler below serves every view.
  const MORE = '<button type="button" class="icon-btn hb-more" aria-label="More"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>';
  const timeOf = (h) => /\d{2}:\d{2}/.exec(h.due?.slice(10) || '')?.[0];
  const goalText = (h) => {
    const g = h.goal, m = GOAL_METRICS[g.metric];
    const met = g.today >= g.goal;
    return ` · <span class="hv-goal${met ? ' met' : ''}">🎯 ${g.today}/${g.goal} ${esc(m.many)} today</span>`;
  };
  const ruleText = (h) => `🔁 ${esc(h.repeats)}${timeOf(h) ? ` @ ${esc(timeOf(h))}` : ''}${h.goal ? goalText(h) : ''}`;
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
      ${later.length ? `<h4 class="hv-h">Coming up</h4><ul class="hv-later">${later.map((h) => `<li data-hi="${hi(h)}" class="${h.hidden ? 'is-hidden' : ''}"><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span>${h.due ? esc(fmtDay(h.due.slice(0, 10))) : 'No date'}${timeOf(h) ? ` @ ${esc(timeOf(h))}` : ''}</span>${streakBadge(h.st)}${MORE}</li>`).join('')}</ul>` : ''}</div>`;
  }
  function tile(h) {
      const line = stateLine(h, h.st);
      const ring = line.ready
        ? `<button type="button" class="hv-ring hb-done" aria-label="Done: ${esc(h.title)}"><span>Done</span></button>`
        : `<span class="hv-ring on" aria-hidden="true">${CHECK}</span>`;
      return `<div class="hv-tile${h.st.doneToday ? ' done-today' : ''}${line.cls === 'late' ? ' late' : ''}${h.hidden ? ' is-hidden' : ''}" data-hi="${hi(h)}">${ring}
        <a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${line.cls === 'late' ? esc(line.text) : ruleText(h)}</span>${streakBadge(h.st)}${MORE}</div>`;
  }

  /** One cell per day for every habit together: a year of weeks back from this week, or (range
   *  'month') this month laid out as a calendar, with the day numbers. Stats are taken a year back. */
  function heatmap(shown, range = 'year') {
    const yearFrom = addDays(gridFrom(hb.today), -7 * (YEAR_WEEKS - WEEKS));
    const days = (h) => (h.stLong ||= habitStats(h, hb.today, { from: yearFrom })).days;
    const weekAgo = addDays(hb.today, -6);
    let wkDone = 0, wkDue = 0;
    for (let d = weekAgo; d <= hb.today; d = addDays(d, 1)) { const c = count(d); wkDone += c.done; wkDue += c.due; }
    function count(d) {
      let done = 0, due = 0, skipped = 0, tracked = false;
      for (const h of shown) { const s = days(h)[d]; if (s && s !== 'before') tracked = true; if (s === 'done') { done++; due++; } else if (s === 'missed' || s === 'due') due++; else if (s === 'skip') skipped++; }
      return { done, due, skipped, tracked };
    }
    const cellFor = (d, label = '') => {
      if (d > hb.today) return `<span class="hv-heat future">${label}</span>`;
      const { done, due, skipped, tracked } = count(d);
      if (!tracked) return `<span class="hv-heat none" title="${esc(fmtDay(d))}: before tracking began">${label}</span>`;
      const lvl = !due ? (done ? 4 : 0) : Math.ceil((done / due) * 4);
      // A skip isn't due any more, so it leaves the colour alone; the day it was for still says so.
      const what = [due || !skipped ? `${done} of ${due} done` : '', skipped ? `${skipped} skipped` : ''].filter(Boolean).join(', ');
      return `<span class="hv-heat l${lvl}${d === hb.today ? ' today' : ''}" title="${esc(fmtDay(d))}: ${what}">${label}</span>`;
    };
    const cells = [];
    if (range === 'month') {
      const first = hb.today.slice(0, 8) + '01';
      const lead = (new Date(`${first}T12:00:00`).getDay() - weekStart() + 7) % 7;
      for (let i = 0; i < lead; i++) cells.push('<span class="hv-heat pad" aria-hidden="true"></span>');
      for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) cells.push(cellFor(d, `<i>${+d.slice(8)}</i>`));
      const head = Array.from({ length: 7 }, (_, i) => `<b>${esc(fmtDay(addDays(first, i - lead), { weekday: 'narrow' }))}</b>`);
      return { cells: [...head, ...cells], wkDone, wkDue };
    }
    for (let d = yearFrom, i = 0; i < YEAR_WEEKS * 7; d = addDays(d, 1), i++) cells.push(cellFor(d));
    return { cells, wkDone, wkDue };
  }
  const heatLegend = `<div class="hv-legend"><span>Less</span>${[0, 1, 2, 3, 4].map((l) => `<span class="hv-heat l${l}"></span>`).join('')}<span>More</span></div>`;

  /** Overview (the friend's design): the all-habits heatmap across the top, today's Done tiles under
   *  it, then this week as quiet List-style rows. Each habit is one [data-hi] row; a tile says
   *  data-ti, so counting [data-hi] still counts habits. */
  const YEAR_WEEKS = 52; // a year of squares fills the width (phones show the last 20: see style.css)
  const RANGES = { year: 'Year', month: 'Month' };
  const heatRange = () => (RANGES[store.get('habitHeat', 'year')] ? store.get('habitHeat', 'year') : 'year');
  function overviewView(shown) {
    for (const h of shown) statsOf(h);
    const range = heatRange();
    const { cells, wkDone, wkDue } = heatmap(shown, range);
    // Only what's still due: a habit done today moves on to its next date and leaves the tiles.
    const now = shown.filter((h) => h.due && h.due.slice(0, 10) <= hb.today);
    const allDone = !now.length && shown.some((h) => h.st.doneToday);
    const days = Array.from({ length: 7 }, (_, i) => addDays(addDays(gridFrom(hb.today), 7 * (WEEKS - 1)), i));
    const head = days.map((d) => `<span class="${d === hb.today ? 'is-today' : ''}"><small>${esc(fmtDay(d, { weekday: 'narrow' }))}</small>${+d.slice(8)}</span>`).join('');
    return `<div class="hv-combo">
      <div class="hv-heatbox wide${range === 'month' ? ' month' : ''}"><div class="hv-heatmap" aria-label="${range === 'month' ? `All habits, ${esc(fmtDay(hb.today, { month: 'long', year: 'numeric' }))}` : `All habits, last ${YEAR_WEEKS} weeks`}">${cells.join('')}</div>
        <div class="hv-mixfoot"><select class="cal-filter hv-range" aria-label="How much the heatmap shows">${Object.entries(RANGES).map(([v, n]) => `<option value="${v}"${v === range ? ' selected' : ''}>${n}</option>`).join('')}</select>
          <span class="hv-sub">${wkDue ? `${Math.round((wkDone / wkDue) * 100)}% kept this week` : 'Nothing due this week yet'}</span>${heatLegend}</div></div>
      ${now.length ? `<div class="hv-tiles mini">${now.map((h) => tile(h).replace(/ data-hi="/, ' data-ti="')).join('')}</div>` : `<p class="hv-none">${CHECK} ${allDone ? 'All done for today.' : 'Nothing due today.'}</p>`}
      <div class="hv-list hv-mixweek"><div class="hv-mixhead"><span>This week</span>${head}<span></span></div>
      ${shown.map((h) => `<div class="hv-row${h.hidden ? ' is-hidden' : ''}${h.st.doneToday ? ' done-today' : ''}" data-hi="${hi(h)}">
        <div class="hv-name"><a href="#" class="hb-title">${esc(h.title || '(untitled)')}</a><span class="hv-sub">${ruleText(h)} · <span class="hb-state ${stateLine(h, h.st).cls}">${esc(stateLine(h, h.st).text)}</span></span></div>
        ${days.map((d) => cell(h, d, ' round')).join('')}<span class="hv-tail">${streakBadge(h.st)}${MORE}</span></div>`).join('')}</div>
    </div>`;
  }
  const VIEWS = { overview: overviewView, list: listView, week: weekView, today: todayView };
  const viewName = () => (VIEWS[store.get('habitView', 'overview')] ? store.get('habitView', 'overview') : 'overview');

  function render() {
    const showHidden = $('#habit-show-hidden').checked;
    // Soonest due first (a due time counts; undated last), so a habit moves the same way after a tick
    // here, in its note, on a board or in the task app: by its new date, not its place in the note.
    const shown = hb.list.filter((h) => showHidden || !h.hidden)
      .sort((a, b) => (a.due || '\uffff').localeCompare(b.due || '\uffff') || (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' }));
    const hiddenN = hb.list.filter((h) => h.hidden).length;
    $('#habit-hidden-wrap').hidden = !hiddenN;
    $('#habit-hidden-wrap').querySelector('span').textContent = `Hidden (${hiddenN})`;
    const grid = $('#habit-grid');
    hb.drawn = hb.list;
    if (!hb.list.length) {
      grid.className = 'habit-grid';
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

  // Each view says which habit by its place in the list: a key can hold a NUL (note + title), which HTML can't.
  // (Overview's tiles say data-ti: the habit's row below is its [data-hi] entry.)
  const habitOf = (node) => { const e = node.closest('[data-hi], [data-ti]'); const i = e?.dataset.hi ?? e?.dataset.ti; return i == null ? null : hb.list[+i]; };

  /**
   * Where habit `h` is in `lines` now: its own line, else the same text elsewhere, else (a sync may
   * have added or changed the task app's ^id since Habits loaded) the line with its ^id, or with the
   * same text once the ^id is set aside. -1: it really changed (or is gone).
   */
  const BLOCK_ID = /\s+\^[A-Za-z0-9-]+[ \t]*$/;
  function habitLine(lines, h) {
    if (lines[h.line] === h.raw) return h.line;
    let at = lines.indexOf(h.raw);
    if (at >= 0) return at;
    const id = h.raw.match(/\s\^([A-Za-z0-9-]+)[ \t]*$/)?.[1];
    if (id) { at = lines.findIndex((l) => l.endsWith(' ^' + id)); if (at >= 0) return at; }
    const bare = h.raw.replace(BLOCK_ID, '');
    const near = lines.map((l, i) => (l.replace(BLOCK_ID, '') === bare ? i : -1)).filter((i) => i >= 0);
    return near.length ? near.reduce((a, i) => (Math.abs(i - h.line) < Math.abs(a - h.line) ? i : a)) : -1;
  }

  /** Show a tick (or skip) at once, before the server has it: the reload after the save settles it. */
  function assume(h, source) {
    const occ = h.due ? h.due.slice(0, 10) : hb.today, late = source === 'skip' && occ < hb.today;
    // A late skip (an overdue one, say after midnight) is for its own day, and leaves today's due.
    h.log = [...(h.log || []), { occ, day: late ? occ : hb.today, source }];
    // Its next date, as checking the line off will set it (the time of day, if any, stays).
    const next = changeItem(h.raw.replace(/^\s+/, ''), 0, null, { landToday: late }).text.match(/📅\s*(\d{4}-\d{2}-\d{2})/)?.[1];
    if (next && h.due) h.due = next + h.due.slice(10);
    h.st = null; h.stLong = null;
    render();
  }

  async function markDone(h, btn) {
    if (hb.busy.has(h.key)) return;
    hb.busy.add(h.key);
    btn.disabled = true;
    const before = h.st?.streak || 0;
    let changed = false;
    assume(h, 'note');
    // The server logs the completion while it saves the note, so the reload right after has it.
    await editBoard(h.path, (text) => {
      const at = habitLine(text.split('\n'), h);
      if (at < 0) { toast('That task changed meanwhile: try again'); return text; }
      const next = toggleTask(text, at);
      changed = next !== text;
      return next;
    });
    await load();
    hb.busy.delete(h.key);
    if (!changed) return;
    const now = hb.list.find((x) => x.key === h.key);
    const c = now && view.querySelector(`[data-hi="${hb.list.indexOf(now)}"]`);
    c?.classList.add('pop');
    const s = now?.st?.streak || 0;
    if (s > before && MILESTONES[s]) toast(`${MILESTONES[s]} ${h.title}`);
  }

  /** Skip: check the task off in its note (so it moves on to its next date, and the task app follows),
   *  but tell the server first, so that occurrence counts as skipped: like a miss for the streak. */
  async function skip(h) {
    if (hb.busy.has(h.key)) return;
    const occ = h.due ? h.due.slice(0, 10) : hb.today;
    hb.busy.add(h.key);
    assume(h, 'skip');
    try { await api('POST', '/api/habits/skip', { key: h.key, occ }); } catch (e) { hb.busy.delete(h.key); toast(e.message); load(); return; }
    let changed = false;
    await editBoard(h.path, (text) => {
      const at = habitLine(text.split('\n'), h);
      if (at < 0) { toast('That task changed meanwhile: try again'); return text; }
      // Skipping an overdue one only skips that day: today's stays due (a done one jumps past today).
      const next = toggleTask(text, at, { landToday: occ < hb.today });
      changed = next !== text;
      return next;
    });
    if (!changed) await api('POST', '/api/habits/skip', { key: h.key, occ, undo: true }).catch(() => {});
    else toast(`${h.title}: skipped, the streak starts again`);
    await load();
    hb.busy.delete(h.key);
  }

  async function toggleDay(h, day, cell) {
    const done = !cell.classList.contains('done');
    const keep = ['dot', 'big', 'round'].filter((c) => cell.classList.contains(c)).map((c) => ' ' + c).join('');
    hb.drawn = null; // the page now differs from the list: the reload must redraw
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
        ...(h.hidden ? [] : [{ label: 'Skip this one', run: () => skip(h) }]),
        { label: h.goal ? 'Edit goal…' : 'Edit habit…', run: () => openEditHabit(h) },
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
  view.addEventListener('change', (e) => { if (e.target.matches('.hv-range')) { store.set('habitHeat', e.target.value); render(); } });
  $('#btn-habits').onclick = () => (S.mode === 'habits' ? leaveHabits() : openHabits());
  addEventListener('focus', () => { if (S.mode === 'habits') load({ ifChanged: true }); });

  // ---- New habit: a repeating checklist item, written into a note like any other. With a CalDAV
  // account picked it gets that account's tag and goes in the account's inbox note (Settings, CalDAV
  // accounts: where new tasks from the task app go), so it syncs like they do; otherwise in the note
  // you pick, or a new one.
  const NEW_NOTE = ''; // the New note… option (a note's path is never empty)
  const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const syncAccounts = () => (S.config?.accounts || []).filter((a) => a.url && a.calendarUrl && (a.itemTags || []).length);
  /** The rule the Repeats fields say: a parsed rule, or false when Custom isn't understood. */
  function newRule() {
    const pick = $('#hb-new-repeat').value;
    const words = pick === 'custom' ? $('#hb-new-rule').value.trim().replace(/^🔁\s*/u, '').replace(/\s+when done$/i, '') : pick;
    if (!words) return false;
    return parseRecurrence(words + ($('#hb-new-whendone').value === 'done' ? ' when done' : '')) || false;
  }
  const goalMode = () => $('#dlg-habit-new').dataset.kind === 'goal';
  function setKind(k) {
    $('#dlg-habit-new').dataset.kind = k;
    $('#hb-new-kind').querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.k === k)));
    if (k === 'goal') $('#hb-new-whendone').value = 'due';
    renderNewHabit();
  }
  $('#hb-new-kind').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) setKind(b.dataset.k); });
  /** The goal the fields say: { goal, metric, scope }; scope [] is every note. */
  const goalOf = () => ({
    goal: Math.floor(+$('#hb-goal-n').value) || 0, metric: $('#hb-goal-metric').value,
    scope: $('#hb-goal-where').value === 'some' ? [...$('#hb-goal-pick').querySelectorAll('input:checked')].map((i) => i.value) : [],
  });
  const goalName = (g) => (g.metric === 'words' ? `Write ${g.goal || 'some'} words` : `Finish ${g.goal || 'some'} ${g.goal === 1 ? 'task' : 'tasks'}`);
  function fillGoalPick(checked = []) {
    $('#hb-goal-pick').innerHTML = scopePickHTML({ files: S.files, folders: S.folders, isTemplate, esc, checked });
  }
  function renderNewHabit() {
    const goal = goalMode(), g = goalOf();
    $('#hb-goal-pick').hidden = !goal || $('#hb-goal-where').value !== 'some';
    $('#hb-new-name').placeholder = goal ? goalName(g) : 'Walk the dog';
    const what = g.metric === 'words' ? 'words written' : 'checklist items finished';
    $('#hb-goal-about').textContent = goal ? `On each day it's due, Tickmark ticks it for you once the ${what} that day${g.scope.length ? ' in the notes and folders picked' : ' across your notes'} reach ${g.goal || 'the goal'}. A due day that ends short of it counts as missed and moves on.${g.metric === 'words' ? ' Words count when you add them; deleting text doesn\'t take any off.' : ''}` : '';
    fillMonthly($('#hb-new-repeat'), $('#hb-new-date').value);
    $('#hb-new-custom').hidden = $('#hb-new-repeat').value !== 'custom';
    const rule = newRule(), hint = $('#hb-new-hint');
    const typed = $('#hb-new-repeat').value !== 'custom' || !!$('#hb-new-rule').value.trim();
    hint.classList.toggle('err', rule === false && typed);
    hint.textContent = rule ? `Repeats ${describeRecurrence(rule)}${$('#hb-new-date').value || editing ? '' : ' (with no first date, the first one is due when you finish it)'}`
      : typed ? 'Not a rule Tickmark understands. Try: every 3 days, every week on monday, friday, every second tuesday (every 2 weeks), every month on the last friday' : '';
    const acct = !goal && syncAccounts().find((a) => a.id === $('#hb-new-sync').value);
    const was = editing && accountOf(editing);
    const stays = editing && acct && was && acct.id === was.id; // a synced habit keeps its note
    $('#hb-new-note-row').hidden = !!acct;
    $('#hb-new-where').textContent = stays ? `Syncs as #${acct.itemTags[0]} and stays in ${basename(editing.path).replace(/\.md$/i, '')}.`
      : acct ? `${editing ? 'Moves to' : 'Goes in'} ${basename(acct.inboxFile || 'Inbox.md').replace(/\.md$/i, '')}, the note set for ${acct.name} in Settings, CalDAV accounts, and syncs as #${acct.itemTags[0]}.`
      : was ? 'Stops syncing: the task app\'s copy goes to Deleted tasks at the next sync.' : '';
    $('#hb-new-name-row').hidden = !!acct || $('#hb-new-note').value !== NEW_NOTE;
    $('#hb-new-date-l').textContent = editing ? 'Due' : 'First due';
  }
  let editing = null; // the habit Edit… opened the dialog for (null: New habit)
  /** The CalDAV account a habit syncs with now: the first account whose item tag its line carries. */
  const accountOf = (h) => {
    const [t] = parseTasks(h.raw || '');
    const tags = new Set((t?.tags || []).map((x) => x.toLowerCase()));
    return syncAccounts().find((a) => a.itemTags.some((x) => tags.has(x.toLowerCase()))) || null;
  };
  const prioOf = (raw) => (String(raw).match(/(?:^|\s)(🔺|⏫|🔼|🔽|⏬)(?=\s|$)/u) || [])[1] || '';
  function openNewHabit() {
    editing = null;
    delete $('#dlg-habit-new').dataset.edit;
    $('#hb-new-h').textContent = 'New habit';
    $('#hb-new-ok').textContent = 'Add habit';
    $('#hb-new-form').reset();
    $('#hb-new-date').value = ymdLocal(new Date());
    $('#hb-new-desc').mdReset?.();
    $('#hb-new-msg').textContent = '';
    const accts = syncAccounts();
    $('#hb-new-sync-row').hidden = !accts.length;
    $('#hb-new-sync').innerHTML = '<option value="">Don\'t sync</option>' + accts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (#${esc(a.itemTags[0])})</option>`).join('');
    $('#hb-new-sync').value = accts.some((a) => a.id === store.get('habitNewSync', '')) ? store.get('habitNewSync', '') : '';
    const notes = S.files.filter((f) => !isTemplate(f.path)).map((f) => f.path).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    $('#hb-new-note').innerHTML = `<option value="${NEW_NOTE}">New note…</option>` + notes.map((p) => `<option value="${esc(p)}">${esc(p.replace(/\.md$/i, ''))}</option>`).join('');
    const last = store.get('habitNewNote', '');
    $('#hb-new-note').value = notes.includes(last) ? last : notes.find((p) => /^habits\.md$/i.test(p)) || NEW_NOTE;
    $('#hb-new-notename').value = 'Habits';
    $('#hb-goal-n').value = '500';
    fillGoalPick();
    setKind('tick');
    $('#dlg-habit-new').showModal();
    $('#hb-new-name').focus();
  }
  /** Edit…: the same dialog with every New habit option, filled in from a habit (tick or goal). */
  function openEditHabit(h) {
    openNewHabit();
    editing = h;
    const dlg = $('#dlg-habit-new');
    dlg.dataset.edit = '1';
    $('#hb-new-h').textContent = h.goal ? 'Edit goal' : 'Edit habit';
    $('#hb-new-ok').textContent = 'Save';
    $('#hb-new-name').value = h.title;
    if (h.goal) {
      $('#hb-goal-metric').value = h.goal.metric;
      $('#hb-goal-n').value = String(h.goal.goal);
      $('#hb-goal-where').value = h.goal.scope.length ? 'some' : 'all';
      fillGoalPick(h.goal.scope);
    }
    $('#hb-new-whendone').value = isFlexible(h.rule) ? 'done' : 'due';
    const words = describeRecurrence(h.rule).replace(/\s+when done$/i, '');
    fillMonthly($('#hb-new-repeat'), h.due ? h.due.slice(0, 10) : '');
    const opt = [...$('#hb-new-repeat').options].find((o) => o.value === words);
    $('#hb-new-repeat').value = opt ? words : 'custom';
    $('#hb-new-rule').value = opt ? '' : words;
    $('#hb-new-date').value = h.due ? h.due.slice(0, 10) : '';
    $('#hb-new-time').value = h.due && h.due.length > 10 ? h.due.slice(11, 16) : '';
    $('#hb-new-prio').value = prioOf(h.raw);
    const acct = accountOf(h);
    $('#hb-new-sync').value = acct ? acct.id : '';
    // Its own note, so turning syncing off leaves a synced habit where it is.
    $('#hb-new-note').value = S.files.some((f) => f.path === h.path) ? h.path : NEW_NOTE;
    // The description: the lines under the item in its note.
    notesOf(h).then((n) => { if (editing === h) { $('#hb-new-desc').value = n; $('#hb-new-desc').mdReset?.(); } });
    setKind(h.goal ? 'goal' : 'tick');
  }
  /** The habit's description as it is in its note now. */
  async function notesOf(h) {
    try {
      const { content } = await api('GET', `/api/file?path=${encodeURIComponent(h.path)}`);
      const lines = content.split('\n');
      const at = habitLine(lines, h);
      return at < 0 ? '' : itemNotes(lines, at).text;
    } catch { return ''; }
  }
  /**
   * Save an Edit…: the line changes in place (name, goal or none, rule, due, priority, account tag),
   * its description lines are replaced, and if the note it belongs in changed (another note picked,
   * or a different CalDAV account's inbox) the item moves there with its description and sub-items.
   */
  async function saveEdit(h, { title, goal, rule, due, priority, notes, acct, note }) {
    const msg = $('#hb-new-msg');
    let line = null, err = null, block = null;
    msg.textContent = '';
    $('#hb-new-ok').disabled = true;
    const was = accountOf(h);
    const tags = { remove: was && was.id !== acct?.id ? was.itemTags : [], add: acct && acct.id !== was?.id ? acct.itemTags[0] : null };
    const dest = note && note.toLowerCase() !== h.path.toLowerCase() ? note : null;
    try {
      await editBoard(h.path, (text) => {
        const lines = text.split('\n');
        const at = habitLine(lines, h);
        if (at < 0) { err = 'That habit changed in its note meanwhile: close this and try again'; return text; }
        const r = editHabitLine(lines[at], { title, goal, rule, due, priority, tags });
        if (r.error) { err = r.error; return text; }
        line = r.line;
        const n = itemNotes(lines, at);
        if (!dest) { lines.splice(at, n.end - at, line, ...notesLines(line, notes)); return lines.join('\n'); }
        // Moving: take the item, its description and its sub-items (everything indented under it).
        const ind = /^\s*/.exec(lines[at])[0].length;
        let end = n.end;
        while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])[0].length > ind) end++;
        line = line.slice(ind);
        block = [line, ...notesLines(line, notes), ...lines.slice(n.end, end).map((l) => l.slice(ind))].join('\n');
        lines.splice(at, end - at);
        return lines.join('\n');
      });
      if (err) { msg.textContent = err; return; }
      let path = h.path;
      if (dest) {
        const existing = S.files.find((f) => f.path.toLowerCase() === dest.toLowerCase());
        if (existing) await editBoard(existing.path, (text) => kanbanInsert(text, null, block).text);
        else { await api('POST', '/api/file', { path: dest, content: block + '\n' }); await loadTree(); }
        path = existing ? existing.path : dest;
        if (!acct) store.set('habitNewNote', path);
      }
      if (acct || was) scheduleSync(1500);
      await load();
      // A habit without a ^id is known by its note and name: a new name, goal or note is a new key,
      // so its days and streak move over to it.
      const now = hb.list.find((x) => x.path === path && x.raw.trim() === line.trim());
      if (now && now.key !== h.key) { await api('POST', '/api/habits/rekey', { from: h.key, to: now.key }); await load(); }
      $('#dlg-habit-new').close();
      toast(`Saved “${title}”`);
    } catch (e) { msg.textContent = e.message; }
    finally { $('#hb-new-ok').disabled = false; }
  }
  for (const id of ['#hb-new-repeat', '#hb-new-rule', '#hb-new-whendone', '#hb-new-date', '#hb-new-sync', '#hb-new-note', '#hb-goal-metric', '#hb-goal-n', '#hb-goal-where', '#hb-goal-pick']) $(id).addEventListener('input', renderNewHabit);
  $('#hb-goal-metric').addEventListener('input', () => { const n = $('#hb-goal-n'); if (['500', '3'].includes(n.value)) n.value = $('#hb-goal-metric').value === 'words' ? '500' : '3'; renderNewHabit(); });
  $('#habit-new').onclick = openNewHabit;
  $('#hb-new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#hb-new-msg');
    const goal = goalMode() ? goalOf() : null;
    if (goal && !(goal.goal >= 1)) { msg.textContent = 'Set a goal of 1 or more'; $('#hb-goal-n').focus(); return; }
    if (goal && $('#hb-goal-where').value === 'some' && !goal.scope.length) { msg.textContent = 'Pick the notes or folders to count, or count all notes'; return; }
    if (goal?.scope.some((p) => p.includes(','))) { msg.textContent = 'A name with a comma in it can\'t be counted on its own: pick its folder instead'; return; }
    const title = $('#hb-new-name').value.replace(/\s+/g, ' ').trim() || (goal ? goalName(goal) : '');
    const date = $('#hb-new-date').value, time = $('#hb-new-time').value;
    if (!title) { msg.textContent = 'Give it a name'; $('#hb-new-name').focus(); return; }
    if (/🎯/u.test(title)) { msg.textContent = 'Leave 🎯 out of the name: the goal fields write it'; return; }
    const rule = newRule();
    if (!rule) { msg.textContent = 'Say how often it repeats'; $('#hb-new-rule').focus(); return; }
    if (goal && isFlexible(rule)) { msg.textContent = 'A goal needs fixed days: leave out "when done"'; return; }
    if (time && !date) { msg.textContent = `Pick a ${editing ? '' : 'first '}day for that time, or clear the time`; return; }
    const acct = !goal && syncAccounts().find((a) => a.id === $('#hb-new-sync').value);
    if (editing) {
      if (/(^|\s)#[\p{L}\p{N}_/-]/u.test(title)) { msg.textContent = 'Add tags in its note: the name here is only the name'; return; }
      const was = accountOf(editing);
      let note = null;
      if (acct) note = was && was.id === acct.id ? null : acct.inboxFile || 'Inbox.md';
      else if ($('#hb-new-note').value === NEW_NOTE) {
        note = $('#hb-new-notename').value.trim().replace(/^\/+/, '');
        if (!note) { msg.textContent = 'Name the new note'; $('#hb-new-notename').focus(); return; }
        if (!/\.md$/i.test(note)) note += '.md';
      } else note = $('#hb-new-note').value;
      return saveEdit(editing, { title, goal, rule, due: date ? date + (time ? ' ' + time : '') : null, priority: $('#hb-new-prio').value, notes: $('#hb-new-desc').value, acct, note });
    }
    let note;
    if (acct) note = acct.inboxFile || 'Inbox.md';
    else if ($('#hb-new-note').value === NEW_NOTE) {
      note = $('#hb-new-notename').value.trim().replace(/^\/+/, '');
      if (!note) { msg.textContent = 'Name the new note'; $('#hb-new-notename').focus(); return; }
      if (!/\.md$/i.test(note)) note += '.md';
    } else note = $('#hb-new-note').value;
    const tag = acct && !new RegExp(`(^|\\s)#${acct.itemTags[0]}(\\s|$)`, 'i').test(title) ? ` #${acct.itemTags[0]}` : '';
    const prio = $('#hb-new-prio').value;
    const line = `- [ ] ${title}${tag}${prio ? ' ' + prio : ''}${goal ? ' ' + goalToken(goal) : ''} 🔁 ${describeRecurrence(rule)}${date ? ` 📅 ${date}${time ? ' ' + time : ''}` : ''}`;
    const block = [line, ...notesLines(line, $('#hb-new-desc').value)].join('\n');
    const existing = S.files.find((f) => f.path.toLowerCase() === note.toLowerCase());
    msg.textContent = '';
    $('#hb-new-ok').disabled = true;
    try {
      if (existing) await editBoard(existing.path, (text) => kanbanInsert(text, null, block).text);
      else { await api('POST', '/api/file', { path: note, content: block + '\n' }); await loadTree(); }
      if (!acct) store.set('habitNewNote', existing ? existing.path : note);
      if (!goal) store.set('habitNewSync', acct ? acct.id : '');
      $('#dlg-habit-new').close();
      toast(`Added “${title}” to ${basename(existing ? existing.path : note).replace(/\.md$/i, '')}`);
      if (acct) scheduleSync(1500);
      await load();
    } catch (err) { msg.textContent = err.message; }
    finally { $('#hb-new-ok').disabled = false; }
  });
  let soon = 0;
  /** Reload if Habits is open (a note or the tree changed); bursts of changes reload once. */
  const loadHabits = () => { if (S.mode !== 'habits') return; clearTimeout(soon); soon = setTimeout(() => { if (S.mode === 'habits' && !hb.busy.size) load({ ifChanged: true }); }, 400); };
  return { openHabits, loadHabits };
}
