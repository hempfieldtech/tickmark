// Calendar and Habits open with what they showed last: each keeps a copy of the last list the server
// sent (in this browser, under the signed-in person's name, like the other per-person settings) and
// draws it at once on open, then redraws only if the server's answer differs.
//
// To go back to waiting for the server, set FROM_LAST to false: nothing else depends on it.
export const FROM_LAST = true;
const MAX = 1_500_000; // characters; a bigger list isn't kept (localStorage is ~5 MB per site)
const KEYS = ['calendar', 'habits', 'taskLists'];
const keyOf = (k) => 'viewCache:' + k;

/** get/set/clear the copies, through app.js's per-person `store`. */
export function viewCache(store) {
  return {
    get(k) { return FROM_LAST ? store.get(keyOf(k)) : null; },
    set(k, v) {
      if (!FROM_LAST) return;
      if (JSON.stringify(v).length > MAX) store.del(keyOf(k)); else store.set(keyOf(k), v);
    },
    clear() { for (const k of KEYS) store.del(keyOf(k)); },
  };
}

/** The same data, ignoring fields the views add to it while drawing (`st`, `stLong`: a habit's stats). */
export const sameData = (a, b) => a != null && b != null && JSON.stringify(a, skip) === JSON.stringify(b, skip);
function skip(k, v) { return k === 'st' || k === 'stLong' ? undefined : v; }
