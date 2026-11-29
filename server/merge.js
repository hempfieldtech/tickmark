// Line-based three-way merge (diff3). Used when the editor saves a note that changed
// on disk in the meantime (e.g. the sync engine rewrote a task line).

function lcsMap(o, x) {
  // Returns an array mapping each index of o to its matched index in x (or -1).
  const map = new Array(o.length).fill(-1);
  let pre = 0;
  while (pre < o.length && pre < x.length && o[pre] === x[pre]) { map[pre] = pre; pre++; }
  let so = o.length, sx = x.length;
  while (so > pre && sx > pre && o[so - 1] === x[sx - 1]) { so--; sx--; map[so] = sx; }
  const n = so - pre, m = sx - pre;
  if (n === 0 || m === 0) return map;
  if (n * m > 8e6) return null; // too large to diff reliably
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = o[pre + i] === x[pre + j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (o[pre + i] === x[pre + j]) { map[pre + i] = pre + j; i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return map;
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Does this note still have unresolved conflict markers (from a merge3 conflict)? */
export const hasConflictMarkers = (text) => /^<{7} [^\n]*\n[\s\S]*?^={7}$[\s\S]*?^>{7} /m.test(String(text || ''));

// ---- Task-aware merging. Notes are mostly lists of items that carry a block id (^abc123), and the
// usual clash is two sides touching the same item: one ticks it (or sync marks it done) while the
// other edits its words, or one adds a line under it. Matching lines by their id instead of by
// position lets those merge cleanly; anything else still falls back to conflict markers.

const ID_TAIL = /\s\^([A-Za-z0-9-]+)\s*$/;
const idOf = (line) => ID_TAIL.exec(line)?.[1] || null;
const indentOf = (line) => /^\s*/.exec(line)[0].length;
const ITEM = /^(\s*[-*+] \[)(.)(\] )(.*)$/;
const MARK = /\s*(?:✅|❌) \d{4}-\d{2}-\d{2}/g; // done / cancelled dates go with the checkbox state

/** An item line as { head, state, marks, words, id }, or null if it isn't one we can rebuild exactly. */
function splitItem(line) {
  const m = ITEM.exec(line);
  if (!m) return null;
  const id = idOf(line);
  const body = id ? m[4].replace(ID_TAIL, '') : m[4];
  const marks = (body.match(MARK) || []).map((x) => x.trim());
  const words = body.replace(MARK, '');
  const parts = { head: m[1], state: m[2], marks, words, id };
  return joinItem(parts) === line ? parts : null;
}
const joinItem = (p) => `${p.head}${p.state}] ${p.words}${p.marks.length ? ' ' + p.marks.join(' ') : ''}${p.id ? ' ^' + p.id : ''}`;

/** Both sides changed the same item: fine if one only changed its state and the other only its words. */
function mergeItem(o, a, b) {
  const [po, pa, pb] = [o, a, b].map(splitItem);
  if (!po || !pa || !pb || po.head !== pa.head || po.head !== pb.head) return null;
  const st = (p) => p.state + '|' + p.marks.join(' ');
  const pick = (k) => {
    const [x, y, z] = [po, pa, pb].map(k);
    if (y === x) return 'b'; if (z === x || z === y) return 'a';
    return null; // both changed this part, differently
  };
  const sw = pick(st), ww = pick((p) => p.words);
  if (!sw || !ww) return null;
  const s = sw === 'a' ? pa : pb, w = ww === 'a' ? pa : pb;
  return joinItem({ ...po, state: s.state, marks: s.marks, words: w.words });
}

/**
 * Merge one clashing stretch by block id. Every base line in it must carry a unique id; each side may
 * change or delete those lines and add new ones, but not reorder them. Added lines stay after the line
 * they followed; lines indented under it (a note, a sub-item) come straight after it, before new items.
 */
function mergeById(oc, ac, bc) {
  const ids = oc.map(idOf);
  if (!ids.length || ids.some((x) => !x) || new Set(ids).size !== ids.length) return null;
  const known = new Set(ids);
  const side = (lines) => {
    const byId = new Map(), after = new Map([[null, []]]);
    let anchor = null, last = -1;
    for (const line of lines) {
      const id = idOf(line);
      if (id && known.has(id)) {
        if (byId.has(id)) return null;
        const at = ids.indexOf(id);
        if (at < last) return null; // reordered
        last = at; anchor = id; byId.set(id, line); after.set(id, []);
      } else after.get(anchor).push(line);
    }
    return { byId, after };
  };
  const A = side(ac), B = side(bc);
  if (!A || !B) return null;
  const out = [];
  const addAfter = (id, lead) => {
    const xs = [...(A.after.get(id) || []), ...(B.after.get(id) || [])];
    const child = (l) => lead != null && l.trim() && indentOf(l) > lead;
    out.push(...xs.filter(child), ...xs.filter((l) => !child(l)));
  };
  addAfter(null, null);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], o = oc[i], a = A.byId.get(id) ?? null, b = B.byId.get(id) ?? null;
    let line;
    if (a === o) line = b;
    else if (b === o || a === b) line = a;
    else if (a === null || b === null) return null; // deleted on one side, changed on the other
    else if ((line = mergeItem(o, a, b)) === null) return null;
    if (line !== null) out.push(line);
    // Lines added under an item that one side deleted would lose their place: only allow it with none.
    if (line === null && ((A.after.get(id) || []).length || (B.after.get(id) || []).length)) return null;
    addAfter(id, indentOf(o));
  }
  return out;
}

// Resolve an "adjacent edits" conflict where one side only inserted lines and the other only
// replaced lines one-for-one (the typical editor-vs-sync case). Returns null if not applicable.
function refine(oc, ac, bc) {
  const tryOne = (ins, rep) => {
    if (rep.length !== oc.length) return null;
    const m = lcsMap(oc, ins);
    if (!m || m.some((x) => x < 0)) return null;
    const out = ins.slice();
    oc.forEach((line, i) => { if (rep[i] !== line) out[m[i]] = rep[i]; });
    return out;
  };
  // Both sides changed lines one-for-one (e.g. two people editing neighbouring lines): take each
  // side's change per line, as long as no single line was changed differently by both.
  const lineByLine = () => {
    if (ac.length !== oc.length || bc.length !== oc.length) return null;
    const out = [];
    for (let i = 0; i < oc.length; i++) {
      if (ac[i] === oc[i] || ac[i] === bc[i]) out.push(bc[i]);
      else if (bc[i] === oc[i]) out.push(ac[i]);
      else return null;
    }
    return out;
  };
  return tryOne(ac, bc) || tryOne(bc, ac) || lineByLine();
}

/** Merge `ours` and `theirs`, both derived from `base`. Returns { text, conflicts }. */
export function merge3(base, ours, theirs) {
  if (ours === theirs) return { text: ours, conflicts: 0 };
  if (base === ours) return { text: theirs, conflicts: 0 };
  if (base === theirs) return { text: ours, conflicts: 0 };
  const o = base.split('\n'), a = ours.split('\n'), b = theirs.split('\n');
  const ma = lcsMap(o, a), mb = lcsMap(o, b);
  if (!ma || !mb) return { text: ours, conflicts: 1 };
  const out = [];
  let conflicts = 0;
  let i = 0, ia = 0, ib = 0;
  for (;;) {
    let j = i;
    while (j < o.length && !(ma[j] >= ia && mb[j] >= ib)) j++;
    const ja = j < o.length ? ma[j] : a.length;
    const jb = j < o.length ? mb[j] : b.length;
    const oc = o.slice(i, j), ac = a.slice(ia, ja), bc = b.slice(ib, jb);
    if (same(ac, oc)) out.push(...bc);
    else if (same(bc, oc) || same(ac, bc)) out.push(...ac);
    else if (refine(oc, ac, bc)) out.push(...refine(oc, ac, bc));
    else if (mergeById(oc, ac, bc)) out.push(...mergeById(oc, ac, bc));
    else {
      conflicts++;
      out.push('<<<<<<< this device', ...ac, '=======', ...bc, '>>>>>>> on disk');
    }
    if (j >= o.length) break;
    out.push(o[j]);
    i = j + 1; ia = ja + 1; ib = jb + 1;
  }
  return { text: out.join('\n'), conflicts };
}
