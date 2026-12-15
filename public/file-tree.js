// The sidebar's file tree: folders and notes, their menus, drag and drop, renaming, and acting on
// several notes and folders at once (multi-select).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initFileTree(ctx) {
  const { isShared, SF, showWhere, $, addOfflineFiles, api, applyView, ask, atPointer, basename, CHEV, cmp, confirmDlg, copyText, createNoteFast, createOffline, debounce, dirname, effectiveView, el, enc, esc, pickTemplate, exportAs, flushSave, isBoardNote, isTemplate, isTemplateDir, joinPath, loadShareIndex, mobile, open, openAttachments, openCalendar, openDeleted, openHelp, openHistory, openKeys, openProps, openShare, openSortPicker, insertTaskList, openTrash, pendingKey, pickAttachment, printNote, reloadIfClean, S, setBoardNote, showMenu, tabsActive, tabsMoved, sizeTitle, store, toast, toggleOutline, treeBadge, updateSaveState, updateTrashCount } = ctx;


  // ---------------------------------------------------------------- file tree
  /** The note list from the server (or, offline, the copy kept on this device). False if there's neither. */
  // `ifChanged` (a change notice from the server): when the list has the same notes and folders as the
  // one shown, only their dates are taken, and the sidebar isn't rebuilt (a hover or a drag in it stays).
  async function loadTree({ ifChanged = false } = {}) {
    let ok = true;
    try {
      const t = await api('GET', '/api/tree');
      const same = ifChanged && t.sig && t.sig === S.treeSig;
      S.files = t.files;
      S.folders = t.folders;
      S.inbox = t.inbox;
      S.treeSig = t.sig;
      S.goals = t.goals || null; // notes with a word goal (writing tools)
      store.set('tree', t);
      if (same) { addOfflineFiles(); return ok; }
    } catch {
      const t = store.get('tree');
      if (t) { S.files = t.files; S.folders = t.folders; S.treeSig = t.sig; S.goals = t.goals || null; } else ok = false;
    }
    addOfflineFiles();
    renderTree();
    updateTrashCount();
    loadShareIndex();
    return ok;
  }
  const scheduleTree = debounce(() => loadTree({ ifChanged: true }), 200);

  function buildTree() {
    const root = { folders: new Map(), files: [] };
    const node = (path) => {
      let n = root;
      if (!path) return n;
      for (const part of path.split('/')) {
        if (!n.folders.has(part)) n.folders.set(part, { folders: new Map(), files: [], path: n.path ? `${n.path}/${part}` : part });
        n = n.folders.get(part);
      }
      return n;
    };
    // The Templates folder is managed in Settings → Templates, not the sidebar.
    for (const f of S.folders) if (!isTemplateDir(f)) node(f);
    for (const f of S.files) if (!isTemplate(f.path)) node(dirname(f.path)).files.push(f);
    return root;
  }

 const FILE_ICON = '<svg viewBox="0 0 24 24" style="width:15px;height:15px;color:var(--muted)"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  const MORE = '<button class="icon-btn t-more" aria-label="Actions"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg></button>';
  // Pin to top (row menu): pinned notes and folders sit above everything else in their folder, so a note
  // like Inbox can go above the folders. Kept in prefs.pinned (notes as paths, folders ending in "/"),
  // so they follow you between devices; the server moves them along when they're renamed.
  const pinKey = (path, isFolder) => (isFolder ? path.replace(/\/$/, '') + '/' : path).toLowerCase();
  const pinSet = () => new Set((S.config?.prefs?.pinned || []).map((p) => p.toLowerCase()));
  const isPinned = (path, isFolder) => pinSet().has(pinKey(path, isFolder));
  function togglePin(path, isFolder) {
    const key = pinKey(path, isFolder);
    // Pins of notes and folders that are gone (trashed) are dropped here, so a new note by that name starts unpinned.
    const exists = (p) => (p.endsWith('/') ? S.folders : S.files.map((f) => f.path)).some((x) => pinKey(x, p.endsWith('/')) === p.toLowerCase());
    const prev = (S.config?.prefs?.pinned || []).filter(exists);
    const next = prev.some((p) => p.toLowerCase() === key) ? prev.filter((p) => p.toLowerCase() !== key) : [...prev, isFolder ? path.replace(/\/$/, '') + '/' : path];
    if (S.config) S.config.prefs = { ...(S.config.prefs || {}), pinned: next };
    store.set('config', S.config);
    renderTree();
    // Saved straight away (not through savePref, which skips changes made while the app is still starting).
    api('PUT', '/api/config', { prefs: { pinned: next } }).then((c) => { S.config = c; store.set('config', c); })
      .catch((err) => toast(`Couldn't save the pin: ${err.message}`));
  }
  // The pin button sits on the row with the New note / New folder buttons and the ⋯: shown on hover like
  // them, and always on a pinned row (filled), where it unpins. Used by touch (no hover), the tree hides the
  // unpinned rows' buttons (a tap there would pin by surprise) and the ⋯ menu offers Pin instead. Touch is
  // told by the last pointer used in the sidebar, first guessed from the screen, so a touch laptop gets both.
  const PIN_SVG = '<svg class="t-pin" viewBox="0 0 24 24"><path d="M9 4h6l-1 6 3 3v2H7v-2l3-3z"/><path d="M12 15v5"/></svg>';
  const pinBtn = (pinned, isFolder) => `<button type="button" class="icon-btn t-pin-btn" title="${pinned ? 'Unpin' : 'Pin to top'}" aria-label="${pinned ? 'Unpin' : `Pin this ${isFolder ? 'folder' : 'note'} to the top`}" aria-pressed="${pinned}">${PIN_SVG}</button>`;
  let touchInput = matchMedia('(hover: none)').matches;
  const setTouch = (on) => { if (on !== touchInput) { touchInput = on; el.treePane.classList.toggle('touch-input', on); } };
  el.treePane.classList.toggle('touch-input', touchInput);
  for (const type of ['pointerdown', 'pointerover']) el.treePane.addEventListener(type, (e) => setTouch(e.pointerType === 'touch'), { capture: true, passive: true });
  function renderTree() {
    renderCollapseBtn();
    const pins = pinSet();
    const html = (n) => {
      const folders = [...n.folders].sort((a, b) => cmp(a[0], b[0]));
      const files = n.files.sort((a, b) => cmp(a.path, b.path));
      const fPin = ([, f]) => pins.has(pinKey(f.path, true)), nPin = (f) => pins.has(pinKey(f.path, false));
      const folderRow = ([name, f], pinned) => {
        const isOpen = S.openFolders.has(f.path);
        return `<div class="t-row folder${isOpen ? ' open' : ''}${pinned ? ' pinned' : ''}${S.sel.has('d:' + f.path) ? ' selected' : ''}" data-folder="${esc(f.path)}" draggable="true">${CHEV}<span class="name">${esc(name)}</span>${pinBtn(pinned, true)}${MORE}</div>`
          + (isOpen ? `<div class="t-children">${html(f)}</div>` : '');
      };
      const fileRow = (f, pinned) => `<div class="t-row file${f.path === S.path && S.mode === 'note' ? ' active' : ''}${pinned ? ' pinned' : ''}${S.sel.has('f:' + f.path) ? ' selected' : ''}${f.offline ? ' offline' : ''}" data-path="${esc(f.path)}" draggable="true"${f.offline ? ' title="Made offline: uploads when you\'re back online"' : ''}>${FILE_ICON}<span class="name">${esc(basename(f.path))}</span>${treeBadge(f.path)}${f.offline ? '<span class="t-offline">not uploaded</span>' : ''}${pinBtn(pinned, false)}${MORE}</div>`;
      // Pinned folders, pinned notes, then the other folders and notes, each in name order.
      return folders.filter(fPin).map((x) => folderRow(x, true)).join('') + files.filter(nPin).map((f) => fileRow(f, true)).join('')
        + folders.filter((x) => !fPin(x)).map((x) => folderRow(x, false)).join('') + files.filter((f) => !nPin(f)).map((f) => fileRow(f, false)).join('');
    };
    // Drop selected rows that no longer exist (moved, deleted elsewhere).
    for (const k of S.sel) if (!(k[0] === 'f' ? S.files.some((f) => f.path === k.slice(2)) : S.folders.includes(k.slice(2)))) S.sel.delete(k);
    renderSelBar();
    el.tree.innerHTML = html(buildTree()) || '<p class="note" style="padding:8px">No notes yet. Use the new note button on the Vault row to create one.</p>';
    placeHoverTools();
    SF()?.markShared();
  }

  // A middle-click on a note opens it in a new tab (with tabs on).
  el.tree.addEventListener('mousedown', (e) => { if (e.button === 1 && tabsActive() && e.target.closest('.t-row.file')) e.preventDefault(); });
  el.tree.addEventListener('auxclick', (e) => {
    const row = e.target.closest('.t-row.file');
    if (e.button !== 1 || !row || !tabsActive()) return;
    e.preventDefault();
    open(row.dataset.path, { newTab: true });
  });
  el.tree.addEventListener('click', (e) => {
    const row = e.target.closest('.t-row');
    if (!row) return;
    if (e.target.closest('.t-more')) { e.stopPropagation(); return treeMenu(row, e.target.closest('.t-more')); }
    if (e.target.closest('.t-pin-btn')) { e.stopPropagation(); return togglePin(row.dataset.folder ?? row.dataset.path, row.dataset.folder != null); }
    // Ctrl/Cmd+click picks rows one by one, Shift+click a run of them; in selection mode a plain click does too.
    // The open note counts as already picked: Ctrl+click adds to it, Shift+click runs from it.
    const openRow = S.mode === 'note' && S.path && !S.sel.size ? 'f:' + S.path : null;
    if (e.shiftKey && (selAnchor || openRow)) { if (openRow) S.sel.add(openRow); selectRange(selAnchor || openRow, rowKey(row)); return; }
    if (e.ctrlKey || e.metaKey || S.selecting) { if (openRow && (e.ctrlKey || e.metaKey) && openRow !== rowKey(row)) S.sel.add(openRow); toggleSel(row); return; }
    if (S.sel.size) clearSel();
    selAnchor = rowKey(row);
    if (row.dataset.folder != null) {
      const p = row.dataset.folder;
      S.openFolders.has(p) ? S.openFolders.delete(p) : S.openFolders.add(p);
      store.set('openFolders', [...S.openFolders]);
      renderTree();
    } else open(row.dataset.path);
  });
  // Right-click in the file tree: a row's menu, or (on empty space) new note / folder and folding.
  el.tree.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const row = e.target.closest('.t-row');
    if (row) return treeMenu(row, atPointer(e));
    const anyOpen = S.openFolders.size > 0;
    showMenu(atPointer(e), [
      { label: 'New note', run: () => newNote('') },
      { label: 'New folder', run: () => newFolder('') },
      ...(allFolders().length ? [{ label: anyOpen ? 'Collapse all folders' : 'Expand all folders', run: () => toggleAllFolders(!anyOpen) }] : []),
      ...(S.sel.size ? [{ label: 'Clear selection', run: clearSel }] : [{ label: 'Select…', run: () => { S.selecting = true; renderTree(); } }]),
    ]);
  });
  /** A copy of a note next to it ("Name copy"). */
  async function duplicateNote(path) {
    try {
      await flushSave();
      const f = await api('GET', `/api/file?path=${enc(path)}`);
      const base = path.replace(/\.md$/i, '');
      let to = `${base} copy.md`;
      for (let i = 2; S.files.some((x) => x.path.toLowerCase() === to.toLowerCase()); i++) to = `${base} copy ${i}.md`;
      await api('POST', '/api/file', { path: to, content: f.content });
      await loadTree();
      open(to);
    } catch (e) { toast(e.message); }
  }
  const linkTo = (path) => (S.files.filter((f) => basename(f.path).toLowerCase() === basename(path).toLowerCase()).length > 1 ? path.replace(/\.md$/i, '') : basename(path));

  function treeMenu(row, anchor) {
    if (S.sel.size > 1 && S.sel.has(rowKey(row))) return showMenu(anchor, selMenuItems());
    const folder = row.dataset.folder;
    const path = folder ?? row.dataset.path;
    const items = [];
    if (folder == null) {
      items.push({ label: 'Open', run: () => open(path) });
      if (tabsActive()) items.push({ label: 'Open in new tab', run: () => open(path, { newTab: true }) });
      items.push({ label: 'Copy link', run: () => copyText(`[[${linkTo(path)}]]`, 'Link copied') });
      items.push({ label: 'Duplicate', run: () => duplicateNote(path) });
    }
    items.push({ label: 'Move to folder…', run: () => moveToFolder(path) });
    if (folder != null) {
      items.push({ label: 'New folder here', run: () => newFolder(folder) });
      items.push({ label: 'New note here', run: () => newNote(folder) });
      // Its notes joined in name order, each from a new page: chapters into one document.
      items.push({ label: 'Export as one HTML file', run: () => exportAs('html', folder) });
      items.push({ label: 'Export as one Word document', run: () => exportAs('docx', folder) });
    }
    if (folder != null && S.me?.mode === 'multi' && S.config?.features?.folderShare) items.push({ label: 'Share with someone…', run: () => SF().openFolderShare(folder) });
    if (touchInput) items.push(isPinned(path, folder != null) ? { label: 'Unpin', run: () => togglePin(path, folder != null) } : { label: 'Pin to top', run: () => togglePin(path, folder != null) });
    items.push({ label: 'Rename…', run: () => renamePath(path, folder != null) });
    items.push({ label: 'Select', run: () => { S.selecting = true; if (!S.sel.has(rowKey(row))) toggleSel(row); else renderTree(); } });
    items.push({ label: 'Share…', demoOff: true, feature: 'publicLinks', run: () => openShare(path, folder != null) });
    items.push({ label: 'Move to trash', danger: true, run: () => trashPath(path, folder != null) });
    showMenu(anchor, items);
  }

  // drag & drop to move notes/folders between folders
  let dragPath = null;
  let dragMany = null; // dragging a selected row drags the whole selection
  el.tree.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.t-row');
    dragPath = row?.dataset.folder ?? row?.dataset.path ?? null;
    dragMany = row && S.sel.size > 1 && S.sel.has(rowKey(row)) ? selPaths() : null;
    e.dataTransfer.effectAllowed = 'move';
  });
  el.tree.addEventListener('dragover', (e) => {
    if (!dragPath) return;
    e.preventDefault();
    el.tree.querySelectorAll('.drop').forEach((r) => r.classList.remove('drop'));
    (e.target.closest('.t-row.folder') || el.tree).classList.add('drop');
  });
  el.tree.addEventListener('dragleave', (e) => { if (!el.tree.contains(e.relatedTarget)) el.tree.querySelectorAll('.drop').forEach((r) => r.classList.remove('drop')); el.tree.classList.remove('drop'); });
  el.tree.addEventListener('drop', async (e) => {
    e.preventDefault();
    el.tree.querySelectorAll('.drop').forEach((r) => r.classList.remove('drop'));
    el.tree.classList.remove('drop');
    const target = e.target.closest('.t-row.folder')?.dataset.folder ?? '';
    const from = dragPath, many = dragMany;
    dragPath = null; dragMany = null;
    if (many) return moveMany(many, target);
    if (!from || dirname(from) === target || target === from || target.startsWith(from + '/')) return;
    await movePath(from, joinPath(target, from.split('/').pop()));
  });

  /** A note made offline isn't on the server yet, so it can't be renamed or moved there. */
  const notUploaded = (path) => !!store.get(pendingKey(path))?.create;
  /** Trashing a note that was never uploaded just forgets it on this device. */
  function forgetOffline(path) {
    store.del(pendingKey(path));
    S.files = S.files.filter((f) => f.path !== path);
    if (S.path === path) { S.path = null; S.mode = 'empty'; el.title.value = ''; el.crumbs.textContent = ''; applyView(); updateSaveState(); }
    renderTree();
  }
  async function movePath(from, to, { reload = true } = {}) {
    if (notUploaded(from)) {
      if (S.path === from) { el.title.value = basename(from); sizeTitle(); }
      return toast(`${basename(from)} was made offline and isn't uploaded yet: rename or move it once you're back online`);
    }
    try {
      await flushSave();
      const r = await api('POST', '/api/rename', { from, to });
      if (r.updated?.length) toast(`Updated links in ${r.updated.length} note${r.updated.length === 1 ? '' : 's'}`);
      if (S.path === from || S.path?.startsWith(from + '/')) {
        S.path = to + S.path.slice(from.length);
        history.replaceState(null, '', '#' + enc(S.path));
        el.title.value = basename(S.path);
        sizeTitle();
        showWhere();
      }
      tabsMoved(from, to);
      if (r.updated?.includes(S.path)) reloadIfClean();
      if (reload) await loadTree();
      return true;
    } catch (e) { toast(e.message); return false; }
  }

  // ---- several notes and folders at once (multi-select in the file tree)
  let selAnchor = null;
  const rowKey = (row) => (row.dataset.folder != null ? 'd:' + row.dataset.folder : 'f:' + row.dataset.path);
  /** Selected paths as [{ path, isFolder }], leaving out anything inside a selected folder (it goes with it). */
  function selPaths() {
    const all = [...S.sel].map((k) => ({ path: k.slice(2), isFolder: k[0] === 'd' }));
    return all.filter((x) => !all.some((y) => y.isFolder && y !== x && x.path.startsWith(y.path + '/')));
  }
  function toggleSel(row) {
    const k = rowKey(row);
    if (S.sel.has(k)) S.sel.delete(k); else S.sel.add(k);
    selAnchor = k;
    renderTree();
  }
  function selectRange(a, b) {
    const keys = [...el.tree.querySelectorAll('.t-row')].map(rowKey);
    let i = keys.indexOf(a), j = keys.indexOf(b);
    if (i < 0 || j < 0) return;
    if (i > j) [i, j] = [j, i];
    for (const k of keys.slice(i, j + 1)) S.sel.add(k);
    renderTree();
  }
  function clearSel() { S.sel.clear(); S.selecting = false; selAnchor = null; renderTree(); }
  const selLabel = () => { const n = selPaths().length; return `${n} item${n === 1 ? '' : 's'}`; };
  const selMenuItems = () => [
    { label: `Move ${selLabel()} to folder…`, run: () => moveSelTo() },
    { label: 'Clear selection', run: () => clearSel() },
    { label: `Move ${selLabel()} to trash`, danger: true, run: () => trashMany(selPaths()) },
  ];
  function renderSelBar() {
    const bar = $('#sel-bar');
    const n = S.sel.size;
    bar.hidden = !n && !S.selecting;
    if (bar.hidden) return;
    bar.querySelector('.sel-count').textContent = n ? `${selPaths().length} selected` : 'Tap to select';
    bar.querySelectorAll('.sel-act').forEach((b) => (b.disabled = !n));
  }
  async function moveSelTo() {
    const items = selPaths();
    if (!items.length) return;
    const dest = await ask(`Move ${selLabel()} to folder (blank = vault root)`, '');
    if (dest === null) return;
    await moveMany(items, dest.replace(/^\/+|\/+$/g, ''));
  }
  async function moveMany(items, dir) {
    let moved = 0;
    for (const { path } of items) {
      if (dirname(path) === dir) continue;
      if (dir === path || dir.startsWith(path + '/')) { toast(`“${path}” can't go inside itself`); continue; }
      if (await movePath(path, joinPath(dir, path.split('/').pop()), { reload: false })) moved++;
    }
    S.sel.clear(); S.selecting = false;
    if (dir) { S.openFolders.add(dir); store.set('openFolders', [...S.openFolders]); }
    await loadTree();
    if (moved) toast(`Moved ${moved} item${moved === 1 ? '' : 's'}`);
  }
  async function trashMany(items) {
    if (!items.length) return;
    const names = items.slice(0, 5).map((x) => `“${x.isFolder ? x.path : basename(x.path)}”`).join(', ') + (items.length > 5 ? ` and ${items.length - 5} more` : '');
    if (!(await confirmDlg(`Move ${items.length} item${items.length === 1 ? '' : 's'} (${names}) to the vault's .trash folder?`, { ok: 'Move to trash', danger: true }))) return;
    let done = 0;
    for (const { path } of items) {
      if (notUploaded(path)) { forgetOffline(path); done++; continue; }
      try {
        await api('DELETE', `/api/file?path=${enc(path)}`);
        done++;
        if (S.path === path || S.path?.startsWith(path + '/')) {
          S.path = null; S.mode = 'empty'; el.title.value = ''; el.crumbs.textContent = '';
          store.del(pendingKey(path));
          applyView(); updateSaveState();
        }
      } catch (e) { toast(`${basename(path)}: ${e.message}`); }
    }
    S.sel.clear(); S.selecting = false;
    await loadTree();
    if (done) toast(`Moved ${done} item${done === 1 ? '' : 's'} to the trash`, { label: 'Open Trash', run: openTrash });
  }
  $('#sel-bar .sel-move').onclick = () => moveSelTo();
  $('#sel-bar .sel-trash').onclick = () => trashMany(selPaths());
  $('#sel-bar .sel-done').onclick = () => clearSel();
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || (!S.sel.size && !S.selecting) || document.querySelector('dialog[open]')) return;
    if (document.activeElement === el.editor) return;
    clearSel();
  });

  async function moveToFolder(path) {
    const dest = await ask('Move to folder (blank = vault root)', dirname(path));
    if (dest === null) return;
    const dir = dest.replace(/^\/+|\/+$/g, '');
    if (dir === path || dir.startsWith(path + '/')) return toast("A folder can't go inside itself");
    if (dir !== dirname(path)) await movePath(path, joinPath(dir, path.split('/').pop()));
  }

  async function renamePath(path, isFolder) {
    const name = await ask(isFolder ? 'Rename folder' : 'Rename note', isFolder ? path.split('/').pop() : basename(path));
    if (!name || /[/\\]/.test(name)) return;
    await movePath(path, joinPath(dirname(path), isFolder ? name : name + '.md'));
  }

  async function trashPath(path, isFolder) {
    if (!isFolder && notUploaded(path)) {
      if (await confirmDlg(`“${basename(path)}” was made offline and never uploaded. Remove it from this device?`, { ok: 'Remove', danger: true })) forgetOffline(path);
      return;
    }
    if (!(await confirmDlg(isShared(path) ? `Move “${basename(path)}” to ${SF().folderOf(path)?.owner}'s trash? It's their note: only they can put it back.` : `Move ${isFolder ? 'folder' : 'note'} “${isFolder ? path : basename(path)}” to the vault's .trash folder?`, { ok: 'Move to trash', danger: true }))) return;
    try {
      await api('DELETE', `/api/file?path=${enc(path)}`);
      if (S.path === path || S.path?.startsWith(path + '/')) {
        S.path = null; S.mode = 'empty'; el.title.value = ''; el.crumbs.textContent = '';
        store.del(pendingKey(path));
        applyView(); updateSaveState();
      }
      await loadTree();
      if (isShared(path)) { SF().loadShared(); return toast('Moved to the trash'); }
      toast(`Moved to the trash`, { label: 'Open Trash', run: openTrash });
    } catch (e) { toast(e.message); }
  }

  async function newNote(folder = S.path && !isShared(S.path) ? dirname(S.path) : '', name) {
    name = name ?? (await ask('New note', 'Untitled'));
    if (!name) return;
    let path = joinPath(folder, name.replace(/\.md$/i, '') + '.md');
    for (let i = 1; S.files.some((f) => f.path.toLowerCase() === path.toLowerCase()); i++) path = joinPath(folder, `${name} ${i}.md`);
    // It opens at once; the server makes the file behind it (see createNoteFast).
    if (folder) { S.openFolders.add(folder); store.set('openFolders', [...S.openFolders]); }
    if (effectiveView() === 'read') { S.view = mobile.matches ? 'edit' : 'split'; store.set('view', S.view); }
    const made = createNoteFast(path);
    if (S.path === path) el.editor.focus();
    await made;
    if (S.path === path && document.activeElement !== el.editor) el.editor.focus();
  }

  async function newFolder(parent = '') {
    const name = await ask('New folder');
    if (!name) return;
    try {
      const p = joinPath(parent, name);
      await api('POST', '/api/folder', { path: p });
      S.openFolders.add(p);
      if (parent) S.openFolders.add(parent);
      store.set('openFolders', [...S.openFolders]);
      await loadTree();
    } catch (e) { toast(e.message); }
  }
  // New note / New folder follow the pointer: over a folder, or a note inside one, a copy of the two
  // buttons sits on that folder's row and creates inside it (the Vault row's buttons step aside meanwhile).
  // Over a note at the top of the vault, or with no pointer (touch, keyboard), the Vault row's buttons stay.
  const hoverTools = document.createElement('span');
  hoverTools.className = 't-new-tools';
  hoverTools.innerHTML = `<button type="button" class="icon-btn t-new-note" title="New note in this folder" aria-label="New note in this folder">${$('#btn-new').innerHTML}</button>`
    + `<button type="button" class="icon-btn t-new-folder" title="New folder in this folder" aria-label="New folder in this folder">${$('#btn-new-folder').innerHTML}</button>`;
  let hoverFolder = '';
  function placeHoverTools() {
    const row = hoverFolder && el.tree.querySelector(`.t-row.folder[data-folder="${CSS.escape(hoverFolder)}"]`);
    if (!row) { hoverTools.remove(); el.treePane.classList.remove('folder-tools'); return; }
    if (hoverTools.parentNode !== row) row.insertBefore(hoverTools, row.querySelector('.t-pin-btn') || row.querySelector('.t-more'));
    el.treePane.classList.add('folder-tools');
  }
  el.tree.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return; // a touch has no hover
    const row = e.target.closest('.t-row');
    if (!row) return;
    const f = row.dataset.folder ?? dirname(row.dataset.path);
    if (f === hoverFolder && (!f || hoverTools.isConnected)) return;
    hoverFolder = f;
    placeHoverTools();
  });
  el.tree.addEventListener('pointerleave', () => { hoverFolder = ''; placeHoverTools(); });
  hoverTools.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    e.stopPropagation();
    if (!b) return;
    const folder = hoverTools.closest('.t-row')?.dataset.folder;
    if (folder == null) return;
    b.classList.contains('t-new-note') ? newNote(folder) : newFolder(folder);
  });
  hoverTools.addEventListener('dragstart', (e) => e.preventDefault());
  $('#btn-new').onclick = () => { setVaultOpen(true); newNote(); };
  $('#btn-new-folder').onclick = () => { setVaultOpen(true); newFolder(S.path && !isShared(S.path) ? dirname(S.path) : ''); };
  // The "Vault" row: shows or hides the whole tree (remembered on this device); the last button closes every folder.
  function setVaultOpen(open) {
    el.treePane.classList.toggle('collapsed', !open);
    $('#vault-toggle').setAttribute('aria-expanded', String(open));
    store.set('vaultOpen', open);
  }
  $('#vault-toggle').onclick = () => setVaultOpen(el.treePane.classList.contains('collapsed'));
  // Collapse every folder, or when they're all collapsed already, expand every one.
  function allFolders() {
    const out = new Set(S.folders || []);
    for (const f of S.files || []) for (let d = dirname(f.path); d; d = dirname(d)) out.add(d);
    return [...out];
  }
  function toggleAllFolders(open = !S.openFolders.size) {
    S.openFolders = new Set(open ? allFolders() : []);
    store.set('openFolders', [...S.openFolders]);
    renderTree();
  }
  function renderCollapseBtn() {
    const b = $('#btn-collapse-all'), expand = !S.openFolders.size;
    b.title = b.ariaLabel = expand ? 'Expand all folders' : 'Collapse all folders';
    b.classList.toggle('expand', expand);
  }
  $('#btn-collapse-all').onclick = () => toggleAllFolders();
  setVaultOpen(store.get('vaultOpen', true) !== false);

  // rename via the title field
  async function commitTitle() {
    if (S.mode !== 'note' || !S.path) return;
    const name = el.title.value.trim();
    if (!name || name === basename(S.path)) { el.title.value = basename(S.path); sizeTitle(); return; }
    if (/[/\\]/.test(name)) { toast('Names cannot contain / or \\'); el.title.value = basename(S.path); sizeTitle(); return; }
    await movePath(S.path, joinPath(dirname(S.path), name + '.md'));
  }
  el.title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); el.title.blur(); }
    if (e.key === 'Escape') { el.title.value = S.path ? basename(S.path) : ''; sizeTitle(); el.title.blur(); }
  });
  el.title.addEventListener('blur', commitTitle);

  // ⋯: things to do with the open note, and only that (A to Z). Renaming is the name box, syncing the
  // sync status, themes and templates live in Settings.
  $('#btn-more').onclick = (e) => {
    if (S.mode !== 'note') return;
    const NOT_SHARED = ['Attachments…', 'Calendar…', 'Deleted tasks…', 'History…', 'Share…'], READ = ['Export as HTML', 'Export as Word', 'Print or save as PDF…', 'Outline'];
    const items = [
      { label: 'Apply template…', run: () => setTimeout(() => pickTemplate($('#btn-more'))) },
      { label: 'Attach file…', run: () => pickAttachment() },
      { label: 'Attachments…', run: () => openAttachments() },
      { label: 'Calendar…', feature: 'calendar', run: () => openCalendar({ note: S.path }) },
      { label: 'Deleted tasks…', run: () => openDeleted({ path: S.path }) },
      { label: 'Export as HTML', run: () => exportAs('html') },
      { label: 'Export as Word', run: () => exportAs('docx') },
      { label: 'History…', run: () => openHistory() },
      { label: 'Insert task list…', run: () => setTimeout(insertTaskList) },
      { label: 'Print or save as PDF…', run: () => printNote() },
      { label: 'Outline', feature: 'writing', run: () => toggleOutline() },
      { label: 'Properties…', run: () => openProps() },
      { label: 'Share…', demoOff: true, feature: 'publicLinks', run: () => openShare(S.path, false) },
      isBoardNote(el.editor.value) ? { label: 'Show as text', run: () => setBoardNote(false) } : { label: 'Show as board', feature: 'kanban', run: () => setBoardNote(true) },
      { label: 'Sort tasks…', run: () => setTimeout(openSortPicker) },
      { label: 'Move to trash', danger: true, run: () => trashPath(S.path, false) },
    ];
    // Someone else's note: only what works on it, and only reading when it's shared to read.
    showMenu(e.currentTarget, !isShared(S.path) ? items : items.filter((x) => (SF().canEdit(S.path) ? !NOT_SHARED.includes(x.label) : READ.includes(x.label))));
  };
  $('#btn-help').onclick = (e) => showMenu(e.currentTarget, [
    { label: 'Help', run: () => openHelp() },
    { label: 'Keybindings', run: () => openKeys() },
  ]);

  return { loadTree, moveToFolder, newFolder, newNote, renamePath, renderTree, scheduleTree, setVaultOpen, toggleAllFolders, trashPath };
}
