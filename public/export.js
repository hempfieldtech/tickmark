// Print and export: ⋯ → Print or save as PDF… / Export as HTML / Export as Word, and in the sidebar a
// folder's Export as one document (its notes joined in name order, each starting a new page under its
// name, like chapters).
//
// Everything happens in the browser from the notes it already reads: there's no export endpoint on the
// server. HTML is the note as the preview draws it (already cleaned by shared/html.js; the file also
// carries a policy that lets no script run); Word is written from Markdown by shared/docx.js.
//
// app.js calls the init function once with what this needs from the app (the `ctx` names below).

import { buildDocx } from './shared/docx.js';

const EXPORT_CSS = `
body { margin: 0; background: #fff; color: #222; font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.tm-export { max-width: 760px; margin: 0 auto; padding: 40px 24px 80px; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 .5em; } h1 { font-size: 1.8em; } h2 { font-size: 1.4em; } h3 { font-size: 1.15em; }
.tm-part + .tm-part { border-top: 1px solid #ddd; margin-top: 3em; }
a { color: #2f7d6d; }
code { font: .9em ui-monospace, Menlo, Consolas, monospace; background: #f0eee9; padding: .1em .35em; border-radius: 4px; }
pre { background: #f0eee9; padding: 12px 14px; border-radius: 8px; overflow: auto; } pre code { background: none; padding: 0; }
blockquote { margin: 1em 0; padding: 2px 16px; border-left: 3px solid #ddd; color: #666; }
table { border-collapse: collapse; } th, td { border: 1px solid #ddd; padding: 5px 10px; }
hr { border: 0; border-top: 1px solid #ddd; margin: 2em 0; } img { max-width: 100%; }
li:has(> input[type=checkbox]), li:has(> p > input[type=checkbox]) { list-style: none; }
li input[type=checkbox] { margin: 0 8px 0 -1.4em; }
li.done-item { color: #888; }
.item-notes { color: #777; font-size: .92em; white-space: pre-line; }
.tag { color: #2f7d6d; background: #dcefe9; border-radius: 999px; padding: 0 7px; font-size: .88em; }
.due { font-size: .88em; color: #777; border: 1px solid #ddd; border-radius: 5px; padding: 0 5px; }
.frontmatter, .sync-mark, .fold, .conflict-banner { display: none; }
.embed-ref { color: #777; font-style: italic; }
.callout { border-left: 4px solid var(--c); background: color-mix(in srgb, var(--c) 9%, #fff); border-radius: 6px; padding: 8px 14px; margin: 1em 0; --c: #3a6fd8; }
.callout-title { font-weight: 600; color: var(--c); } .callout-body > :last-child { margin-bottom: .3em; }
.callout[data-callout="tip"] { --c: #2e8b57; } .callout[data-callout="question"], .callout[data-callout="warning"] { --c: #b57b14; }
.callout[data-callout="danger"] { --c: #b4423a; } .callout[data-callout="example"], .callout[data-callout="important"] { --c: #8a4fd0; } .callout[data-callout="quote"] { --c: #777; }
.footnotes { border-top: 1px solid #ddd; margin-top: 2.5em; font-size: .9em; color: #555; }
.fn-ref a, .fn-back { text-decoration: none; }
.tm-math-block { text-align: center; margin: 1em 0; overflow-x: auto; } .tm-diagram img { display: block; margin: 1em auto; height: auto; }
.tm-draw-msg { display: block; color: #b4423a; font-size: .88em; }
@media print { .tm-export { padding: 0; max-width: none; } .tm-part + .tm-part { border: 0; break-before: page; } a[href^="http"]::after { content: " (" attr(href) ")"; font-size: .85em; color: #777; } }
`;

