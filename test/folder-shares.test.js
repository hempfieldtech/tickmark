// Folders and notes shared between people: every rule in server/folder-shares.js, over HTTP, with two or three users.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + fn); await sleep(40); } };
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

async function setup(t, { names = ['alex', 'sam', 'kim'], off = [], env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-fs-'));
  const DATA = path.join(dir, 'data'), VAULT = path.join(dir, 'vault');
  const cli = (...a) => execFileSync(process.execPath, ['server/users.js', ...a], { cwd: ROOT, env: { ...process.env, TICKMARK_DATA: DATA, TICKMARK_VAULT: VAULT, TICKMARK_NEW_PASSWORD: 'correct horse' } });
  for (const n of names) cli('add', n);
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, TICKMARK_DATA: DATA, TICKMARK_VAULT: VAULT, TICKMARK_FEATURES: 'all', TICKMARK_UPDATE_CHECK: 'off', TICKMARK_PUBLIC_URL: 'https://notes.example.com', PORT: String(port), HOST: '127.0.0.1', ...env } });
  let log = '';
  proc.stdout.on('data', (d) => (log += d)); proc.stderr.on('data', (d) => (log += d));
  await until(() => log.includes('Tickmark on'), 10000);
  const streams = [];
  t.after(async () => { for (const s of streams) s.stop(); proc.kill(); await sleep(100); fs.rmSync(dir, { recursive: true, force: true }); });
  const login = async (name) => {
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: name, password: 'correct horse' }) });
    assert.equal(r.status, 200);
    const Cookie = r.headers.get('set-cookie').split(';')[0];
    const call = async (method, url, body, headers = {}) => {
      const x = await fetch(base + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
      const text = await x.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: x.status, data, headers: x.headers };
    };
    const stream = async (pid = 'p-' + name) => {
      const ac = new AbortController(), got = [];
      const x = await fetch(`${base}/api/events?pid=${pid}`, { headers: { Cookie }, signal: ac.signal });
      (async () => { let buf = ''; try { for await (const c of x.body) { buf += Buffer.from(c); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = /^event: (.*)\ndata: (.*)$/m.exec(buf.slice(0, i)); buf = buf.slice(i + 2); if (m) got.push({ event: m[1], data: JSON.parse(m[2]) }); } } } catch {} })();
      const s = { got, stop: () => ac.abort() };
      streams.push(s);
      return s;
    };
    await call('PUT', '/api/config', { features: { folderShare: !off.includes(name) } });
    return { name, call, stream, raw: (url) => fetch(base + url, { headers: { Cookie } }) };
  };
  const who = {};
  for (const n of names) who[n] = await login(n);
  const file = (n, p) => path.join(VAULT, n, p);
  const put = (n, p, text) => { fs.mkdirSync(path.dirname(file(n, p)), { recursive: true }); fs.writeFileSync(file(n, p), text); };
  const read = (n, p) => fs.readFileSync(file(n, p), 'utf8');
  return { ...who, DATA, VAULT, file, put, read, cli, base, login, log: () => log };
}
const E = encodeURIComponent;
const share = async (a, p, to, edit) => { const r = await a.call('POST', '/api/folder-shares', { path: p, to, edit }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.id; };
const incoming = async (u) => (await u.call('GET', '/api/folder-shares')).data.incoming;

test('off by default: nothing is there, and a share pauses when either side switches it off', async (t) => {
  const s = await setup(t, { off: ['sam'] });
  const { alex, sam } = s;
  s.put('alex', 'Work/Plan.md', 'plan');
  assert.equal((await sam.call('GET', '/api/folder-shares')).status, 404);
  assert.deepEqual((await alex.call('GET', '/api/folder-shares')).data.people, ['kim'], 'only people who switched it on are listed');
  const no = await alex.call('POST', '/api/folder-shares', { path: 'Work', to: 'sam' }), nobody = await alex.call('POST', '/api/folder-shares', { path: 'Work', to: 'zoe' });
  assert.equal(no.status, 404);
  assert.deepEqual(no.data, nobody.data, 'someone with it off looks the same as someone who does not exist');
  assert.equal((await alex.call('POST', '/api/folder-shares', { path: 'Work', to: 'alex' })).status, 404, 'not with yourself');

  await sam.call('PUT', '/api/config', { features: { folderShare: true } });
  const id = await share(alex, 'Work', 'sam', true), url = `/api/file?path=${E(`.shared/${id}/Plan.md`)}`;
  assert.equal((await sam.call('GET', url)).data.content, 'plan');
  for (const u of [alex, sam]) {
    await u.call('PUT', '/api/config', { features: { folderShare: false } });
    assert.equal((await sam.call('GET', url)).status, 404);
    await u.call('PUT', '/api/config', { features: { folderShare: true } });
    assert.equal((await sam.call('GET', url)).status, 200);
  }
});

test('a setup from before keeps it off, and single-user mode has no sharing', async () => {
  const { Config } = await import('../server/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-fs-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ features: { calendar: true } }));
  assert.equal(new Config(dir).get().features.folderShare, false);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ accounts: [] }));
  assert.equal(new Config(dir).get().features.folderShare, false);
  fs.rmSync(dir, { recursive: true });
});

