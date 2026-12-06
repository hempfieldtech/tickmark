// Habits → Edit goal…: editHabitLine changes a habit's name, goal and rule in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editHabitLine, habitTitle, parseGoal } from '../public/shared/habits.js';
import { parseRecurrence } from '../public/shared/recur.js';

const LINE = '- [ ] Write #writing 🎯 500 words in Writing/ ⏫ 🔁 every day 📅 2026-12-05 09:00 ^tabc123';

test('editHabitLine: a new goal number keeps everything else', () => {
  const { line } = editHabitLine(LINE, { title: 'Write', goal: { goal: 800, metric: 'words', scope: ['Writing/'] }, rule: parseRecurrence('every day') });
  assert.equal(line, LINE.replace('🎯 500', '🎯 800'));
});

test('editHabitLine: measure, scope, name and rule', () => {
  const { line } = editHabitLine(LINE, { title: 'Get things done', goal: { goal: 3, metric: 'tasks', scope: ['A/', 'B.md'] }, rule: parseRecurrence('every weekday') });
  assert.match(line, /^- \[ \] Get things done #writing 🎯 3 tasks in A\/, B\.md ⏫ 🔁 every weekday 📅 2026-12-05 09:00 \^tabc123$/);
  assert.deepEqual(parseGoal(line), { goal: 3, metric: 'tasks', scope: ['A/', 'B.md'] });
});

test('editHabitLine: from some notes back to all notes, and one task', () => {
  const { line } = editHabitLine(LINE, { goal: { goal: 1, metric: 'tasks', scope: [] } });
  assert.equal(line, '- [ ] Write #writing 🎯 1 task ⏫ 🔁 every day 📅 2026-12-05 09:00 ^tabc123');
});

test('editHabitLine: an unchanged rule is left as typed', () => {
  const l = '  - [/] Read 🎯 2 tasks 🔁 every day until 2027-01-01';
  const { line } = editHabitLine(l, { title: 'Read', goal: { goal: 2, metric: 'tasks', scope: [] }, rule: parseRecurrence('every day until 2027-01-01') });
  assert.equal(line, l);
});

test('editHabitLine: a goal is added before the rule when the line has none', () => {
  assert.equal(editHabitLine('- [ ] Walk 🔁 every day', { goal: { goal: 2, metric: 'tasks', scope: [] } }).line, '- [ ] Walk 🎯 2 tasks 🔁 every day');
});

test('editHabitLine: refuses what it cannot do safely', () => {
  assert.ok(editHabitLine('Just text', { title: 'x' }).error);
  assert.ok(editHabitLine(LINE, { title: '  ' }).error);
  // A tag in the middle of the name: the name Habits shows isn't in the line as one piece.
  assert.ok(editHabitLine('- [ ] Write #big daily 🎯 5 words 🔁 every day', { title: 'Write lots' }).error);
});

test('habitTitle drops the goal and tags', () => {
  assert.equal(habitTitle('Write #writing 🎯 500 words in Writing/'), 'Write');
});

test('editHabitLine: Edit habit… sets due, priority, account tag, and drops a goal', () => {
  const l = '- [ ] Walk #home 🔁 every day 📅 2026-12-05 ^w1';
  assert.equal(editHabitLine(l, { due: '2026-12-08 07:30' }).line, '- [ ] Walk #home 🔁 every day 📅 2026-12-08 07:30 ^w1');
  assert.equal(editHabitLine(l, { due: null }).line, '- [ ] Walk #home 🔁 every day ^w1');
  assert.equal(editHabitLine(l, { due: '2026-12-05' }).line, l, 'same date: untouched');
  assert.equal(editHabitLine(l, { priority: '🔺' }).line, '- [ ] Walk #home 🔺 🔁 every day 📅 2026-12-05 ^w1');
  assert.equal(editHabitLine('- [ ] Walk 🔺 🔁 every day', { priority: '🔺' }).line, '- [ ] Walk 🔺 🔁 every day', 'kept as typed');
  assert.equal(editHabitLine('- [ ] Walk ⏫ 🔁 every day', { priority: '' }).line, '- [ ] Walk 🔁 every day');
  assert.equal(editHabitLine(l, { tags: { remove: ['home'], add: 'task' } }).line, '- [ ] Walk #task 🔁 every day 📅 2026-12-05 ^w1');
  assert.equal(editHabitLine('- [ ] Walk 🔁 every day', { tags: { add: 'task' } }).line, '- [ ] Walk #task 🔁 every day');
  assert.equal(editHabitLine(LINE, { goal: null }).line, '- [ ] Write #writing ⏫ 🔁 every day 📅 2026-12-05 09:00 ^tabc123');
  assert.equal(editHabitLine(LINE, { rule: parseRecurrence('every 2 days when done') }).line, LINE.replace('every day', 'every 2 days when done'));
  assert.ok(editHabitLine(l, { due: 'soon' }).error);
});
