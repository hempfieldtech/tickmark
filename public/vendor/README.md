# Third-party code

Copied unchanged from the official npm packages (each archive checked against the registry's sha512),
so there's nothing to install or build. Each keeps its licence beside it.

| Folder | Package | Licence | Left out |
| --- | --- | --- | --- |
| `marked.esm.js` | marked 15.0.12 | MIT (in the file) | |
| `mermaid-12.4.1/` | mermaid 12.4.1: `dist/mermaid.esm.min.mjs` and its `chunks/` | MIT | source maps, and the ELK layout engine (`elk-*.mjs`, 1.6 MB; `layout` is fixed to the default one) |
| `katex-0.19.1/` | katex 0.19.1: `katex.min.js`, `katex.min.css`, `fonts/*.woff2` | MIT | older font formats |

Mermaid and KaTeX load only for a note that uses them. The version is part of the folder's name: those
files are cached for good (`LIBS` in `server/index.js` and `public/sw.js`), so a new version goes in a new
folder, and its name changes in `public/diagrams.js` (KaTeX) or `public/diagram-frame.js` (Mermaid).
Run `node test/browser/run.mjs diagram-math` after changing either: it also covers hostile input.
