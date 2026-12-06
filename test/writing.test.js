import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toggleWrap, makeLink, toggleHeading, toggleList, tableAt, tableTab, tableEnter, tableEdit, formatTable, splitRow,
  findAll, expand, replaceAllEdit, inFence, wordAt, isUrl } from '../public/shared/writing.js';

const run = (text, r) => text.slice(0, r.from) + r.text + text.slice(r.to);

test('bold wraps the selection, and again takes it off', () => {
  const t = 'say hello world';
  const r = toggleWrap(t, 4, 9, '**');
  assert.equal(run(t, r), 'say **hello** world');
  assert.deepEqual(r.sel, [6, 11]);
  const t2 = run(t, r);
  const back = toggleWrap(t2, r.sel[0], r.sel[1], '**');
  assert.equal(run(t2, back), t);
  // Selecting the marks too also unwraps.
  assert.equal(run(t2, toggleWrap(t2, 4, 13, '**')), t);
});

test('no selection: the word under the caret; outside a word: an empty pair', () => {
  const t = 'say hello world';
  const r = toggleWrap(t, 6, 6, '**');
  assert.equal(run(t, r), 'say **hello** world');
  assert.deepEqual(r.sel, [8, 8], 'caret stays in the word');
  const e = toggleWrap('a  b', 2, 2, '*');
  assert.equal(run('a  b', e), 'a ** b');
  assert.deepEqual(e.sel, [3, 3]);
  assert.equal(run('a ** b', toggleWrap('a ** b', 3, 3, '*')), 'a  b', 'pressing again removes the empty pair');
});

test('italic does not mistake bold for italic', () => {
  const t = '**hello** x';
  assert.equal(run(t, toggleWrap(t, 2, 7, '*')), '***hello*** x');
  const t3 = '***hello*** x';
  assert.equal(run(t3, toggleWrap(t3, 3, 8, '*')), '**hello** x');
  assert.equal(run('*hi*', toggleWrap('*hi*', 1, 3, '*')), 'hi');
});

test('spaces at the ends of a selection stay outside the marks', () => {
  const t = 'a big deal';
  assert.equal(run(t, toggleWrap(t, 1, 6, '~~')), 'a ~~big~~ deal');
});

test('links', () => {
  const t = 'see the docs';
  const r = makeLink(t, 8, 12);
  assert.equal(run(t, r), 'see the [docs]()');
  assert.deepEqual(r.sel, [15, 15]);
  const u = 'go https://x.org now';
  const r2 = makeLink(u, 3, 16);
  assert.equal(run(u, r2), 'go [](https://x.org) now');
  assert.deepEqual(r2.sel, [4, 4]);
  const l = '[docs](https://x)';
  assert.equal(run(l, makeLink(l, 1, 5)), 'docs', 'again on a link unlinks it');
  assert.equal(run('', makeLink('', 0, 0)), '[]()');
  assert.ok(isUrl('https://a.b/c?d') && !isUrl('hello there'));
});

test('headings: set a level, the same level again makes it plain', () => {
  const t = 'one\ntwo\nthree';
  const r = toggleHeading(t, 5, 2);
  assert.equal(run(t, r), 'one\n## two\nthree');
  assert.deepEqual(r.sel, [8, 8]);
  const t2 = run(t, r);
  assert.equal(run(t2, toggleHeading(t2, 9, 3)), 'one\n### two\nthree');
  assert.equal(run(t2, toggleHeading(t2, 9, 2)), t);
});

test('list toggle', () => {
  assert.equal(run('  milk', toggleList('  milk', 3)), '  - milk');
  assert.equal(run('- [ ] milk', toggleList('- [ ] milk', 8)), 'milk');
  assert.equal(run('1. milk', toggleList('1. milk', 5)), 'milk');
});

test('word boundaries', () => {
  assert.deepEqual(wordAt("it's here", 1), [0, 4]);
  assert.deepEqual(wordAt('a  b', 2), [2, 2]);
});

test('tables: found only with a separator row, not in code', () => {
  const lines = ['x', '| a | b |', '|---|:-:|', '| 1 | 2 |', '', 'y'];
  assert.deepEqual(tableAt(lines, 3), { start: 1, end: 4 });
  assert.equal(tableAt(lines, 0), null);
  assert.equal(tableAt(['a | b', 'c | d'], 0), null);
  assert.equal(tableAt(['```', '| a |', '|---|', '```'], 1), null);
  assert.deepEqual(splitRow('| a `x|y` | b \\| c |'), ['a `x|y`', 'b \\| c']);
});

