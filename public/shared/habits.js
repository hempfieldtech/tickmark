// Habits: how well repeating tasks (🔁) get done. Shared by the server (which notices completions)
// and the browser (which draws streaks and the day grid).
//
// A recurring task never leaves a completed copy behind: checking it moves its 📅 date on to the
// next occurrence. So the server keeps a small log of completions (habit_log in the index), filled in
// by comparing each version of a note with the one before it (detectCompletions), and by sync when
// a task app completes one. Every entry is { occ, day }: the occurrence it was for (the 📅 date it
// had) and the day it was done.

import { parseRRule, nextOccurrence, describeRecurrence } from './recur.js';
import { TASK_LINE, parseTaskBody, setBodyField } from './tasks.js';

/** A task's identity in the log: its block id, or, for a task without one, its note and title. */
export const habitKey = (task, path) => (task.blockId ? task.blockId : `${path}\u0000${task.title}`);

const dayOf = (due) => (due ? String(due).slice(0, 10) : null);

/**
 * Completions between two versions of a note's tasks (each { blockId, title, done, status, due, recur, doneDate }).
 * - An item that is now checked and repeats was completed (until sync moves it on).
 * - An item that stayed open but whose 📅 date moved on by exactly one occurrence was completed:
 *   that's what checking it in the app does, and what a task app's own "complete" does to it.
 * Returns [{ key, occ, day }].
 */
export function detectCompletions(before, after, path, today) {
  const old = new Map();
  for (const t of before) if (t.recur) old.set(habitKey(t, path), t);
  const out = [];
  for (const t of after) {
    if (!t.recur || t.status === 'cancelled') continue;
    const key = habitKey(t, path);
    const o = old.get(key);
    if (t.done) {
      if (o && o.done) continue; // still the same completion
      out.push({ key, occ: dayOf(t.due) || t.doneDate || today, day: t.doneDate || today });
      continue;
    }
    if (!o || o.done || !o.due || !t.due || dayOf(t.due) <= dayOf(o.due)) continue;
    // Tickmark (and tasks.org) jump an overdue one to its first date after today; other task apps
    // step once from the old date: either counts.
    const moved = [nextOccurrence(o.recur, { due: o.due, doneDate: today, today }),
      nextOccurrence(o.recur, { due: o.due, doneDate: today, today, stepOnce: true })];
    if (moved.some((n) => n && dayOf(n.due) === dayOf(t.due))) out.push({ key, occ: dayOf(o.due), day: today });
  }
  return out;
}

// ---------------------------------------------------------------- dates (local calendar days, as UTC)
const D = (s) => new Date(`${s}T00:00:00Z`);
const S = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return S(d); };
const diffDays = (a, b) => Math.round((D(b) - D(a)) / 86400000);
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const lastDom = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();

/** Does the rule fall on `day`? `anchor` is a date the rule is known to fall on (the task's 📅 date). */
export function scheduledOn(rule, anchor, day) {
  const r = parseRRule(rule);
  if (r.UNTIL && day.replace(/-/g, '') > r.UNTIL.slice(0, 8)) return false;
  const n = Math.max(1, +(r.INTERVAL || 1));
  const a = D(anchor), d = D(day);
  const byday = r.BYDAY ? r.BYDAY.split(',') : [];
  const plainDays = byday.filter((x) => /^[A-Z]{2}$/.test(x));
  const dom = r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : [];
  const domMatch = (x) => dom.some((m) => m === x.getUTCDate() || (m < 0 && lastDom(x) + m + 1 === x.getUTCDate()));
  const nthMatch = (x) => byday.some((b) => {
    const m = b.match(/^([+-]?\d+)([A-Z]{2})$/);
    if (!m || WD[x.getUTCDay()] !== m[2]) return false;
    const k = +m[1];
    return k > 0 ? Math.ceil(x.getUTCDate() / 7) === k : Math.ceil((lastDom(x) - x.getUTCDate() + 1) / 7) === -k;
  });
  const months = (a.getUTCFullYear() - d.getUTCFullYear()) * 12 + a.getUTCMonth() - d.getUTCMonth();
  switch (r.FREQ) {
    case 'DAILY': return ((diffDays(anchor, day) % n) + n) % n === 0;
    case 'WEEKLY': {
      const days = plainDays.length ? plainDays : [WD[a.getUTCDay()]];
      if (!days.includes(WD[d.getUTCDay()])) return false;
      const wk = (x) => { const m = new Date(x); m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7)); return m; }; // Monday
      const w = Math.round((wk(d) - wk(a)) / (7 * 86400000));
      return ((w % n) + n) % n === 0;
    }
    case 'MONTHLY':
      if (((months % n) + n) % n !== 0) return false;
      if (dom.length) return domMatch(d);
      if (byday.length) return nthMatch(d);
      return d.getUTCDate() === Math.min(a.getUTCDate(), lastDom(d));
    case 'YEARLY': {
      if ((((d.getUTCFullYear() - a.getUTCFullYear()) % n) + n) % n !== 0) return false;
      const mon = r.BYMONTH ? r.BYMONTH.split(',').map(Number) : [a.getUTCMonth() + 1];
      if (!mon.includes(d.getUTCMonth() + 1)) return false;
      return dom.length ? domMatch(d) : d.getUTCDate() === Math.min(a.getUTCDate(), lastDom(d));
    }
    default: return false;
  }
}

