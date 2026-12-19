// Draws Mermaid diagrams for public/diagrams.js, in a hidden frame of its own (diagram-frame.html).
//
// A diagram's text can come from anyone who may edit a note, a guest on a public link included, and
// Mermaid needs a live page to measure text in. This page is that: nothing of the app is in it, and its
// own policy (server/index.js, FRAME_HEADERS) allows Tickmark's scripts and no pictures, fonts, requests
// or forms, so a diagram's styles can't reach the app and can't fetch anything while it's laid out.
// The result goes back as SVG text, which the app only ever shows as a picture (<img>).
import mermaid from '/vendor/mermaid-12.4.1/mermaid.esm.min.mjs';

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
// What a diagram's own %%{init}%% or --- config --- can't change.
const SECURE = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering', 'htmlLabels', 'themeCSS',
  'fontFamily', 'altFontFamily', 'layout', 'dompurifyConfig', 'deterministicIds', 'deterministicIDSeed', 'arrowMarkerAbsolute', 'logLevel', 'forceLegacyMathML', 'legacyMathML'];

// Told apart in pies, mind maps, timelines and git branches, after the theme's own colour.
const HUES = { light: ['#cfdff7', '#f8e2bd', '#e6d6f5', '#f6d0cd', '#d5e8c8', '#cdeaf0', '#ece6b8'], dark: ['#34507e', '#75562a', '#5b4480', '#7c3f3c', '#44663a', '#2d6170', '#6a6330'] };
function hues(c) {
  const list = [c.soft, ...(c.dark ? HUES.dark : HUES.light)], v = {};
  for (let i = 0; i < 12; i++) { v[`cScale${i}`] = v[`pie${i + 1}`] = v[`git${i}`] = list[i % list.length]; v[`cScaleLabel${i}`] = v[`gitBranchLabel${i}`] = c.text; v[`cScaleInv${i}`] = c.muted; }
  return { ...v, pieStrokeColor: c.bg, pieOuterStrokeColor: c.line, pieSectionTextColor: c.text, pieTitleTextColor: c.text, pieLegendTextColor: c.text, pieOpacity: '1', commitLabelColor: c.text, commitLabelBackground: c.panel };
}

function setup(c) {
  mermaid.initialize({
    startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false }, class: { htmlLabels: false },
    maxTextSize: 20000, maxEdges: 300, suppressErrorRendering: true, logLevel: 'fatal', secure: SECURE, layout: 'dagre', fontFamily: FONT,
    theme: 'base', darkMode: c.dark,
    themeVariables: { ...hues(c), darkMode: c.dark, fontFamily: FONT, background: c.bg, mainBkg: c.soft, primaryColor: c.soft, primaryTextColor: c.text, primaryBorderColor: c.accent,
      secondaryColor: c.panel, tertiaryColor: c.panel, secondaryTextColor: c.text, tertiaryTextColor: c.text, secondaryBorderColor: c.line, tertiaryBorderColor: c.line,
      lineColor: c.muted, textColor: c.text, titleColor: c.text, edgeLabelBackground: c.bg, noteBkgColor: c.panel, noteTextColor: c.text, noteBorderColor: c.line },
  });
}

/** Mermaid's output as a self-contained SVG file: no scripts, handlers, links or outside addresses. */
function toFile(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert
  const svg = doc.querySelector('svg');
  if (!svg) throw new Error('Nothing was drawn');
  // HTML inside the picture (journey diagrams put their labels there): only plain text elements stay,
  // anything else becomes its own text. A picture runs nothing anyway; this keeps it so if it's ever shown otherwise.
  for (const fo of [...svg.querySelectorAll('*')].filter((n) => n.localName.toLowerCase() === 'foreignobject')) {
    for (const n of [...fo.querySelectorAll('*')]) if (fo.contains(n) && !/^(div|span|p|br|b|i|strong|em|code|small|sub|sup)$/i.test(n.localName)) n.replaceWith(doc.createTextNode(n.textContent));
  }
  for (const n of [...svg.querySelectorAll('*')]) {
    if (/^(script|iframe|object|embed|image|img|feimage|video|audio|link|meta|base|form|input|button)$/i.test(n.localName)) { n.remove(); continue; }
    for (const a of [...n.attributes]) if (/^on/i.test(a.name) || (/(^|:)(href|src)$/i.test(a.name) && !a.value.startsWith('#'))) n.removeAttribute(a.name);
    if (n.localName.toLowerCase() === 'style') n.textContent = n.textContent.replace(/@import[^;]*;?/gi, '');
  }
  const box = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const [w, h] = box.length === 4 && box[2] > 0 && box[3] > 0 ? [box[2], box[3]] : [600, 300];
  svg.setAttribute('width', w); svg.setAttribute('height', h);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.style.maxWidth = '';
  const label = [svg.querySelector('title')?.textContent, svg.querySelector('desc')?.textContent].filter(Boolean).join('. ');
  return { svg: new XMLSerializer().serializeToString(svg), w: Math.ceil(w), h: Math.ceil(h), label };
}

let seq = 0;
addEventListener('message', async (e) => {
  if (e.source !== parent || e.origin !== location.origin || !e.data?.diagram) return;
  const { diagram: id, source, colors } = e.data;
  let reply;
  try {
    setup(colors);
    // The one setting that can also sit deeper in a diagram's own config.
    const text = String(source).replace(/(htmlLabels["']?\s*:\s*["']?)true/gi, '$1false');
    reply = toFile((await mermaid.render('d' + ++seq, text)).svg);
  } catch (err) { reply = { error: String(err?.message || err).split(/\n\s*\n/)[0].slice(0, 400), net: /import|module/i.test(String(err?.message)) && err instanceof TypeError }; }
  document.querySelectorAll('body > :not(script)').forEach((n) => n.remove()); // what a failed draw leaves behind
  parent.postMessage({ diagram: id, ...reply }, location.origin);
});
parent.postMessage({ diagramReady: true }, location.origin);