test('can edit: read, save (merged), create, rename and trash, all in the owner\'s vault', async (t) => {
  const s = await setup(t);
  const { alex, sam, kim } = s;
  s.put('alex', 'Work/Plan.md', 'one\n\ntwo\n\nthree\n'); s.put('alex', 'Work/Sub/Deep.md', 'deep'); s.put('alex', 'Home.md', 'see [[Plan]]'); s.put('alex', 'Work/Other.md', '[[Plan]]');
  await sleep(500);
  const id = await share(alex, 'Work', 'sam', true), v = (p) => `.shared/${id}/${p}`;
  const [inc] = await incoming(sam);
  assert.equal(inc.name, 'Work'); assert.equal(inc.owner, 'alex'); assert.equal(inc.edit, true);
  assert.deepEqual(inc.files.map((f) => f.path).sort(), [v('Other.md'), v('Plan.md'), v('Sub/Deep.md')]);
  assert.deepEqual(inc.folders, [v('Sub')]);
  assert.ok(!JSON.stringify(inc).includes('Home'), 'nothing outside the folder');
  assert.deepEqual((await sam.call('GET', '/api/tree')).data.files, [], "sam's own vault has no copy");

  const r = await sam.call('PUT', `/api/file?path=${E(v('Plan.md'))}`, { content: 'one!\n\ntwo\n\nthree\n', baseContent: 'one\n\ntwo\n\nthree\n' });
  assert.equal(r.status, 200); assert.equal(r.data.path, v('Plan.md'));
  const m = await sam.call('PUT', `/api/file?path=${E(v('Plan.md'))}`, { content: 'one\n\ntwo\n\nthree!\n', baseContent: 'one\n\ntwo\n\nthree\n' });
  assert.equal(m.data.merged, true);
  assert.equal(s.read('alex', 'Work/Plan.md'), 'one!\n\ntwo\n\nthree!\n');

  assert.equal((await sam.call('POST', '/api/file', { path: v('New/Idea.md'), content: 'hi' })).status, 200);
  assert.equal(s.read('alex', 'Work/New/Idea.md'), 'hi');
  assert.equal((await sam.call('POST', '/api/file', { path: v('Plan.md'), content: 'x' })).status, 409);
  const mv = await sam.call('POST', '/api/rename', { from: v('Plan.md'), to: v('Sub/Map.md') });
  assert.equal(mv.status, 200);
  assert.equal(s.read('alex', 'Home.md'), 'see [[Map]]', "links in the owner's other notes follow");
  assert.deepEqual(mv.data.updated, [v('Other.md')], '…but only the shared ones are named');

  assert.equal((await sam.call('DELETE', `/api/file?path=${E(v('Sub/Map.md'))}`)).status, 200);
  assert.deepEqual((await sam.call('GET', '/api/trash')).data, []);
  const [tr] = (await alex.call('GET', '/api/trash')).data;
  assert.equal(tr.path, 'Work/Sub/Map.md');
  assert.equal((await sam.call('DELETE', `/api/trash?name=${E(tr.name)}`)).status, 404, 'not deletable for good by sam');
  assert.equal((await alex.call('POST', '/api/trash/restore', { name: tr.name })).status, 200);

  // A third person, with the add-on on, gets nothing with the same address.
  for (const [method, url, body] of [['GET', `/api/file?path=${E(v('Other.md'))}`], ['PUT', `/api/file?path=${E(v('Other.md'))}`, { content: 'x' }], ['POST', '/api/file', { path: v('K.md'), content: '' }],
    ['DELETE', `/api/file?path=${E(v('Other.md'))}`], ['POST', '/api/rename', { from: v('Other.md'), to: v('K.md') }], ['PUT', '/api/folder-shares', { id, edit: true }], ['DELETE', `/api/folder-shares?id=${id}`]]) {
    assert.equal((await kim.call(method, url, body)).status, 404, `${method} ${url}`);
  }
  assert.deepEqual(await incoming(kim), []);
});

test('read-only: nothing can be changed, and only the owner changes that', async (t) => {
  const s = await setup(t, { names: ['alex', 'sam'] });
  const { alex, sam } = s;
  s.put('alex', 'Work/Plan.md', 'plan');
  const id = await share(alex, 'Work', 'sam', false), v = (p) => `.shared/${id}/${p}`;
  assert.equal((await sam.call('GET', `/api/file?path=${E(v('Plan.md'))}`)).data.content, 'plan');
  const writes = [['PUT', `/api/file?path=${E(v('Plan.md'))}`, { content: 'x' }], ['POST', '/api/file', { path: v('N.md'), content: '' }], ['DELETE', `/api/file?path=${E(v('Plan.md'))}`],
    ['POST', '/api/rename', { from: v('Plan.md'), to: v('N.md') }], ['POST', '/api/hold', { path: v('Plan.md'), on: true }], ['POST', '/api/attachments', { name: 'a.txt', data: 'aGk=', note: v('Plan.md') }]];
  for (const [m, u, b] of writes) assert.equal((await sam.call(m, u, b)).status, 403, `${m} ${u}`);
  assert.equal((await sam.call('PUT', '/api/folder-shares', { id, edit: true })).status, 404, "sam can't raise it");
  assert.equal((await alex.call('PUT', '/api/folder-shares', { id, edit: true })).status, 200);
  assert.equal((await sam.call(...writes[0])).status, 200);
  await alex.call('PUT', '/api/folder-shares', { id, edit: false });
  assert.equal((await sam.call(...writes[0])).status, 403);
  assert.deepEqual(fs.readdirSync(s.file('alex', 'Work')), ['Plan.md']);
});

