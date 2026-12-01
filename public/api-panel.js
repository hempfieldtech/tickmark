// Settings → API: personal API tokens, and a form to try each endpoint with this session. Part of the
// "REST API" add-on (Settings → Features).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initApiPanel(ctx) {
  const { $, api, confirmDlg, enc, esc, localDate, relTime, S, toast } = ctx;

  // ---- Settings → API: personal tokens, and a form to try each endpoint (with this session)
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  async function loadApi() {
    $('#api-base').textContent = location.origin + '/api/v1';
    const ul = $('#api-tokens');
    try {
      const list = await api('GET', '/api/tokens');
      ul.innerHTML = list.length ? list.map((t) => `<li data-id="${esc(t.id)}"><span class="who"><b>${esc(t.name)}</b> <span class="badge">${t.scope === 'read' ? 'read only' : 'read + change'}</span>` +
        ` <code class="note">${esc(t.hint)}</code><span class="note api-meta">made ${fmtDate(t.created)}` +
        `${t.lastUsed ? ` · used ${relTime(t.lastUsed)}` : ' · never used'}${t.expires ? ` · ${Date.parse(t.expires) < Date.now() ? 'expired' : 'expires ' + fmtDate(t.expires)}` : ''}</span></span>` +
        `<button type="button" class="btn danger" data-act="del">Delete</button></li>`).join('')
        : '<li class="note">No tokens yet.</li>';
    } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; }
    if (!apiTry.eps) {
      try { apiTry.eps = (await api('GET', '/api/v1')).endpoints; } catch (e) { $('#api-ep-summary').textContent = e.message; return; }
      $('#api-ep').innerHTML = apiTry.eps.map((e, i) => `<option value="${i}">${esc(e.method)} ${esc(e.path)}</option>`).join('');
      apiPick();
    }
  }
  $('#api-tokens').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act="del"]');
    if (!b) return;
    const li = b.closest('li');
    if (!(await confirmDlg(`Delete the token “${li.querySelector('b').textContent}”? Anything using it stops working.`, { ok: 'Delete', danger: true }))) return;
    try { await api('DELETE', `/api/tokens?id=${enc(li.dataset.id)}`); loadApi(); } catch (err) { toast(err.message); }
  });
  $('#btn-api-token').onclick = async () => {
    const name = $('#api-token-name').value.trim();
    if (!name) { $('#api-token-name').focus(); return toast('Give the token a name'); }
    try {
      const t = await api('POST', '/api/tokens', { name, scope: $('#api-token-scope').value, days: $('#api-token-days').value || null });
      $('#api-token-value').textContent = t.token;
      $('#api-token-new').hidden = false;
      $('#api-token-name').value = '';
      loadApi();
    } catch (e) { toast(e.message); }
  };
  $('#btn-api-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('#api-token-value').textContent); toast('Token copied'); }
    catch { getSelection().selectAllChildren($('#api-token-value')); toast('Press Ctrl+C to copy it'); }
  };
  const apiTry = { eps: null };
  const apiEp = () => apiTry.eps?.[+$('#api-ep').value];
  const API_EXAMPLES = { path: S.path || 'Inbox.md', text: 'Something to do #task', heading: 'Today', state: 'done', q: 'meeting', content: '# New note\n',
    due: localDate(new Date()), priority: 'high', recur: 'every month on the last day', notes: 'More about it', match: 'Something to do' };
  function apiPick() {
    const ep = apiEp();
    if (!ep) return;
    $('#api-ep-summary').textContent = ep.summary;
    const params = Object.entries(ep.params || {});
    $('#api-params').innerHTML = params.map(([k, d]) => `<label>${esc(k)} <input data-p="${esc(k)}" placeholder="${esc(d)}" title="${esc(d)}" autocomplete="off" spellcheck="false"></label>`).join('');
    const p = $('#api-params').querySelector('[data-p="path"]');
    if (p) p.value = S.path || '';
    const body = ep.body ? Object.fromEntries(Object.entries(ep.body).filter(([, d]) => !/^Optional|^Or\b|^With line/.test(d)).map(([k]) => [k, API_EXAMPLES[k] ?? ''])) : null;
    $('#api-body-wrap').hidden = !ep.body;
    $('#api-body').value = body ? JSON.stringify(body, null, 2) : '';
    $('#api-body').title = ep.body ? Object.entries(ep.body).map(([k, d]) => `${k}: ${d}`).join('\n') : '';
    // Every field the endpoint takes, as buttons: a click adds it to the body with an example value
    // (the optional ones used to be only in a tooltip, easy to miss).
    const fields = $('#api-fields');
    fields.hidden = !ep.body;
    fields.querySelectorAll('button').forEach((b) => b.remove());
    for (const [k, d] of Object.entries(ep.body || {})) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = k; b.title = d; b.dataset.k = k;
      fields.append(b, ' ');
    }
    $('#api-result').hidden = true;
    $('#api-status').textContent = ep.scope === 'write' ? 'Changes your notes' : '';
    apiCurl();
  }
  function apiUrl() {
    const ep = apiEp();
    const q = new URLSearchParams();
    for (const x of $('#api-params').querySelectorAll('[data-p]')) if (x.value.trim()) q.set(x.dataset.p, x.value.trim());
    return ep.path + (q.size ? '?' + q : '');
  }
  function apiCurl() {
    const ep = apiEp();
    if (!ep) return;
    const quote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
    let body = '';
    if (ep.body) { try { body = JSON.stringify(JSON.parse($('#api-body').value || '{}')); } catch { body = $('#api-body').value; } }
    $('#api-curl').value = `curl${ep.method === 'GET' ? '' : ' -X ' + ep.method} -H "Authorization: Bearer $TICKMARK_TOKEN"` +
      (ep.body ? ` -H 'Content-Type: application/json' -d ${quote(body)}` : '') + ` ${quote(location.origin + apiUrl())}`;
  }
  $('#api-ep').onchange = apiPick;
  $('#api-fields').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    let body;
    try { body = JSON.parse($('#api-body').value || '{}'); } catch { return toast('The body isn\'t valid JSON yet'); }
    if (!(b.dataset.k in body)) body[b.dataset.k] = API_EXAMPLES[b.dataset.k] ?? '';
    $('#api-body').value = JSON.stringify(body, null, 2);
    apiCurl();
  });
  $('#api-params').addEventListener('input', apiCurl);
  $('#api-body').addEventListener('input', apiCurl);
  $('#btn-api-send').onclick = async () => {
    const ep = apiEp();
    if (!ep) return;
    let body;
    if (ep.body) { try { body = JSON.parse($('#api-body').value || '{}'); } catch { return toast("The body isn't valid JSON"); } }
    const st = $('#api-status'), out = $('#api-result');
    st.textContent = 'Sending…';
    const t0 = performance.now();
    try {
      const r = await fetch(apiUrl(), { method: ep.method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      const txt = await r.text();
      let shown = txt;
      try { shown = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
      st.textContent = `${r.status} ${r.statusText || (r.ok ? 'OK' : '')} · ${Math.round(performance.now() - t0)} ms`;
      st.className = 'note ' + (r.ok ? 'ok' : 'err');
      out.textContent = shown.length > 200000 ? shown.slice(0, 200000) + '\n…' : shown;
      out.hidden = false;
    } catch (e) { st.textContent = e.message; st.className = 'note err'; }
  };

  return { loadApi };
}