export function initExport(ctx) {
  const { api, basename, cmp, drawRich, drawStates, el, enc, esc, flushSave, isTemplate, lex, md, renderPreview, S, toast } = ctx;

  const stripFrontmatter = (t) => t.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, '');
  const hasOwnTitle = (body) => /^\s*#\s/.test(body);

  function download(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name.replace(/[\\/:*?"<>|]+/g, '-');
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /** The notes to export: the open note as it is in the editor, or a folder's notes in name order. */
  async function gather(folder) {
    if (folder == null) {
      await flushSave();
      return [{ title: basename(S.path), text: el.editor.value }];
    }
    const files = S.files.filter((f) => f.path.startsWith(folder + '/') && /\.md$/i.test(f.path) && !isTemplate(f.path))
      .sort((a, b) => cmp(a.path, b.path));
    const out = [];
    for (const f of files) out.push({ title: basename(f.path), text: (await api('GET', `/api/file?path=${enc(f.path)}`)).content });
    return out;
  }

  /** One part as clean, standalone HTML: drawn like the preview, minus what only works in the app. */
  async function partHTML(p, i) {
    const body = stripFrontmatter(p.text);
    const div = document.createElement('div');
    div.className = 'tm-part';
    div.dataset.part = i;
    div.innerHTML = (hasOwnTitle(body) ? '' : `<h1>${esc(p.title)}</h1>`) + md(body, `.tm-part[data-part="${i}"]`);
    drawStates(div);
    await drawRich(div, { forFile: true }); // maths as MathML, diagrams as pictures inside the file
    div.querySelectorAll('.tm-diagram.drawn > pre').forEach((n) => n.remove());
    div.querySelectorAll('[data-tex], [data-colors]').forEach((n) => { for (const k of ['tex', 'drawn', 'colors']) delete n.dataset[k]; });
    div.querySelectorAll('input[type=checkbox]').forEach((cb) => {
      cb.disabled = true;
      cb.removeAttribute('data-i');
      if (cb.checked || cb.dataset.state) cb.setAttribute('checked', '');
      if (cb.checked) cb.closest('li')?.classList.add('done-item');
    });
    div.querySelectorAll('.codeblock[data-task-list]').forEach((e) => { const s = document.createElement('p'); s.className = 'embed-ref'; s.textContent = '(a list of tasks)'; e.replaceWith(s); });
    div.querySelectorAll('span.embed').forEach((e) => { const s = document.createElement('p'); s.className = 'embed-ref'; s.textContent = `(see ${e.dataset.target})`; e.replaceWith(s); });
    div.querySelectorAll('a.wikilink').forEach((a) => { const s = document.createElement('span'); s.textContent = a.textContent; a.replaceWith(s); });
    div.querySelectorAll('[data-i], [data-own]').forEach((n) => { n.removeAttribute('data-i'); n.removeAttribute('data-own'); });
    return div.outerHTML;
  }

  async function exportAs(format, folder) {
    try {
      const parts = await gather(folder);
      if (!parts.length) return toast('This folder has no notes to export');
      const name = folder == null ? basename(S.path) : basename(folder);
      if (format === 'html') {
        const html = [];
        for (const [i, p] of parts.entries()) html.push(await partHTML(p, i));
        const page = `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none'">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(name)}</title>\n<style>${EXPORT_CSS}</style></head>\n<body><main class="tm-export">\n${html.join('\n')}\n</main></body></html>\n`;
        download(name + '.html', page, 'text/html');
      } else {
        const bytes = buildDocx(parts.map((p) => {
          const body = stripFrontmatter(p.text);
          return { title: folder == null || hasOwnTitle(body) ? '' : p.title, tokens: lex(body).map((t) => (t.type === 'code' && /^tasks$/i.test((t.lang || '').trim()) ? lex('(a list of tasks)')[0] : t)) };
        }));
        download(name + '.docx', bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      }
    } catch (e) { toast(e.message || String(e)); }
  }

  // Printing (also the browser's own Ctrl+P while a note is open) shows just the note: style.css has
  // the print layout for body.printing. The preview is drawn first, since in Source view it may be behind.
  addEventListener('beforeprint', () => {
    if (S.mode !== 'note' || !S.path) return;
    renderPreview({ full: true });
    // Folded callouts print open.
    el.preview.querySelectorAll('details.callout:not([open])').forEach((d) => { d.open = true; d.dataset.printOpened = ''; });
    document.body.classList.add('printing');
  });
  addEventListener('afterprint', () => {
    document.body.classList.remove('printing');
    el.preview.querySelectorAll('details[data-print-opened]').forEach((d) => { d.open = false; delete d.dataset.printOpened; });
  });
  const printNote = () => { if (S.mode === 'note') window.print(); };

  return { exportAs, printNote };
}