/** "When done" rules have no fixed days: the next one counts from each completion. */
export const isFlexible = (rule) => parseRRule(rule)['X-WHEN'] === 'DONE';

/** How long one round of the rule lasts, in days (for flexible rules and labels). */
export function periodDays(rule) {
  const r = parseRRule(rule);
  const n = Math.max(1, +(r.INTERVAL || 1));
  return { DAILY: 1, WEEKLY: 7, MONTHLY: 30, YEARLY: 365 }[r.FREQ] * n || 1;
}

/** What one streak step is called: "day", "week", "time"… */
export function streakUnit(rule) {
  const r = parseRRule(rule);
  if (r.FREQ === 'DAILY' && !(+r.INTERVAL > 1) && !isFlexible(rule)) return 'day';
  if (r.FREQ === 'WEEKLY' && !(+r.INTERVAL > 1) && !r.BYDAY && !isFlexible(rule)) return 'week';
  if (r.FREQ === 'MONTHLY' && !(+r.INTERVAL > 1) && !isFlexible(rule)) return 'month';
  return 'time';
}

/**
 * Everything the tracker shows for one habit:
 *   { streak, best, unit, kept, scheduled, doneToday, skippedToday, days: { 'YYYY-MM-DD': 'done' | 'skip' | 'missed' | 'due' | 'off' | 'before' } }
 * `habit` is { rule, due, since, log: [{ occ, day, source }] }; `from` is the first day the grid shows.
 * Days before `since` (when tracking began) are 'before', never missed. A log entry with source
 * 'skip' is a skipped occurrence: it counts against the streak like a miss (the streak starts again),
 * and as not kept; it only shows differently. Source 'miss' (a goal not reached) counts as nothing.
 */
