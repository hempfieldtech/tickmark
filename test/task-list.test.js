// ```tasks blocks: reading the lines, and which tasks they pick, in which order and groups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaskList, runTaskList, findTaskLine, TASK_LIST_STARTERS } from '../public/shared/task-list-query.js';

const env = { today: '2026-12-15', weekStart: 1, syncTags: new Set(['task']) }; // a Tuesday
const T = (title, o = {}) => ({ title, path: 'Inbox.md', line: 0, due: null, doneDate: null, priority: 0, recur: null, tags: [], section: null, state: 'todo', ...o });
const tasks = [
  T('late', { due: '2026-12-10', tags: ['task'] }),
  T('monday', { due: '2026-12-14 09:00', priority: 9 }),
  T('now', { due: '2026-12-15', priority: 5, tags: ['Work', 'task'], path: 'Projects/Site.md', section: 'Next' }),
  T('tomorrow', { due: '2026-12-16', state: 'doing', path: 'Projects/Deep/Plan.md' }),
  T('sunday', { due: '2026-12-20', tags: ['work/client'] }),
  T('next week', { due: '2026-12-21', priority: 1, recur: 'FREQ=WEEKLY' }),
  T('january', { due: '2027-01-31' }),
  T('undated milk or eggs', { priority: 1, path: 'Groceries.md' }),
  T('finished', { state: 'done', due: '2026-12-01', doneDate: '2026-12-14' }),
  T('dropped', { state: 'cancelled' }),
];
const run = (q, e = {}) => {
  const p = parseTaskList(q);
  assert.deepEqual(p.errors, [], q);
  return runTaskList(p, tasks, { ...env, ...e });
};
const names = (q, e) => run(q, e).groups.flatMap((g) => g.tasks.map((t) => t.title));

test('task list: open tasks by default, soonest first, undated last', () => {
  assert.deepEqual(names(''), ['late', 'monday', 'now', 'tomorrow', 'sunday', 'next week', 'january', 'undated milk or eggs']);
});
test('task list: dates', () => {
  assert.deepEqual(names('overdue'), ['late', 'monday']);
  assert.deepEqual(names('due today'), ['now']);
  assert.deepEqual(names('due today or earlier'), ['late', 'monday', 'now']);
  assert.deepEqual(names('due on or before today'), ['late', 'monday', 'now']);
  assert.deepEqual(names('due this week'), ['monday', 'now', 'tomorrow', 'sunday']);
  assert.deepEqual(names('due this week', { weekStart: 0 }), ['monday', 'now', 'tomorrow']);
  assert.deepEqual(names('due next week'), ['next week']);
  assert.deepEqual(names('due before 2026-12-15'), ['late', 'monday']);
  assert.deepEqual(names('due after this week'), ['next week', 'january']);
  assert.deepEqual(names('due next month'), ['january']);
  assert.deepEqual(names('due in 1 day'), ['tomorrow']);
  assert.deepEqual(names('due in the next 5 days'), ['now', 'tomorrow', 'sunday']);
  assert.deepEqual(names('no due date'), ['undated milk or eggs']);
  assert.deepEqual(names('done this week'), ['finished']);
});
test('task list: tag, folder, note, heading, text, priority, repeating, state', () => {
  assert.deepEqual(names('tag #work'), ['now', 'sunday']);
  assert.deepEqual(names('tags include WORK\nfolder Projects'), ['now']);
  assert.deepEqual(names('folder projects'), ['now', 'tomorrow']);
  assert.deepEqual(names('folder Projects/Deep'), ['tomorrow']);
  assert.deepEqual(names('note "groceries"'), ['undated milk or eggs']);
  assert.deepEqual(names('heading next'), ['now']);
  assert.deepEqual(names('text milk or eggs'), ['undated milk or eggs']);
  assert.deepEqual(names('priority high'), ['next week', 'undated milk or eggs']);
  assert.deepEqual(names('priority is above none'), ['now', 'next week', 'undated milk or eggs']);
  assert.deepEqual(names('priority below none'), ['monday']);
  assert.deepEqual(names('is recurring'), ['next week']);
  assert.deepEqual(names('in progress'), ['tomorrow']);
  assert.deepEqual(names('status is cancelled'), ['dropped']);
  assert.equal(run('any state').total, tasks.length);
});
test('task list: or, not, comments', () => {
  assert.deepEqual(names('overdue or tag #work'), ['late', 'monday', 'now', 'sunday']);
  assert.deepEqual(names('(overdue) OR (text milk)'), ['late', 'monday', 'undated milk or eggs']);
  assert.deepEqual(names('# just mine\noverdue\nnot text monday'), ['late']);
  assert.deepEqual(names('done or cancelled'), ['finished', 'dropped']);
  assert.ok(!names('not done').includes('dropped'));
});
test('task list: sort, limit and group', () => {
  assert.deepEqual(names('sort by text\nlimit 2'), ['january', 'late']);
  assert.equal(run('limit 2').total, 8);
  assert.deepEqual(names('sort by due reverse').at(-1), 'undated milk or eggs', 'undated stays last');
  assert.deepEqual(names('sort by priority, due').slice(0, 3), ['next week', 'undated milk or eggs', 'now']);
  assert.deepEqual(run('group by due').groups.map((g) => [g.name, g.tasks.length]),
    [['Overdue', 2], ['Today', 1], ['Tomorrow', 1], ['Next 7 days', 2], ['Later', 1], ['No date', 1]]);
  assert.deepEqual(run('group by note').groups.map((g) => g.name), ['Groceries', 'Inbox', 'Projects/Deep/Plan', 'Projects/Site']);
  assert.deepEqual(run('group by tag').groups.map((g) => g.name), ['#work', '#work/client', 'No tag'], 'the sync tag is no group');
});
test('task list: a line it can\'t read says so', () => {
  const bad = (q) => parseTaskList(q).errors;
  assert.deepEqual(bad('overdue\nfrobnicate').map((e) => [e.line, e.text]), [[2, 'frobnicate']]);
  assert.match(bad('#work')[0].message, /tag #work/);
  assert.match(bad('due whenever')[0].message, /date/);
  assert.match(bad('due 2026-02-30')[0].message, /date/);
  for (const q of ['sort by size', 'group by size', 'group by due\ngroup by note', 'limit 0', 'limit 9999', 'constructor', 'priority constructor', 'x'.repeat(5000)]) assert.equal(bad(q).length, 1, q.slice(0, 30));
});
test('task list: the starters read without errors', () => {
  for (const s of TASK_LIST_STARTERS) assert.deepEqual(parseTaskList(s.lines).errors, []);
});
test('findTaskLine: by id, in place, moved, or not at all', () => {
  const text = '# A\n- [ ] one\n- [ ] two\n- [ ] two\n- [x] three #task ^abc';
  assert.equal(findTaskLine(text, { line: 1, raw: '- [ ] one' }), 1);
  assert.equal(findTaskLine(text, { line: 0, raw: '- [ ] one' }), 1);
  assert.equal(findTaskLine(text, { line: 1, raw: '- [ ] two' }), -1, 'two alike, neither where it was');
  assert.equal(findTaskLine(text, { line: 0, raw: 'x', blockId: 'abc' }), 4);
  assert.equal(findTaskLine(text, { line: 1, raw: '- [ ] gone' }), -1);
});
