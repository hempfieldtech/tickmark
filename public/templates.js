// Note templates: notes in the Templates folder (their checklist items never sync), filling one in
// for a new note or at the cursor, and Settings → Features → Templates to list, create, edit, rename and delete them.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

import { fillVars } from './shared/template-vars.js';

export function initTemplates(ctx) {
  const { $, api, applyEdit, ask, basename, cmp, confirmDlg, el, enc, esc, flushSave, loadTree,
    md, replaceRange, S, searchMenu, setDlg, toast } = ctx;

  // ---- note templates: notes in the Templates folder (their checklist items never sync)
  const TEMPLATES = 'Templates';
  const isTemplate = (p) => !!p && p.toLowerCase().startsWith(TEMPLATES.toLowerCase() + '/');
  const isTemplateDir = (p) => !!p && (p.toLowerCase() === TEMPLATES.toLowerCase() || isTemplate(p));
  const templates = () => S.files.filter((f) => isTemplate(f.path)).sort((a, b) => cmp(a.path, b.path));
  const templateName = (p) => p.slice(TEMPLATES.length + 1).replace(/\.md$/i, '');

  // ---- Settings → Features → Templates: list, create, edit, rename and delete them
  const tpl = { editing: null, base: '' }; // editing: the template's path, or '' for a new one
  function renderTemplates() {
    const list = templates(), ul = $('#tpl-list');
    const fromNote = $('#btn-tpl-from-note');
    fromNote.hidden = S.mode !== 'note' || isTemplate(S.path);
    if (!fromNote.hidden) fromNote.textContent = `+ From “${basename(S.path)}”`;
    $('#tpl-empty').hidden = list.length > 0;
    ul.hidden = !list.length;
    ul.innerHTML = '';
    for (const f of list) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="who">${esc(templateName(f.path))}</span>` +
        `<button type="button" class="btn" data-act="edit">Edit</button><button type="button" class="btn danger" data-act="del">Delete</button>`;
      li.querySelector('.who').onclick = li.querySelector('[data-act="edit"]').onclick = () => editTemplate(f.path);
      li.querySelector('[data-act="del"]').onclick = async () => {
        if (!(await confirmDlg(`Delete the template “${templateName(f.path)}”? It goes to the trash (Settings → Trash).`, { ok: 'Delete', danger: true }))) return;
        try { await api('DELETE', `/api/file?path=${enc(f.path)}`); if (tpl.editing === f.path) closeTemplateEditor(); await loadTree(); renderTemplates(); } catch (e) { toast(e.message); }
      };
      ul.append(li);
    }
  }
  async function editTemplate(path) {
    if (!(await closeTemplateEditor())) return;
    let content = '';
    if (path) { try { content = (await api('GET', `/api/file?path=${enc(path)}`)).content; } catch (e) { return toast(e.message); } }
    tpl.editing = path; tpl.base = content;
    $('#tpl-name').value = path ? templateName(path) : '';
    $('#tpl-content').value = content;
    $('#tpl-state').textContent = '';
    tplPreview(false);
    $('#tpl-edit').hidden = false;
    $('#tpl-edit').scrollIntoView({ block: 'nearest' });
    (path ? $('#tpl-content') : $('#tpl-name')).focus();
  }
  async function closeTemplateEditor() {
    if ($('#tpl-edit').hidden) return true;
    const dirty = $('#tpl-content').value !== tpl.base || (tpl.editing && $('#tpl-name').value.trim() !== templateName(tpl.editing));
    if (dirty && !(await confirmDlg('Discard the changes to this template?', { ok: 'Discard', danger: true }))) return false;
    $('#tpl-edit').hidden = true;
    tpl.editing = null;
    return true;
  }
  /** The template editor's Preview: the rendered template, variables shown as they'd be filled in. */
  function tplPreview(on) {
    const box = $('#tpl-preview'), ta = $('#tpl-content'), b = $('#btn-tpl-preview');
    box.hidden = !on; ta.closest('label').hidden = on;
    b.setAttribute('aria-pressed', on); b.textContent = on ? 'Edit' : 'Preview';
    if (on) {
      const text = fillVars(ta.value.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, ''), { title: 'Note title' });
      box.innerHTML = md(text, '#tpl-preview') || '<p class="note">Nothing in it yet.</p>';
      box.querySelectorAll('input[type=checkbox]').forEach((cb) => (cb.disabled = true));
    }
  }
  $('#btn-tpl-preview').onclick = () => tplPreview($('#tpl-preview').hidden);
  $('#btn-tpl-new').onclick = () => editTemplate('');
  $('#btn-tpl-from-note').onclick = async () => { await saveAsTemplate(); renderTemplates(); };
  $('#btn-tpl-cancel').onclick = () => { tpl.base = $('#tpl-content').value; tpl.editing && ($('#tpl-name').value = templateName(tpl.editing)); closeTemplateEditor(); };
  $('#btn-tpl-save').onclick = async () => {
    const name = $('#tpl-name').value.trim();
    if (!name) return $('#tpl-name').focus();
    if (/[\\/]/.test(name) || name.startsWith('.')) return toast('A template name can\'t contain / or \\ or start with a dot');
    const path = `${TEMPLATES}/${name}.md`, content = $('#tpl-content').value;
    try {
      if (!tpl.editing) await api('POST', '/api/file', { path, content });
      else {
        if (tpl.editing !== path) await api('POST', '/api/rename', { from: tpl.editing, to: path });
        await api('PUT', `/api/file?path=${enc(path)}`, { content, baseContent: tpl.base });
      }
      tpl.editing = path; tpl.base = content;
      $('#tpl-state').textContent = 'Saved';
      await loadTree();
      renderTemplates();
    } catch (e) { toast(e.status === 409 ? `There's already a template called “${name}”` : e.message); }
  };
  // Esc on Settings with an unsaved template: ask first (the dialog can't wait for the answer, so it stays open and closes after).
  setDlg.addEventListener('cancel', (e) => { if (!$('#tpl-edit').hidden) { e.preventDefault(); closeTemplateEditor().then((ok) => ok && setDlg.close()); } });
  setDlg.addEventListener('close', () => { $('#tpl-edit').hidden = true; tpl.editing = null; });
  /** A wikilink's target with {{date}} and friends filled in (in a template they stay as typed until it's applied). */
  const linkVars = (target) => (isTemplate(S.path) ? target : fillVars(target, { title: basename(S.path || '') }));
  const fillTemplate = (text) => fillVars(text, { title: basename(S.path || '') });
  /** ⋯ → Apply template…: just a search box and the templates, in place of the ⋯ menu. */
  function pickTemplate(anchor) {
    searchMenu(anchor, 'Search templates', (q) => {
      const list = templates();
      if (!list.length) return [{ label: 'No templates yet', sub: 'Make one in Settings → Features → Templates', disabled: true }];
      return list.filter((f) => templateName(f.path).toLowerCase().includes(q.toLowerCase()))
        .map((f) => ({ label: templateName(f.path), run: () => applyTemplate(f.path) }));
    });
  }
  async function applyTemplate(path) {
    let text;
    try { text = fillTemplate((await api('GET', `/api/file?path=${enc(path)}`)).content); } catch (e) { return toast(e.message); }
    const ed = el.editor, cur = ed.value;
    // An empty note (or one with only its title heading) takes the template whole; otherwise it goes in at the cursor.
    if (!cur.trim() || /^#\s[^\n]*\n*$/.test(cur)) {
      const keepTitle = /^#\s/.test(cur) && !/^#\s/.test(text) ? cur.replace(/\n*$/, '\n\n') : '';
      applyEdit(keepTitle + text);
    } else {
      const at = ed.selectionStart ?? cur.length;
      replaceRange(at, ed.selectionEnd ?? at, text);
    }
    toast(`Applied “${basename(path)}”`);
  }
  async function saveAsTemplate() {
    const name = await ask('Template name', basename(S.path));
    if (!name?.trim() || /[\\/]/.test(name)) return;
    const path = `${TEMPLATES}/${name.trim()}.md`;
    await flushSave();
    try {
      await api('POST', '/api/file', { path, content: el.editor.value });
    } catch (e) {
      if (e.status !== 409) return toast(e.message);
      if (!(await confirmDlg(`Replace the template “${name.trim()}”?`, { ok: 'Replace', danger: true }))) return;
      try { await api('PUT', `/api/file?path=${enc(path)}`, { content: el.editor.value }); } catch (e2) { return toast(e2.message); }
    }
    await loadTree();
    toast(`Saved as template “${name.trim()}” (Settings → Features → Templates). Use {{date}}, {{time}} or {{title}} in it to fill those in; {{date:DD.MM.YYYY}} picks a format.`);
  }

  return { applyTemplate, pickTemplate, isTemplate, isTemplateDir, linkVars, renderTemplates,
    templateName, templates };
}