export function habitStats(habit, today, { from = addDays(today, -104), rateDays = 30 } = {}) {
  const { rule, log: all = [] } = habit;
  // 'miss': a goal's day that passed without reaching it (logged only so the move on isn't a completion).
  const log = all.filter((e) => e.source !== 'skip' && e.source !== 'miss'), skips = all.filter((e) => e.source === 'skip');
  const anchor = dayOf(habit.due) || today;
  const doneDays = new Set(log.map((e) => e.day));
  // A skip shows on the day it was for, or (skipped ahead of time) on the day it was skipped.
  const skipDays = new Set(skips.map((e) => (e.occ <= today ? e.occ : e.day)));
  const skippedToday = skips.some((e) => e.day === today);
  const since = [habit.since, ...all.map((e) => e.day)].filter(Boolean).sort()[0] || today;
  const days = {};
  const flexible = isFlexible(rule);

  if (flexible) {
    // Streak: completions in a row, each within one round (plus a day of grace) of the one before,
    // the latest within one round of today.
    const per = periodDays(rule) + 1;
    // A skip breaks the chain: the next completion starts a new one.
    const done = [...doneDays].sort();
    const links = [...new Set([...done, ...skips.map((e) => e.day)])].sort();
    let run = 0, best = 0, prev = null;
    for (const d of links) {
      const isDone = doneDays.has(d);
      run = !isDone ? 0 : prev && diffDays(prev, d) <= per ? run + 1 : 1;
      best = Math.max(best, run); prev = d;
    }
    const streak = prev && diffDays(prev, today) <= per ? run : 0;
    for (let d = from; d <= today; d = addDays(d, 1)) days[d] = doneDays.has(d) ? 'done' : skipDays.has(d) ? 'skip' : d < since ? 'before' : 'off';
    const start = addDays(today, -rateDays + 1);
    const kept = done.filter((d) => d >= start && d <= today).length;
    return { streak, best, unit: 'time', flexible, kept, scheduled: Math.max(kept, Math.round(rateDays / periodDays(rule))), doneToday: doneDays.has(today), skippedToday, days, since };
  }

  // Fixed days: an occurrence is kept when a completion was for it (its 📅 date), or was done on or
  // after it and before the next one.
  const occAll = [];
  const scanFrom = [from, since].sort()[0];
  for (let d = scanFrom; d <= today; d = addDays(d, 1)) if (scheduledOn(rule, anchor, d)) occAll.push(d);
  const occSet = new Set(log.map((e) => e.occ)), skipOcc = new Set(skips.map((e) => e.occ));
  const kept = (i) => {
    const s = occAll[i], next = occAll[i + 1] || addDays(today, 1);
    return occSet.has(s) || [...doneDays].some((d) => d >= s && d < next);
  };
  const status = occAll.map((s, i) => (s < since ? 'before' : kept(i) ? 'kept' : skipOcc.has(s) ? 'skipped' : s === today ? 'pending' : 'missed'));
  let streak = 0;
  for (let i = status.length - 1; i >= 0; i--) {
    if (status[i] === 'pending') continue;
    if (status[i] !== 'kept') break;
    streak++;
  }
  let best = 0, run = 0;
  for (const s of status) { if (s === 'kept') best = Math.max(best, ++run); else if (s !== 'pending') run = 0; }
  const st = new Map(occAll.map((s, i) => [s, status[i]]));
  for (let d = from; d <= today; d = addDays(d, 1)) {
    const s = st.get(d);
    days[d] = doneDays.has(d) ? 'done' : skipDays.has(d) || s === 'skipped' ? 'skip' : !s ? (d < since ? 'before' : 'off') : s === 'missed' ? 'missed' : s === 'pending' ? 'due' : s === 'before' ? 'before' : 'off';
  }
  const start = [addDays(today, -rateDays + 1), since].sort()[1];
  const inRate = status.filter((s, i) => occAll[i] >= start && s !== 'pending' && s !== 'before');
  return {
    streak, best, unit: streakUnit(rule), flexible, days, since,
    kept: inRate.filter((s) => s === 'kept').length, scheduled: inRate.length,
    doneToday: doneDays.has(today), skippedToday,
  };
}

