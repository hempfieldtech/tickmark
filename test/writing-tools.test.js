// Writing tools: outline and section moves, reading time and prose stats, word goals per note,
// daily notes, unlinked mentions, writing stats (public/shared/writing-tools.js), and the server parts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  outline, sectionAt, moveSection, moveSectionStep, readingMinutes, readingTime, proseStats, noteGoal, goalProgress,
  dailyPath, dailyDay, nearbyDaily, addDay, findMentions, linkMention, writingStats, cleanFolder,
} from '../public/shared/writing-tools.js';
import { Index } from '../server/db.js';
import { cleanPrefs } from '../server/config.js';

const NOTE = `---
title: x
---
# One
intro
## One.a
text a

# Two
\`\`\`
# not a heading
\`\`\`
two text #tag
## Two.a #sync
more
`;

test('outline: headings with their section ends, skipping code and frontmatter', () => {
  const o = outline(NOTE);
  assert.deepEqual(o.map((h) => [h.level, h.name, h.line, h.end]), [
    [1, 'One', 3, 8], [2, 'One.a', 5, 8], [1, 'Two', 8, 16], [2, 'Two.a', 13, 16],
  ]);
  assert.equal(sectionAt(o, 0), -1);
  assert.equal(sectionAt(o, 6), 1);
  assert.equal(sectionAt(o, 9), 2);
});

test('moveSection: whole sections move, with their sub-headings', () => {
  const t = '# A\na\n## A1\na1\n\n# B\nb\n\n# C\nc\n';
  // B before A
  assert.equal(moveSection(t, 5, 0), '# B\nb\n\n# A\na\n## A1\na1\n\n# C\nc\n');
  // A (with A1) to the end
  assert.equal(moveSection(t, 0, t.split('\n').length - 1), '# B\nb\n\n# C\nc\n\n# A\na\n## A1\na1\n');
  // C (last, no blank line after) before B: gets a blank line so it doesn't touch B
  assert.equal(moveSection(t, 8, 5), '# A\na\n## A1\na1\n\n# C\nc\n\n# B\nb\n');
  // into itself or where it is: unchanged
  assert.equal(moveSection(t, 0, 2), t);
  assert.equal(moveSection(t, 0, 0), t);
  assert.equal(moveSection(t, 0, 5), t);
  // a sub-section moves alone
  assert.equal(moveSection(t, 2, 0), '## A1\na1\n\n# A\na\n# B\nb\n\n# C\nc\n');
  // no trailing newline stays that way
  assert.equal(moveSection('# A\na\n# B\nb', 2, 0), '# B\nb\n\n# A\na');
});

test('moveSectionStep: up and down among neighbours', () => {
  const t = '# A\na\n\n# B\nb\n\n# C\nc\n';
  assert.equal(moveSectionStep(t, 3, -1), '# B\nb\n\n# A\na\n\n# C\nc\n');
  assert.equal(moveSectionStep(t, 3, 1), '# A\na\n\n# C\nc\n\n# B\nb\n');
  assert.equal(moveSectionStep(t, 0, -1), t, 'first one cannot go up');
  assert.equal(moveSectionStep(t, 6, 1), t, 'last one cannot go down');
});

test('reading time and prose stats', () => {
  assert.equal(readingMinutes(0), 0);
  assert.equal(readingMinutes(10), 1);
  assert.equal(readingMinutes(460), 2);
  assert.equal(readingTime(230 * 75), '1 h 15 min read');
  const s = proseStats('# Title\n\nOne sentence here. Another one! A third?\n\nSecond paragraph without an end\n\n- item one\n- item two.\n\n```\ncode. code.\n```\nVersion 3.5 is out, e.g. today.');
  assert.equal(s.paragraphs, 5);
  assert.equal(s.sentences, 7);
  assert.ok(s.avgSentence > 0);
});

test('noteGoal and goalProgress', () => {
  assert.equal(noteGoal('# x'), null);
  assert.deepEqual(noteGoal('---\nword-goal: 1500\n---\nx'), { goal: 1500, due: null });
  assert.deepEqual(noteGoal('---\nword-goal: "800"\nword-goal-due: 2026-12-31\n---\n'), { goal: 800, due: '2026-12-31' });
  assert.equal(noteGoal('---\nword-goal: 0\n---\n'), null);
  const p = goalProgress(820, { goal: 1500, due: '2026-12-10' }, '2026-12-06');
  assert.equal(p.left, 680); assert.equal(p.daysLeft, 5); assert.equal(p.perDay, 136); assert.equal(p.met, false);
  assert.ok(Math.abs(p.pct - 820 / 1500) < 1e-9);
  assert.equal(goalProgress(1600, { goal: 1500 }, '2026-12-06').met, true);
  assert.equal(goalProgress(100, { goal: 1500, due: '2026-12-01' }, '2026-12-06').late, true);
});

test('daily notes: paths, days and neighbours', () => {
  assert.equal(dailyPath('Journal', '2026-12-06'), 'Journal/2026-12-06.md');
  assert.equal(dailyPath('', '2026-12-06'), '2026-12-06.md');
  assert.equal(cleanFolder('/Journal//2026/'), 'Journal/2026');
  assert.equal(dailyDay('Journal', 'Journal/2026-12-06.md'), '2026-12-06');
  assert.equal(dailyDay('journal', 'Journal/2026-12-06.md'), '2026-12-06');
  assert.equal(dailyDay('Journal', 'Other/2026-12-06.md'), null);
  assert.equal(dailyDay('', '2026-12-06.md'), '2026-12-06');
  const ps = ['Journal/2026-12-01.md', 'Journal/2026-12-04.md', 'Journal/2026-12-09.md', 'Notes.md'];
  assert.equal(nearbyDaily('Journal', ps, '2026-12-06', -1), '2026-12-04');
  assert.equal(nearbyDaily('Journal', ps, '2026-12-06', 1), '2026-12-09');
  assert.equal(nearbyDaily('Journal', ps, '2026-12-01', -1), null);
  assert.equal(addDay('2026-12-31', 1), '2027-01-01');
});