test('paths: traversal, links, hidden files, other files and moves across are refused', async (t) => {
  const s = await setup(t, { names: ['alex', 'sam'] });
  const { alex, sam } = s;
  s.put('alex', 'Work/Plan.md', 'plan'); s.put('alex', 'Secret.md', 'secret'); s.put('alex', 'Workshop/S.md', 'secret'); s.put('alex', 'Work/data.txt', 'secret'); s.put('alex', 'Work/.hidden.md', 'secret'); s.put('alex', 'Private/P.md', 'secret');
  fs.symlinkSync('../Secret.md', s.file('alex', 'Work/link.md')); fs.symlinkSync('../Private', s.file('alex', 'Work/dir')); fs.symlinkSync('Private', s.file('alex', 'Alias'));
  const id = await share(alex, 'Work', 'sam', true);
  const bad = ['../Secret.md', 'x/../../Secret.md', '..%2fSecret.md', '..\\Secret.md', './../Secret.md', '/Secret.md', '//Plan.md', './Plan.md', 'link.md', 'dir/P.md', 'dir/New.md', 'data.txt', '.hidden.md', '', 'Plan.md\0', '../Workshop/S.md', '../Work/Plan.md'];
  for (const b of bad) {
    const p = `.shared/${id}/${b}`;
    for (const [m, u, body] of [['GET', `/api/file?path=${E(p)}`], ['PUT', `/api/file?path=${E(p)}`, { content: 'x' }], ['POST', '/api/file', { path: p, content: 'x' }], ['DELETE', `/api/file?path=${E(p)}`], ['POST', '/api/rename', { from: `.shared/${id}/Plan.md`, to: p }]]) {
      const r = await sam.call(m, u, body);
      assert.ok(r.status === 404 || r.status === 400, `${m} ${JSON.stringify(b)} → ${r.status}`);
      assert.ok(!JSON.stringify(r.data).includes('secret'));
    }
  }
  for (const p of ['.shared', `.shared/${id}`, `.shared/${id.toLowerCase()}x/Plan.md`, `/.shared/${id}/Plan.md`, `.SHARED/${id}/Plan.md`, `a/.shared/${id}/Plan.md`, '.shared/__proto__/Plan.md', '../alex/Secret.md']) {
    assert.ok([400, 404].includes((await sam.call('GET', `/api/file?path=${E(p)}`)).status), p);
  }
  // Between the share and sam's own vault, or the other way round: no.
  s.put('sam', 'Mine.md', 'mine');
  assert.ok((await sam.call('POST', '/api/rename', { from: `.shared/${id}/Plan.md`, to: 'Plan.md' })).status >= 400);
  assert.ok((await sam.call('POST', '/api/rename', { from: 'Mine.md', to: `.shared/${id}/Mine.md` })).status >= 400);
  assert.equal(s.read('alex', 'Work/Plan.md'), 'plan'); assert.equal(s.read('alex', 'Secret.md'), 'secret'); assert.equal(s.read('sam', 'Mine.md'), 'mine');
  // What can be shared: a real folder or note, named exactly.
  for (const p of ['', '..', 'work', 'Alias', 'secret.md', 'Secret', '.trash', 'Work/dir', 'Work/link.md', 'Work/.hidden.md', 'Work/data.txt', 'Alias/P.md', '../alex/Secret.md', `.shared/${id}`, `.shared/${id}/Plan.md`]) assert.equal((await alex.call('POST', '/api/folder-shares', { path: p, to: 'sam' })).status, 404, p);
  // Case: another case is another note, as in your own vault (no way round anything).
  assert.equal((await sam.call('GET', `/api/file?path=${E(`.shared/${id}/plan.md`)}`)).status, fs.existsSync(s.file('alex', 'Work/plan.md')) ? 200 : 404);
});

