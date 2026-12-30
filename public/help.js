// Help and Keybindings (the ? menu): the README with its contents as a tree, and every shortcut,
// grouped by what it does, with a search.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initHelp(ctx) {
  const { $, api, CHEV, debounce, esc, md, mobile, resetCheckboxes, S } = ctx;

  // ---- Help (the ? menu): the README, with its contents as a tree on the left
  const helpDlg = $('#dlg-help');
  async function openHelp() {
    if (!helpDlg.open) helpDlg.showModal();
    await loadReadme();
  }
  async function loadReadme() {
    const box = $('#readme'), toc = $('#help-toc');
    if (box.dataset.loaded) return;
    try {
      const { markdown } = await api('GET', '/api/readme');
      if (!markdown) { box.innerHTML = '<p class="note">The README isn\'t available on this server.</p>'; return; }
      resetCheckboxes();
      box.innerHTML = md(markdown, '#readme');
      box.querySelectorAll('input').forEach((i) => (i.disabled = true));
      const heads = [...box.querySelectorAll('h1, h2, h3')];
      heads.forEach((h) => (h.id = slug(h.textContent)));
      // The tree: ## sections, each opening to its ### subsections.
      let html = '<button type="button" class="toc-toggle" aria-label="Show the contents">Contents</button><input type="search" class="toc-filter" placeholder="Filter" aria-label="Filter the contents" autocomplete="off"><ul class="toc-tree">';
      const h2s = heads.filter((h) => h.tagName === 'H2');
      for (const h of h2s) {
        const subs = [];
        for (let n = h.nextElementSibling; n && n.tagName !== 'H2'; n = n.nextElementSibling) if (n.tagName === 'H3') subs.push(n);
        html += `<li class="${subs.length ? 'has-kids' : ''}"><div class="toc-row">${subs.length ? '<button type="button" class="toc-twist" aria-label="Show subsections" aria-expanded="false">' + CHEV + '</button>' : '<span class="toc-twist"></span>'}` +
          `<a href="#${esc(h.id)}">${esc(h.textContent)}</a></div>` +
          (subs.length ? `<ul hidden>${subs.map((x) => `<li><a href="#${esc(x.id)}">${esc(x.textContent)}</a></li>`).join('')}</ul>` : '') + '</li>';
      }
      toc.innerHTML = html + '</ul>';
      box.querySelectorAll('a[href]').forEach((a) => {
        const h = a.getAttribute('href');
        if (h.startsWith('#')) return;
        if (/^https?:/i.test(h)) { a.target = '_blank'; a.rel = 'noopener'; }
        else a.href = `https://github.com/hempfieldtech/tickmark/blob/master/${h}`;
      });
      box.dataset.loaded = '1';
      markHelpSection();
    } catch (e) { box.innerHTML = `<p class="note err">${esc(e.message)}</p>`; }
  }
  // ---- Changelog (Settings → About)
  async function openChangelog() {
    const dlg = $('#dlg-changelog'), box = $('#changelog');
    if (!dlg.open) dlg.showModal();
    if (box.dataset.loaded) return;
    try {
      const { markdown } = await api('GET', '/api/changelog');
      if (!markdown) { box.innerHTML = '<p class="note">The changelog isn\'t available on this server.</p>'; return; }
      resetCheckboxes();
      box.innerHTML = md(markdown.replace(/^# .*\n+/, ''), '#changelog');
      box.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
      box.dataset.loaded = '1';
    } catch (e) { box.innerHTML = `<p class="note err">${esc(e.message)}</p>`; }
  }
  $('#about-changelog').onclick = () => openChangelog();

  /** In-page links (the tree, and links inside the README) scroll the README. */
  helpDlg.addEventListener('click', (e) => {
    if (e.target.closest('.toc-toggle')) { $('#help-toc').classList.toggle('open'); return; }
    const tw = e.target.closest('button.toc-twist');
    if (tw) { const ul = tw.closest('li').querySelector(':scope > ul'); ul.hidden = !ul.hidden; tw.setAttribute('aria-expanded', String(!ul.hidden)); return; }
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    e.preventDefault();
    const id = decodeURIComponent(a.getAttribute('href').slice(1));
    const target = $('#readme').querySelector(`[id="${CSS.escape(id)}"]`) || [...$('#readme').querySelectorAll('h1,h2,h3,h4')].find((x) => slug(x.textContent) === id);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (mobile.matches && a.closest('#help-toc')) $('#help-toc').classList.remove('open');
  });
  /** Highlight the section being read, and open its branch of the tree. */
  function markHelpSection() {
    const box = $('#readme');
    const heads = [...box.querySelectorAll('h2, h3')];
    let cur = null;
    for (const h of heads) { if (h.offsetTop - box.offsetTop <= box.scrollTop + 24) cur = h; else break; }
    const toc = $('#help-toc');
    toc.querySelectorAll('a.cur').forEach((a) => a.classList.remove('cur'));
    if (!cur) return;
    const link = toc.querySelector(`a[href="#${CSS.escape(cur.id)}"]`);
    if (!link) return;
    link.classList.add('cur');
    const branch = link.closest('ul[hidden]');
    if (branch) { branch.hidden = false; branch.closest('li').querySelector('.toc-twist')?.setAttribute('aria-expanded', 'true'); }
    link.scrollIntoView({ block: 'nearest' });
  }
  $('#readme').addEventListener('scroll', debounce(markHelpSection, 60));
  $('#help-toc').addEventListener('input', (e) => {
    if (!e.target.matches('.toc-filter')) return;
    const q = e.target.value.trim().toLowerCase();
    for (const li of $('#help-toc').querySelectorAll('.toc-tree > li')) {
      const kids = [...li.querySelectorAll('ul li')];
      const own = li.querySelector('.toc-row a').textContent.toLowerCase().includes(q);
      kids.forEach((k) => (k.hidden = !!q && !own && !k.textContent.toLowerCase().includes(q)));
      const anyKid = kids.some((k) => !k.hidden);
      li.hidden = !!q && !own && !anyKid;
      const ul = li.querySelector('ul');
      if (ul && q) ul.hidden = !anyKid;
    }
  });

  // ---- Keybindings (the ? menu): every shortcut, grouped by what it does, with a search
  const KEYMAP = [
    { group: 'Notes and navigation', items: [
      ['Ctrl+P', 'Jump to a note (quick switcher); type a new name to create it'], ['Ctrl+O', 'Jump to a note'],
      ['Ctrl+Shift+P', 'Command palette: every action by name, and notes to open'], ['F1', 'Command palette'],
      ['Ctrl+N', 'New note'], ['Ctrl+Shift+F', 'Search the text of all notes'],
      ['Ctrl+Click', 'In the file tree: select several notes and folders (Shift+Click selects a run of them; Esc clears)'], ['Ctrl+S', 'Save now (it also saves by itself)'],
    ] },
    { group: 'Views and panels', items: [
      ['Ctrl+E', 'Switch between Source, Split and Preview'], ['Ctrl+\\', 'Show or hide the sidebar'], ['Ctrl+Shift+Enter', 'Zen mode on or off (Esc also leaves it)'],
      ['Ctrl+/', 'These keybindings'], ['Esc', 'Close a dialog, menu or the Properties panel'],
      ['Ctrl+Shift+O', 'Show or hide the outline of the open note (with Outline on)'], ['Alt+Shift+D', 'Today\'s daily note (with Daily note on)'],
    ] },
    { group: 'Writing', items: [
      ['Enter', 'Continue a list or checklist; on an empty item, end the list'],
      ['Tab', 'Indent the list item (or the selected lines)'], ['Shift+Tab', 'Outdent the list item (or the selected lines)'],
      ['[[', 'Link to a note: suggestions appear; ↑ ↓ to pick, Enter or Tab to insert, Esc to close'],
      ['Ctrl+Shift+[', 'Fold the section the cursor is in (its heading stays; the rest becomes one ⋯ line)'],
      ['Ctrl+Shift+]', 'Unfold it again (so do clicking the ⋯ line, typing on it, or the arrow beside the heading)'],
      ['Ctrl+B / Ctrl+I', 'Bold / italic: the selection, or the word under the cursor (again takes it off)'],
      ['Ctrl+Shift+X', 'Strikethrough'], ['Ctrl+K', 'Make a link: [selection](…), the cursor where the address goes'],
      ['Ctrl+1 … 6', 'Make the line a heading of that level (the same again: a plain line). Ctrl+Alt+1 … 6 where the browser keeps Ctrl+1 for its tabs'],
      ['Ctrl+H', 'Find and replace in the note: Enter next, Shift+Enter previous, Esc closes; Ctrl+Alt+Enter replaces all'],
      ['Tab in a table', 'Next cell, lining the columns up (Shift+Tab: previous); Tab in the last cell adds a row; Enter starts a new row'],
      ['Ctrl+V', 'A link pasted over selected words makes [words](link); rich text from a web page or document becomes Markdown'],
      ['Ctrl+Shift+V', 'Paste as plain text'],
      [':cal', 'Shortcodes as you type: :calendar: :tomorrow: :nextweek: :recur: :highest: :high: :medium: :low: :lowest: :done:'],
    ] },
    { group: 'Checklists', items: [
      ['Ctrl+L', 'Make the line a checklist item, or a checklist item a plain line again'],
      ['Click', 'A checkbox in the preview: check or uncheck it (embedded notes too)'],
      ['Right-click', 'A checkbox in the preview: pick its state (to do, in progress, done, cancelled)'],
    ] },
    { group: 'Lists and pickers', items: [
      ['↑ / ↓', 'Move through the switcher, palette, suggestions and template search'], ['Enter', 'Pick the highlighted entry'],
      ['Ctrl+S', 'Save the Properties panel or Custom CSS while you\'re in it'],
    ] },
    { group: 'Vim mode (Settings → Features → Editor)', id: 'vim', items: [
      ['Esc / Ctrl+[', 'Back to normal mode'], ['i a I A o O', 'Insert before, after, at line start/end, on a new line below/above'],
      ['h j k l', 'Left, down, up, right (with a count: 5j)'], ['w b e W B E ge', 'Word motions'], ['0 ^ $ g_', 'Line start, first non-blank, line end'],
      ['gg G 42G :42', 'First line, last line, line 42'], ['{ } %', 'Paragraph back/forward, matching bracket'],
      ['f F t T ; ,', 'Find a character on the line, and repeat'], ['/ ? n N * #', 'Search forward/back, next/previous, the word under the cursor'],
      ['d c y', 'Delete, change, yank with a motion or object: dw, c$, y3j, ci", da(, yip'], ['dd cc yy >> <<', 'The whole line (with a count: 3dd)'],
      ['x X s S D C Y', 'Shortcuts for dl dh cl cc d$ c$ yy'], ['p P', 'Put after/before (lines go below/above)'], ['"a "+', 'Use register a, or the clipboard'],
      ['r R ~ J gJ', 'Replace a character, replace mode, toggle case, join lines'], ['g~ gu gU', 'Toggle/lower/upper case with a motion'],
      ['u Ctrl+R .', 'Undo, redo, repeat the last change'], ['v V gv o', 'Visual and visual-line mode, reselect, other end'],
      ['m{a-z} \'{a-z} `{a-z}', 'Set a mark, jump to its line or its exact place'], ['Ctrl+D Ctrl+U Ctrl+F Ctrl+B', 'Half page / page down and up'],
      ['Ctrl+E Ctrl+Y zz zt zb', 'Scroll a line, centre/top/bottom the cursor'], ['za zc zo zM zR', 'Fold: toggle, close, open the section; close all, open all'], ['Ctrl+A Ctrl+X', 'Add to / subtract from the number at the cursor'],
      [':w :q :wq :x ZZ', 'Save and sync, close the note, both'], [':s/a/b/g :%s :\'<,\'>s', 'Substitute on the line, the note, the selection'],
      [':d :y :sort :noh', 'Delete or yank lines, sort them, clear the search'], [':set nu :set nonu', 'Line numbers on or off'], [':e Name', 'Open (or create) a note'],
    ] },
  ];
  const keysDlg = $('#dlg-keys');
  /** "Ctrl+Shift+P" → <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>; "A / B" are alternatives. */
  function kbdHtml(keys) {
    return keys.split(' / ').map((alt) => /^[A-Za-z]+\+/.test(alt) && !/\s/.test(alt)
      ? alt.split(/\+(?!$)/).map((k) => `<kbd>${esc(k)}</kbd>`).join('+')
      : alt.split(' ').map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')).join(' <span class="or-key">or</span> ');
  }
  function renderKeys() {
    const q = $('#keys-search').value.trim().toLowerCase();
    const out = KEYMAP.map((g) => {
      const rows = g.items.filter(([k, d]) => !q || k.toLowerCase().includes(q) || d.toLowerCase().includes(q) || g.group.toLowerCase().includes(q));
      if (!rows.length) return '';
      return `<section${g.id ? ` id="keys-${g.id}"` : ''}><h4>${esc(g.group)}</h4><dl>${rows.map(([k, d]) => `<dt>${kbdHtml(k)}</dt><dd>${esc(d)}</dd>`).join('')}</dl></section>`;
    }).join('');
    $('#keys-list').innerHTML = out || '<p class="note">No shortcuts match.</p>' ;
    if (!q) $('#keys-list').insertAdjacentHTML('afterbegin', '<p class="note">On a Mac, use ⌘ where it says Ctrl.' + (S.vim ? ' Vim mode is on: in the editor\'s normal mode the Vim keys at the end apply, Ctrl+E F B D U Y R A X included.' : '') + '</p>');
  }
  function openKeys(section) {
    $('#keys-search').value = '';
    renderKeys();
    if (!keysDlg.open) keysDlg.showModal();
    if (section) $(`#keys-${section}`)?.scrollIntoView();
    else $('#keys-search').focus();
  }
  $('#keys-search').addEventListener('input', renderKeys);

  const slug = (t) => t.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

  return { kbdHtml, openChangelog, openHelp, openKeys };
}
