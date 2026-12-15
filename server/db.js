// SQLite index over the vault (search, tasks, backlinks) + sync state.
// The .md files are the source of truth; this DB can be deleted and rebuilt at any time
// (except sync_state, which only costs a re-link on the next sync).

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { parseTasks, localDate } from '../public/shared/tasks.js';
import { detectCompletions, habitKey, habitTitle, parseGoal, inScope } from '../public/shared/habits.js';
import { countWords } from '../public/shared/words.js';
import { noteGoal, findMentions, writingStats } from '../public/shared/writing-tools.js';
import { describeRecurrence } from '../public/shared/recur.js';
import { noteEvent } from '../public/shared/meeting-note.js';
import { sha } from './vault.js';

// Notes in Templates/ are blueprints: their repeating items aren't habits (same rule as sync.js's isTemplate).
const isTemplatePath = (p) => p.toLowerCase().startsWith('templates/');
const WIKILINK = /\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;

/** A note's word goal as stored in the files table: JSON, or '' for none (null: not worked out yet). */
const goalCol = (content) => { const g = noteGoal(content); return g ? JSON.stringify(g) : ''; };

export class Index {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, mtime REAL, size INTEGER, hash TEXT, title TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(path UNINDEXED, title, body, tokenize = 'unicode61');
      CREATE TABLE IF NOT EXISTS tasks (
        path TEXT, line INTEGER, block_id TEXT, done INTEGER, title TEXT, due TEXT,
        priority INTEGER, synced INTEGER, section TEXT, raw TEXT);
      CREATE INDEX IF NOT EXISTS tasks_path ON tasks(path);
      CREATE TABLE IF NOT EXISTS links (src TEXT, target TEXT);
      CREATE INDEX IF NOT EXISTS links_target ON links(target);
      CREATE TABLE IF NOT EXISTS sync_states (
        account TEXT, block_id TEXT, uid TEXT, href TEXT, etag TEXT, base TEXT, path TEXT, section TEXT,
        PRIMARY KEY (account, block_id));
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      -- Synced tasks that sync deleted, kept for a while so they can be restored.
      CREATE TABLE IF NOT EXISTS deleted_tasks (
        id INTEGER PRIMARY KEY, account TEXT, block_id TEXT, title TEXT, model TEXT, line TEXT, path TEXT,
        ics TEXT, href TEXT, source TEXT, deleted_at TEXT, section TEXT);
      -- Habits: completions of repeating tasks (which leave no completed copy in the note), when each
      -- repeating task was first seen, and the ones hidden from the tracker. Like sync_states, these
      -- can't be rebuilt from the notes.
      CREATE TABLE IF NOT EXISTS habit_log (key TEXT, occ TEXT, day TEXT, source TEXT, at TEXT, PRIMARY KEY (key, occ));
      CREATE TABLE IF NOT EXISTS habit_seen (key TEXT PRIMARY KEY, first TEXT, hidden INTEGER DEFAULT 0);
      -- Words per note per day, for word goals: the count the day started with and the latest one.
      CREATE TABLE IF NOT EXISTS word_day (path TEXT, day TEXT, start INTEGER, now INTEGER, PRIMARY KEY (path, day));
    `);
    // Columns added after a table first shipped.
    for (const [table, col] of [['sync_states', 'section'], ['deleted_tasks', 'section'], ['files', 'words'], ['files', 'goal'], ['files', 'event']]) {
      if (!this.db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`);
    }
    this.tagOpts = { itemTags: ['task'], sectionTags: ['sync'] };
  }

  setTagOptions(opts) {
    const changed = JSON.stringify(opts) !== JSON.stringify(this.tagOpts);
    this.tagOpts = opts;
    return changed;
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  /** Index one file's content. Returns true if the content hash changed. */
  indexFile(rel, content, { mtime = Date.now(), size = content.length, force = false, fresh = false } = {}) {
    const hash = sha(content);
    const prev = this.db.prepare('SELECT hash, words, goal FROM files WHERE path = ?').get(rel);
    if (prev && prev.hash === hash && !force) {
      this.db.prepare('UPDATE files SET mtime = ?, size = ? WHERE path = ?').run(mtime, size, rel);
      if (prev.words == null) this.db.prepare('UPDATE files SET words = ? WHERE path = ?').run(countWords(content), rel);
      if (prev.goal == null) this.db.prepare('UPDATE files SET goal = ? WHERE path = ?').run(goalCol(content), rel);
      return false;
    }
    const title = path.basename(rel, '.md');
    const tasks = parseTasks(content, this.tagOpts);
    const lines = content.split('\n');
    // Repeating tasks completed since the last version of this note (see shared/habits.js).
    const today = this.today();
    const before = prev ? this.db.prepare('SELECT raw FROM tasks WHERE path = ?').all(rel).flatMap((r) => parseTasks(r.raw || '', this.tagOpts)) : [];
    const done = isTemplatePath(rel) ? [] : detectCompletions(before, tasks, rel, today);
    const words = countWords(content);
    this.tx(() => {
      // Word goals: a note's first change of the day records the count it started the day with. A
      // note new to the index starts from 0 when it was just made in Tickmark (fresh), else from what
      // it has (a first scan, or a file copied in, isn't writing done today).
      const wd = this.db.prepare('SELECT 1 FROM word_day WHERE path = ? AND day = ?').get(rel, today);
      if (wd) this.db.prepare('UPDATE word_day SET now = ? WHERE path = ? AND day = ?').run(words, rel, today);
      else this.db.prepare('INSERT INTO word_day (path, day, start, now) VALUES (?, ?, ?, ?)').run(rel, today, prev ? (prev.words ?? words) : fresh ? 0 : words, words);
      for (const c of done) this.habitDone(c.key, c.occ, c.day, 'note');
      if (!isTemplatePath(rel)) for (const t of tasks) if (t.recur && t.status !== 'cancelled') this.db.prepare('INSERT OR IGNORE INTO habit_seen (key, first) VALUES (?, ?)').run(habitKey(t, rel), today);
      this.db.prepare('INSERT OR REPLACE INTO files (path, mtime, size, hash, title, words, goal, event) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(rel, mtime, size, hash, title, words, goalCol(content), noteEvent(content));
      this.db.prepare('DELETE FROM fts WHERE path = ?').run(rel);
      this.db.prepare('INSERT INTO fts (path, title, body) VALUES (?, ?, ?)').run(rel, title, content);
      this.db.prepare('DELETE FROM tasks WHERE path = ?').run(rel);
      const ins = this.db.prepare('INSERT INTO tasks (path, line, block_id, done, title, due, priority, synced, section, raw) VALUES (?,?,?,?,?,?,?,?,?,?)');
      for (const t of tasks) ins.run(rel, t.line, t.blockId, t.done ? 1 : 0, t.title, t.due, t.priority, t.synced ? 1 : 0, t.section, lines[t.line]);
      this.db.prepare('DELETE FROM links WHERE src = ?').run(rel);
      const li = this.db.prepare('INSERT INTO links (src, target) VALUES (?, ?)');
      const seen = new Set();
      for (const m of content.matchAll(WIKILINK)) {
        const t = m[1].trim().toLowerCase().replace(/\.md$/, '');
        if (!seen.has(t)) { seen.add(t); li.run(rel, t); }
      }
    });
    return true;
  }

  /** Today, as the server's local date (tests replace this). */
  today() { return localDate(new Date()); }

  /** Log a completion of a repeating task's occurrence `occ` on `day` (the first log of it wins). */
  habitDone(key, occ, day, source = 'note') {
    this.db.prepare('INSERT OR IGNORE INTO habit_log (key, occ, day, source, at) VALUES (?, ?, ?, ?, ?)').run(key, occ, day, source, new Date().toISOString());
  }
  /** Tick or untick a day by hand in the tracker. */
  habitMark(key, day, done) {
    if (done) {
      this.db.prepare("DELETE FROM habit_log WHERE key = ? AND source = 'skip' AND (day = ? OR occ = ?)").run(key, day, day);
      this.habitDone(key, day, day, 'manual');
    } else this.db.prepare('DELETE FROM habit_log WHERE key = ? AND (day = ? OR occ = ?)').run(key, day, day);
  }
  /** Skip occurrence `occ`: logged first, so the tick in the note that follows (which moves the task
   *  on to its next date) finds the occurrence taken and isn't counted as done. `undo` takes it back. */
  habitSkip(key, occ, undo = false) {
    if (undo) this.db.prepare("DELETE FROM habit_log WHERE key = ? AND occ = ? AND source = 'skip'").run(key, occ);
    // A late skip (the day already passed, e.g. after midnight) is logged for that day, not today.
    else { const today = this.today(); this.habitDone(key, occ, occ < today ? occ : today, 'skip'); }
  }
  habitHide(key, hidden) {
    this.db.prepare('INSERT OR IGNORE INTO habit_seen (key, first) VALUES (?, ?)').run(key, this.today());
    this.db.prepare('UPDATE habit_seen SET hidden = ? WHERE key = ?').run(hidden ? 1 : 0, key);
  }
  /** A habit got a new key (its name or goal changed on a line without a ^id): move its log, its
   *  start day and hidden state over, so its streak and days carry on. An entry the new key already
   *  has for the same occurrence wins; the earlier start day wins. */
  habitRekey(from, to) {
    if (from === to) return;
    this.db.prepare('UPDATE OR IGNORE habit_log SET key = ? WHERE key = ?').run(to, from);
    this.db.prepare('DELETE FROM habit_log WHERE key = ?').run(from);
    const get = this.db.prepare('SELECT first, hidden FROM habit_seen WHERE key = ?');
    const a = get.get(from), b = get.get(to);
    if (a) {
      const first = b?.first && b.first < a.first ? b.first : a.first;
      this.db.prepare('INSERT INTO habit_seen (key, first, hidden) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET first = excluded.first, hidden = excluded.hidden').run(to, first, a.hidden || 0);
      this.db.prepare('DELETE FROM habit_seen WHERE key = ?').run(from);
    }
  }
  /** Every open repeating task with its completion log, for the tracker. With `scope` (Settings →
   *  Features: the notes and folders Habits looks in), only tick habits in it; goal habits count
   *  wherever they are, since their own scope says what they measure. */
  habits({ scope = null } = {}) {
    const rows = this.db.prepare("SELECT path, line, raw FROM tasks WHERE path NOT LIKE 'Templates/%' ORDER BY path COLLATE NOCASE, line").all();
    const seen = new Map(this.db.prepare('SELECT key, first, hidden FROM habit_seen').all().map((r) => [r.key, r]));
    const logStmt = this.db.prepare('SELECT occ, day, source FROM habit_log WHERE key = ? ORDER BY day');
    const out = [], keys = new Set();
    for (const r of rows) {
      const [t] = parseTasks(r.raw || '', this.tagOpts);
      if (!t?.recur || t.done || t.status === 'cancelled') continue;
      const key = habitKey(t, r.path);
      if (keys.has(key)) continue;
      if (scope?.length && !inScope(scope, r.path) && !parseGoal(t.title)) continue;
      keys.add(key);
      const s = seen.get(key);
      out.push({
        key, path: r.path, line: r.line, raw: r.raw,
        title: habitTitle(t.title),
        goal: parseGoal(t.title),
        rule: t.recur, repeats: describeRecurrence(t.recur), due: t.due, priority: t.priority,
        since: s?.first || null, hidden: !!s?.hidden, log: logStmt.all(key),
      });
    }
    const today = this.today();
    for (const h of out) if (h.goal) h.goal.today = this.goalValue(h.goal, today, h.key);
    return out;
  }

  /** How far a goal got on `day`: words written (each note's growth that day, a shrink counting as 0)
   *  or checklist items finished (✅ that day, plus repeating ones logged that day), in its scope.
   *  `self` (the goal's own habit) never counts towards itself. */
  goalValue(goal, day, self = null) {
    if (goal.metric === 'words') {
      return this.db.prepare('SELECT path, start, now FROM word_day WHERE day = ?').all(day)
        .reduce((n, r) => n + (inScope(goal.scope, r.path) ? Math.max(0, r.now - r.start) : 0), 0);
    }
    let n = 0;
    const keyPath = new Map();
    for (const r of this.db.prepare('SELECT path, raw FROM tasks').all()) {
      const [t] = parseTasks(r.raw || '', this.tagOpts);
      if (!t) continue;
      if (t.recur) keyPath.set(habitKey(t, r.path), r.path);
      else if (t.done && t.status !== 'cancelled' && t.doneDate === day && inScope(goal.scope, r.path)) n++;
    }
    for (const e of this.db.prepare("SELECT key FROM habit_log WHERE day = ? AND source IN ('note', 'sync', 'manual', 'metric')").all(day)) {
      if (e.key === self) continue;
      const p = keyPath.get(e.key) ?? (e.key.includes('\u0000') ? e.key.split('\u0000')[0] : null);
      if (p != null && inScope(goal.scope, p)) n++;
    }
    return n;
  }

  /** Word counts are kept for goals a while back (for a day the server missed), then dropped. */
  pruneWordDays(today) {
    const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 400);
    this.db.prepare('DELETE FROM word_day WHERE day < ?').run(d.toISOString().slice(0, 10));
  }

  removeFile(rel) {
    this.tx(() => {
      for (const t of ['files', 'fts', 'tasks']) this.db.prepare(`DELETE FROM ${t} WHERE path = ?`).run(rel);
      this.db.prepare('DELETE FROM links WHERE src = ?').run(rel);
    });
  }

  /** Reconcile the index with the vault on disk. Returns the list of changed/removed paths. */
  scan(vault, { force = false } = {}) {
    const { files } = vault.list();
    const known = new Map(this.db.prepare('SELECT path, mtime, size FROM files').all().map((r) => [r.path, r]));
    const changed = [];
    for (const f of files) {
      const k = known.get(f.path);
      known.delete(f.path);
      if (!force && k && k.mtime === f.mtime && k.size === f.size) continue;
      try {
        const { content } = vault.read(f.path);
        if (this.indexFile(f.path, content, { mtime: f.mtime, size: f.size, force })) changed.push(f.path);
      } catch {}
    }
    const removed = [...known.keys()];
    for (const p of removed) this.removeFile(p);
    return { changed, removed };
  }

  search(q, limit = 50) {
    const terms = q.trim().split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '""')}"*`);
    if (!terms.length) return [];
    try {
      return this.db.prepare(`SELECT path, snippet(fts, 2, '<mark>', '</mark>', '…', 12) AS snippet
        FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT ?`).all(terms.join(' '), limit);
    } catch { return []; }
  }

  /** Every checklist item in the vault (not templates), with its state from the checkbox: todo, doing, done or cancelled. */
  allTasks(limit = 5000) {
    const state = { ' ': 'todo', '/': 'doing', x: 'done', X: 'done', '-': 'cancelled' };
    // account: the CalDAV account an item is linked to (after its first sync), from the sync state.
    return this.db.prepare(`SELECT t.path, t.line, t.title, t.due, t.priority, t.synced, t.raw, t.block_id,
        (SELECT s.account FROM sync_states s WHERE s.block_id = t.block_id AND t.block_id IS NOT NULL LIMIT 1) AS account
      FROM tasks t WHERE t.path NOT LIKE 'Templates/%' ORDER BY t.path COLLATE NOCASE, t.line LIMIT ?`)
      .all(limit).map((t) => ({
        path: t.path, line: t.line, title: (t.title || '').replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '').replace(/\s+/g, ' ').trim(), due: t.due || null, priority: t.priority ?? null, synced: !!t.synced,
        linked: !!(t.synced && t.block_id), account: t.synced ? t.account || null : null,
        tags: [...(t.raw || '').matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1].toLowerCase()),
        state: state[/\[(.)\]/.exec(t.raw || '')?.[1]] || 'todo',
      }));
  }

  /** Every checklist item in the vault (not templates) with all its parts, for task lists (a ```tasks block). */
  listTasks() {
    const state = { ' ': 'todo', '/': 'doing', x: 'done', X: 'done', '-': 'cancelled' };
    return this.db.prepare("SELECT path, line, section, synced, raw FROM tasks WHERE path NOT LIKE 'Templates/%'").all().flatMap((r) => {
      const [t] = parseTasks(r.raw || '', this.tagOpts);
      if (!t?.title.trim()) return []; // an empty checkbox
      return [{ path: r.path, line: r.line, raw: r.raw, blockId: t.blockId, title: t.title, due: t.due, doneDate: t.doneDate, priority: t.priority, recur: t.recur,
        tags: t.tags, section: r.section, linked: !!(r.synced && t.blockId), state: state[/\[(.)\]/.exec(r.raw)?.[1]] || 'todo' }];
    });
  }

  /** How many open (to do or in progress) dated items are due before `today`: the Calendar link's
   *  number, without sending every task. Same rule as the Calendar's own overdue marking. */
  overdueCount(today) {
    return this.db.prepare(`SELECT raw FROM tasks WHERE path NOT LIKE 'Templates/%' AND due IS NOT NULL AND substr(due, 1, 10) < ?`)
      .all(today).filter((t) => { const c = /\[(.)\]/.exec(t.raw || '')?.[1]; return c == null || c === ' ' || c === '/'; }).length;
  }

  pathsWithSyncedTasks() {
    return this.db.prepare('SELECT DISTINCT path FROM tasks WHERE synced = 1 UNION SELECT DISTINCT path FROM sync_states WHERE path IS NOT NULL').all().map((r) => r.path);
  }

  backlinks(rel) {
    const name = path.basename(rel, '.md').toLowerCase();
    const full = rel.toLowerCase().replace(/\.md$/, '');
    return this.db.prepare('SELECT DISTINCT src FROM links WHERE (target = ? OR target = ?) AND src != ? ORDER BY src').all(name, full, rel).map((r) => r.src);
  }

  // ---- writing tools (the "writing" add-on; see public/shared/writing-tools.js)
  /** Notes with a word goal in their frontmatter: { path: { goal, due, words } }, for the sidebar's rings. */
  /** One note's word goal with its word count, or null (sent with each note's change notice). */
  /** Notes that belong to a calendar event: [{ path, event }] (see shared/meeting-note.js). */
  eventNotes() {
    return this.db.prepare("SELECT path, event FROM files WHERE event IS NOT NULL AND event != '' ORDER BY path").all().filter((r) => !isTemplatePath(r.path)).map((r) => ({ path: r.path, event: r.event }));
  }
  goalOf(rel) {
    const r = this.db.prepare('SELECT goal, words FROM files WHERE path = ?').get(rel);
    if (!r?.goal) return null;
    try { return { ...JSON.parse(r.goal), words: Number(r.words) || 0 }; } catch { return null; }
  }
  goals() {
    const out = {};
    for (const r of this.db.prepare("SELECT path, goal, words FROM files WHERE goal IS NOT NULL AND goal != ''").all()) {
      try { out[r.path] = { ...JSON.parse(r.goal), words: Number(r.words) || 0 }; } catch {}
    }
    return out;
  }
  /** Places in other notes that name this note in plain text without linking it (up to 50, 10 a note). */
  mentions(rel, limit = 50) {
    const name = path.basename(rel, '.md');
    if (name.trim().length < 3) return [];
    let rows;
    try {
      rows = this.db.prepare('SELECT path, body FROM fts WHERE fts MATCH ? AND path != ? LIMIT 200').all(`"${name.replace(/"/g, '""')}"`, rel);
    } catch { return []; }
    const out = [];
    rows.sort((a, b) => a.path.localeCompare(b.path));
    for (const r of rows) {
      if (isTemplatePath(r.path)) continue;
      for (const m of findMentions(r.body, name, { limit: 10 })) { out.push({ path: r.path, ...m }); if (out.length >= limit) return out; }
    }
    return out;
  }
  /** Words written per day, totals, streaks and the busiest notes (see writingStats). */
  writingStats() {
    return writingStats(this.db.prepare('SELECT path, day, start, now FROM word_day').all(), this.today());
  }

  allFiles() { return this.db.prepare('SELECT path, title FROM files ORDER BY path').all(); }

  // ---- sync state (per CalDAV account) ----
  getStates(account) {
    return this.db.prepare('SELECT * FROM sync_states WHERE account = ?').all(account).map((r) => ({ ...r, base: r.base ? JSON.parse(r.base) : null }));
  }
  putState(account, s) {
    this.db.prepare('INSERT OR REPLACE INTO sync_states (account, block_id, uid, href, etag, base, path, section) VALUES (?,?,?,?,?,?,?,?)')
      .run(account, s.block_id, s.uid, s.href, s.etag ?? null, JSON.stringify(s.base), s.path ?? null, s.section ?? null);
  }
  /** Older versions stored absolute hrefs (server + user name); keep only the part after the calendar URL. */
  relativizeHrefs(account, calUrl) {
    const r = this.db.prepare('UPDATE sync_states SET href = substr(href, ?) WHERE account = ? AND substr(href, 1, ?) = ?')
      .run(calUrl.length + 1, account, calUrl.length, calUrl);
    if (r.changes) this.scrub();
  }

  /** Rewrite the file so old values are gone from free pages and the write-ahead log, not just the tables. */
  scrub() {
    this.db.exec('VACUUM');
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  deleteState(account, blockId) { this.db.prepare('DELETE FROM sync_states WHERE account = ? AND block_id = ?').run(account, blockId); }
  clearStates(account) { this.db.prepare('DELETE FROM sync_states WHERE account = ?').run(account); }

  /** Forget accounts that no longer exist in the config. */
  pruneAccounts(ids) {
    const known = new Set(ids);
    for (const { account } of this.db.prepare('SELECT DISTINCT account FROM sync_states').all()) {
      if (!known.has(account)) { this.clearStates(account); this.db.prepare('DELETE FROM meta WHERE key = ?').run('calendar:' + account); }
    }
    // Sync history (synclog:<id>) and ignored server tasks (newonly:<id>) of removed accounts
    for (const { key } of this.db.prepare("SELECT key FROM meta WHERE key LIKE 'synclog:%' OR key LIKE 'newonly:%'").all()) {
      if (!known.has(key.slice(key.indexOf(':') + 1))) this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
    }
  }

  /** Before multiple accounts, sync state had no account column. It all belonged to the first account. */
  migrateLegacyStates(accountId) {
    const old = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_state'").get();
    if (!old) return;
    this.tx(() => {
      if (accountId) {
        this.db.prepare(`INSERT OR IGNORE INTO sync_states (account, block_id, uid, href, etag, base, path)
          SELECT ?, block_id, uid, href, etag, base, path FROM sync_state`).run(accountId);
        const cal = this.getMeta('calendar');
        if (cal) this.setMeta('calendar:' + accountId, cal);
      }
      this.db.prepare("DELETE FROM meta WHERE key = 'calendar'").run();
      this.db.exec('DROP TABLE sync_state');
    });
  }

  // ---- recently deleted synced tasks ----
  addDeleted(e) {
    this.db.prepare(`INSERT INTO deleted_tasks (account, block_id, title, model, line, path, ics, href, source, deleted_at, section)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(e.account, e.block_id, e.model.title, JSON.stringify(e.model), e.line ?? null,
      e.path ?? null, e.ics ?? null, e.href ?? null, e.source, new Date().toISOString(), e.section ?? null);
  }
  listDeleted() {
    return this.db.prepare('SELECT id, account, block_id, title, model, line, path, section, href, source, deleted_at, ics IS NOT NULL AS hasCopy FROM deleted_tasks ORDER BY id DESC')
      .all().map((r) => ({ ...r, model: JSON.parse(r.model), hasCopy: !!r.hasCopy }));
  }
  getDeleted(id) {
    const r = this.db.prepare('SELECT * FROM deleted_tasks WHERE id = ?').get(id);
    return r ? { ...r, model: JSON.parse(r.model) } : null;
  }
  removeDeleted(id) { this.db.prepare('DELETE FROM deleted_tasks WHERE id = ?').run(id); }
  clearDeleted() { this.db.prepare('DELETE FROM deleted_tasks').run(); }
  pruneDeleted(days = 30) {
    this.db.prepare('DELETE FROM deleted_tasks WHERE deleted_at < ?').run(new Date(Date.now() - days * 86400000).toISOString());
  }

  getMeta(key) { return this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null; }
  deleteMeta(key) { this.db.prepare('DELETE FROM meta WHERE key = ?').run(key); }
  setMeta(key, value) { this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value); }
}
