// Rich text pasted from a web page or a document, turned into Markdown: headings, bold, italic,
// strikethrough, links, lists (with checkboxes), quotes, code, tables and images. The HTML goes
// through the note sanitiser first (cleanHtml), so nothing from the clipboard runs or loads.
// Works on DOM nodes (nodeType, nodeName, childNodes, getAttribute, style), so it runs in the page.

const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'FIGURE', 'FIGCAPTION',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'DL', 'DT', 'DD', 'ADDRESS', 'DETAILS', 'SUMMARY']);
const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'BUTTON', 'SELECT']);
/** The tags that make a paste worth converting; plain text with only <span>/<div>/<p> pastes as it is. */
const RICH = 'h1,h2,h3,h4,h5,h6,strong,b,em,i,s,del,strike,a[href],ul,ol,blockquote,pre,code,table,img[src],[style*="font-weight"],[style*="italic"],[style*="line-through"]';

const escInline = (s) => s.replace(/([`*[\]<]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}]))/gu, '\\$1');

function styleOf(n) {
  const st = n.getAttribute?.('style') || '';
  const fw = /font-weight\s*:\s*(\w+)/i.exec(st)?.[1];
  return {
    bold: fw ? (fw === 'bold' || fw === 'bolder' || +fw >= 600) : null,
    italic: /font-style\s*:\s*italic/i.test(st),
    strike: /text-decoration[^;]*line-through/i.test(st),
  };
}

/** The Markdown for a fragment of (already cleaned) HTML. */
export function htmlToMarkdown(root) {
  const out = inner(root, { list: [], pre: false }).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

function inner(node, ctx) { return [...node.childNodes].map((c) => conv(c, ctx)).join(''); }

function wrapInline(s, mark) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  return m[2] ? m[1] + mark + m[2] + mark + m[3] : s;
}

function conv(n, ctx) {
  if (n.nodeType === 3) { // text
    if (ctx.pre) return n.nodeValue;
    return escInline(n.nodeValue.replace(/\s+/g, ' '));
  }
  if (n.nodeType !== 1) return '';
  const tag = n.nodeName.toUpperCase();
  if (SKIP.has(tag)) return '';
  const st = styleOf(n);
  const kids = () => inner(n, ctx);
  let s;
  switch (tag) {
    case 'BR': return ctx.pre ? '\n' : '  \n';
    case 'HR': return '\n\n---\n\n';
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
      return `\n\n${'#'.repeat(+tag[1])} ${kids().replace(/\s*\n\s*/g, ' ').trim()}\n\n`;
    case 'P': case 'DIV': case 'SECTION': case 'ARTICLE': case 'HEADER': case 'FOOTER': case 'MAIN': case 'ASIDE': case 'NAV': case 'FIGURE': case 'FIGCAPTION': case 'ADDRESS': case 'DETAILS': case 'SUMMARY':
      s = kids();
      return s.trim() ? `\n\n${s.trim()}\n\n` : '';
    case 'STRONG': case 'B':
      // Google Docs wraps the whole paste in <b style="font-weight:normal">.
      return st.bold === false ? kids() : wrapInline(kids(), '**');
    case 'EM': case 'I': return wrapInline(kids(), '*');
    case 'S': case 'DEL': case 'STRIKE': return wrapInline(kids(), '~~');
    case 'CODE': case 'KBD': case 'SAMP': case 'TT': {
      if (ctx.pre) return n.textContent;
      const t = n.textContent;
      const tick = t.includes('`') ? '``' : '`';
      return t ? `${tick}${tick.length > 1 ? ' ' : ''}${t}${tick.length > 1 ? ' ' : ''}${tick}` : '';
    }
    case 'PRE': {
      const lang = (/language-([\w+-]+)/.exec(n.querySelector?.('code')?.getAttribute('class') || '') || [])[1] || '';
      const t = n.textContent.replace(/\n$/, '');
      const fence = t.includes('```') ? '~~~' : '```';
      return `\n\n${fence}${lang}\n${t}\n${fence}\n\n`;
    }
    case 'A': {
      const href = n.getAttribute('href') || '';
      const text = kids().trim();
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return text;
      if (!text || text === href || text === escInline(href)) return `<${href}>`;
      return `[${text}](${href.replace(/[()\s]/g, (c) => encodeURIComponent(c))})`;
    }
    case 'IMG': {
      const src = n.getAttribute('src') || '';
      if (!/^https?:\/\//i.test(src)) return ''; // a page's own relative or data: images mean nothing in a note
      return `![${(n.getAttribute('alt') || '').replace(/[[\]]/g, '')}](${src.replace(/[()\s]/g, (c) => encodeURIComponent(c))})`;
    }
    case 'UL': case 'OL': {
      const depth = ctx.list.length;
      const items = [...n.childNodes].filter((c) => c.nodeType === 1 && c.nodeName.toUpperCase() === 'LI');
      let num = +(n.getAttribute('start') || 1);
      const lines = items.map((li) => {
        const sub = { ...ctx, list: [...ctx.list, tag] };
        const box = li.querySelector?.(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
        let body = inner(li, sub).replace(/^\n+|\n+$/g, '').replace(/\n{2,}/g, '\n');
        const bullet = tag === 'OL' ? `${num++}.` : '-';
        const cb = box ? (box.hasAttribute('checked') ? '[x] ' : '[ ] ') : '';
        const ind = '    '.repeat(depth);
        body = body.split('\n').map((l, i) => (i ? (/^\s*([-*+]|\d+\.)\s/.test(l) ? l : ind + '    ' + l.trim()) : l.trim())).join('\n');
        return `${ind}${bullet} ${cb}${body}`;
      });
      const block = lines.join('\n');
      return depth ? `\n${block}\n` : `\n\n${block}\n\n`;
    }
    case 'LI': return kids(); // outside a list
    case 'INPUT': return '';
    case 'BLOCKQUOTE': {
      const t = kids().trim();
      return `\n\n${t.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')}\n\n`;
    }
    case 'TABLE': {
      const rows = [...(n.querySelectorAll?.('tr') || [])].filter((tr) => tr.closest('table') === n);
      if (!rows.length) return kids();
      const cells = rows.map((tr) => [...tr.children].filter((c) => /^(TD|TH)$/i.test(c.nodeName))
        .map((c) => inner(c, ctx).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()));
      const ncols = Math.max(...cells.map((r) => r.length));
      const row = (r) => '| ' + Array.from({ length: ncols }, (_, i) => r[i] ?? '').join(' | ') + ' |';
      return `\n\n${[row(cells[0]), '|' + ' --- |'.repeat(ncols), ...cells.slice(1).map(row)].join('\n')}\n\n`;
    }
    default: {
      s = kids();
      if (st.bold) s = wrapInline(s, '**');
      if (st.italic) s = wrapInline(s, '*');
      if (st.strike) s = wrapInline(s, '~~');
      return BLOCK.has(tag) ? `\n\n${s.trim()}\n\n` : s;
    }
  }
}

/** Whether the cleaned HTML carries formatting worth converting. */
export function isRich(root) { return !!root.querySelector(RICH); }
