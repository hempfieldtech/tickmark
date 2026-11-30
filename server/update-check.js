// Is a newer Tickmark published? Settings → About says so (to admins, or the only user).
//
// The server asks GitHub's public API for this project's version tags (v1.2.3) shortly after it
// starts and then at most every 12 hours. Nothing about the server, its users or their notes is
// sent: it's a plain request with a generic user agent. TICKMARK_UPDATE_CHECK=off turns it off;
// the demo never checks.

export const REPO = 'hempfieldtech/tickmark';
const EVERY = 12 * 3600 * 1000;
const FORCED_GAP = 60 * 1000; // Check now in About: GitHub is asked at most once a minute

/** "0.23.2" / "v0.23.2" as [0, 23, 2], or null. */
const parse = (v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? m.slice(1).map(Number) : null;
};
/** Compare two versions: < 0, 0 or > 0. */
export function cmpVersions(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
/** The highest vX.Y.Z among GitHub tag objects ([{ name }]), without the v. */
export function latestTag(tags) {
  const versions = (tags || []).map((t) => t?.name).filter((n) => parse(n)).map((n) => n.replace(/^v/, ''));
  return versions.sort(cmpVersions).at(-1) || null;
}

export function updateCheck({ current, env = process.env, fetchFn = globalThis.fetch, now = () => Date.now(), off = false } = {}) {
  const disabled = off || /^(0|off|false|no)$/i.test(String(env.TICKMARK_UPDATE_CHECK || '').trim());
  let last = null; // { at, latest, error }
  let running = null;

  async function check() {
    try {
      const r = await fetchFn(`https://api.github.com/repos/${REPO}/tags?per_page=100`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tickmark update check' },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      last = { at: now(), latest: latestTag(await r.json()), error: null };
    } catch (e) {
      last = { at: now(), latest: last?.latest ?? null, error: e.message || String(e) };
    }
  }
  /** Check now unless one ran in the last 12 hours (or is running). `force` (Check now in About)
   *  asks GitHub even so, but not if it was asked in the last minute. */
  function refresh({ force = false } = {}) {
    if (disabled) return Promise.resolve();
    if (running) return running;
    if (last && now() - last.at < (force ? FORCED_GAP : EVERY)) return Promise.resolve();
    running = check().finally(() => { running = null; });
    return running;
  }
  /** What About shows: from the last check (a stale one is refreshed in the background). */
  function status() {
    if (disabled) return { enabled: false, current };
    refresh();
    const latest = last?.latest || null;
    return {
      enabled: true, current, latest,
      available: !!latest && !!parse(current) && cmpVersions(latest, current) > 0,
      checkedAt: last ? new Date(last.at).toISOString() : null,
      error: last?.error || null,
    };
  }
  return { refresh, status, get disabled() { return disabled; } };
}
