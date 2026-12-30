// The quick switcher (open a note by name) and the command palette (Ctrl+Shift+P or F1: everything
// you can do, by name, plus notes to open).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initPalette(ctx) {
  const { $, writing, extraCommands, allThemes, switchMode, applyTemplate, applyView, basename, closeNote, copyText, dirname, el, esc, exportAs, feat, folds, isBoardNote, isMulti, isTemplate, kbdHtml, mobile, moveToFolder, newFolder, newNote, open, openCalendar, openDeleted, openHabits, openChangelog, openHelp, openHistory, openKeys, openProps, openSettings, openShare, openSyncLog, openTrash, pickAttachment, printNote, renderTree, runSync, S, SECTIONS, SECTION_PARTS, sectionVisible, setBoardNote, setLineNumbers, setVim, setWide, setZen, signOut, SORT_KEYS, sortNote, store, templateName, templates, toast, toggleAllFolders, toggleSidebar, trashPath } = ctx;

  // ---------------------------------------------------------------- quick switcher
  const sw = { dlg: $('#dlg-switcher'), input: $('#switcher-input'), list: $('#switcher-list'), items: [], sel: 0 };
  function fuzzy(q, s) {
    q = q.toLowerCase(); s = s.toLowerCase();
    let score = 0, j = 0, streak = 0;
    for (let i = 0; i < s.length && j < q.length; i++) {
      if (s[i] === q[j]) { j++; streak++; score += streak * 2 + (i === 0 || '/ -_'.includes(s[i - 1]) ? 5 : 0); } else streak = 0;
    }
    return j === q.length ? score - s.length * 0.05 : -1;
  }
  /** Notes for the quick switcher: fuzzy by name (then path), recent first when nothing is typed, and "Create". */
  function noteItems(q, { create = true, prefix = '' } = {}) {
    const files = S.files.filter((f) => !isTemplate(f.path));
    const list = (q
      ? files.map((f) => ({ f, s: fuzzy(q, basename(f.path)) * 2 + Math.max(0, fuzzy(q, f.path)) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.f)
      : [...files].sort((a, b) => b.mtime - a.mtime)).slice(0, 50);
    const items = list.map((f) => ({ label: prefix + basename(f.path), detail: dirname(f.path), run: () => open(f.path) }));
    if (create && q && !files.some((f) => basename(f.path).toLowerCase() === q.toLowerCase())) items.push({ label: `Create “${q}”`, run: () => newNote('', q) });
    return items;
  }
  /** The picker dialog: a search box over a list of { label, detail, hint, run } from `source(query)`. */
  function openPicker(source, placeholder) {
    sw.source = source;
    sw.input.placeholder = placeholder;
    sw.input.value = ''; sw.sel = 0;
    renderSwitcher();
    if (!sw.dlg.open) sw.dlg.showModal();
    sw.input.focus();
  }
  function renderSwitcher() {
    sw.items = sw.source(sw.input.value.trim());
    sw.sel = Math.min(sw.sel, Math.max(0, sw.items.length - 1));
    sw.list.innerHTML = sw.items.length ? sw.items.map((it, i) => `<li data-i="${i}" class="${i === sw.sel ? 'sel' : ''}"><span class="txt"><span class="lbl">${esc(it.label)}</span>` +
      (it.detail ? `<span class="dir">${esc(it.detail)}</span>` : '') + '</span>' + (it.hint ? `<span class="hint">${kbdHtml(it.hint)}</span>` : '') + '</li>').join('')
      : '<li class="none">No matches</li>';
  }
  function openSwitcher() { openPicker((q) => noteItems(q), 'Jump to note…'); }
  function pickSwitcher(i) {
    const it = sw.items[i];
    if (!it) return;
    if (!it.keep) sw.dlg.close();
    if (it.recent) rememberCommand(it.recent);
    it.run();
  }
  sw.input.addEventListener('input', () => { sw.sel = 0; renderSwitcher(); });
  sw.input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = sw.items.length;
      sw.sel = (sw.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % Math.max(1, n);
      [...sw.list.children].forEach((li, i) => li.classList.toggle('sel', i === sw.sel));
      sw.list.children[sw.sel]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); pickSwitcher(sw.sel); }
  });
  sw.list.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) pickSwitcher(+li.dataset.i); });
  sw.dlg.addEventListener('click', (e) => { if (e.target === sw.dlg) sw.dlg.close(); });

  // ---- command palette (Ctrl+Shift+P or F1): everything you can do, by name, plus notes to open
  const recentCommands = () => store.get('recentCommands', []);
  function rememberCommand(id) { store.set('recentCommands', [id, ...recentCommands().filter((x) => x !== id)].slice(0, 8)); }
  function commands() {
    const note = S.mode === 'note';
    const view = (v) => () => { S.view = v; store.set('view', v); applyView(); };
    const list = [
      { id: 'goto', label: 'Go to note…', hint: 'Ctrl+P', run: () => setTimeout(openSwitcher) },
      { id: 'new-note', label: 'New note', hint: 'Ctrl+N', run: () => newNote() },
      { id: 'new-folder', label: 'New folder', run: () => newFolder(S.path && !S.path.startsWith('.shared/') ? dirname(S.path) : '') },
      { id: 'search', label: 'Search in all notes', hint: 'Ctrl+Shift+F', run: () => { if (mobile.matches) el.app.classList.add('sidebar-open'); el.search.focus(); } },
      ...(note ? [
        { id: 'note-rename', label: 'Note: Rename', run: () => { el.title.focus(); el.title.select(); } },
        { id: 'note-move', label: 'Note: Move to folder…', run: () => moveToFolder(S.path) },
        { id: 'note-template', label: 'Note: Apply template…', run: () => setTimeout(() => openPicker(templateItems, 'Apply template…')) },
        { id: 'note-props', label: 'Note: Properties…', run: () => openProps() },
        { id: 'note-attach', label: 'Note: Attach file…', run: () => pickAttachment() },
        ...Object.entries(SORT_KEYS).map(([k, name]) => ({ id: 'note-sort-' + k, label: `Note: Sort tasks by ${name.toLowerCase()}`, run: () => sortNote([k]) })),
        { id: 'note-history', label: 'Note: History…', run: () => openHistory() },
        { id: 'note-print', label: 'Note: Print or save as PDF…', run: () => printNote() },
        { id: 'note-export-html', label: 'Note: Export as HTML', run: () => exportAs('html') },
        { id: 'note-export-docx', label: 'Note: Export as Word', detail: '.docx', run: () => exportAs('docx') },
        isBoardNote(el.editor.value)
          ? { id: 'note-board', label: 'Note: Show as text', detail: 'instead of a board', run: () => setBoardNote(false) }
          : { id: 'note-board', label: 'Note: Show as board', detail: 'kanban view of its checklists', feature: 'kanban', run: () => setBoardNote(true) },
        { id: 'note-share', label: 'Note: Share…', demoOff: true, feature: 'sharing', run: () => openShare(S.path, false) },
        { id: 'note-deleted', label: 'Note: Deleted tasks…', run: () => openDeleted({ path: S.path }) },
        { id: 'note-link', label: 'Note: Copy link to this note', run: () => copyText(`[[${basename(S.path)}]]`, 'Link copied') },
        { id: 'note-reveal', label: 'Note: Show in the sidebar', run: () => revealInTree(S.path) },
        { id: 'note-close', label: 'Note: Close', run: () => closeNote() },
        { id: 'note-trash', label: 'Note: Move to trash', danger: true, run: () => trashPath(S.path, false) },
      ].filter((c) => !S.path.startsWith('.shared/') || (el.editor.readOnly ? /^note-(print|export|close)/ : /^note-(?!move|history|share|deleted|link|reveal)/).test(c.id)) : []),
      { id: 'view-source', label: 'View: Source', hint: 'Ctrl+E', run: view('edit') },
      ...(mobile.matches ? [] : [{ id: 'view-split', label: 'View: Split', hint: 'Ctrl+E', run: view('split') }]),
      { id: 'view-preview', label: 'View: Preview', hint: 'Ctrl+E', run: view('read') },
      { id: 'view-sidebar', label: 'View: Show or hide the sidebar', hint: 'Ctrl+\\', run: () => toggleSidebar() },
      { id: 'view-collapse', label: 'View: Collapse all folders', run: () => toggleAllFolders(false) },
      { id: 'view-expand', label: 'View: Expand all folders', run: () => toggleAllFolders(true) },
      { id: 'editor-vim', feature: 'vim', label: `Editor: ${S.vim ? 'Turn off' : 'Turn on'} Vim mode`, run: () => { setVim(!S.vim); toast(`Vim mode ${S.vim ? 'on' : 'off'}`); } },
      { id: 'editor-wide', label: `Editor: ${S.wide ? 'Centred' : 'Wide'} notes`, run: () => setWide(!S.wide) },
      { id: 'editor-lines', label: `Editor: ${S.lineNumbers ? 'Hide' : 'Show'} line numbers`, run: () => setLineNumbers(!S.lineNumbers) },
      ...(note ? [
        { id: 'fold-here', label: 'Editor: Fold or unfold the section at the cursor', hint: 'Ctrl+Shift+[', run: () => { el.editor.focus(); folds.atCaret(); } },
        { id: 'fold-all', label: 'Editor: Fold all headings', run: () => folds.all(true) },
        { id: 'unfold-all', label: 'Editor: Unfold all headings', run: () => folds.all(false) },
        { id: 'find-replace', label: 'Editor: Find and replace…', hint: 'Ctrl+H', run: () => setTimeout(() => writing.openFind()) },
        { id: 'table-format', label: 'Table: Tidy the table at the cursor', detail: 'line its columns up', run: () => writing.tableCmd('format') },
        { id: 'table-row', label: 'Table: Add a row below', run: () => writing.tableCmd('row') },
        { id: 'table-column', label: 'Table: Add a column after this one', run: () => writing.tableCmd('column') },
      ] : []),
      { id: 'editor-focus', label: `Editor: ${writing.zenExtras().focus ? 'Turn off' : 'Turn on'} focus mode`, detail: 'in Zen mode: dims all but the paragraph you are in', run: () => writing.setFocusMode(!writing.zenExtras().focus) },
      { id: 'editor-typewriter', label: `Editor: ${writing.zenExtras().type ? 'Turn off' : 'Turn on'} typewriter mode`, detail: 'in Zen mode: the line you type on stays in the middle', run: () => writing.setTypewriter(!writing.zenExtras().type) },
      ...(S.zenAvail ? [{ id: 'editor-zen', label: `Editor: ${S.zen ? 'Exit' : 'Enter'} Zen Mode`, hint: 'Ctrl+Shift+Enter', run: () => setZen(!S.zen) }] : []),
      { id: 'sync-now', label: 'Sync: Sync now', run: () => runSync({ manual: true }) },
      ...(S.config?.accounts || []).filter((a) => a.id).map((a) => ({ id: 'sync-log-' + a.id, label: `Sync: History of ${a.name}…`, run: () => openSyncLog(a.id, a.name) })),
      { id: 'trash', label: 'Trash…', run: () => openTrash() },
      { id: 'calendar', feature: 'calendar', label: 'Calendar…', detail: 'tasks by due date, across all notes', run: () => openCalendar({ note: null }) },
      { id: 'habits', feature: 'habits', label: 'Habits…', detail: 'streaks and kept days of your repeating tasks', run: () => openHabits() },
      { id: 'deleted-all', label: 'Deleted tasks (all notes)…', run: () => openSettings('deleted') },
      ...Object.entries({ ...SECTIONS, ...SECTION_PARTS }).filter(([k]) => sectionVisible(k)).map(([k, name]) => ({ id: 'set-' + k, label: `Settings: ${name}`, run: () => openSettings(k) })),
      { id: 'theme-switch', label: 'Theme: Switch light/dark', run: () => switchMode() },
      { id: 'theme-system', label: 'Theme: Follow device', detail: 'light or dark as this device is', run: () => { window.tickmarkTheme?.setMode('system'); toast('Follows this device'); } },
      ...allThemes().map(([id, name]) => ({ id: 'theme-' + id, label: `Theme: ${name}`, run: () => { window.tickmarkTheme?.set(id); toast(`Theme: ${name}`); } })),
      ...extraCommands(), // the writing tools (public/writing-tools.js)
      { id: 'help', label: 'Help', run: () => openHelp() },
      { id: 'changelog', label: 'Changelog', detail: 'what changed in each version', run: () => openChangelog() },
      { id: 'keys', label: 'Keybindings', hint: 'Ctrl+/', run: () => openKeys() },
      ...(isMulti() ? [{ id: 'sign-out', label: 'Sign out', run: () => signOut() }] : []),
    ];
    // A–Z, destructive commands last (same rule as the menus)
    return list.filter((c) => !(c.demoOff && S.me?.demo) && (!c.feature || feat(c.feature))).sort((a, b) => (!!a.danger - !!b.danger) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  }
  function commandItems(q) {
    const all = commands().map((c) => ({ ...c, recent: c.id }));
    if (!q) {
      const recent = recentCommands().map((id) => all.find((c) => c.id === id)).filter(Boolean);
      return [...recent.map((c) => ({ ...c, detail: 'recent' })), ...all.filter((c) => !recent.includes(c))];
    }
    const hits = all.map((c) => ({ c, s: fuzzy(q, c.label) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.c);
    return [...hits, ...noteItems(q, { create: false, prefix: 'Open: ' }).slice(0, 8)];
  }
  function openPalette() { openPicker(commandItems, 'Type a command, or a note to open…'); }
  function templateItems(q) {
    const list = templates().filter((f) => !q || templateName(f.path).toLowerCase().includes(q.toLowerCase()));
    return list.length ? list.map((f) => ({ label: templateName(f.path), run: () => applyTemplate(f.path) })) : [];
  }
  function revealInTree(path) {
    const parts = dirname(path).split('/').filter(Boolean);
    parts.forEach((_, i) => S.openFolders.add(parts.slice(0, i + 1).join('/')));
    store.set('openFolders', [...S.openFolders]);
    el.search.value = ''; el.results.hidden = true; el.treePane.hidden = false;
    renderTree();
    if (mobile.matches) el.app.classList.add('sidebar-open');
    else if (el.app.classList.contains('no-sidebar')) toggleSidebar();
    el.tree.querySelector(`.t-row[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  return { openPalette, openPicker, openSwitcher };
}
