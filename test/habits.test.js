// Habits: noticing completions of repeating tasks, which days a rule falls on, and streaks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseTasks, toggleLine } from '../public/shared/tasks.js';
import { detectCompletions, scheduledOn, habitStats, habitKey, addDays } from '../public/shared/habits.js';
import { parseRecurrence } from '../public/shared/recur.js';
import { Index } from '../server/db.js';

const tasks = (text) => parseTasks(text);
const rule = (s) => parseRecurrence(s);

test('detectCompletions: a check, a date moved on by one occurrence, and what is not a completion', () => {
  const T = '2026-12-02';
  const was = tasks(`- [ ] Run 🔁 every day 📅 ${T} ^aa\n- [ ] Read 🔁 every week 📅 ${T}\n- [ ] Tax 📅 ${T}`);
  // Checked in the app: the line stays open with the next date.
  const ticked = toggleLine(`- [ ] Run 🔁 every day 📅 ${T} ^aa`, 0).replace(/\n$/, '');
  assert.match(ticked, /📅 2026-12-03/);
  const now = tasks(`${ticked}\n- [ ] Read 🔁 every week 📅 ${T}\n- [ ] Tax 📅 2026-12-03`);
  assert.deepEqual(detectCompletions(was, now, 'N.md', T), [{ key: 'aa', occ: T, day: T }]);
  // Without a block id, the note and title name it.
  const r2 = tasks(`- [ ] Run 🔁 every day 📅 ${T} ^aa\n- [ ] Read 🔁 every week 📅 2026-12-09`);
  assert.deepEqual(detectCompletions(was, r2, 'N.md', T), [{ key: 'N.md\u0000Read', occ: T, day: T }]);
  // Postponed by more than one step, or moved back: not a completion.
  assert.deepEqual(detectCompletions(was, tasks(`- [ ] Run 🔁 every day 📅 2026-12-05 ^aa`), 'N.md', T), []);
  assert.deepEqual(detectCompletions(was, tasks(`- [ ] Run 🔁 every day 📅 2026-12-01 ^aa`), 'N.md', T), []);
  // Checked (not moved on yet, e.g. typed [x] in another editor): a completion, once.
  const x = tasks(`- [x] Run 🔁 every day 📅 ${T} ✅ ${T} ^aa`);
  assert.deepEqual(detectCompletions(was, x, 'N.md', T), [{ key: 'aa', occ: T, day: T }]);
  assert.deepEqual(detectCompletions(x, x, 'N.md', T), []);
  // ...and sync then moving it on is not a second one.
  assert.deepEqual(detectCompletions(x, tasks(`- [ ] Run 🔁 every day 📅 2026-12-03 ^aa`), 'N.md', T), []);
  // Cancelled ends the series: nothing to log.
  assert.deepEqual(detectCompletions(was, tasks(`- [-] Run 🔁 every day 📅 ${T} ^aa`), 'N.md', T), []);
  // "When done": the next date counts from today.
  const wd = tasks(`- [ ] Water 🔁 every 3 days when done 📅 2026-11-28 ^w`);
  assert.deepEqual(detectCompletions(wd, tasks(`- [ ] Water 🔁 every 3 days when done 📅 2026-12-05 ^w`), 'N.md', T), [{ key: 'w', occ: '2026-11-28', day: T }]);
});

test('scheduledOn: days, weeks with weekdays and intervals, months, years', () => {
  assert.ok(scheduledOn(rule('every day'), '2026-12-02', '2026-11-15'));
  assert.ok(scheduledOn(rule('every 2 days'), '2026-12-02', '2026-11-30'));
  assert.ok(!scheduledOn(rule('every 2 days'), '2026-12-02', '2026-12-01'));
  // 2026-12-02 is a Wednesday.
  assert.ok(scheduledOn(rule('every week'), '2026-12-02', '2026-11-25'));
  assert.ok(!scheduledOn(rule('every week'), '2026-12-02', '2026-11-26'));
  assert.ok(scheduledOn(rule('every weekday'), '2026-12-02', '2026-11-27')); // Friday
  assert.ok(!scheduledOn(rule('every weekday'), '2026-12-02', '2026-11-28')); // Saturday
  assert.ok(scheduledOn(rule('every 2 weeks on Monday'), '2026-12-07', '2026-11-23'));
  assert.ok(!scheduledOn(rule('every 2 weeks on Monday'), '2026-12-07', '2026-11-30'));
  assert.ok(scheduledOn(rule('every month on the 15th'), '2026-12-15', '2026-10-15'));
  assert.ok(scheduledOn(rule('every month on the last day'), '2026-12-31', '2026-11-30'));
  assert.ok(scheduledOn(rule('every month on the last Friday'), '2026-12-25', '2026-11-27'));
  assert.ok(!scheduledOn(rule('every month on the last Friday'), '2026-12-25', '2026-11-20'));
  assert.ok(scheduledOn(rule('every year on March 3'), '2027-03-03', '2025-03-03'));
  assert.ok(!scheduledOn(rule('every day until 2026-11-20'), '2026-11-10', '2026-11-21'));
});

