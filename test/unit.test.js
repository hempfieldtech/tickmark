import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTasks, buildTaskLine, taskModel, toggleLine, checkboxLines, itemNotes, notesLines, normNotes, modelsEqual, escapeNotes, unescapeNotes } from '../public/shared/tasks.js';
import { buildTodo, todoModel, findTodo, parseICS, joinDescription } from '../server/ical.js';
import { merge3, hasConflictMarkers } from '../server/merge.js';
import { updateCheck, cmpVersions, latestTag } from '../server/update-check.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const opts = { itemTags: ['task'], sectionTags: ['sync'] };

test('per-item tag, metadata and block id', () => {
  const [t] = parseTasks('- [ ] Call #work dentist #task ⏫ 📅 2026-11-25 ^tabc123', opts);
  assert.equal(t.synced, true);
  assert.equal(t.title, 'Call #work dentist');
  assert.equal(t.due, '2026-11-25');
  assert.equal(t.priority, 1);
  assert.equal(t.blockId, 'tabc123');
  assert.equal(buildTaskLine(t, taskModel(t)), '- [ ] Call #work dentist #task ⏫ 📅 2026-11-25 ^tabc123');
});

test('section tags scope to the heading and its children', () => {
  const md = `# Home
- [ ] not synced
## Groceries #sync
- [ ] milk
### Dairy
- [x] cheese
## Other
- [ ] nope
\`\`\`
- [ ] in code #task
\`\`\``;
  const ts = parseTasks(md, opts);
  assert.deepEqual(ts.map((t) => [t.title, t.synced]), [['not synced', false], ['milk', true], ['cheese', true], ['nope', false]]);
});

test('frontmatter tag syncs the whole note', () => {
  const ts = parseTasks('---\ntags: [sync, x]\n---\n- [ ] a\n', opts);
  assert.equal(ts[0].synced, true);
});