// ---------------------------------------------------------------- goals (habits kept by a measure)
// A habit can carry a goal that Tickmark checks for you: "🎯 500 words" (words written that day) or
// "🎯 3 tasks" (checklist items finished that day), optionally "in Writing/, Journal.md" (folders end
// in /; without it, every note counts). It goes before the 🔁 rule. On each day the habit is due,
// the server ticks it once the measure reaches the goal, and moves a missed day on (see goalDays).
const GOAL = /(?:^|\s)🎯\s*(\d{1,7})\s+(words?|tasks?)\b(?:\s+in\s+(.+?))?(?=\s+(?:🔁|📅|due:|✅|⏫|🔼|🔽|🔺|⏬|#[\p{L}_/-]|\^[A-Za-z0-9-]+\s*$)|\s*$)/u;
export const GOAL_METRICS = { words: { one: 'word', many: 'words', label: 'Words written' }, tasks: { one: 'task', many: 'tasks', label: 'Tasks finished' } };

/** The goal in a task's title or line: { goal, metric: 'words' | 'tasks', scope: ['Folder/', 'Note.md'] }, or null. */
export function parseGoal(text) {
  const m = String(text || '').match(GOAL);
  if (!m || !+m[1]) return null;
  const metric = m[2].toLowerCase().startsWith('word') ? 'words' : 'tasks';
  const scope = (m[3] || '').split(/\s*,\s*/).map((s) => s.trim().replace(/^\/+/, '')).filter(Boolean);
  return { goal: +m[1], metric, scope };
}
/** The text without its goal token. */
export const stripGoal = (text) => String(text || '').replace(GOAL, ' ').replace(/\s+/g, ' ').trim();
/** The token for a goal, as written in the note: "🎯 500 words in Writing/, Journal.md". */
export function goalToken({ goal, metric, scope = [] }) {
  const unit = GOAL_METRICS[metric] ? (goal === 1 ? GOAL_METRICS[metric].one : GOAL_METRICS[metric].many) : metric;
  return `🎯 ${goal} ${unit}${scope.length ? ` in ${scope.join(', ')}` : ''}`;
}
/** A habit's name as Habits shows it: the item's title without its goal token and #tags. */
export const habitTitle = (title) => stripGoal(title).replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '').replace(/\s+/g, ' ').trim();

/**
 * Edit a habit's line in place (Habits → Edit…): `title` (the name as habitTitle gives it), `goal`
 * ({ goal, metric, scope }, or null to make it a plain tick habit), `rule` (an RRULE), `due`
 * ("YYYY-MM-DD[ HH:MM]", or null to clear it), `priority` (an emoji, or '' for none) and `tags`
 * ({ remove: [tags], add: tag }: a CalDAV account's tag). A field left out stays as it is, and so
 * does everything else on the line (other tags, the ^id, the order things were typed in); a field
 * that didn't change isn't touched. Returns { line } or { error }.
 */
export function editHabitLine(line, opts = {}) {
  const { title, goal, rule, due, priority, tags } = opts;
  const m = String(line || '').match(TASK_LINE);
  if (!m || m[4] == null) return { error: 'That line isn\'t a checklist item any more' };
  let body = m[4];
  const t = parseTaskBody(body);
  if (title != null) {
    const was = habitTitle(t.title), now = String(title).replace(/\s+/g, ' ').trim();
    if (!now) return { error: 'Give it a name' };
    if (now !== was) {
      const at = was ? body.indexOf(was) : -1;
      if (at < 0) return { error: 'Its name has tags in the middle: rename it in its note' };
      body = body.slice(0, at) + now + body.slice(at + was.length);
    }
  }
  if (goal === null && 'goal' in opts) body = body.replace(GOAL, ' ').replace(/\s{2,}/g, ' ').trim();
  if (goal) {
    const tok = goalToken(goal);
    if (GOAL.test(body)) body = body.replace(GOAL, (s) => (/^\s/.test(s) ? ' ' : '') + tok);
    else {
      const r = body.search(/\s🔁/u);
      body = r >= 0 ? `${body.slice(0, r)} ${tok}${body.slice(r)}` : `${body} ${tok}`;
    }
  }
  if (rule && describeRecurrence(rule) !== describeRecurrence(parseTaskBody(body).recur || '')) body = setBodyField(body, 'recur', `🔁 ${describeRecurrence(rule)}`);
  if (due !== undefined && (due || null) !== (parseTaskBody(body).due || null)) {
    if (due && !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(due)) return { error: 'Not a date' };
    body = setBodyField(body, 'due', due ? `📅 ${due}` : null);
  }
  if (priority !== undefined) {
    const now = (body.match(/(?:^|\s)(🔺|⏫|🔼|🔽|⏬)(?=\s|$)/u) || [])[1] || '';
    if (now !== (priority || '')) body = setBodyField(body, 'priority', priority || null);
  }
  for (const t of tags?.remove || []) {
    const re = new RegExp(`(^|\\s)#${t.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}(?=\\s|$)`, 'giu');
    body = body.replace(re, '$1').replace(/\s{2,}/g, ' ').trim();
  }
  if (tags?.add && !new RegExp(`(^|\\s)#${tags.add.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}(\\s|$)`, 'iu').test(body)) {
    // After the name and its own tags, before the goal, priority, rule and date.
    const at = body.search(/\s(?:🎯|🔺|⏫|🔼|🔽|⏬|🔁|📅|due:|✅|\^[A-Za-z0-9-]+\s*$)/u);
    body = at >= 0 ? `${body.slice(0, at)} #${tags.add}${body.slice(at)}` : `${body} #${tags.add}`;
  }
  return { line: `${m[1]}${m[2]} [${m[3]}] ${body}` };
}

/** Does a note's path fall in a goal's scope? An empty scope is every note (but never Templates/). */
export function inScope(scope, path) {
  const p = String(path).toLowerCase();
  if (p.startsWith('templates/')) return false;
  if (!scope?.length) return true;
  return scope.some((s) => {
    const x = s.toLowerCase();
    if (x.endsWith('/')) return p.startsWith(x);
    return p === x || p === `${x}.md`;
  });
}
