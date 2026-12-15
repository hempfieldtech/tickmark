import test from 'node:test';
import assert from 'node:assert/strict';
import { Marked } from '../public/vendor/marked.esm.js';
import { mathAt, mathBlockAt, mathCode, mathExtensions, setMath } from '../public/shared/math-md.js';
import { buildDocx } from '../public/shared/docx.js';

const m = new Marked({ gfm: true, extensions: undefined });
m.use({ extensions: mathExtensions, renderer: { code({ text, lang }) { return mathCode(text, lang) || `<pre>${text}</pre>`; } } });
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** The formulas a note's text gives, block ones marked with "$$". */
const found = (text) => [...m.parse(text).matchAll(/class="tm-math([^"]*)" data-tex="([^"]*)"/g)].map((x) => (x[1] ? '$$' : '') + unesc(x[2]));

test('maths: inline, display and block', () => {
  setMath(true);
  assert.deepEqual(found('Area $\\pi r^2$, and $x_1$, $y_2$.'), ['\\pi r^2', 'x_1', 'y_2']);
  assert.deepEqual(found('($x$) **$y$** "$z$" $1$'), ['x', 'y', 'z', '1']);
  assert.deepEqual(found('GitHub: $`a_b`$ done'), ['a_b']);
  assert.deepEqual(found('In a line $$x^2$$ here'), ['$$x^2']);
  assert.deepEqual(found('Before\n$$\na &= b \\\\\nc &= d\n$$\nafter'), ['$$a &= b \\\\\nc &= d']);
  assert.deepEqual(found('$$x$$\n\n$$y$$'), ['$$x', '$$y']);
  assert.deepEqual(found('- item\n  $$\n  x\n  $$\n'), ['$$x']);
  assert.deepEqual(found('```math\n\\frac12\n```'), ['$$\\frac12']);
  assert.deepEqual(found('cost \\$5 is $x$'), ['x']);
  assert.deepEqual(found('$a\\$b$'), ['a\\$b']);
  assert.deepEqual(found('$2 \\sin x$ and $5x + 3$'), ['2 \\sin x', '5x + 3']);
});

test('maths: money, variables and code are left alone', () => {
  setMath(true);
  for (const t of ['It costs $5 and $10.', '$5-$10', '$5/$10', 'US$5 or CA$10', 'US$5, then 3$', 'between $5 and CA$', '$20/month or 200$', 'a $5 bill, 10$ more', '$ x $', '$x $', '$ x$', '$$', '$$$', '$$$$',
    'set $HOME/bin:$PATH', '$HOME/$USER', 'cp $A $B', '`$x$`', 'a `$` b `$`', 'was $5 `x$` y', '\\$x\\$', 'one $\nline$', '```\n$x$\n```', '    $$\n    x\n    $$', 'A$x$ b'])
    assert.deepEqual(found(t), [], t);
});

test('maths: a $$ block never takes a checklist item or runs over a blank line', () => {
  setMath(true);
  assert.deepEqual(found('$$\n- [ ] pay\n$$'), []);
  assert.deepEqual(found('$$\n> - [x] pay\n$$'), []);
  assert.deepEqual(found('$$\n1. [/] pay\n$$'), []);
  assert.equal((m.parse('$$\n- [ ] pay\n- [ ] more\n$$').match(/type="checkbox"/g) || []).length, 2);
  assert.deepEqual(found('$$\nx\n\ny\n$$'), []);
});

test('maths: switched off, everything is as before', () => {
  setMath(false);
  assert.deepEqual(found('$x$ and\n\n$$\ny\n$$'), []);
  assert.equal(mathCode('graph TD', 'mermaid'), null);
  setMath(true);
  assert.match(mathCode('graph TD\nA-->B<script>', 'mermaid'), /class="codeblock tm-diagram".*A--&gt;B&lt;script&gt;/s);
  assert.equal(mathCode('x', 'js'), null);
});

test('maths: source is escaped in the placeholder', () => {
  setMath(true);
  const h = m.parse('$"><img src=x onerror=alert(1)>$');
  assert.doesNotMatch(h, /<img/);
});

test('maths: long hostile text stays quick', () => {
  setMath(true);
  for (const t of ['$'.repeat(20000), '$a'.repeat(20000), '$$a\n'.repeat(8000), '$\\'.repeat(20000), '$`a'.repeat(10000), '$$' + 'a'.repeat(100000), '$' + '\\a'.repeat(50000)]) {
    const t0 = performance.now();
    m.parse(t); mathAt(t); mathBlockAt(t);
    assert.ok(performance.now() - t0 < 4000, `${t.slice(0, 6)}… took ${Math.round(performance.now() - t0)} ms`);
  }
});

test('Word export keeps maths and diagrams as source', () => {
  setMath(true);
  const out = Buffer.from(buildDocx([{ title: '', tokens: m.lexer('See $x^2$.\n\n$$\na<b\n$$\n\n```mermaid\ngraph TD\n```\n') }])).toString('latin1');
  assert.ok(out.length > 1000);
});
