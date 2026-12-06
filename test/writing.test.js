// Footnotes and callouts (shared/writing-md.js), the zip writer (shared/zip.js) and the Word export
// (shared/docx.js). The DOM half (numbering footnotes in the preview) is in test/browser/specs/writing-output.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { Marked } from '../public/vendor/marked.esm.js';
import { writingExtensions, parseCalloutHead } from '../public/shared/writing-md.js';
import { zip, crc32 } from '../public/shared/zip.js';
import { buildDocx } from '../public/shared/docx.js';

const marked = () => new Marked({ gfm: true, extensions: writingExtensions });

/** The files in a zip, read back from its central directory: name → { method, data }. */
function unzip(buf) {
  buf = Buffer.from(buf);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'has an end record');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const crc = buf.readUInt32LE(at + 16), size = buf.readUInt32LE(at + 20), nlen = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nlen).toString();
    assert.equal(buf.readUInt32LE(local), 0x04034b50);
    const lnlen = buf.readUInt16LE(local + 26), extra = buf.readUInt16LE(local + 28);
    const data = buf.subarray(local + 30 + lnlen + extra, local + 30 + lnlen + extra + size);
    assert.equal(zlib.crc32(data), crc, `crc of ${name}`);
    out[name] = data.toString();
    at += 46 + nlen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

test('writing: footnote references and notes', () => {
  const html = marked().parse('Text.[^1] More[^b].\n\n[^1]: The **note**\n  carried on\n[^b]: Second\n');
  assert.match(html, /<sup class="fn-ref" data-fn="1"><a href="#">1<\/a><\/sup>/);
  assert.match(html, /<div class="fn-def" data-fn="1">The <strong>note<\/strong>\ncarried on<\/div>/);
  assert.match(html, /<div class="fn-def" data-fn="b">Second<\/div>/);
  // A note right under a paragraph (no blank line) is still a note, not more of the paragraph.
  assert.match(marked().parse('Para[^1]\n[^1]: Note\n'), /<p>Para<sup[^]*<\/p>\n<div class="fn-def"/);
  // In code, and ids with markup, nothing happens / it's escaped.
  assert.doesNotMatch(marked().parse('`a[^1]`'), /fn-ref/);
  assert.match(marked().parse('x[^"><img>]'), /data-fn="&quot;&gt;&lt;img&gt;"/);
});

test('writing: callouts', () => {
  assert.deepEqual(parseCalloutHead('[!WARNING]- Careful'), { type: 'warning', kind: 'warning', icon: '⚠', fold: '-', title: 'Careful' });
  assert.equal(parseCalloutHead('[!] x'), null);
  assert.equal(parseCalloutHead('plain'), null);
  const h = marked().parse('> [!tip] Good *idea*\n> Body text\n> - [ ] a task\n\n> plain quote\n');
  assert.match(h, /^<div class="callout" data-callout="tip" data-type="tip"><div class="callout-title"><span class="callout-icon" aria-hidden="true">💡<\/span> <span class="callout-label">Good <em>idea<\/em><\/span><\/div><div class="callout-body"><p>Body text<\/p>/);
  assert.match(h, /type="checkbox"/, 'a task inside a callout is still a checkbox');
  assert.match(h, /<blockquote>\n<p>plain quote<\/p>/, 'a plain quote stays a quote');
  assert.match(marked().parse('> [!faq]-\n> hidden'), /^<details class="callout" data-callout="question" data-type="faq"><summary class="callout-title">.*Faq<\/span><\/summary>/);
  assert.match(marked().parse('> [!note]+ Open\n> x'), /<details [^>]* open>/);
  // GitHub style, and an unknown type, which shows as a note under its own name.
  assert.match(marked().parse('> [!IMPORTANT]\n> x'), /data-callout="important"/);
  assert.match(marked().parse('> [!recipe] Soup\n> x'), /data-callout="note" data-type="recipe"/);
  assert.match(marked().parse('> [!x"><b>] T\n> y'), /^<blockquote>/, 'a type with markup is no callout');
});