test('findMentions skips links, code, tags and frontmatter; linkMention links one', () => {
  const c = '---\nabout: Project Atlas\n---\nWe started Project Atlas today. See [[Project Atlas]] and [Project Atlas](x.md).\n`Project Atlas` in code\n#project-atlas tag\nThe project atlass is not it. project atlas again!';
  const m = findMentions(c, 'Project Atlas');
  assert.deepEqual(m.map((x) => [x.line, x.col]), [[3, 11], [6, 30]]);
  assert.equal(m[0].text, 'We started Project Atlas today.');
  assert.equal(findMentions(c, 'ab').length, 0, 'names under 3 characters are too noisy');
  const out = linkMention(c, m[1], 'Project Atlas');
  assert.match(out.split('\n')[6], /\[\[Project Atlas\|project atlas\]\] again!$/);
  assert.match(linkMention(c, m[0], 'Project Atlas', 'Work/Project Atlas').split('\n')[3], /^We started \[\[Work\/Project Atlas\|Project Atlas\]\] today/);
  assert.equal(linkMention(c, { line: 3, col: 0, len: 5 }, 'Project Atlas'), null, 'text moved: refused');
});

test('writingStats: totals, streaks, top notes', () => {
  const rows = [
    { path: 'A.md', day: '2026-12-06', start: 100, now: 250 },
    { path: 'Book/Ch1.md', day: '2026-12-06', start: 0, now: 50 },
    { path: 'Book/Ch1.md', day: '2026-12-05', start: 0, now: 300 },
    { path: 'A.md', day: '2026-12-04', start: 500, now: 400 }, // shrank: 0
    { path: 'A.md', day: '2026-12-03', start: 0, now: 10 },
    { path: 'A.md', day: '2026-11-01', start: 0, now: 1000 },
  ];
  const s = writingStats(rows, '2026-12-06');
  assert.equal(s.days['2026-12-06'], 200);
  assert.equal(s.days['2026-12-04'], undefined);
  assert.equal(s.week, 510);
  assert.equal(s.thisMonth, 510);
  assert.equal(s.total, 1510);
  assert.equal(s.streak, 2);
  assert.equal(s.best, 2);
  assert.deepEqual(s.bestDay, { day: '2026-11-01', words: 1000 });
  assert.equal(s.first, '2026-11-01');
  assert.deepEqual(s.notes[0], { path: 'Book/Ch1.md', words: 350 });
  assert.deepEqual(s.folders.map((f) => f.folder), ['Book', '']);
  assert.equal(writingStats(rows, '2026-12-07').streak, 2, 'today still open: counts to yesterday');
});

test('index: goals in the note list, mentions and writing stats', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-writing-'));
  const ix = new Index(path.join(dir, 'i.sqlite'));
  ix.today = () => '2026-12-06';
  ix.indexFile('Story.md', '---\nword-goal: 1000\nword-goal-due: 2026-12-20\n---\none two three', { fresh: true });
  ix.indexFile('Notes.md', 'Something about the Story here. And [[Story]] linked.');
  ix.indexFile('Other.md', 'A story without a capital is a mention too.');
  ix.indexFile('Plain.md', 'nothing');
  assert.deepEqual(ix.goals(), { 'Story.md': { goal: 1000, due: '2026-12-20', words: 3 } });
  const m = ix.mentions('Story.md');
  assert.deepEqual(m.map((x) => [x.path, x.line, x.col]), [['Notes.md', 0, 20], ['Other.md', 0, 2]]);
  const s = ix.writingStats();
  assert.equal(s.days['2026-12-06'], 3);
  // a goal removed: gone from the list
  ix.indexFile('Story.md', 'one two three four');
  assert.deepEqual(ix.goals(), {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test('prefs: daily note folder, template and name are checked', () => {
  assert.deepEqual(cleanPrefs({}, { daily: { folder: '/Journal/', template: 'Daily' } }).daily, { folder: 'Journal', template: 'Daily', name: '' });
  assert.deepEqual(cleanPrefs({}, { daily: { folder: '', template: '' } }).daily, { folder: '', template: '', name: '' });
  assert.equal(cleanPrefs({}, { daily: { folder: 'J', name: ' Log {{date:DD/MM/YYYY}} ' } }).daily.name, 'Log {{date:DD/MM/YYYY}}');
  assert.throws(() => cleanPrefs({}, { daily: { folder: 'J', name: 'a/b' } }), /Daily note name/);
  assert.throws(() => cleanPrefs({}, { daily: { folder: 'J', name: '.hidden {{date}}' } }), /Daily note name/);
  assert.throws(() => cleanPrefs({}, { daily: { folder: 'J', name: 'x'.repeat(121) } }), /Daily note name/);
  assert.throws(() => cleanPrefs({}, { daily: { folder: '../x' } }), /Daily note folder/);
  assert.throws(() => cleanPrefs({}, { daily: 'x' }), /Daily note/);
});
