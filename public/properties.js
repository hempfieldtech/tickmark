// Properties: the note's frontmatter as a form in a side panel; nothing is written until Save.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initProperties(ctx) {
  const { $, applyEdit, confirmDlg, el, esc, parseFrontmatter, S, searchMenu, toast, writeFrontmatter } = ctx;

  // ---- Properties: the note's frontmatter as a form in a side panel; nothing is written until Save
  const props = { el: $('#props'), rows: $('#props-rows'), path: null, hidden: [], start: '' };
  const KIND_HINT = { list: 'list', inline: 'list', raw: 'YAML, kept as written' };
  // The properties Tickmark itself reads (see README → Frontmatter), offered in each row's name list.
  const BUILTIN_PROPS = [
    { key: 'tags', kind: 'inline', example: 'groceries, sync', hint: 'tags for the whole note; a section tag (sync) syncs every checklist in it' },
    { key: 'kanban', example: 'true', hint: 'true shows the note as a kanban board in the preview' },
    { key: 'kanban-columns', kind: 'list', example: 'Review | doing | review | #c9a227', hint: "a board's columns, one per line: name | state (todo, doing, done, cancelled) | tag | colour; clicking a column's name on the board sets it" },
    { key: 'sort-tasks', example: 'due, priority', hint: 'keep checklist items sorted: due, priority, state, name' },
    { key: 'word-goal', example: '1500', hint: 'a word goal for this note: progress in the bar under it and a ring beside it in the sidebar (with Word goals on)' },
    { key: 'word-goal-due', example: '2026-12-31', hint: 'when the word goal should be reached: the bar then says how many words a day are left (with Word goals on)' },
    { key: 'calendar-event', example: '4f2a9c01d7be@2026-12-15T09:00Z', hint: 'the calendar event this is the meeting note of (written by Meeting notes; remove it to unlink them)' },
    { key: 'due-headers', example: 'today, tomorrow', hint: 'keep open tasks under due-date headings: overdue, today, tomorrow, week, later (=Heading renames)' },
  ];
  const builtinProp = (k) => BUILTIN_PROPS.find((b) => b.key === String(k).trim().toLowerCase());
  function propRow(e = { key: '', kind: 'text', value: '' }) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.dataset.kind = e.kind;
    if (e.indent) row.dataset.indent = e.indent;
    const b = builtinProp(e.key);
    const val = e.kind === 'raw' ? `<textarea class="prop-val" spellcheck="false" aria-label="Value">${esc(e.value)}</textarea>`
      : `<input class="prop-val" aria-label="Value" value="${esc(Array.isArray(e.value) ? e.value.join(', ') : e.value)}" spellcheck="false"${b ? ` placeholder="${esc(b.example)}"` : ''}>`;
    // The name: picked from Tickmark's own properties, or "Your own…" to type one.
    const custom = !!e.key && !b;
    row.dataset.pick = b ? b.key : custom ? '*' : '';
    const pick = `<button type="button" class="prop-pick" aria-label="Property" aria-haspopup="listbox"><span></span><svg viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg></button>`;
    row.innerHTML = `<div class="prop-k">${pick}<input class="prop-key" aria-label="Property name" placeholder="name" value="${esc(e.key)}" spellcheck="false"${custom ? '' : ' hidden'}></div>${val}` +
      `<button type="button" class="icon-btn" data-act="del" aria-label="Remove property" title="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` +
      `<span class="prop-kind">${b ? esc(b.hint) : KIND_HINT[e.kind] || ''}</span>`;
    const sel = row.querySelector('.prop-pick'), key = row.querySelector('.prop-key'), v = row.querySelector('.prop-val');
    const label = () => { sel.firstChild.textContent = row.dataset.pick === '*' ? 'Your own…' : row.dataset.pick || 'none'; sel.classList.toggle('empty', !row.dataset.pick); };
    label();
    const choose = (value, typed = '') => {
      const nb = builtinProp(value);
      row.dataset.pick = nb ? nb.key : '*';
      label();
      key.hidden = !!nb;
      if (nb) {
        key.value = nb.key;
        if (row.dataset.kind !== 'raw') row.dataset.kind = nb.kind || 'text';
        v.placeholder = nb.example;
        if (!v.value.trim()) v.value = nb.example;
        v.focus(); v.select?.();
      } else {
        if (typed || builtinProp(key.value)) key.value = typed;
        v.placeholder = '';
        (typed ? v : key).focus();
      }
      row.querySelector('.prop-kind').textContent = nb ? nb.hint : KIND_HINT[row.dataset.kind] || '';
      propsState();
    };
    // The name list: Tickmark's own properties (searchable by name or hint), then your own name.
    sel.onclick = () => searchMenu(sel, 'Search properties', (q) => {
      const lq = q.toLowerCase();
      const used = usedPropKeys(row);
      // Names that match come before hints that do.
      const rank = (x) => (!lq ? 0 : x.key.startsWith(lq) ? 0 : x.key.includes(lq) ? 1 : x.hint.toLowerCase().includes(lq) ? 2 : -1);
      const list = BUILTIN_PROPS.filter((x) => rank(x) >= 0).sort((a, b) => rank(a) - rank(b))
        .map((x) => ({ label: x.key, sub: used.has(x.key) ? 'already in this note' : x.hint, disabled: used.has(x.key), run: () => choose(x.key) }));
      const typed = q && !builtinProp(q) && !/[:#]/.test(q) && !/^-/.test(q) ? q : '';
      list.push(typed ? { label: `Your own: “${typed}”`, sub: 'a property of your own with this name', run: () => choose('*', typed) }
        : { label: 'Your own…', sub: 'type a name of your own', run: () => choose('*') });
      return list;
    });
    row.querySelector('[data-act="del"]').onclick = () => { row.remove(); propsState(); };
    // An untouched list keeps its items exactly (an item may contain a comma).
    row.orig = { shown: row.querySelector('.prop-val').value, value: e.value };
    return row;
  }
  /** The panel's rows as frontmatter entries (comments and blank lines from the file are kept, at the top). */
  function propEntries() {
    const out = [...props.hidden];
    for (const row of props.rows.children) {
      const key = row.querySelector('.prop-key').value.trim();
      const raw = row.querySelector('.prop-val').value;
      if (!key) continue;
      const kind = row.dataset.kind;
      const value = kind === 'list' || kind === 'inline'
        ? (raw === row.orig?.shown ? row.orig.value : raw.split(',').map((x) => x.trim()).filter(Boolean))
        : kind === 'raw' ? raw : raw.trim();
      out.push({ key, kind, value, indent: row.dataset.indent });
    }
    return out;
  }
  const propsSnapshot = () => JSON.stringify(propEntries());
  /** Names other rows already use (a built-in property can't be picked twice). */
  const usedPropKeys = (except) => new Set([...props.rows.children].filter((r) => r !== except).map((r) => r.querySelector('.prop-key').value.trim().toLowerCase()).filter(Boolean));
  function propsState(msg) {
    const keys = [...props.rows.querySelectorAll('.prop-key')].map((i) => i.value.trim()).filter(Boolean);
    const dupe = keys.find((k, i) => keys.indexOf(k) !== i);
    const bad = keys.find((k) => /[:#]/.test(k) || /^-/.test(k));
    $('#props-state').textContent = msg || (dupe ? `“${dupe}” is there twice` : bad ? `“${bad}” can't be a name` : propsSnapshot() !== props.start ? 'Not saved yet' : '');
    $('#btn-props-save').disabled = !!(dupe || bad) || propsSnapshot() === props.start;
  }
  function openProps() {
    if (S.mode !== 'note') return;
    const fm = parseFrontmatter(el.editor.value);
    props.path = S.path;
    props.hidden = fm.entries.filter((e) => e.key == null && e.value.trim()); // comments
    props.rows.innerHTML = '';
    for (const e of fm.entries.filter((x) => x.key != null)) props.rows.append(propRow(e));
    props.start = propsSnapshot();
    props.el.hidden = false;
    propsState();
    (props.rows.querySelector('.prop-val') || $('#btn-props-add')).focus();
  }
  async function closeProps(force = false) {
    if (props.el.hidden) return true;
    if (!force && propsSnapshot() !== props.start && !(await confirmDlg('Discard the changes to these properties?', { ok: 'Discard', danger: true }))) return false;
    props.el.hidden = true;
    return true;
  }
  props.rows.addEventListener('input', () => propsState());
  props.rows.addEventListener('change', () => propsState());
  $('#btn-props-add').onclick = () => { const r = propRow(); props.rows.append(r); propsState(); r.querySelector('.prop-pick').click(); };
  $('#btn-props-close').onclick = () => closeProps();
  $('#btn-props-cancel').onclick = () => closeProps(true);
  $('#btn-props-save').onclick = () => {
    if (S.path !== props.path) return toast('That note is no longer open');
    // Rebuilt on the note as it is now, so anything typed in the editor meanwhile is kept.
    const body = parseFrontmatter(el.editor.value).body;
    applyEdit(writeFrontmatter(body, propEntries()));
    props.start = propsSnapshot();
    propsState('Saved');
  };
  props.el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeProps(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); if (!$('#btn-props-save').disabled) $('#btn-props-save').click(); }
  });

  return { closeProps, openProps };
}