test('zip: stored entries that read back', () => {
  const z = zip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/ü.xml', data: new Uint8Array([1, 2, 3]) }], new Date(2026, 11, 6, 12, 30));
  const files = unzip(z);
  assert.deepEqual(Object.keys(files), ['a.txt', 'dir/ü.xml']);
  assert.equal(files['a.txt'], 'hello');
  assert.equal(crc32(new TextEncoder().encode('hello')), zlib.crc32('hello'));
});

test('docx: a note becomes a Word document', () => {
  const md = marked();
  const text = [
    '# Title', '', 'Some **bold**, *it*, ~~gone~~, `code` & <b>raw</b> [link](https://example.com/?a=1&b=2) [bad](javascript:alert(1)).[^n]',
    '', '[^n]: A footnote', '', '- [ ] open', '- [x] done', '- [/] going', '  - plain sub', '',
    '3. three', '4. four', '', 'Between.', '', '1. again', '', '> [!warning] Careful', '> Inside', '', '```js', 'let a = 1;\nlet b = 2;', '```',
    '', '| A | B |', '|---|---|', '| 1 | 2 |', '', '---', '', '<div>html block</div>', '', '![a cat](cat.png)',
  ].join('\n');
  const files = unzip(buildDocx([{ title: '', tokens: md.lexer(text) }, { title: 'Chapter <2>', tokens: md.lexer('Second part') }]));
  for (const f of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/footnotes.xml', 'word/settings.xml', 'word/_rels/document.xml.rels']) assert.ok(files[f], f);
  const doc = files['word/document.xml'];
  assert.match(doc, /<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t xml:space="preserve">Title<\/w:t>/);
  assert.match(doc, /<w:b\/><\/w:rPr><w:t xml:space="preserve">bold/);
  assert.match(doc, /<w:strike\/>/);
  assert.match(doc, /&amp; /, 'text is escaped');
  assert.doesNotMatch(doc, /<b>|html block/, 'raw HTML is left out');
  assert.match(doc, /<w:hyperlink r:id="rIdL1"/);
  assert.match(files['word/_rels/document.xml.rels'], /Target="https:\/\/example.com\/\?a=1&amp;b=2" TargetMode="External"/);
  assert.doesNotMatch(files['word/_rels/document.xml.rels'], /javascript/, 'unsafe links are plain text');
  assert.match(doc, /☐ <\/w:t>.*open/); assert.match(doc, /☑ /); assert.match(doc, /◐ /);
  assert.doesNotMatch(doc, /\[\/\]/);
  assert.match(doc, /<w:footnoteReference w:id="1"\/>/);
  assert.match(files['word/footnotes.xml'], /<w:footnote w:id="1">.*A footnote/);
  assert.doesNotMatch(doc, /A footnote/, 'the note text is in the footnotes, not the body');
  assert.match(files['word/numbering.xml'], /<w:num w:numId="2"><w:abstractNumId w:val="1"\/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"\/>/);
  assert.match(files['word/numbering.xml'], /<w:num w:numId="3">.*<w:startOverride w:val="1"\/>/);
  assert.match(doc, /<w:numId w:val="1"\/>.*plain sub/);
  assert.match(doc, /w:fill="FDF1E2".*Careful/);
  assert.match(doc, /<w:pStyle w:val="Code"\/>.*let a = 1;<\/w:t><\/w:r><w:r><w:rPr>.*<w:br\/><w:t xml:space="preserve">let b = 2;/);
  assert.match(doc, /<w:tbl>.*<w:tblHeader\/>/);
  assert.match(doc, /\[a cat\]/);
  assert.match(doc, /<w:pageBreakBefore\/><\/w:pPr><w:r><w:t xml:space="preserve">Chapter &lt;2&gt;/, 'each later part starts a new page under its title');
  // Every file is well-formed enough to have balanced w:p elements.
  assert.equal((doc.match(/<w:p>|<w:p\/>/g) || []).length + (doc.match(/<w:p /g) || []).length, (doc.match(/<w:p\/>/g) || []).length + (doc.match(/<\/w:p>/g) || []).length);
});
