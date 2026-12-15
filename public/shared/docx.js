// Export as Word: a .docx (Office Open XML) written from marked's tokens, no library. It covers what
// notes use: headings (as Word headings, so the navigation pane works), paragraphs with bold, italic,
// strikethrough, code and links, bullet and numbered lists (checklist items as ☐ ☑ ◐ ☒), quotes,
// callouts, code blocks, tables, rules and footnotes (real Word footnotes). Raw HTML in a note is left
// out (only its text would make sense) and pictures become their description; maths and
// diagrams stay as their source text.
//
// buildDocx([{ title, tokens }]) → Uint8Array. Each part starts on a new page with its title as a
// top heading (the folder export: one part per note); `title` may be '' when the note has its own.
// Pure: tokens come from the caller's marked (the app's, with its extensions), no DOM.

import { zip } from './zip.js';

// eslint-disable-next-line no-control-regex
const xml = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// marked leaves entities like &amp; in some token texts; Word needs the characters.
const unent = (s) => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]);
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const SAFE_LINK = /^(https?:|mailto:)/i;
const BOX = { ' ': '☐', x: '☑', X: '☑', '/': '◐', '-': '☒' };
const CALLOUT_FILL = { note: 'E8EEF8', important: 'EFE8F8', tip: 'E6F4EA', question: 'FDF1E2', warning: 'FDF1E2', danger: 'FBE7E5', example: 'F0EAF8', quote: 'F1F1F1' };

class Writer {
  constructor() {
    this.body = [];
    this.links = []; // hyperlink targets → rId
    this.notes = []; // footnote XML bodies, id = index + 1
    this.nums = []; // numbered lists: each restarts at its own start
    this.defs = new Map(); // footnote id (as typed) → tokens, per part
    this.used = new Map(); // footnote id (as typed) → Word id, per part
  }

  rel(href) {
    let i = this.links.indexOf(href);
    if (i < 0) { this.links.push(href); i = this.links.length - 1; }
    return `rIdL${i + 1}`;
  }