test('due date with time; toggle stamps completion before block id', () => {
  const [t] = parseTasks('- [ ] meet due:2026-12-01 14:30 #task', opts);
  assert.equal(t.due, '2026-12-01 14:30');
  const toggled = toggleLine('- [ ] x #task ^tq', 0);
  assert.match(toggled, /^- \[x\] x #task ✅ \d{4}-\d\d-\d\d \^tq$/);
  assert.equal(toggleLine(toggled, 0), '- [ ] x #task ^tq');
});

test('checkbox lines include blockquotes and skip fences', () => {
  assert.deepEqual(checkboxLines('- [ ] a\n```\n- [ ] b\n```\n> - [x] c\n1. [ ] d'), [0, 4, 5]);
});

test('ical round trip preserves foreign properties', () => {
  const ics = buildTodo({ uid: 'u1', model: { title: 'A, b; c', done: false, due: '2026-11-25', priority: 5 }, tickmarkId: 't1' });
  const withAlarm = ics.replace('END:VTODO', 'X-FOO:bar\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VTODO');
  const next = buildTodo({ existing: withAlarm, uid: 'u1', model: { title: 'A, b; c', done: true, due: '2026-11-25 09:00', priority: 5 } });
  const info = todoModel(findTodo(parseICS(next)));
  assert.deepEqual(info.model, { title: 'A, b; c', done: true, status: null, due: '2026-11-25 09:00', priority: 5, recur: null, notes: '' });
  assert.equal(info.tickmarkId, 't1');
  assert.match(next, /X-FOO:bar/);
  assert.match(next, /BEGIN:VALARM/);
});

test('merge3: edits to the same items merge by block id (state on one side, words on the other)', () => {
  const lines = (...x) => x.join('\n');
  const P = '- [x] Earlier #task ✅ 2026-11-29 ^p1';
  const base = lines('# Inbox', P, '- [/] Toggle #task ^i1', '- [/] Events #task ^i2', '', '## Complete');
  // Here: the words of one item changed and a new item added. On disk: one item ticked, a note added under the other.
  const ours = lines('# Inbox', P, '- [/] Toggle #task ^i1', '- [/] Events, stored in a db #task ^i2', '- [ ] New question #task', '', '## Complete');
  const disk = lines('# Inbox', P, '- [x] Toggle #task ✅ 2026-11-29 ^i1', '- [/] Events #task ^i2', '    - Note: a reply', '', '## Complete');
  const r = merge3(base, ours, disk);
  assert.equal(r.conflicts, 0);
  assert.equal(r.text, lines('# Inbox', P, '- [x] Toggle #task ✅ 2026-11-29 ^i1', '- [/] Events, stored in a db #task ^i2', '    - Note: a reply', '- [ ] New question #task', '', '## Complete'),
    'the note stays under its item, the new item after it');
  // The same item's words AND state changed on one side, its state on the other: both sides changed the state.
  const both = merge3(lines('- [ ] A #task ^a', '- [ ] B #task ^b'), lines('- [x] A2 #task ✅ 2026-11-29 ^a', '- [ ] B #task ^b'), lines('- [-] A #task ❌ 2026-11-29 ^a', '- [x] B #task ^b'));
  assert.equal(both.conflicts, 1, 'a real clash still gets markers');
  // Deleted on one side, edited on the other: a clash too.
  assert.equal(merge3(lines('- [ ] A #task ^a', '- [ ] B #task ^b'), lines('- [ ] B #task ^b'), lines('- [ ] A changed #task ^a', '- [x] B #task ^b')).conflicts, 1);
  // Moved on one side: no id merging (order would be a guess).
  assert.equal(merge3(lines('- [ ] A #task ^a', '- [ ] B #task ^b'), lines('- [ ] B2 #task ^b', '- [ ] A #task ^a'), lines('- [x] A #task ^a', '- [x] B #task ^b')).conflicts, 1);
  assert.ok(hasConflictMarkers(both.text));
  assert.ok(!hasConflictMarkers(r.text));
  assert.ok(!hasConflictMarkers('a\n=======\nb'), 'a lone ruler line is not a conflict');
});

test('merge3 combines non-overlapping edits', () => {
  const base = 'a\nb\nc\nd';
  assert.equal(merge3(base, 'a\nB\nc\nd', 'a\nb\nc\nD').text, 'a\nB\nc\nD');
  assert.equal(merge3(base, 'x\na\nb\nc\nd', 'a\nb\nc\nd\ny').text, 'x\na\nb\nc\nd\ny');
  assert.equal(merge3(base, 'a\nX\nc\nd', 'a\nY\nc\nd').conflicts, 1);
});

test('items route to one account: item tag first, then innermost section, then frontmatter', async () => {
  const { accountFor } = await import('../server/sync.js');
  const A = { id: 'home', itemTags: ['task'], sectionTags: ['sync'] };
  const B = { id: 'work', itemTags: ['work'], sectionTags: ['job'] };
  const opts = { itemTags: ['task', 'work'], sectionTags: ['sync', 'job'] };
  const md = `---
tags: [sync]
---
- [ ] Note-wide
# Office #job
- [ ] Under job
- [ ] Personal errand #Task
## Nested #sync
- [ ] Inner heading wins
`;
  const route = Object.fromEntries(parseTasks(md, opts).map((t) => [t.title, accountFor(t, [A, B])?.id]));
  assert.deepEqual(route, { 'Note-wide': 'home', 'Under job': 'work', 'Personal errand': 'home', 'Inner heading wins': 'home' });
});

test('settings reject ambiguous accounts and migrate the old single-account format', async () => {
  const { Config } = await import('../server/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-cfg-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ caldav: { url: 'https://d/', username: 'u', password: 'p', calendarUrl: 'https://d/c/', calendarName: 'Tasks' }, itemTags: ['todo'], sectionTags: ['sync'], inboxFile: 'In.md' }));
  const c = new Config(dir);
  assert.deepEqual(c.get().accounts.map((a) => [a.id, a.name, a.itemTags, a.inboxFile, a.password]), [['a1', 'Tasks', ['todo'], 'In.md', 'p']]);
  assert.equal(c.public().accounts[0].password, undefined);
  const keep = { id: 'a1', password: '' };
  assert.throws(() => c.update({ accounts: [keep, { name: 'W', itemTags: 'todo' }] }), /#todo is used by both/);
  assert.throws(() => c.update({ accounts: [keep, { name: 'W', itemTags: 'w', calendarUrl: 'https://d/c' }] }), /same task list/);
  assert.throws(() => c.update({ accounts: [keep, { name: 'W' }] }), /needs at least one tag/);
  c.update({ accounts: [keep, { name: 'Work', itemTags: '#Work, job' }] });
  assert.equal(c.get().accounts[0].password, 'p', 'blank password keeps the saved one');
  assert.deepEqual(c.get().accounts[1].itemTags, ['work', 'job']);
  assert.equal(c.get().accounts[1].inboxFile, 'Inbox (Work).md');
});

test('recurrence rules: text ⇄ RRULE', async () => {
  const { parseRecurrence: P, describeRecurrence: D } = await import('../public/shared/recur.js');
  const cases = {
    'every day': 'FREQ=DAILY', 'every 3 days': 'FREQ=DAILY;INTERVAL=3', 'every other week': 'FREQ=WEEKLY;INTERVAL=2',
    'every weekday': 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'every Friday and Monday': 'FREQ=WEEKLY;BYDAY=MO,FR',
    'every month on the 1st and 15th': 'FREQ=MONTHLY;BYMONTHDAY=1,15', 'every month on the last day': 'FREQ=MONTHLY;BYMONTHDAY=-1',
    'every month on the last Friday': 'FREQ=MONTHLY;BYDAY=-1FR', 'every year on March 3': 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=3',
    'every week until 2027-06-01': 'FREQ=WEEKLY;UNTIL=20270601', 'every 2 days when done': 'FREQ=DAILY;INTERVAL=2;X-WHEN=DONE',
    'RRULE:FREQ=weekly;byday=FR,MO;interval=1': 'FREQ=WEEKLY;BYDAY=MO,FR',
  };
  for (const [text, rule] of Object.entries(cases)) assert.equal(P(text), rule, text);
  for (const bad of ['every fortnight', 'daily', 'every month on the 32nd', '']) assert.equal(P(bad), null, bad);
  // Every rule reads back as text that parses to the same rule.
  for (const rule of Object.values(cases)) assert.equal(P(D(rule)), rule, D(rule));
  assert.equal(D('FREQ=WEEKLY;COUNT=3'), 'FREQ=WEEKLY;COUNT=3', 'no phrase → raw rule');
});

test('recurrence: next occurrence', async () => {
  const { nextOccurrence } = await import('../public/shared/recur.js');
  const next = (rule, due, doneDate) => nextOccurrence(rule, { due, doneDate, today: '2026-11-21' })?.due ?? null;
  assert.equal(next('FREQ=DAILY;INTERVAL=3', '2026-11-21 10:30'), '2026-11-24 10:30');
  assert.equal(next('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '2026-11-20'), '2026-11-23'); // Fri → Mon
  assert.equal(next('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', '2026-11-27'), '2026-12-07');
  assert.equal(next('FREQ=MONTHLY', '2027-01-31'), '2027-02-28');
  assert.equal(next('FREQ=MONTHLY;BYDAY=-1FR', '2026-11-27'), '2026-12-25');
  assert.equal(next('FREQ=MONTHLY;BYDAY=2TU', '2026-11-10'), '2026-12-08');
  assert.equal(next('FREQ=YEARLY', '2028-02-29'), '2029-02-28');
  assert.equal(next('FREQ=DAILY;INTERVAL=2;X-WHEN=DONE', '2026-11-10', '2026-11-21'), '2026-11-23');
  assert.equal(next('FREQ=WEEKLY', null, '2026-11-21'), '2026-11-28');
  assert.equal(next('FREQ=WEEKLY;UNTIL=20261125', '2026-11-21'), null);
  assert.deepEqual(nextOccurrence('FREQ=WEEKLY;COUNT=2', { due: '2026-11-21', today: '2026-11-21' }), { due: '2026-11-28', rule: 'FREQ=WEEKLY;COUNT=1' });
  assert.equal(next('FREQ=WEEKLY;COUNT=1', '2026-11-21'), null);
  assert.equal(next('FREQ=YEARLY;BYWEEKNO=20', '2026-11-02'), null, "can't compute → stop, never guess");
  assert.equal(next('FREQ=YEARLY;X-WHEN=DONE', '2026-03-03', '2026-06-20'), '2027-06-03', 'when done: its month is the one it was done in');
});

test('recurrence: places in the month and year, in words and as RRULEs', async () => {
  const { parseRecurrence: P, describeRecurrence: D, normalizeRRule: N } = await import('../public/shared/recur.js');
  // [what you type, the rule, the words Tickmark writes]
  const cases = [
    ['every month on the last friday of the month', 'FREQ=MONTHLY;BYDAY=-1FR', 'every month on the last Friday'],
    ['every last Friday', 'FREQ=MONTHLY;BYDAY=-1FR', 'every month on the last Friday'],
    ['every last Friday of the month', 'FREQ=MONTHLY;BYDAY=-1FR', 'every month on the last Friday'],
    // "Every second Tuesday" is every other one; the 2nd of the month says so.
    ['every second Tuesday', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', 'every 2 weeks on Tuesday'],
    ['every other Tuesday', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', 'every 2 weeks on Tuesday'],
    ['every 2nd Tuesday', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', 'every 2 weeks on Tuesday'],
    ['every 2nd Tuesday and Thursday', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', 'every 2 weeks on Tuesday, Thursday'],
    ['every third week', 'FREQ=WEEKLY;INTERVAL=3', 'every 3 weeks'],
    ['every 2nd day', 'FREQ=DAILY;INTERVAL=2', 'every 2 days'],
    ['every second Tuesday of the month', 'FREQ=MONTHLY;BYDAY=2TU', 'every month on the 2nd Tuesday'],
    ['every month on the second tuesday', 'FREQ=MONTHLY;BYDAY=2TU', 'every month on the 2nd Tuesday'],
    ['every 1st and 3rd Monday', 'FREQ=MONTHLY;BYDAY=1MO,3MO', 'every month on the 1st and 3rd Monday'],
    ['every month on the 1st and last Monday', 'FREQ=MONTHLY;BYDAY=-1MO,1MO', 'every month on the 1st and last Monday'],
    ['every month on the 1st Monday and the 3rd Friday', 'FREQ=MONTHLY;BYDAY=1MO,3FR', 'every month on the 1st Monday and 3rd Friday'],
    ['every 3 months on the first Monday', 'FREQ=MONTHLY;INTERVAL=3;BYDAY=1MO', 'every 3 months on the 1st Monday'],
    ['every month on the last weekday', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'every month on the last weekday'],
    ['every first weekday of the month', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1', 'every month on the 1st weekday'],
    ['every month on the first weekend day', 'FREQ=MONTHLY;BYDAY=SA,SU;BYSETPOS=1', 'every month on the 1st weekend day'],
    ['every month on the 15th and last day', 'FREQ=MONTHLY;BYMONTHDAY=-1,15', 'every month on the 15th and last day'],
    ['every month on the second to last day', 'FREQ=MONTHLY;BYMONTHDAY=-2', 'every month on the 2nd-to-last day'],
    ['every 15th of the month', 'FREQ=MONTHLY;BYMONTHDAY=15', 'every month on the 15th'],
    ['every year on the 4th Thursday of November', 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', 'every year on the 4th Thursday of November'],
    ['every last Monday of May', 'FREQ=YEARLY;BYMONTH=5;BYDAY=-1MO', 'every year on the last Monday of May'],
    ['every year on the last weekday of December', 'FREQ=YEARLY;BYMONTH=12;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'every year on the last weekday of December'],
    ['every year on the 1st of March and September', 'FREQ=YEARLY;BYMONTH=3,9;BYMONTHDAY=1', 'every year on the 1st of March and September'],
    ['every 2 years on the last Friday of the year', 'FREQ=YEARLY;INTERVAL=2;BYDAY=-1FR', 'every 2 years on the last Friday of the year'],
    ['every year on 3 march', 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=3', 'every year on March 3'],
    ['every month on the last weekday until 2027-06-01', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;UNTIL=20270601', 'every month on the last weekday until 2027-06-01'],
  ];
  for (const [text, rule, words] of cases) {
    assert.equal(P(text), rule, text);
    assert.equal(D(rule), words, rule);
    assert.equal(P(words), rule, words);
  }
  for (const bad of ['every month on the 6th Monday', 'every first day', 'every month on the 1st weekday and 2nd Monday', 'every year on the last weekday of March and June',
    'every month on monday', 'every year on the 4th Thursday', 'every month on the 0th', 'every last', 'every 2nd weekday']) assert.equal(P(bad), null, bad);
  // Other apps' spellings of the same rule come out as the one Tickmark has words for.
  assert.equal(N('FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1'), 'FREQ=MONTHLY;BYDAY=-1FR');
  assert.equal(N('FREQ=MONTHLY;BYDAY=+2TU;WKST=SU'), 'FREQ=MONTHLY;BYDAY=2TU');
  assert.equal(N('FREQ=MONTHLY;BYSETPOS=-1;BYDAY=SU,MO,TU,WE,TH,FR,SA'), 'FREQ=MONTHLY;BYMONTHDAY=-1');
  assert.equal(N('FREQ=YEARLY;BYMONTH=11;BYDAY=TH;BYSETPOS=4'), 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH');
  // A rule with no words stays the rule, whatever it is (a week starting on Sunday matters here).
  for (const raw of ['FREQ=MONTHLY;BYMONTHDAY=13;BYDAY=FR', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU', 'FREQ=YEARLY;BYDAY=MO;BYWEEKNO=20', 'FREQ=YEARLY;BYYEARDAY=100',
    'FREQ=MONTHLY;BYMONTH=1,6;BYMONTHDAY=1', 'FREQ=DAILY;BYMONTH=1', 'FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=2', 'FREQ=WEEKLY;BYDAY=MO,WE;BYSETPOS=1', 'FREQ=YEARLY;BYMONTH=3,6;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1']) {
    assert.equal(D(raw), raw);
    assert.equal(P(D(raw)), raw);
  }
});

test('recurrence: next dates of places in the month, and combined parts', async () => {
  const { nextOccurrence, fallsOn, canCompute, monthlyChoices, describeRecurrence } = await import('../public/shared/recur.js');
  const run = (rule, due, n) => { const out = []; for (let i = 0; i < n; i++) { due = nextOccurrence(rule, { due, today: '2026-01-01' })?.due; out.push(due); } return out; };
  const WK = 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1';
  assert.deepEqual(run(WK, '2026-12-31', 3), ['2027-01-29', '2027-02-26', '2027-03-31'], 'last weekday');
  assert.deepEqual(run('FREQ=MONTHLY;BYDAY=1MO,3MO', '2026-12-07', 3), ['2026-12-21', '2027-01-04', '2027-01-18']);
  assert.deepEqual(run('FREQ=MONTHLY;BYDAY=5FR', '2026-10-30', 2), ['2027-01-29', '2027-04-30'], 'months without a 5th Friday are passed over');
  assert.deepEqual(run('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '2026-11-26', 2), ['2027-11-25', '2028-11-23']);
  assert.deepEqual(run('FREQ=YEARLY;BYDAY=-1FR', '2026-12-25', 2), ['2027-12-31', '2028-12-29']);
  assert.deepEqual(run('FREQ=MONTHLY;BYMONTHDAY=13;BYDAY=FR', '2026-11-13', 1), ['2027-08-13'], 'Friday the 13th');
  assert.deepEqual(run('FREQ=DAILY;BYMONTH=1', '2027-01-31', 1), ['2028-01-01'], 'every day in January');
  assert.deepEqual(run('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU', '2026-12-13', 2), ['2026-12-14', '2026-12-27'], 'a week that starts on Sunday');
  assert.deepEqual(run('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU', '2026-12-13', 2), ['2026-12-21', '2026-12-27'], 'and one that starts on Monday');
  assert.equal(nextOccurrence(WK, { due: '2026-10-30', today: '2026-12-15' }).due, '2026-12-31', 'overdue: on past today');
  for (const bad of ['FREQ=DAILY;INTERVAL=0', 'FREQ=MONTHLY;BYDAY=XX', 'FREQ=MONTHLY;BYSETPOS=1', 'FREQ=MONTHLY;BYMONTHDAY=x', 'FREQ=YEARLY;BYMONTH=13', 'FREQ=HOURLY', 'FREQ=YEARLY;BYWEEKNO=1']) {
    assert.equal(canCompute(bad), false, bad);
    assert.equal(nextOccurrence(bad, { due: '2026-12-01', today: '2026-12-01' }), null, bad);
  }
  assert.equal(nextOccurrence('FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31', { due: '2026-02-01', today: '2026-02-01' }), null, 'a date that never comes');
  assert.equal(fallsOn(WK, '2026-12-31', '2027-01-29'), true);
  assert.equal(fallsOn(WK, '2026-12-31', '2027-01-31'), false);
  // What the Repeats menus offer for a date: the words are the ones the rule is written in.
  assert.deepEqual(monthlyChoices('2026-12-25').map((c) => c.value), ['every month on the 4th Friday', 'every month on the last Friday', 'every month on the last weekday', 'every month on the last day']);
  assert.deepEqual(monthlyChoices('2026-12-30').map((c) => c.label), ['Every month on the last Wednesday', 'Every month on the last weekday', 'Every month on the last day']);
  assert.equal(monthlyChoices('').length, 2);
});

test('recurrence: an overdue task done late lands on its first date after today', async () => {
  const { nextOccurrence } = await import('../public/shared/recur.js');
  const { toggleLine: tl } = await import('../public/shared/tasks.js');
  const T = '2026-12-06'; // a Sunday
  const next = (rule, due, o = {}) => nextOccurrence(rule, { due, doneDate: T, today: T, ...o })?.due ?? null;
  assert.equal(next('FREQ=DAILY', '2026-12-03'), '2026-12-07', 'three days late: tomorrow, not the 4th');
  assert.equal(next('FREQ=DAILY', '2026-12-03 15:30'), '2026-12-07 15:30', 'keeps its time');
  assert.equal(next('FREQ=DAILY;INTERVAL=2', '2026-12-01'), '2026-12-07', 'stays on its every-other-day rhythm');
  assert.equal(next('FREQ=WEEKLY;BYDAY=MO', '2026-11-23'), '2026-12-07', 'two weeks late: the coming Monday');
  assert.equal(next('FREQ=MONTHLY;BYMONTHDAY=31', '2026-10-31'), '2026-12-31');
  assert.equal(next('FREQ=DAILY', '2026-12-06'), '2026-12-07', 'due today: one step, as before');
  assert.equal(next('FREQ=WEEKLY', '2026-12-10'), '2026-12-17', 'done early: one step from the due date');
  assert.equal(next('FREQ=DAILY;INTERVAL=2;X-WHEN=DONE', '2026-12-01'), '2026-12-08', 'when done counts from the tick');
  assert.equal(next('FREQ=DAILY', '2026-12-03', { stepOnce: true }), '2026-12-04', 'stepOnce keeps the old single step');
  assert.equal(next('FREQ=WEEKLY;UNTIL=20261205', '2026-11-23'), null, 'the jump past the end ends the series');
  assert.deepEqual(nextOccurrence('FREQ=DAILY;COUNT=5', { due: '2026-12-01', today: T }), { due: '2026-12-07', rule: 'FREQ=DAILY;COUNT=4' }, 'one completion counts once');
  assert.equal(tl('- [ ] Run 🔁 every day 📅 2026-12-03 ^r', 0, { today: T }), '- [ ] Run 🔁 every day 📅 2026-12-07 ^r');
});

test('checking a recurring item just moves its date on, in place', async () => {
  const { changeItem } = await import('../public/shared/tasks.js');
  const text = '- [ ] Water plants #task 🔁 every week 📅 2026-11-24 ^tabc1234\n  - [ ] sub';
  const out = toggleLine(text, 0, { today: '2026-11-24' }).split('\n');
  assert.deepEqual(out, ['- [ ] Water plants #task 🔁 every week 📅 2026-12-01 ^tabc1234', '  - [ ] sub'], 'no completed copy');
  const note = '## Chores\n- [ ] Bins 🔁 every week 📅 2026-11-24\n- [ ] Dust\n';
  assert.equal(changeItem(note, 1, null, { today: '2026-11-24' }).text, '## Chores\n- [ ] Bins 🔁 every week 📅 2026-12-01\n- [ ] Dust\n', 'not filed under Complete');
  assert.match(changeItem('- [ ] Last 🔁 every week until 2026-11-25 📅 2026-11-24\n', 0).text, /^## Complete\n- \[x\] Last .*✅/, 'the last one completes');
  const [t] = parseTasks('- [ ] Odd 🔁 every fortnight #task', opts);
  assert.equal(t.title, 'Odd 🔁 every fortnight', 'unknown rules stay in the text');
  assert.equal(t.recur, null);
});

test('settings encryption: round trip, wrong secret, rotation, binding to the user', async () => {
  const { SettingsCipher } = await import('../server/secrets.js');
  const a = new SettingsCipher({ current: 'secret-one' });
  const blob = a.seal([{ url: 'https://dav.example/', password: 'p' }], 'tickmark:accounts:alex');
  assert.doesNotMatch(JSON.stringify(blob), /dav\.example|password/);
  assert.deepEqual(a.open(blob, 'tickmark:accounts:alex'), { value: [{ url: 'https://dav.example/', password: 'p' }], stale: false });
  assert.throws(() => a.open(blob, 'tickmark:accounts:bob'), /different OIDC client secret/, "can't be moved to another user");
  assert.throws(() => new SettingsCipher({ current: 'secret-two' }).open(blob, 'tickmark:accounts:alex'), /TICKMARK_OIDC_PREVIOUS_CLIENT_SECRET/);
  assert.throws(() => new SettingsCipher().open(blob, 'tickmark:accounts:alex'), /TICKMARK_OIDC_CLIENT_SECRET is not set/);
  const rotated = new SettingsCipher({ current: 'secret-two', readable: ['secret-one'] }).open(blob, 'tickmark:accounts:alex');
  assert.equal(rotated.stale, true);
});

test('config.json keeps CalDAV accounts encrypted when a cipher is on', async () => {
  const { Config } = await import('../server/config.js');
  const { SettingsCipher } = await import('../server/secrets.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-enc-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ accounts: [{ id: 'a1', name: 'Home', url: 'https://dav.example/', username: 'alex', password: 'pw', calendarUrl: 'https://dav.example/alex/tasks/', itemTags: ['task'] }], clientSyncMinutes: 7 }));
  const on = new SettingsCipher({ current: 's3cret' });
  const c = new Config(dir, { cipher: on, owner: 'alex' });
  const raw = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, /dav\.example|alex|"pw"|Home/, 'existing plain settings are encrypted on load');
  assert.equal(JSON.parse(raw).clientSyncMinutes, 7, 'non-sensitive settings stay readable');
  assert.equal(c.get().accounts[0].password, 'pw');
  assert.equal(c.public().encrypted, true);
  c.update({ accounts: [{ id: 'a1', password: '' }, { name: 'Work', url: 'https://work.example/', itemTags: 'work', calendarUrl: 'https://work.example/c/' }] });
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /work\.example/);
  assert.equal(new Config(dir, { cipher: on, owner: 'alex' }).get().accounts[1].name, 'Work');
  // SSO turned off, secret still known: settings are decrypted back to plain JSON.
  new Config(dir, { cipher: new SettingsCipher({ readable: ['s3cret'] }), owner: 'alex' });
  assert.match(fs.readFileSync(file, 'utf8'), /work\.example/);
});

test('a restored line goes at the end of its heading\'s own content', async () => {
  const { insertInSection } = await import('../public/shared/tasks.js');
  const lines = ['# Home', '', '## Groceries #sync', '- [ ] Eggs', '', '### Dairy', '- [ ] Butter', '', '## Chores', '- [ ] Vacuum', ''];
  assert.deepEqual(insertInSection(lines, 'Groceries', '- [ ] Milk').slice(2, 8),
    ['## Groceries #sync', '- [ ] Eggs', '- [ ] Milk', '', '### Dairy', '- [ ] Butter'], 'before its subsections');
  assert.deepEqual(insertInSection(['# Page', '- [ ] a', '', '## New', '- [ ] b'], 'Page', '- [ ] c'),
    ['# Page', '- [ ] a', '- [ ] c', '', '## New', '- [ ] b'], 'under the title, not the last ## of the note');
  assert.deepEqual(insertInSection(['## A', '---', '- [ ] a', '', '---', '', '## B'], 'A', '- [ ] c'),
    ['## A', '---', '- [ ] a', '- [ ] c', '', '---', '', '## B'], 'above a closing divider, below one under the heading');
  assert.deepEqual(insertInSection(['## A', '---', '', '## B'], 'A', '- [ ] c'), ['## A', '---', '- [ ] c', '', '## B']);
  assert.deepEqual(insertInSection(lines, 'Chores', '- [ ] Dust').slice(-3), ['- [ ] Vacuum', '- [ ] Dust', '']);
  assert.equal(insertInSection(lines, 'Garden', '- [ ] Mow'), null);
  assert.ok(insertInSection(['# Home', '### groceries', '- [ ] Eggs'], 'Groceries', 'x'), 'level and case don\'t matter');
  assert.ok(insertInSection(['## **Groceries** #sync', '- [ ] Eggs'], 'Groceries', 'x'), 'nor formatting');
  assert.equal(insertInSection(['```', '## Groceries', '```'], 'Groceries', 'x'), null, 'headings in code blocks don’t count');
});

test('older index databases gain the section columns', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { Index } = await import('../server/db.js');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-db-')), 'index.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE sync_states (account TEXT, block_id TEXT, uid TEXT, href TEXT, etag TEXT, base TEXT, path TEXT, PRIMARY KEY (account, block_id));
    CREATE TABLE deleted_tasks (id INTEGER PRIMARY KEY, account TEXT, block_id TEXT, title TEXT, model TEXT, line TEXT, path TEXT, ics TEXT, href TEXT, source TEXT, deleted_at TEXT);
    INSERT INTO sync_states VALUES ('a1', 't1', 'u1', 'x.ics', null, '{}', 'A.md');`);
  old.close();
  const ix = new Index(file);
  assert.equal(ix.getStates('a1')[0].section, null);
  ix.putState('a1', { block_id: 't2', uid: 'u2', href: 'y.ics', base: {}, path: 'A.md', section: 'Groceries' });
  assert.equal(ix.getStates('a1').find((x) => x.block_id === 't2').section, 'Groceries');
});

test('word count ignores markdown syntax and task metadata', async () => {
  const { countWords } = await import('../public/shared/words.js');
  const c = (s) => countWords(s);
  assert.equal(c(''), 0);
  assert.equal(c('# Heading here'), 2);
  assert.equal(c('**bold** and _italic_ and ~~gone~~ and ==hi== and `code`'), 9);
  assert.equal(c('1. first\n2) second\n- third\n* [ ] fourth\n- [x] fifth'), 5);
  assert.equal(c('> quoted text\n> > nested'), 3);
  assert.equal(c('[link text](https://example.com/a/b) ![alt words](img/pic.png)'), 4);
  assert.equal(c('See [[Some Note]] and [[Other#Heading|alias]]'), 5);
  assert.equal(c('---\ntitle: Hello world\ntags: [a, b]\n---\nBody only'), 2);
  assert.equal(c('```js\nconst x = 1;\n```\nafter'), 4);
  assert.equal(c('| a | b |\n|---|:---:|\n| c | d |'), 4);
  assert.equal(c('***\n---\n\nText\n===='), 1);
  assert.equal(c('- [ ] Call dentist #task ⏫ 📅 2026-11-25 14:30 🔁 every week ✅ 2026-11-20 ^tabc123'), 3);
  assert.equal(c('snake_case word and a - dash'), 5);
  assert.equal(c('<span class="x">inside</span> <!-- hidden note -->'), 1);
  assert.equal(c('[ref]: https://example.com\nUse [it][ref]'), 2);
});

test('character count uses the same syntax stripping', async () => {
  const { textStats } = await import('../public/shared/words.js');
  assert.deepEqual(textStats(''), { words: 0, chars: 0 });
  assert.deepEqual(textStats('# Hi there'), { words: 2, chars: 8 });
  assert.deepEqual(textStats('**bold** [link](https://example.com)'), { words: 2, chars: 9 });
  assert.deepEqual(textStats('- [ ] Buy milk #task 📅 2026-11-25\n- [x] Café'), { words: 4, chars: 17 });
  assert.deepEqual(textStats('one - two'), { words: 2, chars: 7 });
});

test('renaming a note rewrites [[links]] to it', async () => {
  const { rewriteLinks, movedNotes } = await import('../server/links.js');
  const before = ['Ideas.md', 'Work/Plan.md', 'Home/Plan.md', 'Index.md'];
  const move = (from, to) => {
    const moved = movedNotes(from, to, before);
    return (text) => rewriteLinks(text, moved, before, before.map((p) => moved.get(p) || p));
  };
  const r = move('Ideas.md', 'Projects/Someday.md');
  assert.equal(r('See [[Ideas]], [[ideas#Later|my list]] and ![[Ideas.md]].'),
    'See [[Someday]], [[Someday#Later|my list]] and ![[Someday.md]].', 'by name stays by name; fragment, alias, .md kept');
  assert.equal(r('`[[Ideas]]` and\n```\n[[Ideas]]\n```\n'), null, 'code is left alone');
  assert.equal(r('[[Plan]] [[Other]]'), null, 'unrelated links untouched');
  assert.equal(move('Work/Plan.md', 'Work/Roadmap.md')('[[Work/Plan]] and [[Plan]]'), '[[Work/Roadmap]] and [[Roadmap]]');
  assert.equal(move('Home/Plan.md', 'Home/Ideas.md')('[[Home/Plan|home]]'), '[[Home/Ideas|home]]');
  const dupe = (() => { const b = ['Ideas.md', 'Work/Plan.md']; const m = movedNotes('Ideas.md', 'Archive/Plan.md', b);
    return rewriteLinks('[[Ideas]]', m, b, ['Archive/Plan.md', 'Work/Plan.md']); })();
  assert.equal(dupe, '[[Archive/Plan]]', 'a name that is now ambiguous becomes a path');
  assert.equal(move('Work', 'Office')('[[Work/Plan#Q1]] [[Plan]]'), '[[Office/Plan#Q1]] [[Plan]]', 'folder moves update paths');
});

test('checked items move under a "Complete" heading, and back when unchecked', async () => {
  const { fileCompleted, toggleLine } = await import('../public/shared/tasks.js');
  const check = (text, n) => fileCompleted(toggleLine(text, n, { stampDone: false }), n);
  let t = '# Work\n- [ ] A\n- [ ] B\n';
  t = check(t, 1);
  assert.equal(t, '# Work\n- [ ] B\n\n## Complete\n- [x] A\n');
  t = check(t, 1);
  assert.equal(t, '# Work\n\n## Complete\n- [x] A\n- [x] B\n', 'appends to the existing heading');
  t = check(t, 3);
  assert.equal(t, '# Work\n- [ ] A\n\n## Complete\n- [x] B\n', 'unchecked: back above the heading');
  t = check(t, 4);
  assert.equal(t, '# Work\n- [ ] A\n- [ ] B\n', 'empty heading removed');

  const home = '# Home\n\n## Groceries #sync\n- [ ] Milk\n  - [ ] 2%\n- [ ] Eggs\n\n### Dairy\n- [ ] Butter\n\n## Chores\n- [ ] Vacuum\n';
  assert.equal(check(home, 3), '# Home\n\n## Groceries #sync\n- [ ] Eggs\n\n### Dairy\n- [ ] Butter\n\n### Complete\n- [x] Milk\n  - [ ] 2%\n\n## Chores\n- [ ] Vacuum\n',
    'end of its section, after subsections, with its sub-items');
  assert.equal(check(home, 4), null, 'sub-items stay with their parent');
  assert.equal(check('- [ ] Loose\n- [ ] Other', 0), '- [ ] Other\n\n## Complete\n- [x] Loose', 'no heading at all');
  assert.equal(fileCompleted('# X\n\n## Complete\n- [x] Done\n', 3), null, 'already there');
  assert.equal(check('```\n- [ ] code\n```\n', 1), null, 'never inside code blocks');
});

test('cancelled items go under "Cancelled", after "Complete", and move across', async () => {
  const { fileCompleted, setTaskState, sameSection } = await import('../public/shared/tasks.js');
  const set = (text, n, ch) => fileCompleted(setTaskState(text, n, ch), n);
  let t = '# Work\n- [ ] A\n- [ ] B\n- [ ] C\n';
  t = set(t, 1, '-');
  assert.equal(t, '# Work\n- [ ] B\n- [ ] C\n\n## Cancelled\n- [-] A\n');
  t = fileCompleted(t.replace('- [ ] B', '- [x] B'), 1);
  assert.equal(t, '# Work\n- [ ] C\n\n## Complete\n- [x] B\n\n## Cancelled\n- [-] A\n', 'a new "Complete" goes before "Cancelled"');
  t = fileCompleted(t.replace('- [x] B', '- [-] B'), 4);
  assert.equal(t, '# Work\n- [ ] C\n\n## Cancelled\n- [-] A\n- [-] B\n', 'done → cancelled moves across; the empty "Complete" goes');
  t = fileCompleted(t.replace('- [-] A', '- [ ] A'), 4);
  assert.equal(t, '# Work\n- [ ] C\n- [ ] A\n\n## Cancelled\n- [-] B\n', 'reopened: back above the finished headings');
  t = fileCompleted('# W\n- [ ] C\n\n## Complete\n- [x] D\n\n## Cancelled\n- [ ] E\n- [-] F\n', 7);
  assert.equal(t, '# W\n- [ ] C\n- [ ] E\n\n## Complete\n- [x] D\n\n## Cancelled\n- [-] F\n', 'reopened under "Cancelled": above "Complete" too');
  assert.equal(fileCompleted('# W\n\n## Cancelled\n- [-] X\n', 3), null, 'already there');
  assert.ok(sameSection('🛒 Groceries:', 'groceries'), 'emoji and a colon don\'t matter');
  assert.ok(sameSection('[Trip](http://x) plans', 'trip plans'), 'link text counts, not the URL');
  assert.ok(!sameSection('Groceries', 'Chores'));
});

test('settings keep custom CSS and the move-completed switch', async () => {
  const { Config } = await import('../server/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-cfg-'));
  const c = new Config(dir);
  assert.equal(c.get().moveCompleted, true, 'on by default');
  assert.equal(c.get().customCss, '');
  c.update({ customCss: ':root { --accent: hotpink; }', moveCompleted: false });
  const again = new Config(dir).public();
  assert.equal(again.customCss, ':root { --accent: hotpink; }');
  assert.equal(again.moveCompleted, false);
  assert.throws(() => c.update({ customCss: 'x'.repeat(100_001) }), /100 KB/);
});

test('sync intervals are off or at least a minute', async () => {
  const { Config, syncMinutes } = await import('../server/config.js');
  assert.deepEqual([0, -3, '', 'x', 0.0005, 0.5, 1, 5, '10', 1e9].map(syncMinutes), [0, 0, 0, 0, 1, 1, 1, 5, 10, 10080]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-cfg-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ serverSyncMinutes: 0.0005, clientSyncMinutes: 0.01 }));
  const c = new Config(dir);
  assert.equal(c.get().serverSyncMinutes, 1, 'an old tiny value is raised on load');
  assert.equal(c.update({ serverSyncMinutes: 0.0005 }).serverSyncMinutes, 1);
  assert.equal(c.update({ serverSyncMinutes: 0 }).serverSyncMinutes, 0);
});

test('custom themes are checked before they are saved', async () => {
  const { Config } = await import('../server/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-cfg-'));
  const c = new Config(dir);
  assert.deepEqual(c.get().customThemes, []);
  const colors = Object.fromEntries(['bg', 'panel', 'surface', 'line', 'text', 'muted', 'accent', 'accentSoft', 'danger', 'warn', 'mark', 'codeBg'].map((k) => [k, '#AABBCC']));
  c.update({ customThemes: [{ id: 'my-abc123', name: '  Ocean  ', dark: true, colors, extra: 'x' }] });
  assert.deepEqual(new Config(dir).get().customThemes, [{ id: 'my-abc123', name: 'Ocean', dark: true, colors: Object.fromEntries(Object.keys(colors).map((k) => [k, '#aabbcc'])) }]);
  assert.throws(() => c.update({ customThemes: [{ id: 'my-abc123', name: 'x', colors: { ...colors, bg: 'red; } body { display:none' } }] }), /bad colour/);
  assert.throws(() => c.update({ customThemes: [{ id: '"] { x', name: 'x', colors }] }), /bad id/);
  assert.throws(() => c.update({ customThemes: [{ id: 'my-abcd', colors }, { id: 'my-abcd', colors }] }), /bad id/);
  assert.throws(() => c.update({ customThemes: Array.from({ length: 31 }, (_, i) => ({ id: 'my-t' + String(i).padStart(3, '0'), colors })) }), /30 themes/);
  assert.equal(new Config(dir).get().customThemes[0].name, 'Ocean', 'a refused update changes nothing');
});

test('an empty checkbox is not synced (and gets no block id) until it has text', () => {
  const text = '## Groceries #sync\n- [ ] \n- [ ]\n- [ ] #task\n- [ ] Milk\n';
  assert.deepEqual(parseTasks(text, opts).map((t) => [t.title, t.synced]), [['', false], ['', false], ['', false], ['Milk', true]]);
});

test('new lines go above a "Complete" section at the end of a note', async () => {
  const { appendLines } = await import('../public/shared/tasks.js');
  assert.deepEqual(appendLines(['# Inbox', '- [ ] A', '', '## Complete', '- [x] B', ''], ['- [ ] C']),
    ['# Inbox', '- [ ] A', '- [ ] C', '', '## Complete', '- [x] B', '']);
  assert.deepEqual(appendLines(['# Inbox', '- [ ] A', '', ''], ['- [ ] C']), ['# Inbox', '- [ ] A', '- [ ] C']);
  assert.deepEqual(appendLines(['## Complete', '- [x] B', '## Later', '- [ ] D'], ['- [ ] C']),
    ['## Complete', '- [x] B', '## Later', '- [ ] D', '- [ ] C'], 'a Complete section that isn\'t last doesn\'t count');
  assert.deepEqual(appendLines(['# I', '- [ ] A', '', '## Complete', '- [x] B', '', '## Cancelled', '- [-] X'], ['- [ ] C']),
    ['# I', '- [ ] A', '- [ ] C', '', '## Complete', '- [x] B', '', '## Cancelled', '- [-] X'], 'above "Complete" and "Cancelled"');
});

test('open sub-items under an item', async () => {
  const { openSubtasks } = await import('../public/shared/tasks.js');
  const t = '- [ ] Pack\n  - [ ] Socks\n  - [x] Passport\n    - [ ] deep\n  notes\n- [ ] Next\n  - [ ] child';
  assert.equal(openSubtasks(t, 0), 2);
  assert.equal(openSubtasks(t, 2), 1);
  assert.equal(openSubtasks(t, 5), 1);
  assert.equal(openSubtasks('- [ ] Alone\n- [ ] Sibling', 0), 0);
});

test('checkbox states: in progress and cancelled', async () => {
  const { setTaskState, fileCompleted } = await import('../public/shared/tasks.js');
  const text = '- [/] Draft #task\n- [-] Old idea #task\n- [x] Done #task\n- [ ] Todo #task';
  assert.deepEqual(parseTasks(text, opts).map((t) => [t.done, t.status]), [[false, 'in-progress'], [true, 'cancelled'], [true, null], [false, null]]);
  const [prog, canc] = parseTasks(text, opts);
  assert.equal(buildTaskLine(prog, taskModel(prog)), '- [/] Draft #task');
  assert.equal(buildTaskLine(canc, { ...taskModel(canc) }, { doneDate: '2026-01-01' }), '- [-] Old idea #task', 'no ✅ date on cancelled');
  assert.match(toggleLine(text, 0).split('\n')[0], /^- \[x\] Draft #task ✅ \d{4}/, 'in progress → done');
  assert.equal(toggleLine(text, 1).split('\n')[1], '- [ ] Old idea #task', 'cancelled → to do');
  assert.equal(setTaskState(text, 3, '/').split('\n')[3], '- [/] Todo #task');
  assert.equal(setTaskState('- [x] Done ✅ 2026-01-01', 0, '-'), '- [-] Done');
  assert.match(setTaskState('- [-] X', 0, 'x'), /^- \[x\] X ✅ /);
  assert.deepEqual(checkboxLines(text), [0, 1, 2, 3]);
  assert.equal(fileCompleted('# A\n- [-] Gone\n- [ ] Stay', 1), '# A\n- [ ] Stay\n\n## Cancelled\n- [-] Gone', 'cancelled goes under its own heading');
  // CalDAV
  const ics = buildTodo({ uid: 'u', model: { title: 'Draft', done: false, status: 'in-progress', due: null, priority: 0, recur: null } });
  assert.match(ics, /STATUS:IN-PROCESS/);
  assert.equal(todoModel(findTodo(parseICS(ics))).model.status, 'in-progress');
  const c = buildTodo({ existing: ics, uid: 'u', model: { title: 'Draft', done: true, status: 'cancelled', due: null, priority: 0, recur: null } });
  assert.match(c, /STATUS:CANCELLED/);
  assert.doesNotMatch(c, /COMPLETED:/);
  assert.deepEqual([todoModel(findTodo(parseICS(c))).model.done, todoModel(findTodo(parseICS(c))).model.status], [true, 'cancelled']);
});

test('merge3: edits to neighbouring lines from both sides merge without a conflict', () => {
  const base = '# Collab\nline one\nline two\n';
  assert.deepEqual(merge3(base, '# Collab\nline ONE\nline two\n', '# Collab\nline one\nline TWO\n'), { text: '# Collab\nline ONE\nline TWO\n', conflicts: 0 });
  assert.equal(merge3(base, '# Collab\nA\nline two\n', '# Collab\nB\nline two\n').conflicts, 1, 'the same line changed two ways still conflicts');
});

test('frontmatter: properties out and back without losing what it does not understand', async () => {
  const { parseFrontmatter, writeFrontmatter } = await import('../public/shared/frontmatter.js');
  const text = '---\ntitle: Trip plans\ntags: [travel, "a, b"]\naliases:\n  - Trip\n  - Holiday\n# a comment\nmeta:\n  nested: 1\n  other: two\n---\n# Body\n';
  const fm = parseFrontmatter(text);
  assert.equal(fm.body, '# Body\n');
  assert.deepEqual(fm.entries.map((e) => [e.key, e.kind]), [['title', 'text'], ['tags', 'inline'], ['aliases', 'list'], [null, 'other'], ['meta', 'raw']]);
  assert.deepEqual(fm.entries[1].value, ['travel', 'a, b'], 'commas in quotes stay');
  assert.equal(writeFrontmatter(fm.body, fm.entries), text, 'unchanged properties write back the same');
  const changed = fm.entries.filter((e) => e.key !== 'meta').map((e) => (e.key === 'aliases' ? { ...e, value: ['Trip', 'Getaway'] } : e));
  assert.equal(writeFrontmatter(fm.body, changed), '---\ntitle: Trip plans\ntags: [travel, "a, b"]\naliases:\n  - Trip\n  - Getaway\n# a comment\n---\n# Body\n');
  assert.equal(writeFrontmatter('# Body\n', []), '# Body\n', 'no properties: no frontmatter');
  assert.equal(writeFrontmatter('x', [{ key: 'due', kind: 'text', value: '2026-12-01' }]), '---\ndue: 2026-12-01\n---\nx');
  assert.equal(parseFrontmatter('no frontmatter').has, false);
});

test('cancelling a recurring item drops its rule', async () => {
  const { setTaskState } = await import('../public/shared/tasks.js');
  assert.equal(setTaskState('- [ ] Bins #task 🔁 every week 📅 2026-12-01 ^tabc1234', 0, '-'), '- [-] Bins #task 📅 2026-12-01 ^tabc1234');
  assert.equal(setTaskState('- [x] Bins 🔁 every day ✅ 2026-12-01', 0, '-'), '- [-] Bins');
  assert.equal(setTaskState('- [ ] Bins 🔁 whenever', 0, '-'), '- [-] Bins 🔁 whenever', 'an unknown rule is just text');
});

test('links in notes: only schemes that cannot run code', async () => {
  const { safeUrl } = await import('../public/shared/url.js');
  for (const ok of ['https://example.com', 'http://x', 'mailto:a@b.c', 'Notes/Plan.md', '#heading', '/s/abc', '?q=1', '']) assert.ok(safeUrl(ok), ok);
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:x', 'java\tscript:x', 'java\nscript:x', '\x01javascript:x',
    'vbscript:x', 'data:text/html,<script>', 'jav\rascript:x', 'file:///etc/passwd']) assert.ok(!safeUrl(bad), JSON.stringify(bad));
});

test('CalDAV XML: hostile replies parse in linear time, and normal ones as before', async () => {
  const { parseXML } = await import('../server/caldav.js');
  const t = Date.now();
  for (const s of ['<a'.repeat(100000), '<!--'.repeat(100000), '<![CDATA['.repeat(50000), '<a b="'.repeat(50000), '<?'.repeat(100000)]) parseXML(s);
  assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`);
  const r = parseXML('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><!-- c --><d:response><d:href>/a/</d:href>' +
    '<d:propstat><d:prop><d:displayname>Tasks &amp; more</d:displayname><x:empty a=\'1\'/><d:raw><![CDATA[<b>]]></d:raw></d:prop></d:propstat></d:response></d:multistatus>');
  const prop = r.children[0].children[0].children[1].children[0];
  assert.deepEqual(prop.children.map((c) => c.name), ['displayname', 'empty', 'raw']);
  assert.equal(prop.children[0].text, 'Tasks & more');
  assert.equal(prop.children[1].attrs.a, '1');
  assert.equal(prop.children[2].text, '<b>');
});

test('private addresses, for who may point CalDAV inside the network', async () => {
  const { isPrivateAddress } = await import('../server/caldav.js');
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:192.168.0.1'])
    assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:1.1.1.1']) assert.ok(!isPrivateAddress(ip), ip);
});

test('"From note:" in a task description is read quickly whatever it holds', () => {
  const ics = (desc) => `BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:x\r\nSUMMARY:T\r\nDESCRIPTION:${desc}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`;
  assert.equal(todoModel(findTodo(parseICS(ics('From note: Work/Plan.md')))).fromNote, 'Work/Plan.md');
  const t = Date.now();
  todoModel(findTodo(parseICS(ics('From note:' + ' '.repeat(300000) + 'x'))));
  assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
});

test('a sync asked for while one runs gets a follow-up run that sees the newer notes', async () => {
  const { SyncEngine } = await import('../server/sync.js');
  const e = new SyncEngine({ vault: null, index: null, getConfig: () => ({}), log: () => {} });
  let version = 1, runs = [];
  e._run = async (opts) => {
    const saw = version;
    await new Promise((r) => setTimeout(r, 30));
    runs.push({ saw, force: !!opts.force });
    return { accounts: [], saw };
  };
  const first = e.run();
  await new Promise((r) => setTimeout(r, 5));
  version = 2; // a note is saved mid-sync (Vim :w), then sync is asked for
  const second = e.run(), third = e.run({ force: true });
  assert.equal(second, third, 'calls during one sync share one follow-up');
  assert.equal((await first).saw, 1);
  assert.equal((await second).saw, 2, 'the follow-up read the newer notes');
  assert.deepEqual(runs, [{ saw: 1, force: false }, { saw: 2, force: true }]);
  assert.equal(e.running, null);
});

test('changeItem: sub-item rule, cancelling cascades, filing', async () => {
  const { changeItem } = await import('../public/shared/tasks.js');
  const t = '# Trip\n\n- [ ] Pack\n  - [ ] Socks\n  - [/] Shoes\n  - [x] Passport\n- [ ] Book hotel\n';
  assert.deepEqual(changeItem(t, 2), { text: t, open: 2 }, 'refused while sub-items are open');
  assert.equal(changeItem(t, 2, 'x').open, 2, 'from the menu too');
  const c = changeItem(t, 2, '-').text;
  assert.equal(c, '# Trip\n\n- [ ] Book hotel\n\n## Cancelled\n- [-] Pack\n  - [-] Socks\n  - [-] Shoes\n  - [x] Passport\n', 'cancelled with its open sub-items, filed');
  assert.equal(changeItem(t, 2, '-', { moveCompleted: false }).text, '# Trip\n\n- [-] Pack\n  - [-] Socks\n  - [-] Shoes\n  - [x] Passport\n- [ ] Book hotel\n');
  const done = changeItem('# A\n\n- [ ] One\n  - [x] Sub\n- [ ] Two\n', 2).text;
  assert.match(done, /^# A\n\n- \[ \] Two\n\n## Complete\n- \[x\] One ✅ \d{4}-\d\d-\d\d\n  - \[x\] Sub\n$/, 'checked and filed with its sub-items');
  assert.match(changeItem(done, 5).text, /^# A\n\n- \[ \] Two\n- \[ \] One\n  - \[x\] Sub\n$/, 'reopened moves back up');
});

test('sorting checklist items: by due, priority, state, name; kept sorted via frontmatter', async () => {
  const { sortTasks, autoSort, sortKeysFrom, changeItem } = await import('../public/shared/tasks.js');
  const note = '# Week\n- [ ] Call 📅 2026-12-05\n- [ ] Write\n  - [ ] outline\n- [/] Plan ⏫ 📅 2026-12-05\n- [x] Book 📅 2026-12-01 ✅ 2026-11-30\n\n- [ ] Z\n- [ ] A\n```\n- [ ] y\n- [ ] b\n```\n';
  const titles = (t) => t.split('```')[0].split('\n').filter((l) => /^- \[/.test(l)).map((l) => l.replace(/^- \[.\] (\w+).*/, '$1'));
  assert.deepEqual(titles(sortTasks(note, ['due'])), ['Book', 'Call', 'Plan', 'Write', 'Z', 'A'], 'undated last, ties keep their order, each run on its own');
  assert.deepEqual(titles(sortTasks(note, ['due', 'priority'])), ['Book', 'Plan', 'Call', 'Write', 'Z', 'A']);
  assert.deepEqual(titles(sortTasks(note, ['state'])), ['Plan', 'Call', 'Write', 'Book', 'Z', 'A']);
  assert.deepEqual(titles(sortTasks(note, ['name'])), ['Book', 'Call', 'Plan', 'Write', 'A', 'Z']);
  assert.match(sortTasks(note, ['name']), /- \[ \] Write\n {2}- \[ \] outline\n/, 'sub-items move with their item');
  assert.match(sortTasks(note, ['name']), /```\n- \[ \] y\n- \[ \] b\n```/, 'code blocks are left alone');
  const kept = '---\nsort-tasks: [due, priority]\n---\n- [ ] Later 📅 2026-12-09\n- [ ] Soon 📅 2026-12-02\n- [x] Done 📅 2026-12-01 ✅ 2026-11-30\n';
  assert.deepEqual(sortKeysFrom(kept), ['due', 'priority']);
  assert.equal(autoSort('- [ ] b\n- [ ] a\n'), '- [ ] b\n- [ ] a\n', 'no frontmatter: untouched');
  const after = changeItem(kept, 3, '/', { moveCompleted: false }).text;
  assert.deepEqual(titles(after), ['Done', 'Soon', 'Later'], 'changing an item re-sorts the note');
  assert.deepEqual(titles(changeItem('---\nsort-tasks: name\n---\n- [ ] b\n- [ ] a\n', 3).text), ['a', 'b']);
});

// ---------------------------------------------------------------- due-date headers (due-headers:)
test('due-headers: files open dated items under due-date headings', async () => {
  const { fileByDue, dueHeadersFrom, autoSort } = await import('../public/shared/tasks.js');
  const T = '2026-03-10';
  const note = (fm, body) => `---\ndue-headers: ${fm}\n---\n# Plan\n\n${body}`;

  // today only: today and overdue move under a new "## Today" before Complete; the rest stay
  let src = note('today', [
    '- [ ] write report 📅 2026-03-10 ^a1',
    '- [ ] late thing 📅 2026-03-02 ^a2',
    '- [ ] next week 📅 2026-03-15 ^a3',
    '- [ ] undated ^a4',
    '  - [ ] its sub-item',
    '',
    '## Complete',
    '- [x] old ✅ 2026-03-01 ^a5',
  ].join('\n'));
  let out = autoSort(src, T);
  assert.equal(out, note('today', [
    '- [ ] next week 📅 2026-03-15 ^a3',
    '- [ ] undated ^a4',
    '  - [ ] its sub-item',
    '',
    '## Today',
    '- [ ] write report 📅 2026-03-10 ^a1',
    '- [ ] late thing 📅 2026-03-02 ^a2',
    '',
    '## Complete',
    '- [x] old ✅ 2026-03-01 ^a5',
  ].join('\n')));
  assert.equal(autoSort(out, T), out, 'running it again changes nothing');

  // custom names; an existing heading is reused whatever its level/case; sub-items move along
  assert.deepEqual(dueHeadersFrom(note('overdue=Late, today = "Due today", week', '')), { overdue: 'Late', today: 'Due today', week: 'This week' });
  src = note('today=Due today', '- [ ] a 📅 2026-03-10 ^b1\n  - [ ] sub\n\n### due TODAY\n- [ ] already here 📅 2026-03-10 ^b2\n');
  out = fileByDue(src, dueHeadersFrom(src), T);
  assert.equal(out, note('today=Due today', '### due TODAY\n- [ ] already here 📅 2026-03-10 ^b2\n- [ ] a 📅 2026-03-10 ^b1\n  - [ ] sub\n'));

  // the next day the item no longer fits "Today" (no overdue group → still today); with an
  // overdue group it moves there, and a heading created later in group order goes after Today
  src = note('overdue, today, tomorrow', '- [ ] x 📅 2026-03-11 ^c1\n- [ ] y 📅 2026-03-09 ^c2\n\n## Today\n- [ ] z 📅 2026-03-10 ^c3\n');
  out = fileByDue(src, dueHeadersFrom(src), T);
  assert.equal(out, note('overdue, today, tomorrow', '## Overdue\n- [ ] y 📅 2026-03-09 ^c2\n\n## Today\n- [ ] z 📅 2026-03-10 ^c3\n\n## Tomorrow\n- [ ] x 📅 2026-03-11 ^c1\n'));

  // a date pushed out of every enabled group moves the item back above the due-date headings
  src = note('today', 'Intro\n\n## Today\n- [ ] moved out 📅 2026-04-01 ^d1\n- [ ] stays 📅 2026-03-10 ^d2\n');
  out = fileByDue(src, dueHeadersFrom(src), T);
  assert.equal(out, note('today', 'Intro\n- [ ] moved out 📅 2026-04-01 ^d1\n\n## Today\n- [ ] stays 📅 2026-03-10 ^d2\n'));

  // finished items, code blocks and notes without the setting are left alone
  src = note('today', '- [x] done 📅 2026-03-10 ✅ 2026-03-10 ^e1\n```\n- [ ] in code 📅 2026-03-10\n```\n');
  assert.equal(fileByDue(src, dueHeadersFrom(src), T), src);
  const plain = '# No setting\n- [ ] a 📅 2026-03-10\n';
  assert.equal(autoSort(plain, T), plain);

  // a due time doesn't stop an item from filing by its date
  src = note('today', '- [ ] test 📅 2026-03-10 22:30 ^f1\n- [ ] later 📅 2026-03-11T09:00 ^f2\n');
  out = fileByDue(src, dueHeadersFrom(src), T);
  assert.equal(out, note('today', '- [ ] later 📅 2026-03-11T09:00 ^f2\n\n## Today\n- [ ] test 📅 2026-03-10 22:30 ^f1\n'));
});

test('inline code in a task is text, not metadata', async () => {
  const { parseTaskBody } = await import('../public/shared/tasks.js');
  const p = parseTaskBody('try ``📅 2026-03-10`` and `🔁 every day` ⏫ `#task` #task 📅 2026-04-01', new Set(['task']));
  assert.equal(p.due, '2026-04-01');
  assert.equal(p.recur, null);
  assert.equal(p.priority, 1);
  assert.deepEqual(p.syncTags, ['task']);
  assert.equal(p.title, 'try ``📅 2026-03-10`` and `🔁 every day` `#task`');
  assert.equal(parseTaskBody('only `📅 2026-03-10`').due, null);
});

test('archiveItem files finished items under Archive; unarchiveItem puts them back', async () => {
  const { archiveItem, unarchiveItem, changeItem } = await import('../public/shared/tasks.js');
  const src = '# Board\n- [ ] a\n\n## Complete\n- [x] c\n  - [x] c1\n- [x] d\n\n## Cancelled\n- [-] e\n';
  let out = archiveItem(src, 4);
  assert.equal(out, '# Board\n- [ ] a\n\n## Complete\n- [x] d\n\n## Cancelled\n- [-] e\n\n## Archive\n- [x] c\n  - [x] c1\n');
  assert.equal(archiveItem(out, 1), out, 'an open item is not archived');
  assert.equal(archiveItem(out, 10), out, 'already archived');
  out = archiveItem(out, 4); // d: the emptied Complete goes away, Archive keeps its place after Cancelled
  assert.equal(out, '# Board\n- [ ] a\n\n## Cancelled\n- [-] e\n\n## Archive\n- [x] c\n  - [x] c1\n- [x] d\n');
  // back under Complete (re-created before Cancelled), or reopened above the finished headings
  assert.equal(unarchiveItem(out, 9), '# Board\n- [ ] a\n\n## Complete\n- [x] d\n\n## Cancelled\n- [-] e\n\n## Archive\n- [x] c\n  - [x] c1\n');
  assert.equal(changeItem(out, 7, ' ').text.split('\n').slice(0, 4).join('\n'), '# Board\n- [ ] a\n- [ ] c\n  - [x] c1');
});

test('item notes: the plain lines under an item, synced as its description', () => {
  const text = ['- [ ] Event colour #task ^a1', '    - Why: telling calendars apart', '    kept in Tickmark only', '    - [ ] a sub-item #task', '    - after the sub-item', '- [ ] Next #task ^a2', '', '    - not its notes (blank line first)'].join('\n');
  const [a, , b] = parseTasks(text);
  assert.equal(a.notes, '- Why: telling calendars apart\nkept in Tickmark only', 'notes stop at the first sub-item');
  assert.equal(b.notes, '', 'a blank line ends an item\'s notes');
  assert.deepEqual(itemNotes(text.split('\n'), 0), { start: 1, end: 3, text: a.notes });
  assert.deepEqual(notesLines('  - [ ] x', 'one\n\n  two  '), ['      one', '        two'], 'indented under the item, blank lines dropped');
  assert.equal(normNotes(' \nx  \n\ny\n'), 'x\ny');
  assert.ok(!modelsEqual(taskModel(a), { ...taskModel(a), notes: '' }), 'a notes change is a change');
  assert.ok(modelsEqual({ title: 'x', done: false }, { title: 'x', done: false, notes: '' }), 'no notes and empty notes are the same');

  // Description: the notes, then the From note line, which is never part of the notes.
  const ics = buildTodo({ uid: 'u1', model: { ...taskModel(a) }, description: 'From note: Testing.md' });
  assert.match(ics.replace(/\r\n /g, ''), /DESCRIPTION:- Why: telling calendars apart\\nkept in Tickmark only\\n\\nFrom note: Testing.md/);
  const back = todoModel(findTodo(parseICS(ics)));
  assert.equal(back.model.notes, a.notes);
  assert.equal(back.fromNote, 'Testing.md');
  const changed = buildTodo({ existing: ics, uid: 'u1', model: { ...back.model, notes: 'new words' } });
  assert.match(changed.replace(/\r\n /g, ''), /DESCRIPTION:new words\\n\\nFrom note: Testing.md/, 'rewriting the notes keeps the From note line');
  const none = buildTodo({ existing: changed, uid: 'u1', model: { ...back.model, notes: '' } });
  assert.match(none.replace(/\r\n /g, ''), /DESCRIPTION:From note: Testing.md/);
  assert.equal(joinDescription('', ''), '');
});

test('notes from a task app cannot change how the rest of the note reads', () => {
  const item = '- [ ] Item #task ^tabc1234', after = '- [ ] Later task #task ^tdef5678';
  const read = (desc) => { const text = ['# N', item, ...notesLines(item, desc), after, ''].join('\n'); return { text, tasks: parseTasks(text) }; };
  // An unmatched code fence would hide every later task (and sync would then delete them).
  let r = read('```js\nconst x = 1');
  assert.deepEqual(r.tasks.map((t) => t.title), ['Item', 'Later task'], 'later tasks still seen');
  assert.match(r.text, /\n    \\```js\n/);
  assert.equal(normNotes(r.tasks[0].notes), '```js\nconst x = 1', 'read back as the task app wrote it');
  // A checkbox line would become a real sub-item.
  r = read('- [ ] sneaky #task\n- [x] done one');
  assert.equal(r.tasks.length, 2, 'no sub-items made');
  assert.equal(normNotes(r.tasks[0].notes), '- [ ] sneaky #task\n- [x] done one');
  // A balanced code block's fences are left alone; a checkbox line in it is escaped too (else it would cut the notes short).
  r = read('```\n- [ ] in code\n```\n- [ ] outside');
  assert.match(r.text, /\n    ```\n    - \\\[ \] in code\n    ```\n    - \\\[ \] outside\n/);
  assert.deepEqual(r.tasks.map((t) => t.title), ['Item', 'Later task']);
  assert.equal(normNotes(r.tasks[0].notes), '```\n- [ ] in code\n```\n- [ ] outside');
  assert.equal(unescapeNotes(escapeNotes('plain\n- a bullet\n1. [x] numbered box')), 'plain\n- a bullet\n1. [x] numbered box');
});

test('update check: the highest version tag on GitHub, at most every 12 hours, and it can be turned off', async () => {
  assert.ok(cmpVersions('0.23.10', '0.23.9') > 0, 'numbers, not text');
  assert.equal(latestTag([{ name: 'v0.9.0' }, { name: 'v0.23.2' }, { name: 'v0.23.10' }, { name: 'nightly' }]), '0.23.10');
  let calls = 0, t = 1_000_000, reply = [{ name: 'v0.24.0' }, { name: 'v0.23.2' }];
  const fetchFn = async (url, opts) => {
    calls++;
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/hempfieldtech\/tickmark\/tags/);
    assert.equal(opts.headers['User-Agent'], 'Tickmark update check', 'a generic user agent, nothing about the server');
    return { ok: true, json: async () => reply };
  };
  const u = updateCheck({ current: '0.23.2', env: {}, fetchFn, now: () => t });
  await u.refresh();
  let s = u.status();
  assert.deepEqual([s.enabled, s.latest, s.available], [true, '0.24.0', true]);
  t += 3600 * 1000; u.status(); await u.refresh();
  assert.equal(calls, 1, 'not again within 12 hours');
  t += 12 * 3600 * 1000; reply = [{ name: 'v0.23.2' }]; await u.refresh();
  assert.equal(calls, 2);
  assert.equal(u.status().available, false, 'up to date');
  await u.refresh({ force: true });
  assert.equal(calls, 2, 'Check now right after a check: not again within a minute');
  t += 61 * 1000; await u.refresh({ force: true });
  assert.equal(calls, 3, 'Check now asks GitHub even inside the 12 hours');
  const down = updateCheck({ current: '0.23.2', env: {}, fetchFn: async () => { throw new Error('offline'); }, now: () => t });
  await down.refresh();
  assert.deepEqual([down.status().available, down.status().error], [false, 'offline']);
  let none = 0;
  const off = updateCheck({ current: '0.23.2', env: { TICKMARK_UPDATE_CHECK: 'off' }, fetchFn: async () => { none++; return { ok: true, json: async () => [] }; } });
  await off.refresh(); off.status();
  assert.equal(none, 0, 'off: GitHub is never asked');
  assert.equal(off.status().enabled, false);
});

test('update check on the :dev image: commits on develop since this build', async () => {
  const sha = 'abc1234def5678abc1234def5678abc1234def56';
  const urls = [];
  let reply = { ahead_by: 2, commits: [{ sha: '1111111aaaa' }, { sha: '2222222bbbb' }] };
  const fetchFn = async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => reply }; };
  const env = { TICKMARK_CHANNEL: 'dev', TICKMARK_COMMIT: sha };
  const u = updateCheck({ current: '0.28.0', env, fetchFn, now: () => 0 });
  await u.refresh();
  assert.equal(urls[0], `https://api.github.com/repos/hempfieldtech/tickmark/compare/${sha}...develop`);
  let s = u.status();
  assert.deepEqual([s.channel, s.commit, s.latest, s.behind, s.available], ['dev', 'abc1234', '2222222', 2, true]);
  reply = { ahead_by: 0, commits: [] };
  const same = updateCheck({ current: '0.28.0', env, fetchFn, now: () => 0 });
  await same.refresh(); s = same.status();
  assert.deepEqual([s.latest, s.behind, s.available], ['abc1234', 0, false], 'up to date with develop');
  // a build GitHub doesn't know (made from local commits)
  const lost = updateCheck({ current: '0.28.0', env, fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }), now: () => 0 });
  await lost.refresh();
  assert.match(lost.status().error, /isn't on GitHub/);
  // built without a commit: only where develop is
  urls.length = 0; reply = { sha: '3333333cccc' };
  const bare = updateCheck({ current: '0.28.0', env: { TICKMARK_CHANNEL: 'dev' }, fetchFn, now: () => 0 });
  await bare.refresh(); s = bare.status();
  assert.match(urls[0], /\/commits\/develop$/);
  assert.deepEqual([s.commit, s.latest, s.available], [null, '3333333', false]);
  // the stable image keeps checking release tags and says which channel it is
  const stable = updateCheck({ current: '0.28.0', env: { TICKMARK_COMMIT: sha }, fetchFn: async () => ({ ok: true, json: async () => [{ name: 'v0.28.0' }] }), now: () => 0 });
  await stable.refresh();
  assert.deepEqual([stable.status().channel, stable.status().available, 'commit' in stable.status()], ['stable', false, false]);
});

test('kanban columns: renamed, coloured and extra (state + tag) columns from the frontmatter', async () => {
  const k = await import('../public/shared/kanban.js');
  const { setBodyField } = await import('../public/shared/tasks.js');
  assert.deepEqual(k.boardColumns('- [ ] a').map((c) => c.name), ['To do', 'In progress', 'Done', 'Cancelled']);
  const text = '---\nkanban-columns:\n  - Backlog | todo\n  - "Review | doing | review | #C9A227"\n  - nonsense\n---\n- [/] Fix login #task #Review ^a1\n- [/] Other\n- [x] Old #review\n';
  const cols = k.boardColumns(text);
  // Unknown lines are skipped; every state keeps a plain column (added after the listed ones).
  assert.deepEqual(cols.map((c) => [c.name, c.ch, c.tag, c.color]), [
    ['Backlog', ' ', null, null], ['Review', '/', 'review', '#c9a227'], ['In progress', '/', null, null], ['Done', 'x', null, null], ['Cancelled', '-', null, null]]);
  const where = k.kanbanCards(text).map((c) => k.columnOf(c, cols).name);
  assert.deepEqual(where, ['Review', 'In progress', 'Done'], 'a tag only counts in its own state');
  assert.equal(k.formatColumn(cols[1]), 'Review | doing | review | #c9a227');
  assert.equal(k.formatColumn(cols[0]), 'Backlog | todo');
  assert.deepEqual(k.parseColumn(k.formatColumn(cols[1])), cols[1]);
  assert.equal(k.parseColumn('X | __proto__'), null);
  const ids = (cs) => cs.map(k.colId).join(',');
  assert.equal(ids(k.moveColumn(cols, 'tag:review', 'x', true)), 'todo,/,x,tag:review,-');
  assert.equal(ids(k.moveColumn(cols, '-', 'todo')), '-,todo,tag:review,/,x');
  assert.equal(k.moveColumn(cols, 'todo', 'todo'), null);
  assert.equal(k.moveColumn(cols, 'todo', 'tag:review'), null, 'already there: nothing to save');
  assert.equal(k.parseColumn('X | constructor | t'), null);
  // Moving: the old column's tag comes off, the new one goes on before the fields.
  assert.equal(k.retagBody('Other 🔼 📅 2026-12-01 ^x', cols[1], cols), 'Other #review 🔼 📅 2026-12-01 ^x');
  assert.equal(k.retagBody('Fix login #task #Review ^a1', cols[2], cols), 'Fix login #task ^a1');
  assert.equal(k.retagBody('Fix #review', cols[1], cols), 'Fix #review');
  // Fields set in place.
  assert.equal(setBodyField('Pay #task 🔺 📅 2026-12-01 ✅ 2026-11-30 ^b', 'recur', '🔁 every month'), 'Pay #task 🔺 🔁 every month 📅 2026-12-01 ✅ 2026-11-30 ^b');
  assert.equal(setBodyField('Pay 🔁 every month 📅 2026-12-01 ^b', 'recur', null), 'Pay 📅 2026-12-01 ^b');
  assert.equal(setBodyField('Pay ^b', 'due', '📅 2026-12-02'), 'Pay 📅 2026-12-02 ^b');
});

test('conflict blocks: parsed, and settled one way or another', async () => {
  const { parseConflicts, countConflicts, resolveConflicts } = await import('../public/shared/conflicts.js');
  const { merge3, hasConflictMarkers } = await import('../server/merge.js');
  const text = ['# Plan', '<<<<<<< this device', 'mine 1', 'mine 2', '=======', 'theirs', '>>>>>>> on disk', 'middle', '<<<<<<< this device', '=======', 'only theirs', '>>>>>>> on disk', 'end'].join('\n');
  const h = parseConflicts(text);
  assert.equal(h.length, 2);
  assert.deepEqual([h[0].start, h[0].mid, h[0].end, h[0].aLabel, h[0].bLabel, h[0].a, h[0].b], [1, 4, 6, 'this device', 'on disk', ['mine 1', 'mine 2'], ['theirs']]);
  assert.deepEqual(h[1].a, []);
  assert.equal(resolveConflicts(text, ['a', 'b']), '# Plan\nmine 1\nmine 2\nmiddle\nonly theirs\nend');
  assert.equal(resolveConflicts(text, ['both', 'a']), '# Plan\nmine 1\nmine 2\ntheirs\nmiddle\nend');
  // Unpicked blocks keep their markers.
  const partly = resolveConflicts(text, ['b', null]);
  assert.equal(countConflicts(partly), 1);
  assert.ok(partly.startsWith('# Plan\ntheirs\nmiddle\n<<<<<<< this device'));
  // Odd shapes are left alone: no middle, never closed, nested.
  assert.equal(countConflicts('<<<<<<< a\nx\n>>>>>>> b'), 0);
  assert.equal(countConflicts('<<<<<<< a\nx\n=======\ny'), 0);
  assert.equal(countConflicts('<<<<<<< a\n<<<<<<< b\nx\n=======\ny\n>>>>>>> c'), 1, 'the inner, well-formed one counts');
  assert.equal(resolveConflicts('<<<<<<< a\nx\n>>>>>>> b', ['a']), '<<<<<<< a\nx\n>>>>>>> b');
  assert.equal(countConflicts('no conflicts here ======='), 0);
  // What merge3 writes, the dialog can read, and settling it clears what sync waits on.
  const m = merge3('a\nb\nc', 'a\nB here\nc', 'a\nB there\nc');
  assert.equal(m.conflicts, 1);
  assert.ok(hasConflictMarkers(m.text));
  assert.equal(countConflicts(m.text), 1);
  const fixed = resolveConflicts(m.text, ['a']);
  assert.equal(fixed, 'a\nB here\nc');
  assert.ok(!hasConflictMarkers(fixed));
});

test('sortAfterDueChange: re-sorts due-ordered notes only when a due date changed', async () => {
  const { sortAfterDueChange, dueChanged } = await import('../public/shared/tasks.js');
  const note = '---\nsort-tasks: due\n---\n- [ ] A 📅 2026-12-10\n- [ ] B 📅 2026-12-20\n- [ ] C\n';
  const moved = note.replace('2026-12-20', '2026-12-01');
  assert.ok(dueChanged(note, moved));
  assert.equal(sortAfterDueChange(note, moved, '2026-12-07'), '---\nsort-tasks: due\n---\n- [ ] B 📅 2026-12-01\n- [ ] A 📅 2026-12-10\n- [ ] C\n');
  const swapped = '---\nsort-tasks: due\n---\n- [ ] B 📅 2026-12-20\n- [ ] A 📅 2026-12-10\n- [ ] C\n';
  assert.ok(!dueChanged(note, swapped), 'moving items around is not a date change');
  assert.equal(sortAfterDueChange(note, swapped, '2026-12-07'), swapped, 'so a hand-made order stays');
  const plain = note.replace('sort-tasks: due', 'sort-tasks: priority');
  assert.equal(sortAfterDueChange(plain, plain.replace('2026-12-20', '2026-12-01'), '2026-12-07'), plain.replace('2026-12-20', '2026-12-01'), 'only due-ordered notes');
  const headers = '---\ndue-headers: today\n---\n- [ ] A 📅 2026-12-20\n\n## Today\n';
  assert.match(sortAfterDueChange(headers, headers.replace('2026-12-20', '2026-12-07'), '2026-12-07'), /## Today\n- \[ \] A 📅 2026-12-07/, 'due-headers notes re-file');
});

test('TICKMARK_SYNC_MINUTES sets one background sync interval for everyone', async () => {
  const { Config, globalSyncMinutes } = await import('../server/config.js');
  assert.deepEqual([undefined, '', ' ', 'abc', '-5', '0', '0.2', '15', ' 10 '].map((v) => globalSyncMinutes({ TICKMARK_SYNC_MINUTES: v })),
    [null, null, null, null, null, 0, 1, 15, 10]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-sync-'));
  const before = process.env.TICKMARK_SYNC_MINUTES;
  try {
    delete process.env.TICKMARK_SYNC_MINUTES;
    const c = new Config(dir);
    c.update({ serverSyncMinutes: 3 });
    assert.equal(c.serverSyncMinutes, 3);
    assert.equal(c.public().serverSyncGlobal, false);
    process.env.TICKMARK_SYNC_MINUTES = '15';
    assert.equal(c.serverSyncMinutes, 15);
    assert.deepEqual([c.public().serverSyncMinutes, c.public().serverSyncGlobal], [15, true]);
    c.update({ serverSyncMinutes: 99 });
    delete process.env.TICKMARK_SYNC_MINUTES;
    assert.equal(c.serverSyncMinutes, 3, 'their own value is kept for when it is unset');
  } finally {
    if (before === undefined) delete process.env.TICKMARK_SYNC_MINUTES; else process.env.TICKMARK_SYNC_MINUTES = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