test('formatTable lines columns up and keeps alignment', () => {
  assert.deepEqual(formatTable(['|a|bbbbb|', '|:-|-:|', '|ccc|d|']), [
    '| a   | bbbbb |',
    '| :-- | ----: |',
    '| ccc |     d |',
  ]);
  assert.deepEqual(formatTable(['| x |', '|:-:|', '| abcde |']), ['|   x   |', '| :---: |', '| abcde |']);
  assert.deepEqual(formatTable(['| a | b |', '|---|---|', '| 1 |']), ['| a   | b   |', '| --- | --- |', '| 1   |     |'], 'short rows get empty cells');
});

test('Tab moves to the next cell (formatting the table), Shift+Tab back, last cell adds a row', () => {
  const t = 'Intro\n| a | bb |\n|---|---|\n| 1 | 2 |\nafter';
  const r = tableTab(t, 8, 1); // in "a"
  const out = run(t, r);
  assert.equal(out, 'Intro\n| a   | bb  |\n| --- | --- |\n| 1   | 2   |\nafter');
  assert.equal(out.slice(r.sel[0], r.sel[1]), 'bb');
  const r2 = tableTab(out, r.sel[0], 1); // from bb to the next row's first cell
  assert.equal(run(out, r2).slice(r2.sel[0], r2.sel[1]), '1');
  const r3 = tableTab(out, r.sel[0], -1);
  assert.equal(run(out, r3).slice(r3.sel[0], r3.sel[1]), 'a');
  const last = out.indexOf('2   |');
  const r4 = tableTab(out, last, 1);
  const o4 = run(out, r4);
  assert.equal(o4, 'Intro\n| a   | bb  |\n| --- | --- |\n| 1   | 2   |\n|     |     |\nafter');
  assert.equal(o4.slice(0, r4.sel[0]).split('\n').length, 5, 'caret on the new row');
  assert.equal(tableTab('plain text', 3, 1), null);
});

test('Enter in a table row starts a new row below', () => {
  const t = '| a | b |\n|---|---|\n| 1 | 2 |';
  const r = tableEnter(t, t.length);
  const out = run(t, r);
  assert.equal(out, '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n|     |     |');
  assert.equal(out.slice(0, r.sel[0]).split('\n').length, 4);
  assert.equal(tableEnter(t, 2), null, 'not on the header row');
  const r2 = tableEnter(t, 1 + t.indexOf('\n'));
  assert.equal(run(t, r2).split('\n')[2].trim(), '|     |     |', 'on the separator: a first body row');
});

test('table palette commands: format, add row, add column', () => {
  const t = '|a|b|\n|-|-|\n|1|2|';
  assert.equal(run(t, tableEdit(t, 1, 'format')), '| a   | b   |\n| --- | --- |\n| 1   | 2   |');
  const c = run(t, tableEdit(t, 1, 'column'));
  assert.equal(c, '| a   |     | b   |\n| --- | --- | --- |\n| 1   |     | 2   |');
  assert.equal(run(t, tableEdit(t, t.length, 'row')).split('\n').length, 4);
  assert.equal(tableEdit('no table', 2), null);
});

test('find: plain, match case, whole word, pattern', () => {
  const t = 'Cat cat concat CAT';
  assert.equal(findAll(t, 'cat').length, 4);
  assert.equal(findAll(t, 'cat', { matchCase: true }).length, 2);
  assert.deepEqual(findAll(t, 'cat', { word: true }).map((m) => m.s), [0, 4, 15]);
  assert.equal(findAll(t, 'c.t', {}).length, 0, 'a dot is a dot without the pattern option');
  assert.equal(findAll(t, 'c.t', { regex: true }).length, 4);
  assert.throws(() => findAll(t, '(', { regex: true }), /Not a valid pattern/);
  assert.deepEqual(findAll('', 'x'), []);
  assert.deepEqual(findAll('aaa', 'a*', { regex: true }).length, 1, 'empty matches are skipped');
});

test('replace all is one edit, with $1 groups in pattern mode', () => {
  const t = 'Jo Smith, Al Jones';
  const ms = findAll(t, '(\\w+) (\\w+)', { regex: true });
  const r = replaceAllEdit(t, ms, '$2 $1', true);
  assert.equal(run(t, r), 'Smith Jo, Jones Al');
  assert.equal(r.count, 2);
  const p = findAll('a.b a.b', 'a.b');
  assert.equal(run('a.b a.b', replaceAllEdit('a.b a.b', p, '$1', false)), '$1 $1', 'no $ expansion without the pattern option');
  assert.equal(expand('[$&]', 'xyz', { s: 1, e: 2, groups: [] }, true), '[y]');
  assert.equal(replaceAllEdit('abc', [], 'x'), null);
});

test('inFence', () => {
  const t = 'a\n```\ncode\n```\nb';
  assert.equal(inFence(t, t.indexOf('code')), true);
  assert.equal(inFence(t, t.length), false);
});
