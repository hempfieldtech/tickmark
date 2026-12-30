// The Calendar: a month grid in the editor area (sidebar → Calendar, #:calendar).
// dated checklist items from every note (or one note), and events from the CalDAV accounts'
// events calendars, on a month grid in the editor area. Like a board, it's a way to manage tasks: click a
// task to open it in its note, drag it to another day to change its due date (a time of day stays),
// right-click it to change its state or date or remove it, and + New adds a task or an event.
//
// app.js calls initCalendar() once with what the Calendar needs from the rest of the app (the
// `ctx` names below are its whole interface) and gets back what the app uses of it.

import { normTag, localDate } from './shared/tasks.js';
import { SYNC_ICON } from './shared/kanban.js';
import { descriptionLines } from './shared/meeting-note.js';
import { viewCache, sameData } from './view-cache.js';

export function initCalendar(ctx) {
  const { $, confirmDlg, AT_ICON, AT_LABEL, S, api, applyView, ask, at, atPointer, basename, closeNote, closeProps, leaveNote, cmp, dirname, editBoard, el, enc, esc, flushSave, form, isTemplate, kanbanInsert, loadTree, mobile, open, removeTask, renderPresence, renderTree, reportPresence, scheduleSync, searchMenu, setTaskStateFiled, showMenu, sizeTitle, store, toast, today, updateSaveState, dailyOn, hasDaily, openDaily, meetings } = ctx;

  const calView = $('#cal-view');
  const last = viewCache(store);
  const cal = { tasks: [], events: [], evErrors: [], evCalendars: [], evRange: '', eventNotes: new Map(), month: null, sel: null, drag: null, note: null, account: '' };
  const ymd = (d) => localDate(d);
  const OPEN_STATES = new Set(['todo', 'doing']);
  function calWeekStart() {
    try { const l = new Intl.Locale(navigator.language); return ((l.getWeekInfo?.() || l.weekInfo)?.firstDay ?? 1) % 7; } catch { return 1; }
  }
  /** The grid's first day (the week holding the 1st) and the day after its last. */
  function calRange() {
    const m = cal.month, ws = calWeekStart();
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const start = new Date(first); start.setDate(1 - ((first.getDay() - ws + 7) % 7));
    const end = new Date(start); end.setDate(start.getDate() + 42);
    return { start, end };
  }
  const eventAccounts = () => (S.config?.accounts || []).filter((a) => a.url && a.eventsUrl);
  /** `ifChanged`: leave the page alone when the server sends what's already drawn (opening, focus). */
  async function loadCalendar({ events = true, ifChanged = false } = {}) {
    let tasks;
    try { tasks = await api('GET', '/api/tasks/all'); } catch (e) { if (!cal.drawnTasks) $('#cal-grid').innerHTML = `<p class="note err">${esc(e.message)}</p>`; else toast(e.message); return; }
    const notesChanged = await meetings.load();
    const same = ifChanged && !notesChanged && sameData(tasks, cal.drawnTasks);
    cal.tasks = tasks;
    if (!same && S.mode === 'calendar') renderCalendar();
    saveLast();
    if (events) loadEvents(false, { ifChanged });
  }
  const saveLast = () => last.set('calendar', { tasks: cal.tasks, events: cal.events, evRange: cal.evRange, evCalendars: cal.evCalendars });
  async function loadEvents(force = false, { ifChanged = false } = {}) {
    if (!eventAccounts().length) { const had = cal.events.length; cal.events = []; cal.evErrors = []; if (had && S.mode === 'calendar') renderCalendar(); return; }
    const { start, end } = calRange();
    const key = `${ymd(start)}|${ymd(end)}`;
    if (!force && key === cal.evRange) return;
    cal.evRange = key;
    try {
      const r = await api('GET', `/api/calendar/events?from=${enc(start.toISOString())}&to=${enc(end.toISOString())}`);
      if (cal.evRange !== key) return; // moved to another month meanwhile
      const same = ifChanged && !(r.errors || []).length && !cal.evErrors.length && sameData(r.events || [], cal.drawnEvents);
      Object.assign(cal, { events: r.events || [], evErrors: r.errors || [], evCalendars: r.calendars || [] });
      saveLast();
      if (same) return;
    } catch (e) { cal.events = []; cal.evErrors = [{ name: 'Events', error: e.message }]; }
    if (S.mode === 'calendar') renderCalendar();
  }
  /** The Calendar in the editor area; `note` shows only that note's tasks. */
  async function openCalendar({ note = undefined, push = true } = {}) {
    if (S.mode === 'note') { if (!(await leaveNote())) return; await flushSave(); }
    const now = new Date();
    cal.month = cal.month || new Date(now.getFullYear(), now.getMonth(), 1);
    cal.sel = cal.sel || ymd(now);
    if (note !== undefined) cal.note = note;
    // Remember the note it was opened from: the sidebar link goes back to it when it closes the Calendar.
    if (S.mode === 'note') S.calFrom = S.path; else if (S.mode !== 'calendar') S.calFrom = null;
    S.path = null; S.mode = 'calendar';
    el.title.value = 'Calendar'; el.title.disabled = true; el.crumbs.textContent = '';
    sizeTitle();
    document.title = `Calendar · ${S.brand?.name || 'Tickmark'}`;
    if (push && location.hash !== '#:calendar') history.pushState(null, '', '#:calendar');
    $('#cal-show-done').checked = !!store.get('calShowDone', false);
    $('#cal-show-events').checked = store.get('calShowEvents', true) !== false;
    if (mobile.matches) el.app.classList.remove('sidebar-open');
    applyView(); updateSaveState(); renderTree(); reportPresence(); renderPresence();
    renderCalFilters();
    // Draw what it showed last (this session, or the copy kept from the last visit) at once; the
    // server's answer redraws it only if something changed.
    if (!cal.drawnTasks) {
      const c = last.get('calendar');
      if (c && Array.isArray(c.tasks)) {
        cal.tasks = c.tasks;
        // Events only if they're for this month's grid; their own load still runs (evRange stays unset).
        const { start, end } = calRange();
        if (Array.isArray(c.events) && c.evRange === `${ymd(start)}|${ymd(end)}`) Object.assign(cal, { events: c.events, evCalendars: c.evCalendars || [] });
      }
    }
    if (cal.drawnTasks || cal.tasks.length) renderCalendar();
    loadCalendar({ ifChanged: true });
  }
  function renderCalFilters() {
    const nb = $('#cal-note');
    nb.firstElementChild.textContent = cal.note ? basename(cal.note) : 'All notes';
    nb.classList.toggle('on', !!cal.note);
    const accts = (S.config?.accounts || []).filter((a) => a.url && a.calendarUrl);
    const sel = $('#cal-account');
    sel.hidden = !accts.length;
    sel.innerHTML = `<option value="">All accounts</option>` + accts.map((a) => `<option value="${esc(a.id)}">${esc(a.name || 'CalDAV')}</option>`).join('') + `<option value="-">Not syncing</option>`;
    if (cal.account && ![...sel.options].some((o) => o.value === cal.account)) cal.account = '';
    sel.value = cal.account;
    sel.classList.toggle('on', !!cal.account);
    $('#cal-events-wrap').hidden = !eventAccounts().length;
  }
  /** Which CalDAV account an item syncs with: the one it's linked to, else the one its item tag routes to. */
  function taskAccount(t) {
    if (!t.synced) return null;
    if (t.account) return t.account;
    const a = (S.config?.accounts || []).find((x) => (x.itemTags || []).some((g) => t.tags?.includes(normTag(g))));
    return a?.id || (S.config?.accounts || [])[0]?.id || null;
  }
  function calShown() {
    const done = $('#cal-show-done').checked;
    return cal.tasks.filter((t) => t.due && (done || OPEN_STATES.has(t.state)) && (!cal.note || t.path === cal.note) &&
      (!cal.account || (cal.account === '-' ? !t.synced : taskAccount(t) === cal.account)));
  }
  function calEventsShown() {
    // Events belong to no note, so the note filter leaves them alone: Show events alone decides.
    if (!$('#cal-show-events').checked || cal.account === '-') return [];
    return cal.events.filter((e) => !cal.account || e.account === cal.account);
  }
  const evDay = (v) => (v.length === 10 ? v : ymd(new Date(v)));
  const evTime = (v) => (v.length === 10 ? '' : new Date(v).toTimeString().slice(0, 5));
  /** The days an event covers (an all-day event's end is the day after its last). */
  function eventDays(e) {
    const a = evDay(e.start);
    const before = (day) => { const d = new Date(day + 'T12:00'); d.setDate(d.getDate() - 1); return ymd(d); };
    let b = e.end ? evDay(e.end) : a;
    // An all-day end is exclusive; a timed event ending at midnight doesn't show on the next day.
    if (b > a && (e.allDay || evTime(e.end) === '00:00')) b = before(b);
    if (b < a) b = a;
    const out = [];
    for (let d = new Date(a + 'T12:00'), i = 0; ymd(d) <= b && i < 62; d.setDate(d.getDate() + 1), i++) out.push(ymd(d));
    return out.length ? out : [a];
  }
  const evKey = (e) => `${e.account}|${e.href}|${e.recurrenceId || ''}`;
  function calChip(t, today) {
    const day = t.due.slice(0, 10), time = t.due.slice(11, 16);
    const overdue = day < today && OPEN_STATES.has(t.state);
    return `<button type="button" class="cal-task ${t.state}${overdue ? ' overdue' : ''}" draggable="true" data-path="${esc(t.path)}" data-line="${t.line}" data-due="${esc(t.due)}"` +
      ` title="${esc(`${t.title || '(empty)'}\n${basename(t.path)} · ${AT_LABEL[t.state]}${time ? ' · ' + time : ''}${t.linked ? ' · syncs' : ''}`)}">` +
      `<span class="at-st">${AT_ICON[t.state]}</span>${time ? `<span class="cal-time">${esc(time)}</span>` : ''}<span class="t">${esc(t.title || '(empty)')}</span>` +
      `${t.linked ? `<span class="sync-mark" aria-label="Syncs">${SYNC_ICON}</span>` : ''}</button>`;
  }
  /** An event's colour, from its connection (Settings → CalDAV accounts → Event colour), as a style attribute. */
  function evColor(e) {
    const c = (S.config?.accounts || []).find((a) => a.id === e.account)?.eventsColor || '';
    return /^#[0-9a-f]{6}$/i.test(c) ? ` style="--ev: ${c}"` : '';
  }
  /** What an event's note needs to know: its note's path (if it has one), its first day here, its calendar's name. */
  const evNote = (e, anchor) => { const a = (S.config?.accounts || []).find((x) => x.id === e.account); return { path: cal.eventNotes.get(e), day: evDay(e.start), calendar: a?.eventsName || a?.name || '', anchor }; };
  const NOTE_ICON = '<span class="ev-note" aria-label="Has a note"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M9 12h6M9 16h6"/></svg></span>';
  function evChip(e, day) {
    const time = !e.allDay && evDay(e.start) === day ? evTime(e.start) : '';
    const acct = (S.config?.accounts || []).find((a) => a.id === e.account);
    const color = evColor(e), desc = e.description ? descriptionLines(e.description).join('\n') : ''; // as readable text
    return `<button type="button" class="cal-event${e.allDay ? ' allday' : ''}${e.cancelled ? ' cancelled' : ''}" draggable="${!e.recurring}" data-ev="${esc(evKey(e))}"${color}` +
      ` title="${esc(`${e.title || '(no title)'}\n${e.allDay ? 'All day' : `${evTime(e.start)}–${evTime(e.end)}`}${e.location ? ' · ' + e.location : ''} · ${acct?.eventsName || acct?.name || 'Calendar'}${e.recurring ? ' · repeats' : ''}${desc ? '\n\n' + desc : ''}`)}">` +
      `<span class="ev-dot"></span>${time ? `<span class="cal-time">${esc(time)}</span>` : ''}<span class="t">${esc(e.title || '(no title)')}</span>${e.recurring ? '<span class="ev-rep" aria-label="Repeats">🔁</span>' : ''}${cal.eventNotes.has(e) ? NOTE_ICON : ''}</button>`;
  }
  function renderCalendar() {
    if (!cal.month) return;
    const m = cal.month, today = ymd(new Date());
    $('#cal-title').textContent = m.toLocaleDateString(undefined, { month: mobile.matches ? 'short' : 'long', year: 'numeric' });
    const byDay = new Map(), evByDay = new Map();
    const push = (map, d, x) => { if (!map.has(d)) map.set(d, []); map.get(d).push(x); };
    for (const t of calShown()) push(byDay, t.due.slice(0, 10), t);
    for (const list of byDay.values()) list.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) || (a.priority || 5.5) - (b.priority || 5.5));
    cal.eventNotes = meetings.match(cal.events);
    for (const e of calEventsShown()) for (const d of eventDays(e)) push(evByDay, d, e);
    for (const list of evByDay.values()) list.sort((a, b) => (b.allDay - a.allDay) || (a.start < b.start ? -1 : 1));
    const ws = calWeekStart(), { start } = calRange();
    const names = [...Array(7)].map((_, i) => new Date(2026, 1, 1 + ((ws + i) % 7)).toLocaleDateString(undefined, { weekday: 'short' })); // 2026-02-01 is a Sunday
    let html = names.map((n) => `<div class="cal-wd" role="columnheader">${esc(n)}</div>`).join('');
    const max = 4;
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      if (i === 35 && d.getMonth() !== m.getMonth()) break; // five weeks are enough this month
      const key = ymd(d), list = byDay.get(key) || [], evs = evByDay.get(key) || [];
      const late = list.some((t) => key < today && OPEN_STATES.has(t.state));
      const chips = [...evs.map((e) => evChip(e, key)), ...list.map((t) => calChip(t, today))];
      html += `<div class="cal-cell${d.getMonth() !== m.getMonth() ? ' other' : ''}${key === today ? ' today' : ''}${key === cal.sel ? ' sel' : ''}${late ? ' late' : ''}" data-day="${key}" role="gridcell" tabindex="-1">` +
        `<span class="cal-num${dailyOn() ? ` daily${hasDaily(key) ? ' has-note' : ''}" title="${hasDaily(key) ? 'Open' : 'Make'} the daily note` : ''}">${d.getDate()}</span>` +
        `<div class="cal-tasks">${chips.slice(0, max).join('')}${chips.length > max ? `<button type="button" class="cal-more" data-day="${key}">+${chips.length - max} more</button>` : ''}</div>` +
        (chips.length ? `<span class="cal-dots" aria-hidden="true">${[...evs.map((e) => `<i class="event"${evColor(e)}></i>`), ...list.map((t) => `<i class="${t.state}${key < today && OPEN_STATES.has(t.state) ? ' overdue' : ''}"></i>`)].slice(0, 3).join('')}${chips.length > 3 ? '<b>+</b>' : ''}</span>` : '') + '</div>';
    }
    $('#cal-grid').innerHTML = html;
    cal.drawnTasks = cal.tasks; cal.drawnEvents = cal.events;
    renderCalendarDay(byDay, evByDay, today);
    const errs = cal.evErrors.filter(Boolean);
    $('#cal-banner').hidden = !errs.length || !$('#cal-show-events').checked;
    $('#cal-banner').textContent = errs.map((x) => `Couldn't load events from ${x.name}: ${x.error}`).join(' · ');
    updateCalCount(cal.tasks);
  }
  function renderCalendarDay(byDay, evByDay, today) {
    const list = byDay.get(cal.sel) || [], evs = evByDay.get(cal.sel) || [];
    const d = new Date(cal.sel + 'T12:00');
    const scope = cal.note ? ` in ${basename(cal.note)}` : '';
    $('#cal-day').innerHTML = `<h4>${esc(d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))}${cal.sel === today ? ' · Today' : ''}</h4>` +
      (evs.length ? `<div class="cal-list">${evs.map((e) => evChip(e, cal.sel).replace(/<\/button>$/, `<span class="cal-in">${esc(e.allDay ? 'All day' : `${evTime(e.start)}–${evTime(e.end)}`)}${e.location ? ' · ' + esc(e.location) : ''}</span></button>`)).join('')}</div>` : '') +
      (list.length ? `<div class="cal-list">${list.map((t) => calChip(t, today).replace(/<\/button>$/, `<span class="cal-in">${esc(basename(t.path))}</span></button>`)).join('')}</div>`
        : evs.length ? '' : `<p class="note">Nothing due this day${esc(scope)}. Drag a task here to move it.</p>`) +
      `<button type="button" class="kb-add cal-add" data-day="${cal.sel}">+ New on this day</button>` +
      (dailyOn() ? `<button type="button" class="kb-add cal-daynote" data-daynote="${cal.sel}">${hasDaily(cal.sel) ? 'Open the daily note' : '+ Daily note'}</button>` : '');
  }
  function updateCalCount(tasks) {
    const today = ymd(new Date());
    showCalCount(tasks.filter((t) => t.due && t.due.slice(0, 10) < today && OPEN_STATES.has(t.state)).length);
  }
  function showCalCount(n) {
    $('#cal-count').textContent = n ? n : '';
    $('#cal-count').title = n ? `${n} overdue` : '';
  }
  /** Is line `line` of `text` still the calendar's item `t`? (The note may have changed since the calendar loaded.) */
  function sameItem(text, line, t) {
    const l = text.split('\n')[line];
    if (l == null || !/\[[ xX/-]\]/.test(l)) return false;
    const words = (t?.title || '').split(/\s+/).filter((w) => w.length > 2).slice(0, 3);
    return words.every((w) => l.includes(w));
  }
  /** Change one line of a calendar item's note, after checking it's still that item. The caller has already
   * shown the change; once it's saved, the tasks are loaded again (a refused change jumps back then). */
  async function editCalItem(t, fn) {
    await editBoard(t.path, (text) => {
      if (!sameItem(text, t.line, t)) { toast('That item changed meanwhile: try again'); return text; }
      return fn(text);
    });
    loadCalendar({ events: false });
  }
  const DUE_RE = /(^|\s)(📅|due:)\s*\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?(?=\s|$)/u;
  /** Set (or with day null, clear) an item's due date, keeping its time of day. */
  // Shown at once (the chip moves); the note is changed behind it, and the tasks reload once that's saved.
  async function setDueDate(path, line, day, was) {
    const t = cal.tasks.find((x) => x.path === path && x.line === line);
    if (t) { t.due = day ? day + (was || '').slice(10) : null; if (day) cal.sel = day; renderCalendar(); }
    await editBoard(path, (text) => {
      const lines = text.split('\n');
      const l = lines[line];
      if (l == null || !/\[[ xX/-]\]/.test(l) || (was && !l.includes(was.slice(0, 10)))) { toast('That item changed meanwhile: try again'); return text; }
      const re = /(^|\s)(📅|due:)\s*\d{4}-\d{2}-\d{2}(?=[ T]\d{2}:\d{2}(?:\s|$)|\s|$)/u;
      if (!day) lines[line] = l.replace(DUE_RE, '').replace(/\s{2,}/g, ' ');
      else lines[line] = re.test(l) ? l.replace(re, (all, pre, mark) => `${pre}${mark}${mark === '📅' ? ' ' : ''}${day}`)
        : l.replace(/(\s+\^[A-Za-z0-9-]+)?\s*$/, (id) => ` 📅 ${day}${id || ''}`);
      return lines.join('\n');
    });
    loadCalendar({ events: false });
  }
  const calTask = (b) => cal.tasks.find((x) => x.path === b.dataset.path && x.line === Number(b.dataset.line));
  const calEvent = (b) => cal.events.find((e) => evKey(e) === b.dataset.ev);
  const dayPlus = (n, from = new Date()) => { const d = new Date(from); d.setDate(d.getDate() + n); return ymd(d); };
  async function askDate(label, value) {
    const v = await ask(`${label} (YYYY-MM-DD)`, value || ymd(new Date()));
    if (v == null) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) { toast('Use a date like 2026-12-24'); return null; }
    return v;
  }
  /** A task's menu in the calendar: the same things a board card offers (state, open, remove), plus its date. */
  function calTaskMenu(t, anchor) {
    const states = [[' ', 'todo', 'To do'], ['/', 'doing', 'In progress'], ['x', 'done', 'Done'], ['-', 'cancelled', 'Cancelled']];
    const due = t.due?.slice(0, 10);
    showMenu(anchor, [
      ...states.filter(([, s]) => s !== t.state).map(([ch, , name]) => ({ label: `Mark ${name.toLowerCase()}`, run: () => { t.state = states.find((x) => x[0] === ch)[1]; renderCalendar(); editCalItem(t, (text) => setTaskStateFiled(text, t.line, ch)); } })),
      ...[['Due today', dayPlus(0)], ['Due tomorrow', dayPlus(1)], ['Due next week', dayPlus(7)]].filter(([, d]) => d !== due)
        .map(([label, d]) => ({ label, run: () => setDueDate(t.path, t.line, d, t.due) })),
      { label: 'Due on…', run: async () => { const d = await askDate('Due on', due); if (d) setDueDate(t.path, t.line, d, t.due); } },
      { label: 'No due date', run: () => setDueDate(t.path, t.line, null, t.due) },
      { label: 'Open in its note', run: () => open(t.path, { line: t.line }) },
      { label: 'Remove', danger: true, run: async () => { cal.tasks = cal.tasks.filter((x) => x !== t); renderCalendar(); await removeTask(t.path, t.line, t.title || ''); loadCalendar({ events: false }); } },
    ]);
  }
  function calEventMenu(e, anchor) {
    const day = evDay(e.start);
    const move = (d) => moveEvent(e, d);
    showMenu(anchor, [
      ...meetings.menuItems(e, evNote(e, anchor)),
      ...(e.recurring ? [] : [...[['Move to today', dayPlus(0)], ['Move to tomorrow', dayPlus(1)]].filter(([, d]) => d !== day).map(([label, d]) => ({ label, run: () => move(d) })),
        { label: 'Move to…', run: async () => { const d = await askDate('Move to', day); if (d) move(d); } },
        { label: 'Rename…', run: async () => { const n = await ask('Event name', e.title); if (n) changeEventOn(e, { title: n }); } }]),
      { label: 'Delete', danger: true, run: () => deleteEvent(e) },
    ]);
    if (e.recurring) toast('A repeating event: change it in your calendar app (Delete removes every occurrence)');
  }
  /** Shift an event to another day, keeping its times and length. */
  function moveEvent(e, day) {
    if (e.recurring) return toast('Change repeating events in your calendar app');
    const delta = Math.round((new Date(day + 'T12:00') - new Date(evDay(e.start) + 'T12:00')) / 86400000);
    if (!delta) return;
    const shift = (v) => (v.length === 10 ? dayPlus(delta, new Date(v + 'T12:00')) : new Date(new Date(v).getTime() + delta * 86400000).toISOString());
    changeEventOn(e, { start: shift(e.start), end: shift(e.end), allDay: e.allDay });
  }
  async function changeEventOn(e, patch) {
    const was = { ...e };
    Object.assign(e, patch);
    renderCalendar();
    try {
      const r = await api('PUT', '/api/calendar/events', { account: e.account, href: e.href, ...patch });
      if (r) Object.assign(e, { etag: r.etag, start: r.start, end: r.end, title: r.title });
    } catch (err) { Object.assign(e, was); toast(err.message); }
    renderCalendar();
  }
  async function deleteEvent(e) {
    if (!(await confirmDlg(`Delete “${e.title || 'this event'}”${e.recurring ? ' and every time it repeats' : ''} from your calendar?`, { ok: 'Delete', danger: true }))) return;
    try {
      await api('DELETE', `/api/calendar/events?account=${enc(e.account)}&href=${enc(e.href)}`);
      cal.events = cal.events.filter((x) => x.href !== e.href || x.account !== e.account);
      renderCalendar();
      toast('Event deleted');
    } catch (err) { toast(err.message); }
  }

  // ---- + New: a task (a checklist item with a due date, in a note) or an event (in an events calendar)
  const calNew = { dlg: $('#dlg-cal-new'), kind: 'task' };
  function setNewKind(kind) {
    calNew.kind = kind;
    calNew.dlg.dataset.kind = kind;
    calNew.dlg.querySelectorAll('#cal-new-kind button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.kind === kind)));
    $('#cal-new-title').textContent = kind === 'event' ? 'New event' : 'New task';
    $('#cal-new-ok').textContent = kind === 'event' ? 'Add event' : 'Add task';
    const allDay = $('#cal-new-allday').checked;
    $('#cal-new-time').disabled = kind === 'event' && allDay;
    $('#cal-new-end').disabled = allDay;
    $('#cal-new-msg').textContent = '';
  }
  function openCalNew(day = cal.sel, kind = store.get('calNewKind', 'task')) {
    const evs = eventAccounts();
    if (!evs.length) kind = 'task';
    $('#cal-new-kind').hidden = !evs.length;
    $('#cal-new-name').value = '';
    $('#cal-new-date').value = day || ymd(new Date());
    $('#cal-new-time').value = ''; $('#cal-new-end').value = ''; $('#cal-new-desc').value = ''; $('#cal-new-desc').mdReset?.();
    $('#cal-new-allday').checked = true;
    $('#cal-notes').innerHTML = S.files.filter((f) => !isTemplate(f.path)).map((f) => `<option value="${esc(f.path.replace(/\.md$/i, ''))}">`).join('');
    const accts = (S.config?.accounts || []).filter((a) => a.url && a.calendarUrl && (a.itemTags || []).length);
    const defNote = cal.note || store.get('calNewNote', '') || (S.config?.accounts?.[0]?.inboxFile) || 'Inbox.md';
    $('#cal-new-note').value = defNote.replace(/\.md$/i, '');
    const sync = $('#cal-new-sync');
    sync.closest('label').hidden = !accts.length;
    sync.innerHTML = `<option value="">Don't sync</option>` + accts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (#${esc(a.itemTags[0])})</option>`).join('');
    sync.value = cal.account && cal.account !== '-' && accts.some((a) => a.id === cal.account) ? cal.account : store.get('calNewSync', '');
    if (![...sync.options].some((o) => o.value === sync.value)) sync.value = '';
    $('#cal-new-cal').innerHTML = evs.map((a) => `<option value="${esc(a.id)}">${esc(a.eventsName || a.name)}</option>`).join('');
    $('#cal-new-cal').value = cal.account && evs.some((a) => a.id === cal.account) ? cal.account : store.get('calNewCal', evs[0]?.id || '');
    if (!$('#cal-new-cal').value && evs[0]) $('#cal-new-cal').value = evs[0].id;
    setNewKind(kind);
    calNew.dlg.showModal();
    $('#cal-new-name').focus();
  }
  /** Select `day`, moving to its month if needed. */
  function showDay(day) {
    cal.sel = day;
    const d = new Date(day + 'T12:00');
    if (d.getMonth() !== cal.month.getMonth() || d.getFullYear() !== cal.month.getFullYear()) { cal.month = new Date(d.getFullYear(), d.getMonth(), 1); loadEvents(); }
    renderCalendar();
  }
  $('#cal-new-kind').addEventListener('click', (e) => { const b = e.target.closest('button[data-kind]'); if (b) { setNewKind(b.dataset.kind); store.set('calNewKind', b.dataset.kind); } });
  $('#cal-new-allday').onchange = () => setNewKind(calNew.kind);
  $('#cal-new-time').addEventListener('input', () => { if (calNew.kind === 'event' && $('#cal-new-time').value) { $('#cal-new-allday').checked = false; setNewKind('event'); } });
  $('#cal-new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#cal-new-name').value.replace(/\s+/g, ' ').trim();
    const day = $('#cal-new-date').value, time = $('#cal-new-time').value;
    if (!title || !day) return;
    const msg = $('#cal-new-msg');
    msg.textContent = '';
    $('#cal-new-ok').disabled = true;
    try {
      if (calNew.kind === 'event') {
        const account = $('#cal-new-cal').value;
        const allDay = $('#cal-new-allday').checked || !time;
        let start = day, end = '';
        if (!allDay) {
          start = new Date(`${day}T${time}`).toISOString();
          const endT = $('#cal-new-end').value;
          end = endT ? new Date(`${day}T${endT}`).toISOString() : new Date(new Date(`${day}T${time}`).getTime() + 3600000).toISOString();
          if (end <= start) end = new Date(new Date(end).getTime() + 86400000).toISOString(); // ends after midnight
        }
        const ev = await api('POST', '/api/calendar/events', { account, title, start, end, allDay, description: $('#cal-new-desc').value });
        store.set('calNewCal', account);
        if (ev) cal.events.push(ev);
        toast(`Added “${title}” to ${eventAccounts().find((a) => a.id === account)?.eventsName || 'your calendar'}`);
      } else {
        let note = $('#cal-new-note').value.trim().replace(/^\/+/, '') || 'Inbox';
        if (!/\.md$/i.test(note)) note += '.md';
        const existing = S.files.find((f) => f.path.toLowerCase() === note.toLowerCase());
        const acct = (S.config?.accounts || []).find((a) => a.id === $('#cal-new-sync').value);
        const tag = acct && !new RegExp(`(^|\\s)#${acct.itemTags[0]}(\\s|$)`, 'i').test(title) ? ` #${acct.itemTags[0]}` : '';
        const line = `- [ ] ${title}${tag} 📅 ${day}${time ? ' ' + time : ''}`;
        // Shown at once: the dialog closes and the task is on its day while the note is written.
        cal.tasks.push({ path: existing ? existing.path : note, line: -1, due: day + (time ? ' ' + time : ''), title, state: 'todo', tags: [] });
        showDay(day);
        calNew.dlg.close();
        if (existing) await editBoard(existing.path, (text) => kanbanInsert(text, null, line).text);
        else { await api('POST', '/api/file', { path: note, content: line + '\n' }); await loadTree(); }
        store.set('calNewNote', existing ? existing.path : note);
        store.set('calNewSync', $('#cal-new-sync').value);
        toast(`Added “${title}” to ${basename(existing ? existing.path : note)}`);
        if (acct) scheduleSync(1500);
      }
      showDay(day);
      calNew.dlg.close();
      loadCalendar({ events: false });
    } catch (err) {
      if (calNew.dlg.open) msg.textContent = err.message;
      else { toast(err.message); loadCalendar({ events: false }); } // closed already (a new task shows at once)
    }
    finally { $('#cal-new-ok').disabled = false; }
  });

  // The sidebar link toggles: a second click leaves the Calendar with no note open.
  $('#btn-calendar').onclick = () => (S.mode === 'calendar' ? leaveCalendar() : openCalendar({ note: null }));
  /** Back to the note the Calendar was opened from (if it's still there), else to no note open. */
  function leaveCalendar() {
    const back = S.calFrom && S.files.some((f) => f.path === S.calFrom) ? S.calFrom : null;
    return back ? open(back) : closeNote();
  }
  const calMonth = (n) => { cal.month = new Date(cal.month.getFullYear(), cal.month.getMonth() + n, 1); renderCalendar(); loadEvents(); };
  $('#cal-prev').onclick = () => calMonth(-1);
  $('#cal-next').onclick = () => calMonth(1);
  $('#cal-today').onclick = () => { const n = new Date(); cal.month = new Date(n.getFullYear(), n.getMonth(), 1); cal.sel = ymd(n); renderCalendar(); loadEvents(); };
  $('#cal-show-done').onchange = (e) => { store.set('calShowDone', e.target.checked); renderCalendar(); };
  $('#cal-show-events').onchange = (e) => { store.set('calShowEvents', e.target.checked); renderCalendar(); };
  $('#cal-account').onchange = (e) => { cal.account = e.target.value; renderCalFilters(); renderCalendar(); };
  $('#cal-new').onclick = () => openCalNew();
  // The note filter: search the notes that have dated tasks.
  $('#cal-note').onclick = (e) => {
    const withDates = [...new Set(cal.tasks.filter((t) => t.due).map((t) => t.path))].sort(cmp);
    searchMenu(e.currentTarget, 'Search notes', (q) => {
      const lq = q.toLowerCase();
      const list = withDates.filter((p) => p.toLowerCase().includes(lq)).slice(0, 50).map((p) => ({ label: basename(p), sub: dirname(p) || '', run: () => { cal.note = p; renderCalFilters(); renderCalendar(); } }));
      return cal.note ? [{ label: 'All notes', sub: 'every dated task', run: () => { cal.note = null; renderCalFilters(); renderCalendar(); } }, ...list] : list;
    });
  };
  calView.addEventListener('click', (e) => {
    const dn = e.target.closest('[data-daynote]'); // the button under the day's list
    if (dn) { openDaily(dn.dataset.daynote); return; }
    // With a mouse, a day's number opens (or makes) its daily note. On a phone or with a finger it only
    // picks the day like the rest of the cell: too easy to hit by accident there.
    const num = e.target.closest('.cal-num.daily');
    if (num && !mobile.matches && e.pointerType !== 'touch') { openDaily(num.closest('[data-day]').dataset.day); return; }
    const add = e.target.closest('.cal-add');
    if (add) { openCalNew(add.dataset.day); return; }
    const task = e.target.closest('.cal-task');
    if (task) { open(task.dataset.path, { line: Number(task.dataset.line) }); return; }
    const ev = e.target.closest('.cal-event');
    if (ev) {
      const x = calEvent(ev), day = ev.closest('[data-day]')?.dataset.day, r = ev.getBoundingClientRect(); // before the redraw takes the chip away
      if (x && day) { cal.sel = day; renderCalendar(); }
      // Meeting notes on: an event opens a small menu with its note, or to make one.
      const anchor = { point: true, getBoundingClientRect: () => r }, items = x ? meetings.menuItems(x, evNote(x, anchor)) : [];
      if (items.length) showMenu(anchor, items);
      return;
    }
    const cell = e.target.closest('[data-day]');
    if (cell && cell.closest('#cal-grid')) { cal.sel = cell.dataset.day; renderCalendar(); }
  });
  calView.addEventListener('dblclick', (e) => {
    const cell = e.target.closest('.cal-cell');
    if (cell && !e.target.closest('.cal-task, .cal-event, .cal-more')) openCalNew(cell.dataset.day);
  });
  calView.addEventListener('contextmenu', (e) => {
    const task = e.target.closest('.cal-task'), ev = e.target.closest('.cal-event');
    if (task) { const t = calTask(task); if (t) { e.preventDefault(); calTaskMenu(t, atPointer(e)); } return; }
    if (ev) { const x = calEvent(ev); if (x) { e.preventDefault(); calEventMenu(x, atPointer(e)); } return; }
    const cell = e.target.closest('.cal-cell');
    if (cell) {
      e.preventDefault();
      cal.sel = cell.dataset.day; renderCalendar();
      showMenu(atPointer(e), [
        { label: 'New task on this day', run: () => openCalNew(cell.dataset.day, 'task') },
        ...(eventAccounts().length ? [{ label: 'New event on this day', run: () => openCalNew(cell.dataset.day, 'event') }] : []),
      ]);
    }
  });
  calView.addEventListener('keydown', (e) => {
    if (!cal.sel || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || e.target.closest('input, select, .cal-task, .cal-event')) return;
    e.preventDefault();
    const d = new Date(cal.sel + 'T12:00');
    d.setDate(d.getDate() + ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 })[e.key]);
    cal.sel = ymd(d);
    if (d.getMonth() !== cal.month.getMonth() || d.getFullYear() !== cal.month.getFullYear()) { cal.month = new Date(d.getFullYear(), d.getMonth(), 1); loadEvents(); }
    renderCalendar();
  });
  calView.addEventListener('dragstart', (e) => {
    const t = e.target.closest?.('.cal-task'), ev = e.target.closest?.('.cal-event');
    if (t) cal.drag = { path: t.dataset.path, line: Number(t.dataset.line), due: t.dataset.due };
    else if (ev) cal.drag = { ev: ev.dataset.ev };
    else return;
    e.dataTransfer.setData('text/plain', (t || ev).textContent);
    e.dataTransfer.effectAllowed = 'move';
    (t || ev).classList.add('dragging');
  });
  calView.addEventListener('dragend', () => { cal.drag = null; calView.querySelectorAll('.dragging, .drop').forEach((x) => x.classList.remove('dragging', 'drop')); });
  calView.addEventListener('dragover', (e) => {
    const cell = e.target.closest?.('.cal-cell, .cal-day');
    if (!cell || !cal.drag) return;
    e.preventDefault();
    calView.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
    cell.classList.add('drop');
  });
  calView.addEventListener('drop', (e) => {
    const cell = e.target.closest?.('.cal-cell, .cal-day');
    if (!cell || !cal.drag) return;
    e.preventDefault();
    const day = cell.dataset.day || cal.sel;
    const drag = cal.drag;
    cal.drag = null;
    if (drag.ev) { const x = cal.events.find((v) => evKey(v) === drag.ev); if (x) { cal.sel = day; moveEvent(x, day); } return; }
    const { path, line, due } = drag;
    if (due.slice(0, 10) === day) return;
    // Shown at once; the note is changed (and synced) behind it.
    const t = cal.tasks.find((x) => x.path === path && x.line === line);
    if (t) t.due = day + due.slice(10);
    cal.sel = day;
    renderCalendar();
    setDueDate(path, line, day, due);
  });
  // Back in the calendar after editing a note: fresh tasks.
  addEventListener('focus', () => { if (S.mode === 'calendar') loadCalendar({ events: false, ifChanged: true }); });
  // The sidebar's Calendar link counts overdue tasks: at start, then every few minutes.
  // Just the number (a few bytes), not every dated task: this runs at start and every 5 minutes in each tab.
  const refreshCalCount = () => api('GET', `/api/tasks/overdue?today=${ymd(new Date())}`).then((r) => showCalCount(r.overdue), () => {});
  setTimeout(refreshCalCount, 3000);
  setInterval(refreshCalCount, 5 * 60000);

  // Follow changes made elsewhere (a sync, another device or tab) while the Calendar is open: one reload
  // per burst of notices, never during a drag, and a redraw only when its tasks differ.
  let followTimer = null;
  function followCalendar() {
    if (S.mode !== 'calendar') return;
    clearTimeout(followTimer);
    followTimer = setTimeout(() => {
      if (S.mode !== 'calendar') return;
      if (cal.drag || calView.querySelector('.dragging')) return followCalendar();
      loadCalendar({ events: false, ifChanged: true });
    }, 400);
  }
  return { openCalendar, loadEvents, followCalendar };
}