test('habitStats: streaks, best run, the 30-day rate, and days before tracking began', () => {
  const today = '2026-12-02';
  const log = (days) => days.map((d) => ({ occ: d, day: d }));
  const h = { rule: rule('every day'), due: '2026-12-02', since: '2026-11-20', log: log(['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']) };
  let s = habitStats(h, today, { from: '2026-11-15' });
  assert.equal(s.streak, 7, 'today is still open, so it does not break the streak');
  assert.equal(s.best, 7);
  assert.equal(s.unit, 'day');
  assert.equal(s.days['2026-11-23'], 'missed');
  assert.equal(s.days['2026-11-18'], 'before', 'not missed: tracking had not begun');
  assert.equal(s.days[today], 'due');
  assert.equal(s.kept, 10);
  assert.equal(s.scheduled, 12, '20 Nov to 1 Dec, today not counted yet');
  // Done today: the streak grows.
  s = habitStats({ ...h, due: '2026-12-03', log: [...h.log, { occ: today, day: today }] }, today, { from: '2026-11-15' });
  assert.equal(s.streak, 8);
  assert.ok(s.doneToday);
  assert.equal(s.days[today], 'done');
  // Done late (a day after it was due, before the next one) still keeps that day.
  const wk = habitStats({ rule: rule('every week on Monday'), due: '2026-12-07', since: '2026-11-01', log: [{ occ: '2026-11-16', day: '2026-11-17' }, { occ: '2026-11-23', day: '2026-11-23' }, { occ: '2026-11-30', day: '2026-12-01' }] }, today);
  assert.equal(wk.streak, 3);
  assert.equal(wk.unit, 'time');
  // "When done": completions close enough together.
  const fl = habitStats({ rule: rule('every 3 days when done'), due: '2026-12-04', since: '2026-11-01', log: log(['2026-11-10', '2026-11-22', '2026-11-25', '2026-11-29', '2026-12-01']) }, today);
  assert.equal(fl.streak, 4);
  assert.ok(fl.flexible);
  assert.equal(fl.days['2026-11-15'], 'off', 'no fixed days, so nothing is missed');
});

test('a skipped occurrence counts against the streak, like a miss', () => {
  const today = '2026-12-03';
  const r = rule('every day');
  const done = (d) => ({ occ: d, day: d, source: 'note' });
  const log = [done('2026-11-28'), done('2026-11-29'), { occ: '2026-11-30', day: '2026-11-30', source: 'skip' }, done('2026-12-01'), done('2026-12-02')];
  let s = habitStats({ rule: r, due: today, since: '2026-11-28', log }, today, { from: '2026-11-25' });
  assert.equal(s.streak, 2, 'the skip breaks the streak');
  assert.equal(s.best, 2);
  assert.equal(s.days['2026-11-30'], 'skip', 'but it still shows as a skip, not a miss');
  assert.equal(s.kept, 4);
  assert.equal(s.scheduled, 5, 'a skipped day counts as not kept');
  // Skipped today: the streak is gone, and today is no longer due.
  s = habitStats({ rule: r, due: '2026-12-04', since: '2026-11-28', log: [...log, { occ: today, day: today, source: 'skip' }] }, today, { from: '2026-11-25' });
  assert.equal(s.streak, 0);
  assert.ok(s.skippedToday && !s.doneToday);
  assert.equal(s.days[today], 'skip');
  // "When done" rules: a skip breaks the chain too.
  const fl = habitStats({ rule: rule('every 3 days when done'), due: '2026-12-06', since: '2026-11-01', log: [done('2026-11-22'), done('2026-11-25'), { occ: '2026-11-28', day: '2026-11-28', source: 'skip' }, done('2026-12-01')] }, today);
  assert.equal(fl.streak, 1);
  assert.equal(fl.best, 2);
  assert.equal(fl.days['2026-11-28'], 'skip');
});

test('the index logs completions when a note changes, and remembers when each habit was first seen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-habits-'));
  const ix = new Index(path.join(dir, 'index.sqlite'));
  ix.today = () => '2026-12-02';
  ix.indexFile('Daily.md', '- [ ] Run 🔁 every day 📅 2026-12-02 ^aa\n');
  let [h] = ix.habits();
  assert.equal(h.key, 'aa');
  assert.equal(h.since, '2026-12-02');
  ix.indexFile('Daily.md', toggleLine('- [ ] Run 🔁 every day 📅 2026-12-02 ^aa\n', 0));
  [h] = ix.habits();
  assert.deepEqual(h.log.map((e) => [e.occ, e.day, e.source]), [['2026-12-02', '2026-12-02', 'note']]);
  // The same occurrence logged again (sync, say) stays one entry.
  ix.habitDone('aa', '2026-12-02', '2026-12-02', 'sync');
  assert.equal(ix.habits()[0].log.length, 1);
  assert.equal(habitKey({ blockId: null, title: 'X' }, 'a.md'), 'a.md\u0000X');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});
