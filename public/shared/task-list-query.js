// Task lists (a ```tasks block in a note): reading the block's lines and picking, sorting and grouping
// the tasks they ask for. Pure functions: the server runs the query (GET /api/tasks/list), the browser
// reads the same lines to say which one it doesn't understand.
//
// One filter per line, all of them have to match; "or" between filters on one line means any of them;
// "not" in front turns one around. Close to the Obsidian Tasks plugin where that reads naturally.

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const DEFAULT_LIMIT = 100, MAX_LIMIT = 500, MAX_QUERY = 4000;

export const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const realDay = (s) => DAY.test(s) && s >= '1000' && !Number.isNaN(Date.parse(s + 'T00:00Z')) && addDays(s, 0) === s;
const weekday = (ymd) => new Date(ymd + 'T00:00Z').getUTCDay();
const firstOfMonth = (ymd, n = 0) => { const [y, m] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
const same = (n) => ({ today }) => [addDays(today, n), addDays(today, n)];
const week = (n) => ({ today, weekStart = 1 }) => { const a = addDays(today, n * 7 - ((weekday(today) - weekStart + 7) % 7)); return [a, addDays(a, 6)]; };
const month = (n) => ({ today }) => [firstOfMonth(today, n), addDays(firstOfMonth(today, n + 1), -1)];
const SPANS = { today: same(0), tomorrow: same(1), yesterday: same(-1), 'this week': week(0), 'next week': week(1), 'last week': week(-1),
  'this month': month(0), 'next month': month(1), 'last month': month(-1) };

/** A day or a stretch of days in words → (env) => [first, last], or null. */
function span(s) {
  s = s.trim().toLowerCase();
  if (Object.hasOwn(SPANS, s)) return SPANS[s];
  if (realDay(s)) return () => [s, s];
  let m = /^(?:in|within) (?:the )?next (\d{1,4}) days?$|^(?:the )?next (\d{1,4}) days?$/.exec(s);
  if (m) { const n = +(m[1] || m[2]); return ({ today }) => [today, addDays(today, n)]; }
  m = /^in (\d{1,4}) (day|week)s?$/.exec(s);
  if (m) return same(+m[1] * (m[2] === 'week' ? 7 : 1));
  m = /^(\d{1,4}) (day|week)s? ago$/.exec(s);
  if (m) return same(-m[1] * (m[2] === 'week' ? 7 : 1));
  return null;
}
/** What follows "due" or "done" → a test of a day, or null. */
function dateTest(s) {
  s = s.trim();
  let m = /^(on or before|on or after|before|after|by|until|since)\s+(.+)$/i.exec(s);
  let how = m?.[1].toLowerCase(), what = m?.[2];
  if (!m && (m = /^(.+?)\s+or\s+(earlier|before|later|after)$/i.exec(s))) { how = /earlier|before/i.test(m[2]) ? 'by' : 'since'; what = m[1]; }
  const sp = span((what ?? s).replace(/^(is|on)\s+/i, ''));
  if (!sp) return null;
  return (day, env) => {
    if (!day) return false;
    const [a, b] = sp(env), d = day.slice(0, 10);
    if (how === 'before') return d < a;
    if (how === 'after') return d > b;
    if (how === 'by' || how === 'until' || how === 'on or before') return d <= b;
    if (how === 'since' || how === 'on or after') return d >= a;
    return d >= a && d <= b;
  };
}

const OPEN = (t) => t.state === 'todo' || t.state === 'doing';
const STATES = { todo: 'todo', 'to do': 'todo', 'in progress': 'doing', doing: 'doing', done: 'done', complete: 'done', completed: 'done', cancelled: 'cancelled', canceled: 'cancelled' };
export const STATE_NAME = { doing: 'In progress', todo: 'To do', done: 'Done', cancelled: 'Cancelled' };
const STATE_ORDER = Object.keys(STATE_NAME);
/** 0 high, 1 medium, 2 none, 3 low: an item without a priority sits between medium and low. */
const prio = (p) => (!p ? 2 : p <= 4 ? 0 : p === 5 ? 1 : 3);
const PRIOS = { highest: 0, high: 0, medium: 1, normal: 2, none: 2, low: 3, lowest: 3 };
const PRIO_NAME = ['High priority', 'Medium priority', 'No priority', 'Low priority'];

const unquote = (s) => s.trim().replace(/^(["'“])(.*)(["'”])$/, '$2').trim();
const low = (s) => String(s || '').toLowerCase();
const dir = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const base = (p) => p.slice(p.lastIndexOf('/') + 1).replace(/\.md$/i, '');
const withTag = (t, g) => t.tags.some((x) => low(x) === g || low(x).startsWith(g + '/'));

/** One filter → { test, state } (`state`: it says which states to show), or null when it isn't one. */
function filter(s) {
  s = s.trim();
  for (let m; (m = /^\((.*)\)$/.exec(s)) && !/[()]/.test(m[1]);) s = m[1].trim();
  const l = low(s).replace(/\s+/g, ' ');
  if (!l) return null;
  if (/^(not done|open|unfinished)$/.test(l)) return { test: OPEN, state: true };
  if (/^(any|every|all) states?$/.test(l) || l === 'done or not') return { test: () => true, state: true };
  if (Object.hasOwn(STATES, l)) return { test: (t) => t.state === STATES[l], state: true };
  if (l === 'overdue') return { test: (t, e) => OPEN(t) && !!t.due && t.due.slice(0, 10) < e.today };
  if (/^(no|without) (a )?(due )?date$|^(not due|undated)$/.test(l)) return { test: (t) => !t.due };
  if (/^(has|with) (a )?(due )?date$|^dated$/.test(l)) return { test: (t) => !!t.due };
  if (/^(is )?(repeating|recurring|repeats)$/.test(l)) return { test: (t) => !!t.recur };
  if (/^(no|without) tags?$/.test(l)) return { test: (t) => !t.tags.length };
  let m;
  if ((m = /^not\s+(.+)$/i.exec(s))) { const f = filter(m[1]); return f && { test: (t, e) => !f.test(t, e), state: f.state }; }
  if ((m = /^(?:state|status)(?:\s+is)?\s+(.+)$/.exec(l))) return Object.hasOwn(STATES, m[1]) || /^(any|open|not done)$/.test(m[1]) ? filter(m[1] === 'any' ? 'any state' : m[1]) : null;
  if ((m = /^due\s+(.+)$/i.exec(s))) { const d = dateTest(m[1]); return d && { test: (t, e) => d(t.due, e) }; }
  if ((m = /^done\s+(.+)$/i.exec(s))) { const d = dateTest(m[1]); return d && { test: (t, e) => t.state === 'done' && d(t.doneDate, e), state: true }; }
  if ((m = /^(no |without )?tags?(?:\s+(?:is|includes?|contains?))?\s+#?([\p{L}\p{N}_/-]+)$/iu.exec(s))) {
    const g = low(m[2]).replace(/\/$/, ''), no = !!m[1];
    return { test: (t) => withTag(t, g) !== no };
  }
  if ((m = /^priority(?:\s+is)?\s+(?:(above|below|not)\s+)?(\w+)$/.exec(l)) && Object.hasOwn(PRIOS, m[2])) {
    const p = PRIOS[m[2]], how = m[1];
    return { test: (t) => { const x = prio(t.priority); return how === 'above' ? x < p : how === 'below' ? x > p : how === 'not' ? x !== p : x === p; } };
  }
  if ((m = /^(folder|path|note|file|filename|heading|section|text|description)(?:\s+(?:is|in|includes?|contains?))?\s+(.+)$/i.exec(s))) {
    const want = low(unquote(m[2]));
    if (!want) return null;
    const k = low(m[1]);
    if (k === 'folder') { const f = want.replace(/^\/+|\/+$/g, ''); return { test: (t) => (f ? `/${low(dir(t.path))}/`.includes(`/${f}/`) : !dir(t.path)) }; }
    if (k === 'path') return { test: (t) => low(t.path).includes(want) };
    if (/^(note|file|filename)$/.test(k)) return { test: (t) => low(base(t.path)).includes(want.replace(/\.md$/, '')) };
    if (/^(heading|section)$/.test(k)) return { test: (t) => low(t.section).includes(want) };
    return { test: (t) => low(t.title).includes(want) };
  }
  return null;
}
/** A line of filters joined by "or". "due today or earlier" and "text this or that" are one filter; OR in capitals always splits. */
function orLine(s) {
  const any = (re) => {
    const parts = s.split(re).map(filter);
    return parts.length > 1 && parts.every(Boolean) ? { test: (t, e) => parts.some((p) => p.test(t, e)), state: parts.some((p) => p.state) } : null;
  };
  return any(/\s+OR\s+/) || filter(s) || any(/\s+or\s+/i);
}

const SORT = { due: 'due', date: 'due', priority: 'priority', state: 'state', status: 'state', note: 'note', file: 'note', filename: 'note', path: 'note', folder: 'note', text: 'text', name: 'text', description: 'text' };
const GROUP = { due: 'due', date: 'due', note: 'note', file: 'note', filename: 'note', path: 'note', folder: 'folder', priority: 'priority', state: 'state', status: 'state', tag: 'tag', tags: 'tag', heading: 'heading', section: 'heading' };
export const LIST_HELP = 'Lines can be: overdue, due today, due this week, due before 2026-12-31, no due date, tag #work, folder Projects, note Inbox, priority high, text milk, in progress, done, not …, … or …, sort by due, group by note, limit 20.';

/** Read a block's lines: { filters, sort: [[key, reverse]], group, limit, errors: [{ line, text, message }] }. */
export function parseTaskList(text) {
  const q = { filters: [], sort: [], group: null, limit: DEFAULT_LIMIT, errors: [] };
  let state = false;
  if (String(text).length > MAX_QUERY) { q.errors.push({ line: 1, text: '', message: 'This task list has too many lines.' }); return q; }
  String(text).split('\n').forEach((raw, i) => {
    const s = raw.trim();
    if (!s || /^#(\s|$)/.test(s)) return; // a "# comment"
    const err = (message) => q.errors.push({ line: i + 1, text: s, message });
    let m;
    if (/^#\S/.test(s)) return err(`For a tag, write: tag ${s}`);
    if ((m = /^sort\s+by\s+(.+)$/i.exec(s))) {
      for (const part of m[1].split(',')) {
        const p = /^(?:due\s+(date)|(\w+))(\s+(?:reverse|desc|descending))?$/i.exec(part.trim());
        const k = p && low(p[1] || p[2]);
        if (!k || !Object.hasOwn(SORT, k)) return err(`Can't sort by “${part.trim()}”: use due, priority, state, note or text (and reverse).`);
        q.sort.push([SORT[k], !!p[3]]);
      }
      return;
    }
    if ((m = /^group\s+by\s+(.+)$/i.exec(s))) {
      const k = low(m[1]).replace(/^due date$/, 'due');
      if (!Object.hasOwn(GROUP, k)) return err(`Can't group by “${m[1]}”: use due, note, folder, heading, priority, state or tag.`);
      if (q.group) return err('A list has one “group by” line.');
      q.group = GROUP[k];
      return;
    }
    if ((m = /^limit(?:\s+to)?\s+(\d+)(?:\s+tasks?)?$/i.exec(s))) {
      if (+m[1] < 1 || +m[1] > MAX_LIMIT) return err(`The limit is a number from 1 to ${MAX_LIMIT}.`);
      q.limit = +m[1];
      return;
    }
    const f = orLine(s);
    if (!f) return err(/^(due|done)\s/i.test(s) ? 'That isn\'t a date I know. Use today, tomorrow, this week, next week, this month, in 3 days, or a date like 2026-12-31, with before or after in front.' : 'That isn\'t a filter I know.');
    if (f.state) state = true;
    q.filters.push(f.test);
  });
  if (!state) q.filters.unshift(OPEN); // open tasks, unless a line says which states
  return q;
}

const text = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });
const CMP = {
  due: (a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0), // undated ones are put last below, either way round
  priority: (a, b) => prio(a.priority) - prio(b.priority),
  state: (a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state),
  note: (a, b) => text(a.path, b.path),
  text: (a, b) => text(a.title, b.title),
};

const DUE_GROUPS = ['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'No date'];
function groupsOf(t, by, env, syncTags) {
  if (by === 'due') {
    const d = t.due?.slice(0, 10);
    const i = !d ? 5 : d < env.today ? (OPEN(t) ? 0 : 4) : d === env.today ? 1 : d === addDays(env.today, 1) ? 2 : d <= addDays(env.today, 7) ? 3 : 4;
    return [[String(i), d && d < env.today && !OPEN(t) ? 'Earlier' : DUE_GROUPS[i]]];
  }
  if (by === 'priority') return [[String(prio(t.priority)), PRIO_NAME[prio(t.priority)]]];
  if (by === 'state') return [[String(STATE_ORDER.indexOf(t.state)), STATE_NAME[t.state]]];
  const named = (v, none) => (v ? [['0' + low(v), v]] : [['1', none]]); // the nameless group goes last
  if (by === 'note') return named(t.path.replace(/\.md$/i, ''));
  if (by === 'folder') return named(dir(t.path), 'No folder');
  if (by === 'heading') return named(t.section, 'No heading');
  const tags = t.tags.filter((x) => !syncTags.has(low(x)));
  return tags.length ? [...new Set(tags.map(low))].map((x) => ['0' + x, '#' + x]) : [['1', 'No tag']];
}

/**
 * The tasks a parsed query asks for. `tasks`: [{ path, line, title, due, priority, state, tags, section, recur, doneDate, … }],
 * `env`: { today, weekStart (0 Sunday … 6), syncTags (a Set: tags that only mean "sync this", left out of tag groups) }.
 * Returns { total, shown, groups: [{ name, tasks }] }; without a "group by", one group with no name.
 */
export function runTaskList(q, tasks, env) {
  const hits = tasks.filter((t) => q.filters.every((f) => f(t, env)));
  const keys = q.sort.length ? q.sort : [['due', false], ['priority', false]];
  hits.sort((a, b) => {
    for (const [k, rev] of keys) {
      if (k === 'due' && !a.due !== !b.due) return a.due ? -1 : 1;
      const c = k === 'due' && !a.due ? 0 : CMP[k](a, b);
      if (c) return rev ? -c : c;
    }
    return text(a.path, b.path) || a.line - b.line;
  });
  const shown = hits.slice(0, q.limit);
  if (!q.group) return { total: hits.length, shown: shown.length, groups: shown.length ? [{ name: '', tasks: shown }] : [] };
  const by = new Map();
  for (const t of shown) for (const [k, name] of groupsOf(t, q.group, env, env.syncTags || new Set())) {
    if (!by.has(k + '\0' + name)) by.set(k + '\0' + name, { k, name, tasks: [] });
    by.get(k + '\0' + name).tasks.push(t);
  }
  const groups = [...by.values()].sort((a, b) => text(a.k, b.k)).map(({ name, tasks: list }) => ({ name, tasks: list }));
  return { total: hits.length, shown: shown.length, groups };
}

/**
 * Which line of a note's current text is the listed task `t` ({ line, raw, blockId }), or -1: by its ^id,
 * else the very same line where it was, else the one place that line moved to.
 */
export function findTaskLine(content, t) {
  const lines = content.split('\n'), box = (l) => /\[[ xX/-]\]/.test(l || '');
  if (t.blockId) return lines.findIndex((l) => box(l) && l.trimEnd().endsWith('^' + t.blockId));
  if (lines[t.line] === t.raw) return t.line;
  const at = lines.flatMap((l, i) => (l === t.raw ? [i] : []));
  return at.length === 1 ? at[0] : -1;
}

/** Ready-made blocks for the ⋯ menu and the command palette. */
export const TASK_LIST_STARTERS = [
  { id: 'today', label: 'Today', sub: 'due today and overdue', lines: 'due today or earlier\ngroup by due' },
  { id: 'week', label: 'This week', sub: 'due this week and overdue', lines: 'overdue or due this week\ngroup by due' },
  { id: 'open', label: 'All open tasks', sub: 'grouped by note', lines: 'not done\ngroup by note' },
];