test('every other endpoint refuses a shared path, or knows nothing about it', async (t) => {
  const s = await setup(t, { names: ['alex', 'sam'] });
  const { alex, sam } = s;
  s.put('alex', 'Work/Plan.md', '- [ ] zebra #task 📅 2020-01-01\n- [ ] zebra daily 🔁 every day 📅 2020-01-01\n'); s.put('alex', 'Work/Sub/B.md', '[[Plan]]');
  await until(async () => (await alex.call('GET', '/api/search?q=zebra')).data.length);
  const id = await share(alex, 'Work', 'sam', true), p = `.shared/${id}/Plan.md`, dir = `.shared/${id}/Sub`;
  const before = s.read('alex', 'Work/Plan.md');
  for (const [m, u, b] of [
    ['POST', '/api/shares', { path: p }], ['POST', '/api/shares', { path: dir }], ['POST', '/api/shares', { path: `.shared/${id}` }],
    ['POST', '/api/folder-shares', { path: dir, to: 'alex' }], ['POST', '/api/folder-shares', { path: `.shared/${id}`, to: 'alex' }],
    ['POST', '/api/folder', { path: `.shared/${id}/F` }], ['DELETE', `/api/file?path=${E(dir)}`], ['DELETE', `/api/file?path=${E(`.shared/${id}`)}`], ['POST', '/api/rename', { from: dir, to: `.shared/${id}/C` }],
    ['POST', '/api/history/restore', { path: p, hash: 'abcdef1' }], ['GET', `/api/history/version?path=${E(p)}&hash=abcdef1`],
    ['GET', `/api/v1/note?path=${E(p)}`], ['PUT', `/api/v1/note?path=${E(p)}`, { content: 'x' }], ['POST', `/api/v1/note/append?path=${E(p)}`, { text: 'x' }], ['DELETE', `/api/v1/note?path=${E(p)}`],
    ['POST', `/api/v1/tasks?path=${E(p)}`, { text: 'x' }], ['PUT', `/api/v1/task?path=${E(p)}`, { line: 0, state: 'done' }], ['DELETE', `/api/v1/task?path=${E(p)}&line=0`], ['GET', `/api/v1/tasks?path=${E(p)}`],
  ]) { const r = await sam.call(m, u, b); assert.ok(r.status >= 400 && r.status < 500, `${m} ${u} → ${r.status} ${JSON.stringify(r.data).slice(0, 80)}`); }
  for (const u of [`/api/backlinks?path=${E(p)}`, '/api/search?q=zebra', '/api/tasks/all', '/api/trash', '/api/deleted', '/api/v1/tasks', '/api/v1/notes', '/api/v1/search?q=zebra', '/api/attachments', `/api/writing/mentions?path=${E(p)}`]) {
    assert.deepEqual((await sam.call('GET', u)).data, [], u);
  }
  assert.deepEqual((await sam.call('GET', '/api/habits')).data.habits, []);
  assert.equal((await sam.call('GET', '/api/tasks/overdue')).data.overdue, 0);
  assert.equal((await sam.call('GET', `/api/history?path=${E(p)}`)).status, 404);
  const zip = Buffer.from(await (await sam.raw('/api/backup/notes')).arrayBuffer()).toString('latin1');
  assert.ok(!zip.includes('Plan.md'), "not in sam's backup");
  // A token never reaches a shared note either, not even for reading.
  const { token } = (await sam.call('POST', '/api/tokens', { name: 't', scope: 'write' })).data;
  const tok = await fetch(`${s.base}/api/v1/note?path=${E(p)}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(tok.status, 400);
  assert.equal(s.read('alex', 'Work/Plan.md'), before);
  // The owner's own public link on that note still works, and stops when sam trashes the note.
  const pub = (await alex.call('POST', '/api/shares', { path: 'Work/Plan.md' })).data;
  assert.equal((await sam.call('GET', '/api/shares')).data.shares.length, 0);
  await sam.call('DELETE', `/api/file?path=${E(p)}`);
  assert.equal((await fetch(`${s.base}/api/public/${pub.token}`)).status, 404);
});

test('stopping and leaving end access at once, open streams included', async (t) => {
  const s = await setup(t);
  const { alex, sam, kim } = s;
  s.put('alex', 'Work/Plan.md', 'v0'); s.put('alex', 'Home.md', 'h0');
  await sleep(600);
  let id = await share(alex, 'Work', 'sam', true);
  await share(alex, 'Work', 'kim', false);
  const v = () => `.shared/${id}/Plan.md`;
  const ss = await sam.stream('tab1'), as = await alex.stream('tabA');
  const save = (text) => alex.call('PUT', '/api/file?path=Work/Plan.md', { content: text }, { 'X-Tickmark-Tab': 'owner-tab' });
  await save('v1'); await alex.call('PUT', '/api/file?path=Home.md', { content: 'h1' });
  const n = await until(() => ss.got.find((x) => x.event === 'file'));
  assert.equal(n.data.path, v());
  assert.deepEqual(Object.keys(n.data).sort(), ['hash', 'mtime', 'path', 'size'], "no goal, no owner's tab id");
  await sam.call('PUT', `/api/file?path=${E(v())}`, { content: 'v2' }, { 'X-Tickmark-Tab': 'sams-tab' });
  assert.ok(await until(() => ss.got.find((x) => x.event === 'file' && x.data.by === 'sams-tab')), 'sam knows their own save');
  assert.ok(await until(() => as.got.find((x) => x.event === 'file' && x.data.path === 'Work/Plan.md' && x.data.by !== 'owner-tab')), 'alex hears of it');

  await sam.call('POST', '/api/presence', { id: 'tab1', path: v(), line: 3, col: 1 });
  await alex.call('POST', '/api/presence', { id: 'tabA', path: 'Work/Plan.md', line: 1, col: 1 });
  const peopleOf = (st) => st.got.filter((x) => x.event === 'presence').at(-1)?.data.people || [];
  await until(() => peopleOf(as).length === 2 && peopleOf(ss).length === 2);
  assert.ok(peopleOf(as).some((p) => p.name === 'sam' && p.path === 'Work/Plan.md' && p.line === 3));
  assert.deepEqual(peopleOf(ss).map((p) => [p.id, p.name, p.path]).sort(), [['tab1', 'sam', v()], ['tabA', 'alex', v()]]);
  await alex.call('POST', '/api/presence', { id: 'tabA', path: 'Home.md', line: 1, col: 1 });
  await until(() => peopleOf(ss).length === 1);
  assert.ok(!JSON.stringify(ss.got).includes('Home'), 'sam never hears about the rest of the vault');
  await sam.call('POST', '/api/hold', { path: v(), on: true });

  assert.equal((await alex.call('DELETE', `/api/folder-shares?id=${id}`)).status, 200);
  const at = ss.got.length;
  assert.equal((await sam.call('GET', `/api/file?path=${E(v())}`)).status, 404);
  assert.equal((await sam.call('PUT', `/api/file?path=${E(v())}`, { content: 'late' })).status, 404);
  assert.deepEqual((await sam.call('POST', '/api/presence', { id: 'tab1', path: v() })).data, { allowed: false });
  assert.deepEqual((await sam.call('POST', '/api/versions', { paths: [v()] })).data.files, { [v()]: null });
  await save('v3'); await alex.call('POST', '/api/file', { path: 'Work/More.md', content: '' }); await sleep(700);
  const after = ss.got.slice(at).filter((x) => x.event !== 'presence');
  assert.ok(after.every((x) => x.event === 'folder-shares' || x.event === 'sync'), JSON.stringify(after));
  await until(() => !peopleOf(as).some((p) => p.name === 'sam'));
  assert.equal(s.read('alex', 'Work/Plan.md'), 'v3');
  assert.equal((await incoming(kim)).length, 1, "kim's share is its own");

  id = await share(alex, 'Work', 'sam', true);
  assert.equal((await sam.call('GET', `/api/file?path=${E(v())}`)).status, 200);
  assert.equal((await sam.call('DELETE', `/api/folder-shares?id=${id}`)).status, 200, 'sam leaves');
  assert.equal((await sam.call('GET', `/api/file?path=${E(v())}`)).status, 404);
  assert.equal((await alex.call('GET', '/api/folder-shares')).data.outgoing.length, 1);
});

test('two people sharing with each other: notices do not go round and round', async (t) => {
  const s = await setup(t, { names: ['alex', 'sam'] });
  const { alex, sam } = s;
  s.put('alex', 'A/A.md', 'a'); s.put('sam', 'B/B.md', 'b');
  await share(alex, 'A', 'sam', true); const b = await share(sam, 'B', 'alex', true);
  const ss = await sam.stream(), as = await alex.stream();
  await alex.call('POST', '/api/presence', { id: 'x', path: `.shared/${b}/B.md`, line: 0, col: 0 });
  await sleep(1200);
  assert.ok(as.got.length < 12 && ss.got.length < 12, `${as.got.length} ${ss.got.length}`);
  assert.equal(ss.got.filter((x) => x.event === 'presence').at(-1).data.people[0].name, 'alex');
});

test('nested and overlapping shares', async (t) => {
  const s = await setup(t);
  const { alex, sam, kim } = s;
  s.put('alex', 'Work/Plan.md', 'p'); s.put('alex', 'Work/Pay/Pay.md', 'pay'); s.put('alex', 'Pub/X.md', 'x');
  const w = await share(alex, 'Work', 'sam', true);
  assert.equal((await alex.call('POST', '/api/folder-shares', { path: 'Work/Pay', to: 'sam' })).status, 409);
  assert.equal((await alex.call('POST', '/api/folder-shares', { path: 'Work', to: 'sam' })).status, 409);
  await share(alex, 'Work/Pay', 'kim', true);
  assert.equal((await alex.call('POST', '/api/folder-shares', { path: 'Work', to: 'kim' })).status, 409);
  const k = (await incoming(kim))[0];
  assert.deepEqual(k.files.map((f) => f.path), [`.shared/${k.id}/Pay.md`]);
  // A read-only share moved into an editable one: the strictest decides, through either address.
  const r = await share(alex, 'Pub', 'sam', false);
  await alex.call('POST', '/api/rename', { from: 'Pub', to: 'Work/Pub' });
  for (const p of [`.shared/${w}/Pub/X.md`, `.shared/${r}/X.md`]) {
    assert.equal((await sam.call('GET', `/api/file?path=${E(p)}`)).data.content, 'x', p);
    assert.equal((await sam.call('PUT', `/api/file?path=${E(p)}`, { content: 'y' })).status, 403, p);
  }
});

test('one note: that note only, and only its owner renames, moves or deletes it', async (t) => {
  const s = await setup(t);
  const { alex, sam, kim } = s;
  s.put('alex', 'Work/Plan.md', 'plan'); s.put('alex', 'Work/Other.md', 'secret'); s.put('alex', 'Top.md', 'secret');
  const id = await share(alex, 'Work/Plan.md', 'sam', true), v = `.shared/${id}/Plan.md`, at = (p) => `/api/file?path=${E(p)}`;
  const [inc] = await incoming(sam);
  assert.deepEqual([inc.kind, inc.name, inc.owner, inc.files.map((f) => f.path), inc.folders], ['note', 'Plan', 'alex', [v], []]);
  assert.ok(!JSON.stringify(inc).includes('Work'), 'where the owner keeps it stays theirs');
  assert.deepEqual((await alex.call('GET', '/api/folder-shares')).data.outgoing.map((x) => [x.path, x.kind, x.to, x.edit]), [['Work/Plan.md', 'note', 'sam', true]]);
  assert.equal((await sam.call('PUT', at(v), { content: 'plan 2', baseContent: 'plan' })).status, 200);
  assert.equal(s.read('alex', 'Work/Plan.md'), 'plan 2');
  for (const p of ['Other.md', 'plan.md', 'Plan.md/x.md', '../Top.md', 'Work/Plan.md', 'New.md', '']) for (const [m, u, b] of [['GET', at(`.shared/${id}/${p}`)], ['PUT', at(`.shared/${id}/${p}`), { content: 'x' }], ['POST', '/api/file', { path: `.shared/${id}/${p}`, content: 'x' }]]) {
    const r = await sam.call(m, u, b);
    assert.ok(r.status >= 400 && r.status < 500 && !JSON.stringify(r.data).includes('secret'), `${m} ${p} → ${r.status}`);
  }
  assert.equal((await sam.call('DELETE', at(v))).status, 403);
  assert.equal((await sam.call('POST', '/api/rename', { from: v, to: `.shared/${id}/B.md` })).status, 403);
  assert.equal((await kim.call('GET', at(v))).status, 404);
  assert.deepEqual(fs.readdirSync(s.file('alex', 'Work')).sort(), ['Other.md', 'Plan.md']);
  // Notices: of this note, not of the one beside it.
  const ev = await sam.stream(); await sleep(300);
  await alex.call('PUT', at('Work/Other.md'), { content: 'secret 2' }); await alex.call('PUT', at('Work/Plan.md'), { content: 'plan 3' });
  await until(() => ev.got.some((x) => x.event === 'file' && x.data.path === v));
  assert.ok(!JSON.stringify(ev.got).includes('Other'));
  // Its files: only those pasted into it.
  await alex.call('POST', '/api/attachments', { name: 'o.txt', data: Buffer.from('o').toString('base64'), note: 'Work/Other.md' });
  await alex.call('POST', '/api/attachments', { name: 'p.txt', data: Buffer.from('p').toString('base64'), note: 'Work/Plan.md' });
  await alex.call('PUT', at('Work/Plan.md'), { content: '![](/attachments/p.txt) ![](/attachments/o.txt)' });
  assert.equal((await sam.call('GET', `/api/folder-shares/${id}/attachments/p.txt`)).data, 'p');
  assert.equal((await sam.call('GET', `/api/folder-shares/${id}/attachments/o.txt`)).status, 404);
  // It follows a rename, its folder's too; to read only means it.
  await alex.call('POST', '/api/rename', { from: 'Work/Plan.md', to: 'Work/Big plan.md' }); await alex.call('POST', '/api/rename', { from: 'Work', to: 'Job' });
  const w = `.shared/${id}/Big plan.md`;
  assert.equal((await sam.call('GET', at(w))).status, 200);
  assert.equal((await sam.call('GET', at(v))).status, 404);
  await alex.call('PUT', '/api/folder-shares', { id, edit: false });
  assert.equal((await sam.call('PUT', at(w), { content: 'x' })).status, 403);
  // With its folder shared too: refused both ways round, not shared twice.
  assert.equal((await alex.call('POST', '/api/folder-shares', { path: 'Job', to: 'sam' })).status, 409);
  const k = await share(alex, 'Job', 'kim', true);
  assert.equal((await alex.call('POST', '/api/folder-shares', { path: 'Job/Big plan.md', to: 'kim' })).status, 409);
  // Someone with the folder renames it: sam's share follows. Deletes it: that share ends, also when it's put back.
  assert.equal((await kim.call('POST', '/api/rename', { from: `.shared/${k}/Big plan.md`, to: `.shared/${k}/Plan.md` })).status, 200);
  assert.equal((await sam.call('GET', at(v))).status, 200);
  assert.equal((await kim.call('DELETE', at(`.shared/${k}/Plan.md`))).status, 200);
  assert.deepEqual(await incoming(sam), []);
  await alex.call('POST', '/api/trash/restore', { name: (await alex.call('GET', '/api/trash')).data[0].name });
  assert.equal((await sam.call('GET', at(v))).status, 404);
  // Deleted outside Tickmark, then another note by that name: not shared.
  await share(alex, 'Top.md', 'sam', true);
  fs.rmSync(s.file('alex', 'Top.md')); await sleep(1200); s.put('alex', 'Top.md', 'private'); await sleep(400);
  assert.deepEqual(await incoming(sam), []);
  // Leaving.
  const last = await share(alex, 'Top.md', 'sam', true);
  assert.equal((await sam.call('DELETE', `/api/folder-shares?id=${last}`)).status, 200);
  assert.equal(s.read('alex', 'Top.md'), 'private');
});

test('renamed folders stay shared; trashed, deleted or replaced ones do not', async (t) => {
  const s = await setup(t, { names: ['alex', 'sam'] });
  const { alex, sam } = s;
  s.put('alex', 'Top/Work/Plan.md', 'p'); s.put('alex', 'Keep.md', 'k');
  await sleep(500);
  let id = await share(alex, 'Top/Work', 'sam', true);
  const get = () => sam.call('GET', `/api/file?path=${E(`.shared/${id}/Plan.md`)}`);
  await alex.call('POST', '/api/rename', { from: 'Top', to: 'New' }); await sleep(600);
  assert.equal((await get()).data.content, 'p');
  await alex.call('DELETE', '/api/file?path=New');
  assert.equal((await get()).status, 404);
  const [tr] = (await alex.call('GET', '/api/trash')).data;
  await alex.call('POST', '/api/trash/restore', { name: tr.name });
  assert.equal((await get()).status, 404, 'put back, but private again');
  // Through the API too.
  id = await share(alex, 'New/Work', 'sam', true);
  assert.equal((await alex.call('DELETE', '/api/v1/note?path=New/Work/Plan.md')).status, 200);
  assert.equal((await get()).status, 404);
  // Removed outside Tickmark, then a new folder by that name: not shared, even with nobody looking in between.
  fs.rmSync(s.file('alex', 'New/Work'), { recursive: true }); await sleep(1200);
  s.put('alex', 'New/Work/Plan.md', 'private'); await sleep(400);
  assert.equal((await get()).status, 404);
  assert.equal((await alex.call('GET', '/api/folder-shares')).data.outgoing.length, 0);
});

test('removed users: their shares end, and a new user by that name gets nothing', async (t) => {
  const s = await setup(t);
  const { alex, kim } = s;
  s.put('alex', 'Work/Plan.md', 'p'); s.put('kim', 'K/K.md', 'k');
  const a = await share(alex, 'Work', 'sam', true);
  await share(alex, 'Work', 'kim', true); await share(kim, 'K', 'alex', true);
  // By the command line, behind the running server's back.
  s.cli('remove', 'sam'); await sleep(20); s.cli('add', 'sam');
  const sam2 = await s.login('sam');
  assert.deepEqual(await incoming(sam2), []);
  assert.equal((await sam2.call('GET', `/api/file?path=${E(`.shared/${a}/Plan.md`)}`)).status, 404);
  // In Settings → Users.
  assert.equal((await alex.call('DELETE', '/api/users?name=kim')).status, 200);
  assert.deepEqual(await incoming(alex), []);
  assert.ok(!/kim/.test(fs.readFileSync(path.join(s.DATA, 'folder-shares.json'), 'utf8')));
  // The same person can be shared with anew.
  await share(alex, 'Work', 'sam', false);
  assert.equal((await incoming(sam2)).length, 1);
});

test('files: only ones pasted into the folder\'s notes and still linked there', async (t) => {
  const s = await setup(t);
  const { alex, sam, kim } = s;
  s.put('alex', 'Work/Plan.md', 'p'); s.put('alex', 'Secret.md', 's');
  const id = await share(alex, 'Work', 'sam', true), v = `.shared/${id}/Plan.md`, url = (n) => `/api/folder-shares/${id}/attachments/${n}`;
  await alex.call('POST', '/api/attachments', { name: 'secret.txt', data: Buffer.from('secret').toString('base64'), note: 'Secret.md' });
  const up = await sam.call('POST', '/api/attachments', { name: 'pic.txt', data: Buffer.from('pic').toString('base64'), note: v });
  assert.equal(up.data.url, '/attachments/pic.txt');
  assert.ok(fs.existsSync(s.file('alex', '.attachments/pic.txt')), "kept with the owner's note");
  assert.equal((await sam.call('GET', url('pic.txt'))).status, 404, 'not linked yet');
  await sam.call('PUT', `/api/file?path=${E(v)}`, { content: '![](/attachments/pic.txt) ![](/attachments/secret.txt)' });
  const ok = await sam.call('GET', url('pic.txt'));
  assert.equal(ok.data, 'pic'); assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await sam.call('GET', url('secret.txt'))).status, 404, "linking to another of the owner's files doesn't open it");
  assert.equal((await kim.call('GET', url('pic.txt'))).status, 404);
  for (const n of ['..%2f..%2fSecret.md', '.index.json', '%2e%2e']) assert.ok([400, 404].includes((await sam.call('GET', url(n))).status), n);
  assert.equal((await sam.call('GET', '/attachments/pic.txt')).status, 404);
  await alex.call('DELETE', `/api/folder-shares?id=${id}`);
  assert.equal((await sam.call('GET', url('pic.txt'))).status, 404);
});

test('tasks: a change by the other person reaches only the owner\'s task list, once', { skip: !process.env.CALDAV_TEST_URL && 'set CALDAV_TEST_URL to run' }, async (t) => {
  const { CalDAV } = await import('../server/caldav.js');
  const { parseICS, findTodo, todoModel } = await import('../server/ical.js');
  const url = process.env.CALDAV_TEST_URL, username = process.env.CALDAV_TEST_USER || 'test', password = process.env.CALDAV_TEST_PASS || '';
  const dav = new CalDAV({ url, username, password });
  const mk = async (name) => {
    const cal = new URL(`/${username}/fs-${name}-${Date.now()}/`, url).href;
    await dav.request('MKCALENDAR', cal, { body: '<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>' });
    return cal;
  };
  const todos = async (cal) => (await dav.listTodos(cal)).map((r) => todoModel(findTodo(parseICS(r.ics))).model);
  const lists = { alex: await mk('alex'), sam: await mk('sam') };
  const s = await setup(t, { names: ['alex', 'sam'], env: { TICKMARK_ALLOW_PRIVATE_CALDAV: '1', TICKMARK_EXTERNAL_SYNC_MS: '300' } });
  const { alex, sam } = s;
  // The same tags for both, so a shared note would sync to both lists if sam's sync ever saw it.
  for (const u of [alex, sam]) {
    const r = await u.call('PUT', '/api/config', { accounts: [{ name: u.name, url, username, password, calendarUrl: lists[u.name], itemTags: ['task'], sectionTags: ['sync'] }] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  await alex.call('POST', '/api/file', { path: 'Work/Plan.md', content: '- [ ] Book the hall #task\n' });
  await sam.call('POST', '/api/file', { path: 'Mine.md', content: '- [ ] Own thing #task\n' });
  const id = await share(alex, 'Work', 'sam', true), p = `.shared/${id}/Plan.md`, get = async () => (await sam.call('GET', `/api/file?path=${E(p)}`)).data.content;
  const syncBoth = async () => { for (const u of [alex, sam]) { const r = await u.call('POST', '/api/sync', {}); assert.equal(r.data.ok, true, JSON.stringify(r.data)); } };
  await syncBoth();
  assert.deepEqual((await todos(lists.alex)).map((x) => x.title), ['Book the hall']);
  assert.deepEqual((await todos(lists.sam)).map((x) => x.title), ['Own thing']);
  const blockId = /\^(\S+)/.exec(await get())[1];

  // sam is typing: the owner's sync waits for sam to be done, as it would for alex.
  await sam.call('POST', '/api/hold', { path: p, on: true });
  let cur = await get();
  await sam.call('PUT', `/api/file?path=${E(p)}`, { content: cur + '- [ ] Order chai', baseContent: cur });
  await alex.call('POST', '/api/sync', {}); await sleep(600);
  cur = await get();
  await sam.call('PUT', `/api/file?path=${E(p)}`, { content: cur.replace('Order chai', 'Order chairs #task').replace('Book the hall', 'Book the big hall'), baseContent: cur });
  await sleep(700);
  assert.deepEqual((await todos(lists.alex)).map((x) => x.title), ['Book the hall'], 'held while sam types');
  await sam.call('POST', '/api/hold', { path: p, on: false });
  // Nobody presses Sync: sam's change brings on alex's own sync.
  await until(async () => (await todos(lists.alex)).length === 2, 8000);
  for (let i = 0; i < 3; i++) await syncBoth();
  assert.deepEqual((await todos(lists.alex)).map((x) => x.title).sort(), ['Book the big hall', 'Order chairs']);
  assert.deepEqual((await todos(lists.sam)).map((x) => x.title), ['Own thing']);
  const text = s.read('alex', 'Work/Plan.md');
  assert.equal(text.split('\n').filter((l) => / \^\S+$/.test(l)).length, 2); assert.equal(text.match(/\^/g).length, 2, 'one id each');
  assert.ok(text.includes(`^${blockId}`), 'the renamed task kept its id');
  // Done by sam, done on alex's list.
  cur = await get();
  await sam.call('PUT', `/api/file?path=${E(p)}`, { content: cur.replace('- [ ] Order', '- [x] Order'), baseContent: cur });
  await until(async () => (await todos(lists.alex)).find((x) => x.title === 'Order chairs')?.done, 8000);
});

test('holds: one already held is renewed even when 100 are held', async () => {
  const { FolderSharing } = await import('../server/folder-shares.js');
  const f = new FolderSharing({ store: {}, people: () => [], active: () => true, workspaceFor: () => null, openWorkspace: () => null, openWorkspaces: () => [], featuresOf: () => ({}), renamed: () => {}, trashed: () => {} });
  const ws = { guestHolds: new Map(), vault: { resolve: () => import.meta.filename } };
  f.at = (user, p) => ({ ws, rel: p });
  const p = (i) => `.shared/${'a'.repeat(22)}/N${i}.md`, ctx = { user: { name: 'sam' }, req: { headers: {} } };
  for (let i = 0; i < 100; i++) f.handle('POST /api/hold', ctx, new URLSearchParams(), { path: p(i), on: true });
  assert.equal(ws.guestHolds.size, 100);
  ws.guestHolds.get(`sam ${p(0)}`).until = Date.now() + 1000; // nearly run out
  f.handle('POST /api/hold', ctx, new URLSearchParams(), { path: p(0), on: true });
  assert.ok(ws.guestHolds.get(`sam ${p(0)}`).until > Date.now() + 9 * 60000, 'renewed');
  f.handle('POST /api/hold', ctx, new URLSearchParams(), { path: p(100), on: true });
  assert.equal(ws.guestHolds.size, 100, 'a new one past 100 is still refused');
});
