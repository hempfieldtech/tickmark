// Diagrams and maths (Settings → Features → Editor): ```mermaid and $x^2$ in the preview, embeds, public links and
// the HTML export; the libraries load only when used, work offline after that, and nothing hostile in a
// diagram or a formula runs, loads anything, or styles the app.
import http from 'node:http';
import { ok, sleep, startServer, startBrowser, tab, waitFor, engine } from '../lib.mjs';

const F = '```';
const FLOW = `${F}mermaid\ngraph TD\n  A[Start] --> B{Done?}\n  B -->|yes| C[Stop]\n${F}\n`;

export default async function () {
  // Anything that reaches this server was loaded from outside.
  const hits = [];
  const canary = http.createServer((q, r) => { hits.push(q.url); r.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/css' }); r.end(''); });
  await new Promise((r) => canary.listen(0, '127.0.0.1', r));
  const out = `http://127.0.0.1:${canary.address().port}`;
  const hostile = [
    `graph TD\n  A["<img src=${out}/img onerror=parent.pwned=1>"] --> B["<script>parent.pwned=2</script>hi"]`,
    `graph TD\n  A --> B\n  click A "javascript:parent.pwned=3"\n  click B href "${out}/click"`,
    `graph TD\n  A --> B\n  style A fill:url(${out}/fill)\n  classDef x background:url(${out}/bg),fill:red;}body{display:none}\n  class B x`,
    `%%{init: {"securityLevel":"loose","htmlLabels":true,"flowchart":{"htmlLabels":true},"themeCSS":"} body { display:none } @import url(${out}/css);","fontFamily":"x;}body{display:none}"}}%%\ngraph TD\n  A["<b onclick=parent.pwned=4>b</b><iframe src=${out}/frame></iframe>"] --> B`,
    `---\nconfig:\n  securityLevel: loose\n  htmlLabels: true\n  themeVariables:\n    primaryColor: "red;} body {display:none"\n    lineColor: "url(${out}/var)"\n---\nsequenceDiagram\n  A->>B: <a href="javascript:parent.pwned=5">x</a>`,
    `gantt\n  dateFormat YYYY-MM-DD\n  tickInterval 1millisecond\n  A : 2000-01-01, 2030-01-01`,
    // Journeys put their labels in HTML inside the picture (foreignObject).
    `journey\n  title Day\n  section Go <iframe src=/journey></iframe><button>b</button>\n    Walk the dog <img src=/jimg onerror=parent.pwned=9>: 5: Me`,
  ];
  const srv = await startServer({
    env: { TICKMARK_PUBLIC_URL: 'https://notes.example.com' },
    notes: {
      'Plain.md': '# Plain\n\nNothing special, $5 and $10.\n',
      'Rich.md': `# Rich\n\nArea $\\pi r^2$ costs $5 or $10.\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n${FLOW}\n- [ ] solve $x^2$ for $5\n    because $y_1$ matters\n- [x] done\n\nLast words\n`,
      'Bad.md': `# Bad\n\n$\\frac{1$ here\n\n$$\n\\nosuch\n$$\n\n${F}mermaid\ngraph TD\n  A --> \n  ]]]\n${F}\n`,
      'Outer.md': '# Outer\n\n![[Rich]]\n',
      'Hostile.md': `# Hostile\n\n${hostile.map((h) => `${F}mermaid\n${h}\n${F}\n`).join('\n')}\n$\\href{javascript:window.pwned=6}{x}$ $\\includegraphics{${out}/tex}$ $\\htmlStyle{position:fixed;inset:0}{x}$ $\\rule{99999em}{99999em}$ $\\def\\a{\\a\\a}\\a$\n\n`
        + `<span class="tm-math" data-tex="\\href{javascript:window.pwned=7}{y}">z</span>\n\n<div class="codeblock tm-diagram"><pre>graph TD\nA--&gt;B["&lt;img src=x onerror=parent.pwned=8&gt;"]</pre></div>\n`,
    },
  });
  const br = await startBrowser();
  const t = await tab(br, {});
  const libs = `performance.getEntriesByType('resource').filter(r=>/vendor\\/(mermaid|katex)/.test(r.name)).length`;
  const drawn = (n, root = '#preview') => waitFor(() => t.ev(`document.querySelectorAll('${root} .tm-diagram.drawn:not(.tm-stale) > img').length >= ${n}`), 30000).then(() => true, () => false);
  await t.goto(srv.url);

  // ---- off: the default
  await t.openNote('Rich'); await t.view('preview');
  ok('off by default: the block stays code', await t.ev(`!document.querySelector('#preview .tm-diagram, #preview .tm-math') && /graph TD/.test(document.querySelector('#preview pre').textContent)`));
  ok('off: nothing of the libraries loads', (await t.ev(libs)) === 0);

  // ---- switched on in Settings
  await t.openNote('Plain');
  await t.ev(`document.querySelector('#opt-diagrams').click()`); await sleep(800);
  ok('the setting is saved on the server', (await srv.api('GET', '/api/config')).prefs?.diagrams === true);
  ok('on, in a note without any: still nothing loads', (await t.ev(libs)) === 0 && (await t.ev(`!document.querySelector('.tm-diagram-frame')`)));
  ok('money stays money', /\$5 and \$10\./.test(await t.ev(`document.querySelector('#preview').textContent`)));

  await t.openNote('Rich');
  ok('the diagram is drawn, as a picture', await drawn(1), await t.ev(`document.querySelector('#preview .tm-diagram')?.outerHTML.slice(0,600)`));
  ok('the picture loads', await waitFor(() => t.ev(`(i=>i.complete&&i.naturalWidth>50)(document.querySelector('#preview .tm-diagram img'))`), 5000).catch(() => false));
  ok('formulas are drawn', (await t.ev(`document.querySelectorAll('#preview .tm-math .katex').length`)) === 3, await t.ev(`document.querySelector('#preview').innerText.slice(0,400)`));
  ok('the amounts beside them stay', /costs \$5 or \$10\./.test(await t.ev(`document.querySelector('#preview p').textContent`)));
  ok('a task’s own line shows as typed', /solve \$x\^2\$ for \$5/.test(await t.ev(`document.querySelector('#preview li').textContent`)));
  ok('its description draws formulas', await t.ev(`!!document.querySelector('#preview li .item-notes .katex')`));
  ok('KaTeX’s own font is used', await waitFor(() => t.ev(`[...document.fonts].some(f=>/KaTeX/.test(f.family)&&f.status==='loaded')`), 5000).catch(() => false));

  // Ticking a box still changes the right line.
  await t.ev(`document.querySelectorAll('#preview input.task-cb')[0].click()`); await sleep(1200);
  ok('a tick lands on its own line', /- \[x\] solve \$x\^2\$ for \$5/.test(srv.read('Rich.md')), srv.read('Rich.md'));

  // ---- only a changed block is drawn again
  await t.view('split');
  await t.ev(`window.__img = document.querySelector('#preview .tm-diagram img'); window.__k = document.querySelector('#preview .tm-math-block .katex')`);
  await t.ev(`(()=>{const e=document.querySelector('#editor');e.focus();e.value=e.value.replace('Last words','Last words, more');e.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(700);
  ok('typing elsewhere keeps the same picture and formula', await t.ev(`/more/.test(document.querySelector('#preview').textContent) && window.__img.isConnected && window.__k.isConnected`));
  await t.ev(`(()=>{const e=document.querySelector('#editor');e.value=e.value.replace('[Stop]','[Finished]');e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(300); await drawn(1);
  ok('changing the diagram draws it again', await waitFor(() => t.ev(`decodeURIComponent(document.querySelector('#preview .tm-diagram:not(.tm-stale) img').src).includes('Finished')`), 10000).catch(() => false));

  // ---- theme
  const bgOf = `decodeURIComponent(document.querySelector('#preview .tm-diagram img').src)`;
  await t.ev(`window.tickmarkTheme.set('light')`); await sleep(900); await drawn(1); const light = await t.ev(bgOf);
  await t.ev(`window.tickmarkTheme.set('dark')`); await sleep(900); await drawn(1);
  ok('a dark theme redraws the diagram in its colours', (await t.ev(bgOf)) !== light && (await t.ev(`'dark' in document.querySelector('#preview .tm-diagram img').dataset`)));

  // ---- printing (the browser's own print event)
  await t.ev(`dispatchEvent(new Event('beforeprint'))`);
  ok('a print has the diagram and formulas right away', await t.ev(`!!document.querySelector('#preview .tm-diagram.drawn img') && !!document.querySelector('#preview .tm-math-block .katex')`));
  await t.ev(`dispatchEvent(new Event('afterprint'))`);

  // ---- mistakes
  await t.ev(`document.querySelector('#btn-save').click()`); await sleep(800);
  await t.openNote('Bad'); await t.view('preview');
  ok('a broken diagram says so and shows its text', await waitFor(() => t.ev(`(b=>!!b.querySelector('.tm-draw-msg')&&b.querySelector('pre').offsetHeight>0&&/graph TD/.test(b.textContent))(document.querySelector('#preview .tm-diagram'))`), 20000).catch(() => false));
  ok('a broken formula shows its text', await t.ev(`/\\\\nosuch/.test(document.querySelector('#preview .tm-math-block.tm-math-error').textContent) && /\\\\frac\\{1/.test(document.querySelector('#preview span.tm-math-error').textContent)`));

  // ---- embeds
  await t.openNote('Outer');
  ok('an embedded note draws both', await drawn(1, '#preview .embed-body') && (await t.ev(`document.querySelectorAll('#preview .embed-body .katex').length`)) >= 3);

  // ---- hostile input
  await t.ev(`window.pwned = 0`);
  await t.openNote('Hostile');
  await waitFor(() => t.ev(`[...document.querySelectorAll('#preview .tm-diagram')].every(b=>b.querySelector('.tm-draw-msg')||b.matches('.drawn:not(.tm-stale)'))`), 60000).catch(() => {});
  await sleep(1000);
  const checkHostile = async (where, root, p) => {
    const state = await p.ev(`(()=>{const r=document.querySelector('${root}');return {n:r.querySelectorAll('.tm-diagram').length,drawn:r.querySelectorAll('.tm-diagram > img').length,
      live:r.querySelectorAll('.tm-diagram svg, .tm-diagram iframe, .tm-diagram a, .tm-math a, .tm-math img, .tm-math [onerror]').length,
      bad:[...r.querySelectorAll('.tm-diagram > img')].flatMap(i=>{const d=new DOMParser().parseFromString(decodeURIComponent(i.src.slice(i.src.indexOf(',')+1)),'image/svg+xml');
        return [...d.querySelectorAll('*')].filter(e=>/^(script|iframe|image|img|parsererror)$/i.test(e.localName)||(e.closest('foreignObject')&&e.localName!=='foreignObject'&&!/^(div|span|p|br|b|i|strong|em|code|small|sub|sup)$/i.test(e.localName))||/@import/i.test(e.localName==='style'?e.textContent:'')||[...e.attributes].some(a=>/^on/i.test(a.name)||(/href$|^src$/i.test(a.name)&&!a.value.startsWith('#')))).map(e=>e.outerHTML.slice(0,200))}),
      body:getComputedStyle(document.body).display, pwned:window.pwned||0, fixed:[...r.querySelectorAll('.tm-math *')].some(e=>getComputedStyle(e).position==='fixed'),
      tall:Math.max(0,...[...r.querySelectorAll('.tm-math')].map(e=>e.getBoundingClientRect().height))}})()`);
    ok(`${where}: nothing ran`, state.pwned === 0, JSON.stringify(state.pwned));
    ok(`${where}: diagrams are only pictures`, state.n === 8 && state.live === 0 && state.drawn >= 4, JSON.stringify(state));
    ok(`${where}: the pictures hold no script, handler, import or link`, state.bad.length === 0, state.bad.join('\n'));
    ok(`${where}: a journey keeps its labels`, await p.ev(`[...document.querySelectorAll('${root} .tm-diagram > img')].some(i=>/Walk the dog/.test(decodeURIComponent(i.src)))`));
    ok(`${where}: the page’s own styles hold`, state.body !== 'none');
    ok(`${where}: no formula is laid over the page`, !state.fixed && state.tall < 1500, String(state.tall));
    ok(`${where}: nothing was loaded from outside`, hits.length === 0, hits.join(' '));
  };
  await checkHostile('app', '#preview', t);
  const csp = (await fetch(srv.url + '/')).headers.get('content-security-policy');
  ok('the app’s policy is unchanged', /script-src 'self';/.test(csp) && !/unsafe-eval/.test(csp));
  const fcsp = (await fetch(srv.url + '/diagram-frame.html')).headers.get('content-security-policy');
  ok('the drawing frame may load scripts of ours and nothing else', /default-src 'none'; script-src 'self';/.test(fcsp) && !/connect-src|img-src|unsafe-eval/.test(fcsp), fcsp);

  // ---- public link
  const go = async (file) => {
    const s = await srv.api('POST', '/api/shares', { path: file });
    const p = await tab(br, {});
    if (p.page) await p.page.goto(`${srv.url}/s/${s.token}`); else await p.send('Page.navigate', { url: `${srv.url}/s/${s.token}` });
    await waitFor(() => p.ev(`document.querySelectorAll('#doc .tm-diagram').length && [...document.querySelectorAll('#doc .tm-diagram')].every(b=>b.querySelector('.tm-draw-msg')||b.matches('.drawn'))`), 60000).catch(() => {});
    await sleep(500);
    return p;
  };
  let p = await go('Rich.md');
  ok('a public link draws both', await p.ev(`!!document.querySelector('#doc .tm-diagram img') && document.querySelectorAll('#doc .katex').length === 3`));
  await p.close();
  p = await go('Hostile.md');
  await checkHostile('public link', '#doc', p);
  await p.close();

  // ---- export
  await t.openNote('Rich');
  await drawn(1);
  await t.ev(`(()=>{const C=URL.createObjectURL;window.__files=[];URL.createObjectURL=(b)=>{window.__files.push(b);return C.call(URL,b)};HTMLAnchorElement.prototype.click=function(){}})()`);
  await t.ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'P',ctrlKey:true,shiftKey:true,bubbles:true}))`); await sleep(400);
  await t.ev(`(()=>{const i=document.querySelector('dialog[open] input');i.value='Export as HTML';i.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(300);
  await t.key('Enter'); await waitFor(() => t.ev(`window.__files.length`), 15000).catch(() => {});
  const html = await t.ev(`window.__files[0]?.text()`) || '';
  ok('the HTML export holds the picture and MathML, and needs nothing else', /<img src="data:image\/svg\+xml/.test(html) && /<math/.test(html) && !/class="katex-html"|vendor\//.test(html) && !/graph TD\n/.test(html), html.slice(html.indexOf('tm-export">'), html.indexOf('tm-export">') + 900));

  // ---- offline, after first use
  if (engine === 'chromium') {
    await t.goto(srv.url); await sleep(1500);
    await t.openNote('Rich'); await drawn(1); await sleep(500);
    const keys = await t.ev(`Promise.all([caches.open('tickmark-libs').then(c=>c.keys()), caches.keys().then(async k=>(await caches.open(k.find(x=>/^tickmark-[0-9a-f]{12}$/.test(x)))).keys())]).then(([a,b])=>[a.length,b.filter(r=>/vendor\\/(mermaid|katex)/.test(r.url)).length])`);
    ok('the libraries are kept apart from the app’s own offline copy', keys[0] > 3 && keys[1] === 0, JSON.stringify(keys));
    await srv.pause();
    await t.goto(srv.url); await sleep(1500);
    await t.openNote('Rich'); await t.view('preview');
    ok('offline, a kind of diagram used before still draws, and formulas too', await drawn(1) && (await t.ev(`document.querySelectorAll('#preview .katex').length`)) >= 3, await t.ev(`document.querySelector('#preview').innerText.slice(0,500)`));
    await srv.resume();
  }
  ok('no page errors', t.errors.filter(Boolean).length === 0, t.errors.join('\n'));
  await t.close(); await br.stop(); await srv.stop(); canary.close();
}
