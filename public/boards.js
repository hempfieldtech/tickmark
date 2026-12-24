// Kanban boards in the app: ![[Note|kanban]] embeds and `kanban: true` notes, their columns, cards,
// drag and drop, + Add, the card editor and the column dialog. Moved out of app.js; the board model
// itself (cards, columns, card HTML) is shared with public pages in shared/kanban.js.
// initBoards(ctx) gets what it needs from app.js and returns what app.js and the Calendar use.
import { parseTasks, normTag, localDate, archiveItem, unarchiveItem, buildTaskLine, itemNotes, notesLines, setBodyField, taskModel, sortAfterDueChange } from './shared/tasks.js';
import { parseRecurrence, describeRecurrence } from './shared/recur.js';
import { fillMonthly } from './repeat-choices.js';
import { parseFrontmatter, writeFrontmatter } from './shared/frontmatter.js';
import { KB_ITEM, kanbanCards, cardBits, cardHTML, boardColumns, columnOf, colId, colStyle, retagBody, formatColumn, hasCustomColumns, COLUMNS_KEY, STATE_COL, moveColumn } from './shared/kanban.js';

export function initBoards(ctx) {
  const { $, S, api, applyEdit, atPointer, basename, changeTask, closeOnBackdrop, confirmDlg, editEmbedded, el, enc, esc, evSwatches, isTemplate, open, renderPreview, showMenu, store, syncMarkTitle, tagOpts, toast, today, toggleTask } = ctx;

  // ---- kanban boards: ![[Note|kanban]] (or ![[Note#Heading|kanban]]), or a note's own checklist when its
  // frontmatter says `kanban: true`, shows checklist items as cards in To do / In progress / Done /
  // Cancelled columns. Dragging a card to a column sets its state, by the same rules as clicking it
  // (sub-items first to finish it; cancelling cancels them; finished items filed under Complete /
  // Cancelled); dropping it on a card in To do or In progress puts it there in the note. Sub-items show
  // on their card and can be ticked there. "+ Add" writes a new item after the board's open items;
  // finished cards can be archived (moved under an "Archive" heading, see archiveItem) to keep the board
  // clean, and the Archived button shows them again. Columns can be resized by dragging their edge.
  /** Lines of a note whose items are linked to a CalDAV task (synced, with their ^id), each with its
   *  mark's tooltip ("Syncs with <account>"): they get the calendar mark. */
  const syncedLines = (path, text) => (isTemplate(path) ? new Map() : new Map(parseTasks(text, tagOpts()).filter((t) => t.synced && t.blockId).map((t) => [t.line, syncMarkTitle(t)])));
  const kbShowArchived = new Set(); // boards showing their Archived column (this visit)
  let kbAdding = null; // { key, ch, text, at } while an "Add" box is open, so it (and what's typed in it) survives the board re-rendering
  const kbWidthKey = (key) => 'kbw:' + key;
  function renderKanban(body, path, text, range, key = path + '#') {
    const all = kanbanCards(text, range);
    const cards = all.filter((c) => !c.archived), archived = all.filter((c) => c.archived);
    const showArch = kbShowArchived.has(key) && archived.length > 0;
    const finished = cards.filter((c) => c.ch === 'x' || c.ch === '-').length;
    const today = localDate(new Date());
    const widths = store.get(kbWidthKey(key), {}) || {};
    body.classList.add('kanban');
    body.dataset.path = path;
    body.dataset.key = key;
    if (range) { body.dataset.from = range.from; body.dataset.to = range.to; } else { delete body.dataset.from; delete body.dataset.to; }
    const linked = syncedLines(path, text);
    const cols = boardColumns(text);
    const card = (c, col) => cardHTML(c, col, { today, synced: linked.has(c.line), linked, syncTitle: (line) => linked.get(line) });
    const column = (id, name, list, { add = false, state = id, col = null } = {}) => {
      const w = widths[id];
      const style = (w ? `flex: 0 0 ${Math.round(w)}px;` : '') + (col ? colStyle(col) : '');
      return `<section class="kb-col${w ? ' kb-sized' : ''}${col?.color ? ' kb-colored' : ''}" data-ch="${esc(id)}" data-state="${state}" aria-label="${esc(name)}"${style ? ` style="${esc(style)}"` : ''}>` +
        `<h6${col ? ' draggable="true"' : ''}>${col ? `<button type="button" class="kb-col-name" title="${esc(name)} Settings">${esc(name)}</button>` : `<span class="kb-col-name">${esc(name)}</span>`} <b>${list.length}</b></h6><div class="kb-cards">` +
        list.map((c) => card(c, col ? col.ch : id)).join('') + '</div>' +
        (add ? `<button type="button" class="kb-add" data-ch="${esc(id)}">+ Add</button>` : '') +
        `<span class="kb-resize" aria-hidden="true"></span></section>`;
    };
    const bar = `<div class="kb-bar">` +
      (finished ? `<button type="button" class="kb-archive-all" title="Move every done and cancelled card under an Archive heading in the note">Archive finished (${finished})</button>` : '') +
      (archived.length ? `<button type="button" class="kb-show-arch" aria-pressed="${showArch}">${showArch ? 'Hide' : 'Show'} archived (${archived.length})</button>` : '') +
      (Object.keys(widths).length ? `<button type="button" class="kb-reset-w">Reset widths</button>` : '') + '</div>';
    body.innerHTML = bar + '<div class="kb-board">' + cols.map((col) => {
      const id = colId(col);
      return column(id, col.name, cards.filter((c) => columnOf(c, cols) === col), { add: col.ch === ' ' || col.ch === '/', state: col.ch === ' ' ? 'todo' : col.ch, col });
    }).join('') + (showArch ? column('archived', 'Archived', archived) : '') + '</div>' +
      (all.length ? '' : `<p class="note">No checklist items in ${esc(basename(path))}${range ? ' under that heading' : ''} yet. Use + Add to start one.</p>`);
    body.querySelectorAll('input[data-progress]').forEach((x) => (x.indeterminate = true));
    if (kbAdding?.key === key) openKbAdd(body.querySelector(`.kb-add[data-ch="${kbAdding.ch}"]`), true);
  }
  /** Change a board's note: the open note goes through the editor (so it saves like any edit), another note through the server. */
  function editBoard(path, fn0, opts) {
    // A note kept in due-date order (sort-tasks: due, due-headers:) is re-sorted when a due date changed.
    const fn = (text) => sortAfterDueChange(text, fn0(text), localDate(new Date()));
    if (S.mode === 'note' && path === S.path) {
      const next = fn(el.editor.value);
      if (next !== el.editor.value) applyEdit(next);
      return;
    }
    return editEmbedded(path, fn, opts);
  }
  /** Where a new item goes: after the board's last open (not filed) item, else above its Complete /
   * Cancelled / Archive headings, else at the end of its section or note. */
  function kanbanInsert(text, range, line) {
    const lines = text.split('\n');
    const cards = kanbanCards(text, range);
    const open = cards.filter((c) => !c.filed);
    let at;
    if (open.length) at = open.at(-1).end + 1;
    else {
      const from = range?.from ?? 0, to = range?.to ?? lines.length;
      const firstFiled = cards.find((c) => c.filed);
      let h = null;
      if (firstFiled) for (let i = firstFiled.line - 1; i >= from; i--) if (/^#{1,6}\s/.test(lines[i])) { h = i; break; }
      at = h ?? to;
      const floor = range ? from + 1 : 0;
      while (at > floor && !lines[at - 1].trim()) at--;
      if (at > 0 && /^#{1,6}\s/.test(lines[at - 1]) === false && lines[at - 1].trim() && !KB_ITEM.test(lines[at - 1])) { lines.splice(at, 0, ''); at++; }
    }
    // Keep a blank line between the new item and a heading right after it.
    const tail = at < lines.length && /^#{1,6}\s/.test(lines[at]) ? [''] : [];
    lines.splice(at, 0, line, ...tail);
    return { text: lines.join('\n'), line: at };
  }
  function openKbAdd(btn, refocus = false) {
    if (!btn) return;
    const board = btn.closest('.kanban');
    const ch = btn.dataset.ch; // the column's id
    // Reopened after the board re-rendered (a sync or another device changed the note): keep the draft.
    const draft = refocus && kbAdding?.key === board.dataset.key && kbAdding.ch === ch ? kbAdding : null;
    kbAdding = { key: board.dataset.key, ch, text: draft?.text || '', at: draft?.at ?? null };
    const box = document.createElement('div');
    box.className = 'kb-add-box';
    box.innerHTML = `<textarea rows="2" placeholder="New item… (Enter adds, Esc closes)" aria-label="New item"></textarea>`;
    btn.replaceWith(box);
    const ta = box.firstElementChild;
    ta.value = kbAdding.text;
    ta.focus();
    if (kbAdding.at != null) ta.setSelectionRange(kbAdding.at, kbAdding.at);
    if (refocus) ta.scrollIntoView({ block: 'nearest' });
    const remember = () => { if (kbAdding) { kbAdding.text = ta.value; kbAdding.at = ta.selectionStart; } };
    ta.addEventListener('input', remember);
    ta.addEventListener('keyup', remember);
    ta.addEventListener('click', remember);
    const close = () => { kbAdding = null; box.replaceWith(btn); };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      const title = ta.value.replace(/\s+/g, ' ').trim();
      if (!title) return close();
      const path = board.dataset.path;
      const range = board.dataset.from != null ? { from: +board.dataset.from, to: +board.dataset.to } : null;
      if (kbAdding) { kbAdding.text = ''; kbAdding.at = null; } // added: a re-render must not bring it back
      editBoard(path, (text) => {
        // A board whose items carry a sync tag (#task) gets it on new items too.
        const cards = kanbanCards(text, range).filter((c) => !c.filed);
        const tags = tagOpts().itemTags.map(normTag);
        const ref = cards.at(-1) || kanbanCards(text, range).at(-1);
        const tag = ref && [...ref.body.matchAll(/(^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[2]).find((t) => tags.includes(normTag(t)));
        const has = tag && new RegExp(`(^|\\s)#${tag.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(\\s|$)`, 'i').test(title);
        // Added in an extra column (Review, say): it gets that column's tag, so it shows up there.
        const cols = boardColumns(text), col = cols.find((c) => colId(c) === ch) || cols[0];
        const body = retagBody(`${title}${tag && !has ? ' #' + tag : ''}`, col, cols);
        return kanbanInsert(text, range, `- [${col.ch}] ${body}`).text;
      });
      ta.value = '';
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (!box.contains(document.activeElement) && box.isConnected && !ta.value.trim()) close(); }, 150));
    // A tap anywhere else lets go of the box. Phones (iOS Safari above all) keep the focus, and the
    // keyboard up, when the tap lands on something that can't take focus itself, like the board.
    // An empty box closes; one with a draft stays, keyboard down, until it's tapped again.
    const outside = (e) => {
      if (!box.isConnected) return document.removeEventListener('pointerdown', outside, true);
      if (!box.contains(e.target) && document.activeElement === ta) ta.blur();
    };
    document.addEventListener('pointerdown', outside, true);
  }
  /** Move a card to a column (its id: todo, /, x, -, tag:review) and/or above another card, in the note.
   * The column sets its state, by the rules of a click, and its tag (extra columns). */
  function kanbanMove(path, line, to, beforeLine = null) {
    editBoard(path, (text) => {
      const cols = boardColumns(text);
      const col = to == null ? null : cols.find((c) => colId(c) === to);
      const ch = col?.ch ?? null;
      let t = text, at = line;
      if (beforeLine != null && beforeLine !== line) {
        const cards = kanbanCards(t);
        const card = cards.find((c) => c.line === line), target = cards.find((c) => c.line === beforeLine);
        if (card && target) {
          const lines = t.split('\n');
          const block = lines.splice(card.line, card.end - card.line + 1);
          const dest = target.line > card.line ? target.line - block.length : target.line;
          lines.splice(dest, 0, ...block.map((l) => ' '.repeat(target.indent) + l.slice(card.indent)));
          t = lines.join('\n');
          at = dest;
        }
      }
      // The tag first (same line, same length of note), then the state, which may move it under Complete.
      if (col) {
        const lines = t.split('\n'), m = lines[at]?.match(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?)(.*)$/);
        if (m) { const body = retagBody(m[2], col, cols); if (body !== m[2]) { lines[at] = m[1] + body; t = lines.join('\n'); } }
      }
      const cur = t.split('\n')[at]?.match(KB_ITEM)?.[2];
      if (ch != null && cur != null && (cur === 'X' ? 'x' : cur) !== ch) {
        const next = changeTask(t, at, ch);
        if (next === t) return text; // refused (open sub-items): leave its tag alone too
        t = next;
      }
      return t;
    });
  }
  /** Archive every finished card on a board, top to bottom (each pass re-reads the note, so line numbers stay right). */
  function kanbanArchiveAll(path, range) {
    editBoard(path, (text) => {
      let t = text;
      for (let guard = 0; guard < 1000; guard++) {
        const c = kanbanCards(t, range).find((x) => !x.archived && (x.ch === 'x' || x.ch === '-'));
        if (!c) break;
        const next = archiveItem(t, c.line);
        if (next === t) break;
        // The section can grow by the new heading: widen the range with it.
        if (range) range = { from: range.from, to: range.to + next.split('\n').length - t.split('\n').length };
        t = next;
      }
      return t;
    });
  }
  // Columns reorder by dragging their heading onto another column (left half: before it, right: after).
  const COL_TYPE = 'application/x-tickmark-col';
  const colSide = (col, e) => { const r = col.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
  el.preview.addEventListener('dragstart', (e) => {
    const head = e.target.closest?.('.kb-col > h6[draggable]');
    if (!head || e.target.closest('.kb-card')) return;
    const col = head.closest('.kb-col');
    e.dataTransfer.setData(COL_TYPE, JSON.stringify({ path: col.closest('.kanban').dataset.path, key: col.closest('.kanban').dataset.key, id: col.dataset.ch }));
    e.dataTransfer.effectAllowed = 'move';
    col.classList.add('dragging');
  });
  el.preview.addEventListener('dragover', (e) => {
    const col = e.target.closest?.('.kb-col');
    if (!col || col.dataset.ch === 'archived' || !e.dataTransfer.types.includes(COL_TYPE)) return;
    e.preventDefault();
    el.preview.querySelectorAll('.kb-col-before, .kb-col-after').forEach((x) => x.classList.remove('kb-col-before', 'kb-col-after'));
    col.classList.add(colSide(col, e) ? 'kb-col-after' : 'kb-col-before');
  });
  el.preview.addEventListener('drop', (e) => {
    const col = e.target.closest?.('.kb-col');
    const raw = e.dataTransfer?.getData(COL_TYPE);
    el.preview.querySelectorAll('.kb-col-before, .kb-col-after, .kb-col.dragging').forEach((x) => x.classList.remove('kb-col-before', 'kb-col-after', 'dragging'));
    if (!col || !raw || col.dataset.ch === 'archived') return;
    e.preventDefault();
    const { path, key, id } = JSON.parse(raw);
    if (col.closest('.kanban').dataset.key !== key) return toast('Columns move within their own board');
    const after = colSide(col, e);
    saveColumns(path, (cs) => moveColumn(cs, id, col.dataset.ch, after));
  });
  el.preview.addEventListener('dragend', () => {
    el.preview.querySelectorAll('.kb-col-before, .kb-col-after, .kb-col.dragging').forEach((x) => x.classList.remove('kb-col-before', 'kb-col-after', 'dragging'));
  });
  el.preview.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.kb-card');
    if (!card) return;
    e.dataTransfer.setData('application/x-tickmark-card', JSON.stringify({ path: card.closest('.kanban').dataset.path, line: +card.dataset.line }));
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });
  el.preview.addEventListener('dragend', (e) => {
    e.target.closest?.('.kb-card')?.classList.remove('dragging');
    el.preview.querySelectorAll('.kb-over, .kb-before').forEach((x) => x.classList.remove('kb-over', 'kb-before'));
  });
  el.preview.addEventListener('dragover', (e) => {
    const col = e.target.closest?.('.kb-col');
    if (!col || !e.dataTransfer.types.includes('application/x-tickmark-card')) return;
    e.preventDefault();
    el.preview.querySelectorAll('.kb-over, .kb-before').forEach((x) => x.classList.remove('kb-over', 'kb-before'));
    col.classList.add('kb-over');
    const over = e.target.closest('.kb-card');
    if (over && ['todo', '/'].includes(col.dataset.state)) over.classList.add('kb-before');
  });
  el.preview.addEventListener('drop', (e) => {
    const col = e.target.closest?.('.kb-col');
    const raw = e.dataTransfer?.getData('application/x-tickmark-card');
    if (!col || !raw) return;
    e.preventDefault();
    const { path, line } = JSON.parse(raw);
    if (col.closest('.kanban').dataset.path !== path) return toast('Cards move within their own board');
    if (col.dataset.ch === 'archived') {
      editBoard(path, (t) => {
        const next = archiveItem(t, line);
        if (next === t && !isArchivedLine(t, line)) toast('Only done or cancelled cards can be archived');
        return next;
      });
      return;
    }
    const over = e.target.closest('.kb-card');
    kanbanMove(path, line, col.dataset.ch, over && ['todo', '/'].includes(col.dataset.state) ? +over.dataset.line : null);
  });
  const isArchivedLine = (text, line) => kanbanCards(text).some((c) => c.line === line && c.archived);
  el.preview.addEventListener('click', (e) => {
    const sub = e.target.closest?.('.kb-sub');
    const board = e.target.closest?.('.kanban');
    if (!board) return;
    const range = board.dataset.from != null ? { from: +board.dataset.from, to: +board.dataset.to } : null;
    if (sub) { e.preventDefault(); e.stopPropagation(); editBoard(board.dataset.path, (t) => toggleTask(t, +sub.dataset.line)); return; }
    const colBtn = e.target.closest('button.kb-col-name');
    if (colBtn) { e.preventDefault(); e.stopPropagation(); columnMenu(board, colBtn.closest('.kb-col').dataset.ch, colBtn); return; }
    const btn = e.target.closest('.kb-add, .kb-archive-all, .kb-show-arch, .kb-reset-w');
    if (btn) {
      e.preventDefault(); e.stopPropagation();
      const key = board.dataset.key;
      if (btn.classList.contains('kb-add')) openKbAdd(btn);
      else if (btn.classList.contains('kb-archive-all')) kanbanArchiveAll(board.dataset.path, range);
      else if (btn.classList.contains('kb-reset-w')) { store.del(kbWidthKey(key)); renderPreview({ full: true }); }
      else { if (kbShowArchived.has(key)) kbShowArchived.delete(key); else kbShowArchived.add(key); renderPreview({ full: true }); }
      return;
    }
    const more = e.target.closest('.kb-more');
    const card = e.target.closest('.kb-card');
    if (!card) return;
    const line = +card.dataset.line, path = board.dataset.path;
    if (more) { e.preventDefault(); cardMenu(card, more); return; }
    // A click on the card (not its sub-item boxes or a #tag) edits it in a dialog; ⋯ → Open in its note goes to the line.
    if (!e.target.closest('.kb-sub, .kb-tag, .kb-resize, a, input')) { e.preventDefault(); openCardEditor(path, line); }
  }, true);

  // ---- a board's columns (click a column's name): rename, colour, add one after it, move, remove.
  // They're kept in the board note's frontmatter (kanban-columns:, see shared/kanban.js), so every
  // device and every embed of that note shows the same columns.
  function saveColumns(path, fn) {
    return editBoard(path, (text) => {
      const cols = fn(boardColumns(text));
      if (!cols) return text;
      const fm = parseFrontmatter(text);
      const entries = fm.entries.filter((e) => e.key?.toLowerCase() !== COLUMNS_KEY);
      // Back to the four plain columns: no need to keep the list.
      if (cols.map(formatColumn).join('\n') !== boardColumns('').map(formatColumn).join('\n')) entries.push({ key: COLUMNS_KEY, kind: 'list', value: cols.map(formatColumn), indent: '  ' });
      return writeFrontmatter(fm.body, entries);
    });
  }
  async function columnMenu(board, id, anchor) {
    const path = board.dataset.path;
    let text;
    try { text = S.mode === 'note' && path === S.path ? el.editor.value : (await api('GET', `/api/file?path=${enc(path)}`)).content; } catch (e) { return toast(e.message); }
    const cols = boardColumns(text), i = cols.findIndex((c) => colId(c) === id);
    if (i < 0) return;
    const col = cols[i];
    const move = (d) => saveColumns(path, (cs) => { const j = cs.findIndex((c) => colId(c) === id); if (j < 0 || !cs[j + d]) return null; [cs[j], cs[j + d]] = [cs[j + d], cs[j]]; return cs; });
    showMenu(anchor, [
      { label: 'Rename or colour…', run: () => editColumn(path, col) },
      { label: 'Add a column after this…', run: () => editColumn(path, null, id) },
      ...(i > 0 ? [{ label: 'Move left', run: () => move(-1) }] : []),
      ...(i < cols.length - 1 ? [{ label: 'Move right', run: () => move(1) }] : []),
      ...(col.tag ? [{ label: 'Remove column', danger: true, run: async () => {
        const n = kanbanCards(text).filter((c) => !c.archived && columnOf(c, cols) === col).length;
        if (n && !(await confirmDlg(`Remove “${col.name}”? Its ${n} card${n > 1 ? 's' : ''} move to ${cols.find((c) => !c.tag && c.ch === col.ch).name} (they keep the #${col.tag} tag).`, { ok: 'Remove', danger: true }))) return;
        saveColumns(path, (cs) => cs.filter((c) => colId(c) !== id));
      } }] : []),
      ...(hasCustomColumns(text) ? [{ label: 'Reset all columns', danger: true, run: () => saveColumns(path, () => boardColumns('')) }] : []),
    ]);
  }
  /** The column dialog: edit `col`, or (col null) add a new column after the one with id `after`. */
  function editColumn(path, col, after = null) {
    const dlg = $('#dlg-kbcol');
    const adding = !col;
    $('#kbcol-h').textContent = adding ? 'Add a column' : `Column “${col.name}”`;
    $('#kbcol-name').value = col?.name || '';
    $('#kbcol-state').value = col ? STATE_COL[col.ch] : 'doing';
    $('#kbcol-state').disabled = !adding;
    $('#kbcol-tag').value = col?.tag || '';
    $('#kbcol-tag').disabled = !adding;
    $('#kbcol-tag-row').hidden = !adding && !col.tag;
    $('#kbcol-msg').textContent = '';
    evSwatches($('#kbcol-color'), col?.color || '');
    let tagTouched = false;
    $('#kbcol-tag').oninput = () => { tagTouched = true; };
    $('#kbcol-name').oninput = () => { if (adding && !tagTouched) $('#kbcol-tag').value = $('#kbcol-name').value.trim().toLowerCase().replace(/[^\p{L}\p{N}_/-]+/gu, '-').replace(/^-+|-+$/g, ''); };
    $('#kbcol-form').onsubmit = (e) => {
      e.preventDefault();
      const name = $('#kbcol-name').value.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
      const tag = normTag($('#kbcol-tag').value).replace(/^#/, '');
      const color = $('#kbcol-color').dataset.value || null;
      if (!name) { $('#kbcol-msg').textContent = 'Give it a name'; return; }
      if (adding && !/^[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*$/u.test(tag)) { $('#kbcol-msg').textContent = 'Its tag needs a letter, and no spaces: cards in this column get #tag'; return; }
      let clash = false;
      saveColumns(path, (cs) => {
        if (adding) {
          const ch = { todo: ' ', doing: '/', done: 'x', cancelled: '-' }[$('#kbcol-state').value];
          if (cs.some((c) => c.tag === tag && c.ch === ch)) { clash = true; return null; }
          const j = cs.findIndex((c) => colId(c) === after);
          cs.splice(j < 0 ? cs.length : j + 1, 0, { name, ch, tag, color });
        } else {
          const c = cs.find((x) => colId(x) === colId(col));
          if (!c) return null;
          Object.assign(c, { name, color });
        }
        return cs;
      });
      if (clash) { $('#kbcol-msg').textContent = `There's already a #${tag} column for that state`; return; }
      dlg.close();
    };
    dlg.showModal();
    $('#kbcol-name').focus();
  }

  // ---- a board card's editor: its name, description (the lines under it, its task description in
  // CalDAV) and due date/time, changed only on Save. Built with the same code sync uses, so tags,
  // priority, repeats and the ^id stay as they are.
  // The editor remembers what the item was when it opened (`was`), so Save can apply just the fields
  // you changed to the item as it is by then: a sync or another device may have changed the note
  // meanwhile, even that very line, and their changes to other fields are kept.
  const cardEd = { path: null, line: null, orig: null, start: null, bid: null, was: null };
  const cardFields = () => JSON.stringify([$('#card-title').value.trim(), normNotesUI($('#card-notes').value), $('#card-date').value, $('#card-time').value, $('#card-repeat').value, $('#card-repeat-text').value.trim(), $('#card-repeat-done').checked, $('#card-state').value]);
  const ITEM_HEAD = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)(\]\s?)(.*)$/;
  const stateOf = (line) => { const c = line.match(ITEM_HEAD)?.[2]; return c === 'X' ? 'x' : c; };
  /** The item the editor is for, in `text` as it is now: by its ^id, else its line as it was, else that
   *  line number if it's still the same item by name. */
  function findCardItem(text) {
    const lines = text.split('\n'), tasks = parseTasks(text, tagOpts());
    if (cardEd.bid) { const t = tasks.find((x) => x.blockId === cardEd.bid); if (t) return t; }
    const same = lines.map((l, i) => (l === cardEd.orig ? i : -1)).filter((i) => i >= 0);
    if (same.length) { const i = same.includes(cardEd.line) ? cardEd.line : same[0]; return tasks.find((x) => x.line === i) || null; }
    const t = tasks.find((x) => x.line === cardEd.line);
    return t && t.title === cardEd.was.title ? t : null;
  }
  // Repeats: a few common rules in the menu, anything else as words in Custom (the same words a 🔁 in a
  // note takes), and Repeat from (the due date, or when it's done) for rules that restart from the day you finish.
  const withoutWhenDone = (rule) => rule.split(';').filter((p) => p !== 'X-WHEN=DONE').join(';');
  /** The rule the Repeats fields describe: null for none, false if Custom isn't understood. */
  function cardRepeatRule() {
    const pick = $('#card-repeat').value;
    if (!pick) return null;
    const words = pick === 'custom' ? $('#card-repeat-text').value.trim().replace(/^🔁\s*/u, '').replace(/\s+when done$/i, '') : pick;
    if (!words) return false;
    return parseRecurrence(words + ($('#card-repeat-done').value === 'done' ? ' when done' : '')) || false;
  }
  function renderCardRepeat() {
    fillMonthly($('#card-repeat'), $('#card-date').value);
    const pick = $('#card-repeat').value, rule = cardRepeatRule();
    $('#card-repeat-custom').hidden = pick !== 'custom';
    $('#card-repeat-done-row').hidden = !pick;
    const hint = $('#card-repeat-hint');
    hint.classList.toggle('err', rule === false && !!$('#card-repeat-text').value.trim());
    hint.textContent = rule ? `Repeats ${describeRecurrence(rule)}${$('#card-date').value ? '' : ' (with no due date, the first one is due when you finish it)'}`
      : rule === false ? ($('#card-repeat-text').value.trim() ? 'Not a rule Tickmark understands. Try: every 3 days, every week on monday, friday, every second tuesday (every 2 weeks), every month on the last friday, every year on march 3' : '') : '';
  }
  for (const id of ['#card-repeat', '#card-repeat-text', '#card-repeat-done', '#card-date']) $(id).addEventListener('input', renderCardRepeat);
  function fillCardRepeat(rule) {
    $('#card-repeat-done').value = rule && rule.split(';').includes('X-WHEN=DONE') ? 'done' : 'due';
    $('#card-repeat-text').value = '';
    if (!rule) { $('#card-repeat').value = ''; return renderCardRepeat(); }
    const base = withoutWhenDone(rule);
    fillMonthly($('#card-repeat'), $('#card-date').value);
    const preset = [...$('#card-repeat').options].find((o) => o.value && o.value !== 'custom' && parseRecurrence(o.value) === base);
    $('#card-repeat').value = preset ? preset.value : 'custom';
    if (!preset) $('#card-repeat-text').value = describeRecurrence(base);
    renderCardRepeat();
  }
  const normNotesUI = (t) => t.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).join('\n');
  async function openCardEditor(path, line) {
    let text;
    try { text = S.mode === 'note' && path === S.path ? el.editor.value : (await api('GET', `/api/file?path=${enc(path)}`)).content; }
    catch (e) { return toast(e.message); }
    const t = parseTasks(text, tagOpts()).find((x) => x.line === line);
    if (!t) return toast('That item changed meanwhile: try again');
    const [date, time] = (t.due || '').split(' ');
    Object.assign(cardEd, { path, line, orig: text.split('\n')[line], bid: t.blockId || null,
      was: { title: t.title, notes: normNotesUI(itemNotes(text.split('\n'), line).text), due: t.due || null, recur: t.recur || null, state: stateOf(text.split('\n')[line]) } });
    $('#card-state').value = cardEd.was.state;
    $('#card-title').value = t.title;
    $('#card-notes').value = itemNotes(text.split('\n'), line).text;
    $('#card-notes').mdReset?.();
    $('#card-date').value = date || '';
    $('#card-time').value = time || '';
    fillCardRepeat(t.recur);
    $('#card-msg').textContent = '';
    cardEd.start = cardFields();
    $('#dlg-card').showModal();
    $('#card-title').focus();
  }
  async function closeCardEditor() {
    if (cardFields() !== cardEd.start) {
      // Esc, Cancel or a click outside with changes pending: save them, throw them away, or keep editing.
      const r = await confirmDlg('Save the changes to this item?', { ok: 'Save', extra: 'Discard', cancel: 'Keep editing' });
      if (r === true) return $('#card-form').requestSubmit();
      if (r !== 'extra') return;
    }
    $('#dlg-card').close();
  }
  $('#dlg-card').addEventListener('cancel', (e) => { e.preventDefault(); closeCardEditor(); });
  closeOnBackdrop($('#dlg-card'));
  $('#dlg-card').querySelector('[data-close]').onclick = closeCardEditor;
  $('#card-clear-due').onclick = () => { $('#card-date').value = ''; $('#card-time').value = ''; };
  $('#card-open').onclick = () => { const { path, line } = cardEd; $('#dlg-card').close(); open(path, { line }); };
  let cardSaving = false;
  $('#card-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (cardSaving) return; // a second press while the first is still going would apply the change twice
    const title = $('#card-title').value.replace(/\s+/g, ' ').trim(), date = $('#card-date').value, time = $('#card-time').value;
    if (!title) { $('#card-msg').textContent = 'Give it a name'; return; }
    if (time && !date) { $('#card-msg').textContent = 'Pick a day for that time, or clear the time'; return; }
    const recur = cardRepeatRule();
    if (recur === false) { $('#card-msg').textContent = 'Say how it repeats, or pick Doesn\'t repeat'; $('#card-repeat-text').focus(); return; }
    if (cardFields() === cardEd.start) { $('#dlg-card').close(); return; }
    const now = { title, notes: normNotesUI($('#card-notes').value), due: date ? (time ? `${date} ${time}` : date) : null, recur: recur || null, state: $('#card-state').value };
    const changed = Object.keys(now).filter((k) => now[k] !== cardEd.was[k]);
    let gone = false, refused = false, also = [];
    // The dialog closes once the change is in the note on screen; the upload carries on behind it (an
    // embedded board's note used to keep Save waiting for the server with nothing to show for it).
    let applied;
    const ready = new Promise((r) => (applied = r));
    cardSaving = true;
    $('#card-form').classList.add('busy');
    const done = editBoard(cardEd.path, (text) => { try { return cardEdit(text); } finally { applied(); } });
    try { await Promise.race([ready, done]); } finally { cardSaving = false; $('#card-form').classList.remove('busy'); }
    if (gone) { $('#card-msg').textContent = 'That item isn\'t in the note any more (removed or moved elsewhere meanwhile). Copy what you need, then close this.'; return; }
    $('#dlg-card').close();
    toast(refused ? 'Saved, but its state stays: finish its sub-items first' : also.length ? `Saved. Its ${also.join(' and ')} had changed elsewhere while this was open, and that's kept too` : 'Saved');
    function cardEdit(text) {
      const t = findCardItem(text);
      if (!t) { gone = true; return text; }
      const lines = text.split('\n');
      const cur = lines[t.line];
      // What someone (or a sync) changed on this item since it was opened, besides what you did. A new id
      // or another line number isn't worth a word.
      const live = { title: t.title, notes: normNotesUI(itemNotes(lines, t.line).text), due: t.due || null, recur: t.recur || null, state: stateOf(cur) };
      const NAMES = { title: 'name', notes: 'description', due: 'due date', recur: 'repeat', state: 'state' };
      also = Object.keys(NAMES).filter((k) => live[k] !== cardEd.was[k] && !changed.includes(k)).map((k) => NAMES[k]);
      // Only what you changed goes in; the rest of the line stays as it is now. A new name rebuilds the
      // line (as sync does); the date and repeat change in place; the priority stays as typed (🔺 and ⏬
      // have no model value of their own).
      const m = cur.match(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?)(.*)$/);
      const prio = m[2].match(/(?:^|\s)(🔺|⏫|🔼|🔽|⏬)(?=\s|$)/u)?.[1] || null;
      let rest = changed.includes('title') && title !== t.title ? buildTaskLine(t, { ...taskModel(t), title }).match(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?(.*)$/)[1] : m[2];
      if (prio) rest = setBodyField(rest, 'priority', prio);
      if (changed.includes('due') && now.due !== (t.due || null)) rest = setBodyField(rest, 'due', now.due && '📅 ' + now.due);
      if (changed.includes('recur') && now.recur !== (t.recur || null)) rest = setBodyField(rest, 'recur', now.recur && '🔁 ' + describeRecurrence(now.recur));
      const line = m[1] + rest;
      const nb = itemNotes(lines, t.line);
      const notes = changed.includes('notes') ? notesLines(line, $('#card-notes').value) : lines.slice(nb.start, nb.end);
      lines.splice(t.line, nb.end - t.line, line, ...notes);
      let out = lines.join('\n');
      // The state last, by the rules of a click: sub-items first, and a finished item is filed away.
      if (changed.includes('state') && stateOf(line) !== now.state) { const before = out; out = changeTask(out, t.line, now.state); refused = out === before; }
      return out;
    }
  });
  /** A card's menu (its ⋯ button, or a right-click): move, archive, remove, open. */
  function cardMenu(card, anchor) {
    const board = card.closest('.kanban'), path = board.dataset.path, line = +card.dataset.line;
    const cur = card.closest('.kb-col').dataset.ch, st = card.dataset.st;
    const archived = card.hasAttribute('data-archived');
    const others = [...board.querySelectorAll('.kb-col')].filter((c) => c.dataset.ch !== cur && c.dataset.ch !== 'archived');
    showMenu(anchor, [
      ...others.map((c) => ({ label: `${c.querySelector('.kb-col-name')?.textContent || c.getAttribute('aria-label')}`, run: () => kanbanMove(path, line, c.dataset.ch) })),
      ...(archived ? [{ label: 'Unarchive', run: () => editBoard(path, (t) => unarchiveItem(t, line)) }]
        : st === 'x' || st === '-' ? [{ label: 'Archive', run: () => editBoard(path, (t) => archiveItem(t, line)) }] : []),
      { label: 'Open in its note', run: () => open(path, { line }) },
      { label: 'Remove', danger: true, run: () => removeTask(path, line, (card.querySelector('.kb-title')?.textContent || '').replace(/^\(empty\)$/, '')) },
    ]);
  }
  el.preview.addEventListener('contextmenu', (e) => {
    const card = e.target.closest?.('.kb-card');
    if (!card || e.target.closest('.kb-sub')) return;
    e.preventDefault();
    e.stopPropagation();
    cardMenu(card, atPointer(e));
  });
  /** Take a checklist item (and its sub-items) out of its note, with Undo. A synced one is deleted
   * from the task list at the next sync, and can be brought back from Deleted tasks. */
  async function removeTask(path, line, expectTitle = '') {
    let removed = null, title = '';
    // The words of the title shown on screen must still be on that line: the note may have changed
    // elsewhere since (a sync, another device), and then this line is another item, or a renamed one.
    const words = String(expectTitle).split(/\s+/).filter((w) => w.length > 2).slice(0, 3);
    await editBoard(path, (text) => {
      const c = kanbanCards(text).find((x) => x.line === line);
      if (!c) { toast('That item has moved: try again'); return text; }
      const l = text.split('\n')[line] || '';
      if (!words.every((w) => l.includes(w))) { toast('That item changed meanwhile: try again'); return text; }
      const lines = text.split('\n');
      removed = lines.splice(c.line, c.end - c.line + 1);
      title = cardBits(c.body).title || 'item';
      return lines.join('\n');
    }, { fresh: true });
    if (!removed) return;
    const back = removed;
    toast(`Removed “${title}”`, { label: 'Undo', run: () => editBoard(path, (text) => { const l = text.split('\n'); l.splice(Math.min(line, l.length), 0, ...back); return l.join('\n'); }) });
  }
  // Resizing a column: drag its right edge; widths are remembered per board on this device.
  el.preview.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest?.('.kb-resize');
    if (!grip || e.button !== 0) return;
    e.preventDefault();
    const col = grip.closest('.kb-col'), board = grip.closest('.kanban');
    const x0 = e.clientX, w0 = col.getBoundingClientRect().width;
    grip.setPointerCapture(e.pointerId);
    board.classList.add('kb-resizing');
    const move = (ev) => { col.style.flex = `0 0 ${Math.max(120, Math.min(900, w0 + ev.clientX - x0))}px`; col.classList.add('kb-sized'); };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      board.classList.remove('kb-resizing');
      const widths = store.get(kbWidthKey(board.dataset.key), {}) || {};
      widths[col.dataset.ch] = col.getBoundingClientRect().width;
      store.set(kbWidthKey(board.dataset.key), widths);
      if (!board.querySelector('.kb-reset-w')) board.querySelector('.kb-bar')?.insertAdjacentHTML('beforeend', '<button type="button" class="kb-reset-w">Reset widths</button>');
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
  el.preview.addEventListener('dblclick', (e) => {
    const grip = e.target.closest?.('.kb-resize');
    if (!grip) return;
    const col = grip.closest('.kb-col'), board = grip.closest('.kanban');
    const widths = store.get(kbWidthKey(board.dataset.key), {}) || {};
    delete widths[col.dataset.ch];
    if (Object.keys(widths).length) store.set(kbWidthKey(board.dataset.key), widths); else store.del(kbWidthKey(board.dataset.key));
    col.style.flex = '';
    col.classList.remove('kb-sized');
  });
  el.preview.addEventListener('keydown', (e) => {
    const card = e.target.closest?.('.kb-card');
    if (card && (e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); openCardEditor(card.closest('.kanban').dataset.path, +card.dataset.line); }
  });


  return { renderKanban, editBoard, kanbanInsert, removeTask };
}