  run(text, f = {}) {
    if (text === '') return '';
    // In the order Word's schema wants them (it calls a file damaged otherwise).
    const pr = [f.style && `<w:rStyle w:val="${f.style}"/>`, f.code && '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>',
      f.b && '<w:b/>', f.i && '<w:i/>', f.s && '<w:strike/>', f.muted && '<w:color w:val="6C6F76"/>',
      f.code && '<w:shd w:val="clear" w:color="auto" w:fill="F0EEE9"/>'].filter(Boolean).join('');
    // A line break in Markdown text is a space, except in code.
    return (f.code ? String(text) : String(text).replace(/\n/g, ' ')).split('\n').map((line, n) => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}${n ? '<w:br/>' : ''}<w:t xml:space="preserve">${xml(line)}</w:t></w:r>`).join('');
  }

  inline(tokens = [], f = {}) {
    let out = '';
    for (const t of tokens) {
      switch (t.type) {
        case 'strong': out += this.inline(t.tokens, { ...f, b: true }); break;
        case 'em': out += this.inline(t.tokens, { ...f, i: true }); break;
        case 'del': out += this.inline(t.tokens, { ...f, s: true }); break;
        case 'codespan': out += this.run(unent(t.text), { ...f, code: true }); break;
        case 'mathInline': out += this.run(t.raw, { ...f, code: true }); break; // maths as its source
        case 'br': out += '<w:r><w:br/></w:r>'; break;
        case 'link': {
          const inner = this.inline(t.tokens, { ...f, style: 'Hyperlink' });
          out += SAFE_LINK.test(t.href) ? `<w:hyperlink r:id="${this.rel(t.href)}" w:history="1">${inner}</w:hyperlink>` : this.inline(t.tokens, f);
          break;
        }
        case 'image': out += this.run(`[${unent(t.text || 'picture')}]`, { ...f, i: true, muted: true }); break;
        case 'html': break; // raw HTML: left out
        case 'blockid': break;
        case 'wikilink': out += this.run(t.raw.startsWith('!') ? `(see ${t.target})` : t.label, f); break;
        case 'tag': out += this.run('#' + t.tag, { ...f, muted: true }); break;
        case 'due': out += this.run(`📅 ${t.date}${t.time ? ' ' + t.time : ''}`, { ...f, muted: true }); break;
        case 'recur': out += this.run(t.raw.trim(), { ...f, muted: true }); break;
        case 'footnoteRef': out += this.noteRef(t.id, f); break;
        default:
          if (t.tokens?.length) out += this.inline(t.tokens, f);
          else out += this.run(unent(t.text ?? t.raw ?? ''), f);
      }
    }
    return out;
  }

  noteRef(id, f) {
    const toks = this.defs.get(id);
    if (!toks) return this.run(`[^${id}]`, f);
    let n = this.used.get(id);
    if (n == null) {
      this.notes.push(null); n = this.notes.length; this.used.set(id, n);
      this.notes[n - 1] = `<w:footnote w:id="${n}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${this.run(' ')}${this.inline(toks)}</w:p></w:footnote>`;
    }
    return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${n}"/></w:r>`;
  }

  para(runs, p = {}) {
    const pr = [p.style && `<w:pStyle w:val="${p.style}"/>`, p.pageBreak && '<w:pageBreakBefore/>',
      p.num && `<w:numPr><w:ilvl w:val="${p.num.lvl}"/><w:numId w:val="${p.num.id}"/></w:numPr>`,
      p.callout && `<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="888888"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${CALLOUT_FILL[p.callout] || CALLOUT_FILL.note}"/>`,
      p.indent && `<w:ind w:left="${p.indent}"/>`].filter(Boolean).join('');
    this.body.push(`<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ''}${runs}</w:p>`);
  }

  blocks(tokens = [], ctx = {}) {
    for (const t of tokens) {
      const style = ctx.quote ? 'Quote' : undefined;
      switch (t.type) {
        case 'space': case 'footnoteDef': break;
        case 'heading': this.para(this.inline(t.tokens), { style: `Heading${t.depth}`, callout: ctx.callout }); break;
        case 'paragraph': case 'text': this.para(t.tokens ? this.inline(t.tokens) : this.run(unent(t.text)), { style, callout: ctx.callout, num: ctx.num, indent: ctx.indent }); ctx = { ...ctx, num: undefined }; break;
        case 'mathBlock': this.para(this.run(t.text, { code: true }), { style: 'Code', callout: ctx.callout }); break;
        case 'code': this.para(this.run(t.text, { code: true }), { style: 'Code', callout: ctx.callout }); break;
        case 'hr': this.body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="AAAAAA"/></w:pBdr></w:pPr></w:p>'); break;
        case 'blockquote': this.blocks(t.tokens, { ...ctx, quote: true }); break;
        case 'callout':
          this.para(this.run(t.icon + ' ') + (t.title ? this.inline(t.titleTokens, { b: true }) : this.run(t.name[0].toUpperCase() + t.name.slice(1), { b: true })), { callout: t.kind });
          this.blocks(t.tokens, { ...ctx, callout: t.kind });
          break;
        case 'list': this.list(t, ctx, (ctx.level ?? -1) + 1); break;
        case 'table': this.table(t); break;
        case 'html': break;
        default: if (t.tokens) this.blocks(t.tokens, ctx);
      }
    }
  }

  list(t, ctx, level) {
    let id = 1;
    if (t.ordered) { this.nums.push(Number(t.start) || 1); id = this.nums.length + 1; }
    for (const item of t.items) {
      const tokens = item.tokens || [];
      // [x] and [ ] are marked's own; [/] and [-] arrive as the item text's start.
      let box = item.task ? BOX[item.checked ? 'x' : ' '] : null;
      const first = tokens.find((x) => x.type === 'text' || x.type === 'paragraph');
      const lead = first?.tokens?.[0];
      if (!box && lead?.type === 'text' && /^\[[/-]\]\s/.test(lead.text)) {
        box = BOX[lead.text[1]];
        first.tokens = [{ ...lead, text: lead.text.slice(4), tokens: undefined }, ...first.tokens.slice(1)];
      }
      if (box && first) first.tokens = [{ type: 'text', text: box + ' ' }, ...(first.tokens || [])];
      const sub = { ...ctx, level, num: box ? undefined : { lvl: Math.min(level, 8), id }, indent: box ? 360 * (level + 1) : undefined };
      let started = false;
      for (const x of tokens) {
        if (x.type === 'list') { this.list(x, ctx, level + 1); continue; }
        if (x.type === 'checkbox') continue;
        this.blocks([x], started ? { ...sub, num: undefined, indent: 360 * (level + 1) } : sub);
        if (x.type !== 'space') started = true;
      }
    }
  }

  table(t) {
    const cell = (c, head) => `<w:tc><w:p>${this.inline(c.tokens, head ? { b: true } : {})}</w:p></w:tc>`;
    const rows = [`<w:tr><w:trPr><w:tblHeader/></w:trPr>${t.header.map((c) => cell(c, true)).join('')}</w:tr>`, ...t.rows.map((r) => `<w:tr>${r.map((c) => cell(c)).join('')}</w:tr>`)];
    const b = (s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BBBBBB"/>`;
    this.body.push(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(b).join('')}</w:tblBorders></w:tblPr><w:tblGrid>${t.header.map(() => `<w:gridCol w:w="${Math.floor(9026 / t.header.length)}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl><w:p/>`);
  }

  part({ title, tokens }, first) {
    this.defs = new Map(); this.used = new Map();
    const walk = (list) => { for (const t of list || []) { if (t.type === 'footnoteDef') this.defs.set(t.id, t.tokens); if (t.type === 'callout' || t.type === 'blockquote') walk(t.tokens); } };
    walk(tokens);
    if (title) this.para(this.run(title), { style: 'Heading1', pageBreak: !first });
    else if (!first) this.body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    this.blocks(tokens);
  }
}

const lvls = (fmt) => Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt === 'bullet' ? 'bullet' : 'decimal'}"/><w:lvlText w:val="${fmt === 'bullet' ? ['•', '◦', '▪'][i % 3] : `%${i + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (i + 1) + 360}" w:hanging="360"/></w:pPr></w:lvl>`).join('');

function styles() {
  const h = [36, 30, 26, 24, 22, 22].map((sz, i) => `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${i ? 240 : 360}" w:after="120"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${h}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CCCCCC"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F0EEE9"/><w:spacing w:after="120" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="2F7D6D"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;
}

/** parts: [{ title, tokens }] → the .docx file's bytes. */
export function buildDocx(parts, date = new Date()) {
  const w = new Writer();
  parts.forEach((p, i) => w.part(p, i === 0));
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('bullet')}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('decimal')}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${w.nums.map((start, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`;
  const footnotes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${w.notes.join('')}</w:footnotes>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/><Relationship Id="rIdT" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${w.links.map((h, i) => `<Relationship Id="rIdL${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(h)}" TargetMode="External"/>`).join('')}</Relationships>`;
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>` },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>${w.body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>` },
    { name: 'word/styles.xml', data: styles() },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/footnotes.xml', data: footnotes },
    { name: 'word/settings.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${W}><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr></w:settings>` },
  ];
  return zip(files, date);
}
