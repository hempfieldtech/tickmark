// Merge conflicts in a note, as merge3 (server/merge.js) writes them when both sides changed the same
// lines and nothing smarter worked:
//   <<<<<<< this device
//   …the lines as edited here…
//   =======
//   …the lines as they were on disk (another device, the task app, an editor)…
//   >>>>>>> on disk
// The app lists these in a dialog so each one can be settled with a click. Only well-formed blocks
// count; anything odd (a second <<<<<<< before the =======, a block that never closes) is left in the
// note as it is, for editing by hand.

const START = /^<{7}(?: (.*))?$/;
const MID = /^={7}$/;
const END = /^>{7}(?: (.*))?$/;

/** The conflict blocks in `text`: [{ start, mid, end, aLabel, bLabel, a: [lines], b: [lines] }] (line numbers). */
export function parseConflicts(text) {
  const lines = String(text ?? '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].match(START);
    if (!s) continue;
    let mid = -1, end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (START.test(lines[j])) break; // nested or a new block before this one closed: leave it alone
      if (mid < 0 && MID.test(lines[j])) { mid = j; continue; }
      if (mid >= 0 && END.test(lines[j])) { end = j; break; }
      if (mid < 0 && END.test(lines[j])) break; // closes without a middle
    }
    if (mid < 0 || end < 0) continue;
    out.push({
      start: i, mid, end,
      aLabel: (s[1] || '').trim() || 'one side', bLabel: (lines[end].match(END)[1] || '').trim() || 'other side',
      a: lines.slice(i + 1, mid), b: lines.slice(mid + 1, end),
    });
    i = end;
  }
  return out;
}

/** How many conflicts `text` has (0 when there are no well-formed blocks). */
export const countConflicts = (text) => (String(text ?? '').includes('<<<<<<<') ? parseConflicts(text).length : 0);

/**
 * `text` with its conflicts settled: `choices[i]` is 'a' (keep the first side), 'b' (the second),
 * 'both' (first, then second) or anything else (leave that block's markers in place).
 */
export function resolveConflicts(text, choices) {
  const lines = String(text ?? '').split('\n');
  const hunks = parseConflicts(text);
  // Back to front, so earlier line numbers stay right.
  for (let k = hunks.length - 1; k >= 0; k--) {
    const h = hunks[k], c = choices[k];
    const keep = c === 'a' ? h.a : c === 'b' ? h.b : c === 'both' ? [...h.a, ...h.b] : null;
    if (keep) lines.splice(h.start, h.end - h.start + 1, ...keep);
  }
  return lines.join('\n');
}
