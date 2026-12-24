// Server-level tests: single-user mode, the switch to multi-user, password sign-in, isolation
// between users, admin rights, sessions, and SSO against a mock OpenID Connect provider.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A port nothing is listening on, from the system (a random one could be in use, by a test running in
 *  parallel or as the local end of an outgoing connection). */
const freePort = () => new Promise((resolve, reject) => {
  const srv = http.createServer().listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }).on('error', reject);
});

async function startServer(env) {
  // Another process can still take the port between asking and listening: then try another, a few times.
  for (let attempt = 1; ; attempt++) {
    try { return await startServerOn(await freePort(), env); } catch (e) {
      if (attempt >= 3 || !/EADDRINUSE/.test(e.message)) throw e;
    }
  }
}
async function startServerOn(port, env) {
  // Test setups start with every add-on on (Settings → Features), unless a test says otherwise.
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, TICKMARK_FEATURES: 'all', TICKMARK_UPDATE_CHECK: 'off', PORT: String(port), HOST: '127.0.0.1', ...env } });
  let out = '';
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start:\n' + out)), 8000);
    const on = (d) => { out += d; if (out.includes('Tickmark on')) { clearTimeout(t); resolve(); } };
    proc.stdout.on('data', on);
    proc.stderr.on('data', on);
    proc.on('exit', (c) => { clearTimeout(t); reject(new Error(`server exited (${c}):\n${out}`)); });
  });
  proc.removeAllListeners('exit');
  const base = `http://127.0.0.1:${port}`;
  return { base, log: () => out, stop: () => new Promise((r) => { proc.on('exit', r); proc.kill(); }) };
}

/** A tiny HTTP client with a cookie jar. */
function client(base) {
  const jar = new Map();
  const call = async (method, url, body, { follow = false } = {}) => {
    const r = await fetch(base + url, {
      method, redirect: follow ? 'follow' : 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(';');
      const [k, v] = [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)];
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || v === '') jar.delete(k.trim()); else jar.set(k.trim(), v);
    }
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  };
  return { call, jar };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-srv-'));
const addUser = (data, name, pw, ...flags) => execFileSync(process.execPath, ['server/users.js', 'add', name, ...flags],
  { cwd: ROOT, env: { ...process.env, TICKMARK_DATA: data, TICKMARK_NEW_PASSWORD: pw } }).toString();

test('single-user mode, then switching to multi-user', async (t) => {
  const dir = tmp();
  const env = { TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') };

  let srv = await startServer(env);
  let c = client(srv.base);
  await t.test('single-user mode needs no sign-in', async () => {
    assert.deepEqual((await c.call('GET', '/api/auth/me')).data, { mode: 'single', canSetup: true });
    assert.equal((await c.call('POST', '/api/file', { path: 'Hello.md', content: '- [ ] One #task\n' })).status, 200);
    const cfg = await c.call('PUT', '/api/config', { accounts: [{ name: 'Home', url: 'https://dav.example/', username: 'k', password: 'secret1', calendarUrl: 'https://dav.example/c/', itemTags: 'task', sectionTags: 'sync' }] });
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.accounts[0].password, undefined, 'password never sent to the browser');
    assert.equal(cfg.data.accounts[0].hasPassword, true);
    assert.equal((await c.call('GET', '/api/users')).status, 404);
  });
  await srv.stop();

  assert.match(addUser(env.TICKMARK_DATA, 'Alex', 'correct horse'), /Added alex \(admin\)/);
  srv = await startServer(env);
  c = client(srv.base);

  await t.test('existing notes and settings move to the first user', async () => {
    assert.ok(fs.existsSync(path.join(dir, 'vault', 'alex', 'Hello.md')));
    assert.ok(fs.existsSync(path.join(dir, 'data', 'users', 'alex', 'config.json')));
    assert.ok(!fs.existsSync(path.join(dir, 'data', 'config.json')));
    assert.match(srv.log(), /Moved the single-user settings and 1 vault item/);
  });

  await t.test('data needs a session; wrong passwords are refused', async () => {
    assert.equal((await c.call('GET', '/api/tree')).status, 401);
    assert.equal((await c.call('GET', '/api/events')).status, 401);
    const me = (await c.call('GET', '/api/auth/me')).data;
    assert.equal(me.mode, 'multi');
    assert.equal(me.user, null);
    assert.equal((await c.call('POST', '/api/auth/login', { username: 'alex', password: 'wrong' })).status, 401);
    assert.equal((await c.call('POST', '/api/auth/login', { username: 'nobody', password: 'wrong' })).status, 401);
    // The app shell stays public so the sign-in screen can load.
    assert.equal((await c.call('GET', '/')).status, 200);
  });

  await t.test('signing in gives the user their own notes and settings', async () => {
    const r = await c.call('POST', '/api/auth/login', { username: 'ALEX', password: 'correct horse' });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie'), /tm_session=.*HttpOnly; SameSite=Lax/);
    assert.deepEqual((await c.call('GET', '/api/tree')).data.files.map((f) => f.path), ['Hello.md']);
    assert.equal((await c.call('GET', '/api/config')).data.accounts[0].name, 'Home');
    assert.equal((await c.call('GET', '/api/auth/me')).data.user.admin, true);
  });

  const bob = client(srv.base);
  await t.test('admins add users; each user is isolated', async () => {
    assert.equal((await c.call('POST', '/api/users', { name: 'bob', password: 'short' })).status, 400);
    assert.equal((await c.call('POST', '/api/users', { name: 'bob', password: 'bobs password' })).status, 200);
    assert.equal((await c.call('POST', '/api/users', { name: 'bob', password: 'bobs password' })).status, 409);
    assert.equal((await bob.call('POST', '/api/auth/login', { username: 'bob', password: 'bobs password' })).status, 200);
    assert.deepEqual((await bob.call('GET', '/api/tree')).data.files, []);
    assert.equal((await bob.call('GET', '/api/file?path=Hello.md')).status, 404);
    assert.equal((await bob.call('GET', '/api/file?path=../alex/Hello.md')).status, 400);
    assert.equal((await bob.call('GET', '/api/config')).data.accounts.length, 0);
    await bob.call('POST', '/api/file', { path: 'Bob.md', content: 'mine' });
    assert.ok(fs.existsSync(path.join(dir, 'vault', 'bob', 'Bob.md')));
    assert.deepEqual((await c.call('GET', '/api/tree')).data.files.map((f) => f.path), ['Hello.md']);
    assert.deepEqual((await c.call('GET', '/api/search?q=mine')).data, []);
  });

  await t.test('only admins manage users', async () => {
    assert.equal((await bob.call('GET', '/api/users')).status, 403);
    assert.equal((await bob.call('POST', '/api/users', { name: 'eve', password: 'evil password' })).status, 403);
    assert.equal((await c.call('DELETE', '/api/users?name=alex')).status, 400, "can't remove yourself");
    assert.equal((await c.call('PUT', '/api/users', { name: 'alex', admin: false })).status, 400, "can't demote yourself");
    const list = (await c.call('GET', '/api/users')).data;
    assert.deepEqual(list.map((u) => [u.name, u.admin]), [['alex', true], ['bob', false]]);
    assert.equal(list[0].hash, undefined, 'password hashes never leave the server');
  });

  await t.test('changing a password signs out other sessions but keeps this one', async () => {
    const bob2 = client(srv.base);
    await bob2.call('POST', '/api/auth/login', { username: 'bob', password: 'bobs password' });
    assert.equal((await bob.call('PUT', '/api/account/password', { current: 'nope', password: 'new password 1' })).status, 403);
    assert.equal((await bob.call('PUT', '/api/account/password', { current: 'bobs password', password: 'new password 1' })).status, 200);
    assert.equal((await bob.call('GET', '/api/tree')).status, 200);
    assert.equal((await bob2.call('GET', '/api/tree')).status, 401);
  });

  await t.test('removing a user ends their sessions and keeps their files, moved aside', async () => {
    assert.equal((await c.call('DELETE', '/api/users?name=bob')).status, 200);
    assert.equal((await bob.call('GET', '/api/tree')).status, 401);
    assert.ok(!fs.existsSync(path.join(dir, 'vault', 'bob')), 'not where a new bob would find it');
    const kept = fs.readdirSync(path.join(dir, 'vault')).find((n) => n.startsWith('.removed-bob-'));
    assert.ok(kept && fs.existsSync(path.join(dir, 'vault', kept, 'Bob.md')), 'kept on disk');
    assert.ok(fs.readdirSync(path.join(dir, 'data', 'users')).some((n) => n.startsWith('.removed-bob-')), 'settings kept too');
    // A new user with the same name starts empty.
    assert.equal((await c.call('POST', '/api/users', { name: 'bob', password: 'another pass 9' })).status, 200);
    const bob2 = client(srv.base);
    await bob2.call('POST', '/api/auth/login', { username: 'bob', password: 'another pass 9' });
    const tree = await bob2.call('GET', '/api/tree');
    assert.equal(tree.status, 200);
    assert.ok(!JSON.stringify(tree.data).includes('Bob.md'), "the old bob's notes aren't there");
    assert.equal((await c.call('DELETE', '/api/users?name=bob')).status, 200);
  });

  await t.test('sign out', async () => {
    assert.equal((await c.call('POST', '/api/auth/logout')).status, 200);
    assert.equal((await c.call('GET', '/api/tree')).status, 401);
  });

  await t.test('sessions survive a restart', async () => {
    await c.call('POST', '/api/auth/login', { username: 'alex', password: 'correct horse' });
    await srv.stop();
    srv = await startServer(env);
    const again = client(srv.base);
    for (const [k, v] of c.jar) again.jar.set(k, v);
    assert.equal((await again.call('GET', '/api/tree')).status, 200);
  });

  await t.test('repeated wrong passwords are slowed down', async () => {
    const x = client(srv.base);
    for (let i = 0; i < 10; i++) await x.call('POST', '/api/auth/login', { username: 'alex', password: 'guess' + i });
    assert.equal((await x.call('POST', '/api/auth/login', { username: 'alex', password: 'correct horse' })).status, 429);
  });
  await srv.stop();
});

// ---------------------------------------------------------------- mock OpenID provider
async function mockIdp() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const evil = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const st = { codes: new Map(), user: null, key: privateKey, signWith: privateKey, tamperNonce: false };
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, st.issuer);
    const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/.well-known/openid-configuration') {
      return send({ issuer: st.issuer, authorization_endpoint: st.issuer + '/authorize', token_endpoint: st.issuer + '/token',
        jwks_uri: st.issuer + '/jwks', userinfo_endpoint: st.issuer + '/userinfo', token_endpoint_auth_methods_supported: ['client_secret_basic'] });
    }
    if (url.pathname === '/jwks') return send({ keys: [jwk] });
    if (url.pathname === '/authorize') {
      // A real provider would show its login page here; the mock signs in st.user immediately.
      const code = crypto.randomBytes(8).toString('hex');
      st.codes.set(code, { nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge'), redirect: url.searchParams.get('redirect_uri'), user: st.user });
      res.writeHead(302, { Location: `${url.searchParams.get('redirect_uri')}?code=${code}&state=${url.searchParams.get('state')}` });
      return res.end();
    }
    if (url.pathname === '/token') {
      let body = ''; for await (const c of req) body += c;
      const p = new URLSearchParams(body);
      const c = st.codes.get(p.get('code'));
      if (req.headers.authorization !== 'Basic ' + Buffer.from('tickmark:s3cret').toString('base64')) return send({ error: 'invalid_client' }, 401);
      if (!c || crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') !== c.challenge || p.get('redirect_uri') !== c.redirect) {
        return send({ error: 'invalid_grant' }, 400);
      }
      st.codes.delete(p.get('code'));
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: st.issuer, aud: 'tickmark', iat: now, exp: now + 300, nonce: st.tamperNonce ? 'x' : c.nonce, sub: c.user.sub, preferred_username: c.user.username, email: c.user.email };
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
      const b = Buffer.from(JSON.stringify(claims)).toString('base64url');
      const sig = crypto.sign('sha256', Buffer.from(`${h}.${b}`), st.signWith).toString('base64url');
      return send({ id_token: `${h}.${b}.${sig}`, access_token: 'at-' + c.user.sub, token_type: 'Bearer' });
    }
    if (url.pathname === '/userinfo') {
      const sub = (req.headers.authorization || '').replace('Bearer at-', '');
      const u = [st.user].find((x) => x?.sub === sub) || st.lastUsers?.get(sub);
      return send({ sub, groups: u?.groups || [], ...(u?.profile || {}) });
    }
    send({ error: 'not found' }, 404);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  st.issuer = `http://127.0.0.1:${srv.address().port}`;
  return { st, evil, close: () => srv.close() };
}

/** Run the whole browser flow: Tickmark → provider → callback → Tickmark. Returns the final redirect. */
async function ssoSignIn(c, idp) {
  const start = await c.call('GET', '/auth/oidc/login');
  assert.equal(start.status, 302);
  const authz = new URL(start.headers.get('location'));
  assert.equal(authz.searchParams.get('code_challenge_method'), 'S256');
  const back = await fetch(authz, { redirect: 'manual' });
  const cb = new URL(back.headers.get('location'));
  const r = await c.call('GET', cb.pathname + cb.search);
  return r.headers.get('location');
}

test('SSO sign-in via OpenID Connect', async (t) => {
  const idp = await mockIdp();
  const dir = tmp();
  const srv = await startServer({
    TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'),
    TICKMARK_OIDC_ISSUER: idp.st.issuer, TICKMARK_OIDC_CLIENT_ID: 'tickmark', TICKMARK_OIDC_CLIENT_SECRET: 's3cret',
    TICKMARK_OIDC_ALLOWED_GROUPS: 'notes', TICKMARK_OIDC_ADMIN_GROUPS: 'admins', TICKMARK_OIDC_LABEL: 'Sign in with Authelia',
  });
  idp.st.lastUsers = new Map();
  const as = (u) => { idp.st.user = u; idp.st.lastUsers.set(u.sub, u); };

  try {
    await t.test('OIDC alone turns on multi-user mode', async () => {
      const me = (await client(srv.base).call('GET', '/api/auth/me')).data;
      assert.deepEqual(me.sso, { label: 'Sign in with Authelia' });
      assert.equal(me.mode, 'multi');
    });

    const alex = client(srv.base);
    await t.test('first sign-in creates the user, with admin from groups', async () => {
      as({ sub: 'u-1', username: 'Alex.H', email: 'k@example.com', groups: ['notes', 'admins'] });
      assert.equal(await ssoSignIn(alex, idp), '/');
      const me = (await alex.call('GET', '/api/auth/me')).data.user;
      assert.deepEqual([me.name, me.admin, me.sso, me.hasPassword], ['alex.h', true, true, false]);
      assert.equal((await alex.call('GET', '/api/tree')).status, 200);
    });

    await t.test('the same identity signs in to the same user', async () => {
      const again = client(srv.base);
      as({ sub: 'u-1', username: 'renamed-at-idp', groups: ['notes', 'admins'] });
      await ssoSignIn(again, idp);
      assert.equal((await again.call('GET', '/api/auth/me')).data.user.name, 'alex.h');
    });

    await t.test('the profile from the provider is shown read-only; an own display name and picture go first', async () => {
      const x = client(srv.base);
      as({ sub: 'u-1', username: 'alex.h', email: 'k@example.com', groups: ['notes', 'admins'], profile: { name: 'Alex\u202e  Hill', picture: 'https://idp.example.com/alex.png' } });
      await ssoSignIn(x, idp);
      let p = (await x.call('GET', '/api/account/profile')).data;
      assert.deepEqual(p.idp, { name: 'Alex Hill', username: 'alex.h', email: 'k@example.com', picture: 'https://idp.example.com/alex.png' });
      assert.deepEqual([p.displayName, p.email, p.avatar], ['Alex Hill', 'k@example.com', 'https://idp.example.com/alex.png']);
      assert.equal((await x.call('PUT', '/api/account/profile', { email: 'me@example.com' })).status, 400, 'the email is the provider\'s');
      assert.equal((await x.call('PUT', '/api/account/profile', { idp: { name: 'Root' } })).data.idp.name, 'Alex Hill');
      p = (await x.call('PUT', '/api/account/profile', { displayName: 'Lex', avatar: 'data:image/png;base64,iVBORw0KGgo=' })).data;
      assert.equal(p.displayName, 'Lex');
      const pic = await fetch(srv.base + p.avatar, { headers: { Cookie: [...x.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
      assert.deepEqual([pic.status, pic.headers.get('content-type')], [200, 'image/png']);
      assert.equal((await fetch(srv.base + p.avatar)).status, 401, 'not without signing in');
      assert.equal((await x.call('GET', '/api/auth/me')).data.user.name, 'alex.h', 'the user name stays');
      await x.call('PUT', '/api/account/profile', { displayName: '', avatar: null });
    });

    await t.test('a name clash gets a suffix, never someone else’s account', async () => {
      const other = client(srv.base);
      as({ sub: 'u-2', username: 'alex.h', groups: ['notes'] });
      await ssoSignIn(other, idp);
      const me = (await other.call('GET', '/api/auth/me')).data.user;
      assert.deepEqual([me.name, me.admin], ['alex.h-2', false]);
    });

    await t.test('people outside the allowed groups are turned away', async () => {
      const x = client(srv.base);
      as({ sub: 'u-3', username: 'mallory', groups: ['other'] });
      const to = await ssoSignIn(x, idp);
      assert.match(decodeURIComponent(to), /login_error=Your account isn't in a group/);
      assert.equal((await x.call('GET', '/api/tree')).status, 401);
    });

    await t.test('a token signed with the wrong key is rejected', async () => {
      const x = client(srv.base);
      as({ sub: 'u-1', username: 'alex', groups: ['notes'] });
      idp.st.signWith = idp.evil;
      const to = await ssoSignIn(x, idp);
      idp.st.signWith = idp.st.key;
      assert.match(decodeURIComponent(to), /signature is invalid/);
      assert.equal((await x.call('GET', '/api/tree')).status, 401);
    });

    await t.test('a callback without the matching state cookie is rejected', async () => {
      const x = client(srv.base);
      const start = await x.call('GET', '/auth/oidc/login');
      const back = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const cb = new URL(back.headers.get('location'));
      const attacker = client(srv.base); // a different browser, without tm_oidc
      const r = await attacker.call('GET', cb.pathname + cb.search);
      assert.match(decodeURIComponent(r.headers.get('location')), /login_error=Sign-in expired/);
    });

    await t.test('admins can still add password users alongside SSO', async () => {
      assert.equal((await alex.call('POST', '/api/users', { name: 'guest', password: 'guest password' })).status, 200);
      assert.equal((await client(srv.base).call('POST', '/api/auth/login', { username: 'guest', password: 'guest password' })).status, 200);
    });

    await t.test('admins pair a user with an SSO account by hand', async () => {
      // alex.h-2 is SSO's own account for u-2: move that sign-in over to guest.
      const users = async () => Object.fromEntries((await alex.call('GET', '/api/users')).data.map((u) => [u.name, u]));
      assert.equal((await alex.call('PUT', '/api/users', { name: 'guest', pairWith: 'alex.h-2' })).status, 200);
      let list = await users();
      assert.deepEqual([list.guest.sso, list['alex.h-2'].sso], [true, false]);
      const x = client(srv.base);
      as({ sub: 'u-2', username: 'alex.h', email: 'two@example.com', groups: ['notes'] });
      await ssoSignIn(x, idp);
      assert.equal((await x.call('GET', '/api/auth/me')).data.user.name, 'guest');
      assert.equal((await users()).guest.ssoLabel, 'two@example.com', 'admins see who it is');
      assert.equal((await alex.call('PUT', '/api/users', { name: 'guest', pairWith: 'alex.h' })).status, 400, 'unlink first');

      // A pairing set up before that SSO account ever signs in.
      await alex.call('POST', '/api/users', { name: 'sam', password: 'sam password' });
      assert.equal((await alex.call('PUT', '/api/users', { name: 'sam', ssoPending: 'Sam@Example.com' })).status, 200);
      assert.equal((await users()).sam.ssoPending, 'sam@example.com');
      const y = client(srv.base);
      as({ sub: 'u-9', username: 'samuel', email: 'sam@example.com', groups: ['notes'] });
      await ssoSignIn(y, idp);
      assert.equal((await y.call('GET', '/api/auth/me')).data.user.name, 'sam');
      list = await users();
      assert.deepEqual([list.sam.sso, list.sam.ssoPending, list.samuel], [true, null, undefined], 'no new user made');
      const guest = client(srv.base);
      await guest.call('POST', '/api/auth/login', { username: 'guest', password: 'guest password' });
      assert.equal((await guest.call('PUT', '/api/users', { name: 'guest', ssoPending: 'x' })).status, 403, 'admins only');
    });
  } finally {
    await srv.stop();
    idp.close();
  }
});

test('with SSO configured, CalDAV settings are encrypted with the client secret', async (t) => {
  const dir = tmp();
  const data = path.join(dir, 'data');
  const base = { TICKMARK_DATA: data, TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_OIDC_ISSUER: 'http://127.0.0.1:9/never-called', TICKMARK_OIDC_CLIENT_ID: 'tickmark' };
  addUser(data, 'alex', 'correct horse');
  const cfgFile = path.join(data, 'users', 'alex', 'config.json');
  let srv = await startServer({ ...base, TICKMARK_OIDC_CLIENT_SECRET: 'first-secret' });
  const c = client(srv.base);
  await c.call('POST', '/api/auth/login', { username: 'alex', password: 'correct horse' });
  const reconnect = async (env) => { await srv.stop(); srv = await startServer({ ...base, ...env }); const x = client(srv.base); for (const [k, v] of c.jar) x.jar.set(k, v); return x; };

  await t.test('saved settings are unreadable on disk', async () => {
    assert.match(srv.log(), /CalDAV accounts encrypted with the OIDC client secret/);
    const r = await c.call('PUT', '/api/config', { accounts: [{ name: 'Home tasks', url: 'https://dav.example/dav.php', username: 'sam42', password: 'hunter22', calendarUrl: 'https://dav.example/dav.php/calendars/sam42/default/', itemTags: 'task' }] });
    assert.equal(r.status, 200);
    assert.equal(r.data.encrypted, true);
    const raw = fs.readFileSync(cfgFile, 'utf8');
    assert.doesNotMatch(raw, /dav\.example|sam42|hunter22|Home tasks/);
    assert.equal((await c.call('GET', '/api/config')).data.accounts[0].username, 'sam42');
  });

  await t.test('a different secret gives a clear error instead of losing settings', async () => {
    const x = await reconnect({ TICKMARK_OIDC_CLIENT_SECRET: 'rotated-secret' });
    const r = await x.call('GET', '/api/config');
    assert.equal(r.status, 500);
    assert.match(r.data.error, /TICKMARK_OIDC_PREVIOUS_CLIENT_SECRET/);
  });

  await t.test('the previous secret re-encrypts them with the new one', async () => {
    let x = await reconnect({ TICKMARK_OIDC_CLIENT_SECRET: 'rotated-secret', TICKMARK_OIDC_PREVIOUS_CLIENT_SECRET: 'first-secret' });
    assert.equal((await x.call('GET', '/api/config')).data.accounts[0].name, 'Home tasks');
    x = await reconnect({ TICKMARK_OIDC_CLIENT_SECRET: 'rotated-secret' });
    assert.equal((await x.call('GET', '/api/config')).data.accounts[0].name, 'Home tasks', 'works without the old secret now');
  });

  await t.test('turning SSO off (secret still set once) stores them in plain JSON again', async () => {
    const off = { TICKMARK_OIDC_ISSUER: '', TICKMARK_OIDC_CLIENT_ID: '' };
    let x = await reconnect({ ...off, TICKMARK_OIDC_CLIENT_SECRET: 'rotated-secret' });
    assert.equal((await x.call('GET', '/api/config')).data.encrypted, false);
    assert.match(fs.readFileSync(cfgFile, 'utf8'), /sam42/);
    x = await reconnect({ ...off });
    assert.equal((await x.call('GET', '/api/config')).data.accounts[0].name, 'Home tasks');
  });
  await srv.stop();
});

test('turning sign-in on from Settings, without a restart', async () => {
  const dir = tmp();
  const env = { TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') };
  const srv = await startServer(env);
  try {
    const me = client(srv.base), other = client(srv.base);
    await me.call('POST', '/api/file', { path: 'Mine.md', content: 'hello' });
    assert.equal((await me.call('POST', '/api/setup/admin', { name: 'alex', password: 'short' })).status, 400);
    const r = await me.call('POST', '/api/setup/admin', { name: 'Alex', password: 'correct horse' });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.admin, true);
    assert.equal(r.headers.get('set-cookie'), null, 'no session: the creator signs in like everyone else');
    // Everyone, including the browser that turned it on, now has to sign in.
    assert.equal((await me.call('GET', '/api/tree')).status, 401);
    assert.equal((await other.call('GET', '/api/tree')).status, 401);
    assert.equal((await me.call('POST', '/api/auth/login', { username: 'alex', password: 'correct horse' })).status, 200);
    assert.deepEqual((await me.call('GET', '/api/tree')).data.files.map((f) => f.path), ['Mine.md']);
    assert.ok(fs.existsSync(path.join(dir, 'vault', 'alex', 'Mine.md')));
    assert.equal((await other.call('POST', '/api/setup/admin', { name: 'eve', password: 'evil password' })).status, 409);
  } finally { await srv.stop(); }
});

test('SSO configured from Settings', async (t) => {
  const idp = await mockIdp();
  idp.st.lastUsers = new Map();
  const dir = tmp();
  const data = path.join(dir, 'data');
  const env = { TICKMARK_DATA: data, TICKMARK_VAULT: path.join(dir, 'vault') };
  addUser(data, 'alex', 'correct horse');
  addUser(data, 'bob', 'bobs password');
  let srv = await startServer(env);
  let c = client(srv.base);
  const restart = async (extra) => { await srv.stop(); srv = await startServer({ ...env, ...extra }); const x = client(srv.base); for (const [k, v] of c.jar) x.jar.set(k, v); c = x; };
  const sso = { TICKMARK_OIDC_ISSUER: idp.st.issuer, TICKMARK_OIDC_CLIENT_ID: 'tickmark', TICKMARK_OIDC_CLIENT_SECRET: 's3cret', TICKMARK_OIDC_LABEL: 'Sign in with Pocket ID' };
  try {
    await c.call('POST', '/api/auth/login', { username: 'alex', password: 'correct horse' });

    await t.test('admins only', async () => {
      const bob = client(srv.base);
      await bob.call('POST', '/api/auth/login', { username: 'bob', password: 'bobs password' });
      assert.equal((await bob.call('GET', '/api/admin/sso')).status, 403);
      assert.equal((await bob.call('PUT', '/api/admin/sso', sso)).status, 403);
      const s = (await c.call('GET', '/api/admin/sso')).data;
      assert.deepEqual([s.enabled, s.masterKey, s.secretSet], [false, false, false]);
      assert.match(s.redirectUri, /\/auth\/oidc\/callback$/);
    });

    await t.test('storing the secret needs a master key in .env', async () => {
      const r = await c.call('PUT', '/api/admin/sso', sso);
      assert.equal(r.status, 400);
      assert.match(r.data.error, /TICKMARK_SECRET_KEY/);
    });

    await restart({ TICKMARK_SECRET_KEY: 'master-key-one' });

    await t.test('test the provider, save, and SSO is on immediately', async () => {
      assert.equal((await c.call('POST', '/api/admin/sso/test', { issuer: idp.st.issuer })).data.ok, true);
      assert.equal((await c.call('POST', '/api/admin/sso/test', { issuer: 'http://127.0.0.1:9' })).data.ok, false);
      const r = await c.call('PUT', '/api/admin/sso', sso);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual([r.data.enabled, r.data.encrypted, r.data.secretSet], [true, true, true]);
      assert.equal(r.data.values.TICKMARK_OIDC_CLIENT_SECRET, undefined, 'the secret never goes back to the browser');
      assert.deepEqual((await client(srv.base).call('GET', '/api/auth/me')).data.sso, { label: 'Sign in with Pocket ID' });
      const raw = fs.readFileSync(path.join(data, 'tickmark.sqlite')).toString('latin1') +
        (fs.existsSync(path.join(data, 'tickmark.sqlite-wal')) ? fs.readFileSync(path.join(data, 'tickmark.sqlite-wal')).toString('latin1') : '');
      assert.ok(!raw.includes('s3cret'), 'secret is encrypted in the database');
    });

    await t.test('CalDAV settings are now encrypted, and SSO sign-in works', async () => {
      await c.call('PUT', '/api/config', { accounts: [{ name: 'Home', url: 'https://dav.example/', username: 'alex', password: 'pw-123', calendarUrl: 'https://dav.example/c/', itemTags: 'task' }] });
      assert.doesNotMatch(fs.readFileSync(path.join(data, 'users', 'alex', 'config.json'), 'utf8'), /dav\.example|pw-123/);
      idp.st.user = { sub: 'alex-sub', username: 'alex-sso', groups: [] };
      idp.st.lastUsers.set('alex-sub', idp.st.user);
      const x = client(srv.base);
      assert.equal(await ssoSignIn(x, idp), '/');
      assert.equal((await x.call('GET', '/api/auth/me')).data.user.name, 'alex-sso');
    });

    await t.test('it survives a restart (secret decrypted with the master key)', async () => {
      await restart({ TICKMARK_SECRET_KEY: 'master-key-one' });
      assert.equal((await c.call('GET', '/api/admin/sso')).data.enabled, true);
      assert.equal((await c.call('GET', '/api/config')).data.accounts[0].name, 'Home');
    });

    await t.test('guards against locking yourself out', async () => {
      let r = await c.call('PUT', '/api/admin/sso', { TICKMARK_LOCAL_LOGIN: 'false' });
      assert.match(r.data.error, /Sign in with SSO once/);
      r = await c.call('PUT', '/api/admin/sso', { TICKMARK_OIDC_ISSUER: '', TICKMARK_LOCAL_LOGIN: 'false' });
      assert.match(r.data.error, /lock everyone out/);
    });

    await t.test('changing the secret keeps CalDAV settings readable', async () => {
      const r = await c.call('PUT', '/api/admin/sso', { TICKMARK_OIDC_CLIENT_SECRET: 'new-secret' });
      assert.equal(r.status, 200);
      assert.equal((await c.call('GET', '/api/config')).data.accounts[0].password, undefined);
      assert.equal((await c.call('GET', '/api/config')).data.accounts[0].name, 'Home');
    });

    await t.test('.env wins and shows as locked', async () => {
      await restart({ TICKMARK_SECRET_KEY: 'master-key-one', TICKMARK_OIDC_LABEL: 'From env' });
      const s = (await c.call('GET', '/api/admin/sso')).data;
      assert.ok(s.locked.includes('TICKMARK_OIDC_LABEL'));
      assert.equal(s.values.TICKMARK_OIDC_LABEL, 'From env');
      await c.call('PUT', '/api/admin/sso', { TICKMARK_OIDC_LABEL: 'ignored' });
      assert.equal((await client(srv.base).call('GET', '/api/auth/me')).data.sso.label, 'From env');
      assert.equal(s.fromEnv, false, 'only the issuer in .env makes the page read-only');
    });

    await t.test('SSO set up in .env: Settings can read it but not change it', async () => {
      const issuer = (await c.call('GET', '/api/admin/sso')).data.values.TICKMARK_OIDC_ISSUER;
      await restart({ TICKMARK_SECRET_KEY: 'master-key-one', TICKMARK_OIDC_ISSUER: issuer });
      const s = (await c.call('GET', '/api/admin/sso')).data;
      assert.equal(s.fromEnv, true);
      const r = await c.call('PUT', '/api/admin/sso', { TICKMARK_OIDC_LABEL: 'changed' });
      assert.equal(r.status, 409);
      assert.match(r.data.error, /environment/);
      await restart({ TICKMARK_SECRET_KEY: 'master-key-one' });
    });

    await t.test('a missing master key is reported, not silently ignored', async () => {
      await restart({});
      assert.match(srv.log(), /TICKMARK_SECRET_KEY is not set/);
      const s = (await c.call('GET', '/api/admin/sso')).data;
      assert.equal(s.enabled, true, 'issuer is still set');
      assert.match(s.problem, /TICKMARK_SECRET_KEY/);
    });

    await t.test('turning SSO off from Settings', async () => {
      await restart({ TICKMARK_SECRET_KEY: 'master-key-one' });
      const r = await c.call('PUT', '/api/admin/sso', { TICKMARK_OIDC_ISSUER: '' });
      assert.equal(r.status, 200);
      assert.equal(r.data.enabled, false);
      assert.equal((await c.call('GET', '/api/config')).data.accounts[0].name, 'Home', 'settings decrypted, not lost');
      assert.match(fs.readFileSync(path.join(data, 'users', 'alex', 'config.json'), 'utf8'), /dav\.example/);
    });
  } finally {
    await srv.stop();
    idp.close();
  }
});

test('renaming a note updates [[links]] to it in other notes', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const c = client(srv.base);
  try {
    await c.call('POST', '/api/file', { path: 'Ideas.md', content: 'Some ideas\n' });
    await c.call('POST', '/api/file', { path: 'Daily.md', content: 'Read [[Ideas]] and [[Ideas#Later|later]].\n' });
    await c.call('POST', '/api/file', { path: 'Other.md', content: 'No links here\n' });
    const r = await c.call('POST', '/api/rename', { from: 'Ideas.md', to: 'Projects/Someday.md' });
    assert.deepEqual(r.data, { ok: true, updated: ['Daily.md'] });
    assert.equal(fs.readFileSync(path.join(dir, 'vault', 'Daily.md'), 'utf8'), 'Read [[Someday]] and [[Someday#Later|later]].\n');
    assert.deepEqual((await c.call('GET', '/api/backlinks?path=Projects%2FSomeday.md')).data, ['Daily.md']);
  } finally { await srv.stop(); }
});

test('branding: name, logo and favicon for everyone, set by admins', async () => {
  const dir = tmp();
  const env = { TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') };
  let srv = await startServer(env);
  let c = client(srv.base);
  const png = 'data:image/png;base64,' + Buffer.from('\x89PNG\r\n\x1a\nfake').toString('base64');
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
  try {
    assert.deepEqual((await c.call('GET', '/api/branding')).data,
      { name: 'Tickmark', customName: false, logo: '/icons/icon.svg', favicon: '/icons/icon.svg', hasLogo: false, hasFavicon: false, login: { image: null } });
    const b = (await c.call('PUT', '/api/branding', { name: 'Acme <Notes>', logo: svg, favicon: png })).data;
    assert.equal(b.name, 'Acme <Notes>');
    assert.match(b.logo, /^\/branding\/logo\?v=/);
    assert.match(b.favicon, /^\/branding\/favicon\?v=/);
    const html = (await c.call('GET', '/')).data;
    assert.match(html, /<title>Acme &lt;Notes&gt;<\/title>/);
    assert.match(html, /<span class="brand-name">Acme &lt;Notes&gt;<\/span>/);
    assert.ok(html.includes(`<link rel="icon" href="${b.favicon}" type="image/png">`));
    const logo = await fetch(srv.base + b.logo);
    assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
    assert.match(logo.headers.get('content-security-policy'), /default-src 'none'/, 'SVG scripts never run');
    const m = (await c.call('GET', '/manifest.webmanifest')).data;
    assert.equal(m.name, 'Acme <Notes>');
    assert.equal(m.icons[0].src, b.logo);
    assert.equal((await c.call('PUT', '/api/branding', { logo: 'data:text/html;base64,PGI+' })).status, 400);
    // Back to the defaults; the old files go away.
    await c.call('PUT', '/api/branding', { name: '', logo: null, favicon: null });
    assert.match((await c.call('GET', '/')).data, /<title>Tickmark<\/title>/);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'data', 'branding')), []);
    await c.call('PUT', '/api/branding', { name: 'Acme' });

    // The sign-in screen's look: only known themes and hex colours are kept; the picture is served like the logo.
    const jpg = 'data:image/jpeg;base64,' + Buffer.from('\xff\xd8\xff fake').toString('base64');
    const l = (await c.call('PUT', '/api/branding', { login: { theme: 'nord', accent: '#FF0066', bg: 'red; x', dim: 1, message: ' Hi\n\n\n\nthere ', junk: 1 }, loginbg: jpg })).data.login;
    assert.deepEqual({ ...l, image: undefined }, { theme: 'nord', accent: '#ff0066', dim: true, message: 'Hi\n\nthere', image: undefined });
    assert.match(l.image, /^\/branding\/loginbg\?v=/);
    assert.equal((await fetch(srv.base + l.image)).headers.get('content-type'), 'image/jpeg');
    assert.equal((await c.call('PUT', '/api/branding', { login: { theme: 'my-own' } })).data.login.theme, undefined, 'custom themes are per user');
    assert.equal((await c.call('PUT', '/api/branding', { loginbg: svg })).status, 400, 'no SVG backgrounds');
    await c.call('PUT', '/api/branding', { login: null, loginbg: null });
    assert.deepEqual((await c.call('GET', '/api/branding')).data.login, { image: null });

    // PWA: the manifest follows the page's theme colour, and the service worker caches every app file.
    const tm = (await c.call('GET', '/manifest.webmanifest?bg=1e1e2e')).data;
    assert.deepEqual([tm.theme_color, tm.background_color], ['#1e1e2e', '#1e1e2e']);
    assert.equal((await c.call('GET', '/manifest.webmanifest?bg=red')).data.theme_color, '#2f7d6d', 'only hex');
    assert.ok(tm.shortcuts.length >= 2 && tm.share_target.action === '/');
    // The app page is painted in the theme's colour from its first frame (no white flash on a phone).
    const page = (cookie) => fetch(srv.base + '/', { headers: cookie ? { cookie } : {} }).then((r) => r.text());
    const dark = await page('tm_bg=1e1e2e');
    assert.match(dark, /<html lang="en" style="background-color:#1e1e2e;color-scheme:dark">/);
    assert.match(dark, /<meta name="color-scheme" content="dark">/);
    assert.match(dark, /<meta name="theme-color" content="#1e1e2e">/);
    assert.match(await page('tm_bg=f7f6f3'), /color-scheme:light/);
    for (const c of [null, 'tm_bg=red', 'tm_bg=1e1e2e"><script>']) assert.match(await page(c), /<html lang="en">/, String(c));
    const sw = (await c.call('GET', '/sw.js')).data;
    for (const f of ['/app.js', '/vim.js', '/shared/folds.js', '/vendor/marked.esm.js']) assert.ok(sw.includes(`"${f}"`), f + ' precached');
  } finally { await srv.stop(); }

  // With sign-in on, only admins can change it, but anyone (even signed out) sees it.
  addUser(env.TICKMARK_DATA, 'boss', 'correct horse');
  srv = await startServer(env);
  try {
    c = client(srv.base);
    assert.equal((await c.call('GET', '/api/branding')).data.name, 'Acme');
    assert.equal((await c.call('PUT', '/api/branding', { name: 'Mine' })).status, 401);
    await c.call('POST', '/api/auth/login', { username: 'boss', password: 'correct horse' });
    await c.call('POST', '/api/users', { name: 'pat', password: 'battery staple' });
    const p = client(srv.base);
    await p.call('POST', '/api/auth/login', { username: 'pat', password: 'battery staple' });
    assert.equal((await p.call('PUT', '/api/branding', { name: 'Mine' })).status, 403);
    assert.equal((await c.call('PUT', '/api/branding', { name: 'Ours' })).data.name, 'Ours');
  } finally { await srv.stop(); }
});

test('public links share a note or folder, read-only, only with a domain-based public URL', async () => {
  const dir = tmp();
  const base = { TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') };
  // An IP address isn't good enough.
  let srv = await startServer({ ...base, TICKMARK_PUBLIC_URL: 'http://192.168.1.5:8087' });
  let c = client(srv.base);
  try {
    await c.call('POST', '/api/file', { path: 'Plan.md', content: '# Plan\n- [ ] Ship #task ^tabc1234\nSee [[Ideas]].\n' });
    await c.call('POST', '/api/file', { path: 'Trip/Packing.md', content: 'Socks, see [[Route]]\n' });
    await c.call('POST', '/api/file', { path: 'Trip/Notes/Route.md', content: 'North <script>alert(1)</script>\n' });
    await c.call('POST', '/api/file', { path: 'Private.md', content: 'secret\n' });
    assert.match((await c.call('GET', '/api/shares')).data.blocker, /local address/);
    assert.equal((await c.call('POST', '/api/shares', { path: 'Plan.md' })).status, 400);
  } finally { await srv.stop(); }

  srv = await startServer({ ...base, TICKMARK_PUBLIC_URL: 'https://notes.example.com/' , TICKMARK_USER: 'me', TICKMARK_PASS: 'pw' });
  c = client(srv.base);
  const auth = { Authorization: 'Basic ' + Buffer.from('me:pw').toString('base64') };
  const call = (m, u, body) => fetch(srv.base + u, { method: m, headers: { ...auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
  const anon = (u) => fetch(srv.base + u).then(async (r) => ({ status: r.status, headers: r.headers, data: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
  try {
    const note = (await call('POST', '/api/shares', { path: 'Plan.md' })).data;
    assert.equal(note.kind, 'note');
    assert.match(note.url, /^https:\/\/notes\.example\.com\/s\/[\w-]{22}$/);
    // The public page loads its scripts and styles without the password; the app and its data still need it.
    for (const u of ['/share.js', '/style.css', '/vendor/marked.esm.js']) assert.equal((await anon(u)).status, 200, u);
    for (const u of ['/', '/index.html', '/api/tree']) assert.equal((await anon(u)).status, 401, u);
    assert.equal((await call('POST', '/api/shares', { path: 'Plan.md' })).data.token, note.token, 'sharing again gives the same link');
    const folder = (await call('POST', '/api/shares', { path: 'Trip' })).data;
    assert.equal(folder.kind, 'folder');

    // Anyone can read them, even with Basic auth on everything else.
    assert.equal((await anon('/api/tree')).status, 401);
    const page = await anon(`/s/${note.token}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(page.data, /share\.js/);
    const n = (await anon(`/api/public/${note.token}`)).data;
    assert.deepEqual([n.kind, n.name, n.content], ['note', 'Plan', '# Plan\n- [ ] Ship #task ^tabc1234\nSee [[Ideas]].\n']);
    const f = (await anon(`/api/public/${folder.token}`)).data;
    assert.deepEqual([f.kind, f.name, f.files], ['folder', 'Trip', ['Notes/Route.md', 'Packing.md']]);
    assert.equal((await anon(`/api/public/${folder.token}?path=Notes%2FRoute.md`)).data.content, 'North <script>alert(1)</script>\n');
    for (const bad of ['../Private.md', 'Notes/../../Private.md', '%2e%2e/Private.md', 'Private.md']) {
      assert.equal((await anon(`/api/public/${folder.token}?path=${encodeURIComponent(bad)}`)).status, 404, bad);
    }
    assert.equal((await anon('/api/public/nope')).status, 404);

    // Links follow renames and stop when the note goes to the trash or sharing stops.
    await call('POST', '/api/rename', { from: 'Trip', to: 'Travel' });
    assert.equal((await anon(`/api/public/${folder.token}`)).data.name, 'Travel');
    const list = (await call('GET', '/api/shares')).data.shares;
    assert.deepEqual(list.map((x) => x.path), ['Plan.md', 'Travel']);
    assert.equal(list[0].owner, undefined, 'owner is not exposed');
    await call('DELETE', '/api/file?path=Plan.md');
    assert.equal((await anon(`/api/public/${note.token}`)).status, 404);
    await call('DELETE', `/api/shares?token=${folder.token}`);
    assert.equal((await anon(`/api/public/${folder.token}`)).status, 404);
    assert.deepEqual((await call('GET', '/api/shares')).data.shares, []);
  } finally { await srv.stop(); }
});

test('note history: versions, differences and restore (git)', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_HISTORY_DELAY_MS: '100' });
  const c = client(srv.base);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await c.call('POST', '/api/file', { path: 'Diary.md', content: 'one\ntwo\nthree\n' });
    // Wait for the first version to be saved (100 ms after the write, slower on a busy CI machine);
    // otherwise both edits land in one version.
    for (let i = 0; i < 50 && !(await c.call('GET', '/api/history?path=Diary.md')).data.versions?.length; i++) await wait(100);
    await c.call('PUT', '/api/file?path=Diary.md', { content: 'one\n2\nthree\nfour\n' });
    fs.mkdirSync(path.join(dir, 'vault', '.trash'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'vault', '.trash', 'Old.md'), 'trashed');
    let h = (await c.call('GET', '/api/history?path=Diary.md')).data; // commits pending changes first
    assert.equal(h.available, true);
    assert.equal(h.versions.length, 2);
    const first = h.versions[1].hash;
    const v = (await c.call('GET', `/api/history/version?path=Diary.md&hash=${first}`)).data;
    assert.equal(v.content, 'one\ntwo\nthree\n');
    assert.deepEqual(v.diff.map((d) => d.type + d.line), [' one', '-two', '+2', ' three', '+four', ' ']);
    // History follows a rename.
    await c.call('POST', '/api/rename', { from: 'Diary.md', to: 'Journal/Diary 2026.md' });
    h = (await c.call('GET', '/api/history?path=Journal%2FDiary%202026.md')).data;
    assert.equal(h.versions.length, 3);
    assert.equal((await c.call('GET', `/api/history/version?path=Journal%2FDiary%202026.md&hash=${first}`)).data.content, 'one\ntwo\nthree\n');
    // Restore brings the old text back (and is itself a new version).
    const r = await c.call('POST', '/api/history/restore', { path: 'Journal/Diary 2026.md', hash: first });
    assert.equal(r.status, 200);
    assert.equal(fs.readFileSync(path.join(dir, 'vault', 'Journal', 'Diary 2026.md'), 'utf8'), 'one\ntwo\nthree\n');
    assert.equal((await c.call('GET', '/api/history?path=Journal%2FDiary%202026.md')).data.versions.length, 4);
    // Only notes are kept: nothing from .trash, and the vault itself has no .git.
    const files = execFileSync('git', [`--git-dir=${path.join(dir, 'data', 'history.git')}`, 'ls-files'], { cwd: path.join(dir, 'vault') }).toString();
    assert.equal(files.trim(), 'Journal/Diary 2026.md');
    assert.equal(fs.existsSync(path.join(dir, 'vault', '.git')), false);
    assert.equal((await c.call('GET', `/api/history/version?path=Journal%2FDiary%202026.md&hash=nothex`)).status, 400);
  } finally { await srv.stop(); }
});

/** Read server-sent events until `want` matches one (or time runs out). */
function listenSSE(url) {
  const ctl = new AbortController();
  const events = [];
  const done = fetch(url, { signal: ctl.signal }).then(async (r) => {
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk);
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1];
        if (ev) events.push({ ev, data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] || 'null') });
      }
    }
  }).catch(() => {});
  const until = async (pred, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const e = events.find(pred); if (e) return e; await new Promise((r) => setTimeout(r, 30)); } return null; };
  return { events, until, close: () => { ctl.abort(); return done; } };
}

test('live collaboration: presence, gated by sign-in or a public link, and live public pages', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  const c = client(srv.base);
  const listen = (url) => listenSSE(srv.base + url);
  try {
    await c.call('POST', '/api/file', { path: 'Shared.md', content: 'hello\n' });
    await c.call('POST', '/api/file', { path: 'Private.md', content: 'mine\n' });
    // Single-user mode: only notes with a public link are collaborative.
    assert.deepEqual((await c.call('POST', '/api/presence', { id: 'tab1', path: 'Private.md', line: 0 })).data, { allowed: false });
    const share = (await c.call('POST', '/api/shares', { path: 'Shared.md' })).data;
    const a = listen('/api/events?pid=tab1');
    assert.deepEqual((await c.call('POST', '/api/presence', { id: 'tab1', path: 'Shared.md', line: 3 })).data, { allowed: true });
    const p = await a.until((e) => e.ev === 'presence' && e.data.people.some((x) => x.id === 'tab1'));
    assert.equal(p.data.people.find((x) => x.id === 'tab1').line, 3);
    // A public visitor counts as a viewer, and their page hears about changes.
    const v = listen(`/api/public/${share.token}/events`);
    assert.ok(await a.until((e) => e.ev === 'presence' && e.data.publicViewers['Shared.md'] === 1), 'editors see the visitor');
    await c.call('PUT', '/api/file?path=Shared.md', { content: 'hello again\n' });
    assert.ok(await v.until((e) => e.ev === 'change'), 'the public page is told to reload');
    assert.equal((await fetch(`${srv.base}/api/public/nope/events`)).status, 404);
    await v.close();
    assert.ok(await a.until((e) => e.ev === 'presence' && !e.data.publicViewers['Shared.md']), 'visitor gone');
    // Closing the tab's stream drops its presence.
    const b = listen('/api/events?pid=tab2');
    await a.close();
    assert.ok(await b.until((e) => e.ev === 'presence' && !e.data.people.some((x) => x.id === 'tab1')));
    await b.close();
  } finally { await srv.stop(); }
});

test('trash: list, restore to where it was, delete forever', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const { call } = client(srv.base);
  try {
    await call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n' });
    await call('POST', '/api/file', { path: 'Old.md', content: 'x' });
    await call('DELETE', '/api/file?path=Work/Plan.md');
    await call('DELETE', '/api/file?path=Old.md');
    let list = (await call('GET', '/api/trash')).data;
    assert.deepEqual(list.map((t) => t.path).sort(), ['Old.md', 'Work/Plan.md']);
    const plan = list.find((t) => t.path === 'Work/Plan.md');
    await call('POST', '/api/file', { path: 'Work/Plan.md', content: 'a new one' });
    assert.equal((await call('POST', '/api/trash/restore', { name: plan.name })).data.path, 'Work/Plan 2.md', 'taken name: restored beside it');
    assert.equal((await call('GET', '/api/file?path=Work/Plan 2.md')).data.content, '# Plan\n');
    assert.equal((await call('POST', '/api/trash/restore', { name: '../data' })).status, 400, 'nothing outside .trash');
    assert.equal((await call('DELETE', '/api/trash?name=all')).data.deleted, 1);
    assert.deepEqual((await call('GET', '/api/trash')).data, []);
    assert.match((await call('GET', '/api/version')).data.build, /^[0-9a-f]{12}$/);
  } finally { await srv.stop(); }
});

test('public links can let people with the link edit the shared note, and only that', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  const { call } = client(srv.base);
  const anon = client(srv.base).call;
  try {
    await call('POST', '/api/file', { path: 'Shared.md', content: '# Shared\n- [ ] One\n' });
    const sh = (await call('POST', '/api/shares', { path: 'Shared.md' })).data;
    assert.equal(sh.edit, undefined);
    assert.equal((await anon('PUT', `/api/public/${sh.token}`, { content: 'hacked' })).status, 403, 'read-only by default');
    assert.equal((await call('PUT', '/api/shares', { token: sh.token, edit: true })).data.edit, true);
    assert.equal((await anon('GET', `/api/public/${sh.token}`)).data.edit, true);
    // Meanwhile the owner changes another line: the public edit merges with it.
    await call('PUT', '/api/file?path=Shared.md', { content: '# Shared\n- [ ] One\nOwner line\n' });
    const r = (await anon('PUT', `/api/public/${sh.token}`, { content: '# Shared\n- [x] One\n', baseContent: '# Shared\n- [ ] One\n' })).data;
    assert.equal(r.content, '# Shared\n- [x] One\nOwner line\n');
    assert.equal((await call('GET', '/api/file?path=Shared.md')).data.content, '# Shared\n- [x] One\nOwner line\n');
    await call('PUT', '/api/shares', { token: sh.token, edit: false });
    assert.equal((await anon('PUT', `/api/public/${sh.token}`, { content: 'x' })).status, 403, 'read-only again');
  } finally { await srv.stop(); }
});

test('About and sync history', async (t) => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const c = client(srv.base);
  try {
    await t.test('About lists versions and what is available', async () => {
      const r = await c.call('GET', '/api/about');
      assert.equal(r.status, 200);
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      assert.equal(r.data.version, pkg.version);
      assert.match(r.data.build, /^[0-9a-f]{12}$/);
      assert.equal(r.data.mode, 'single');
      assert.equal(typeof r.data.notes, 'number');
      // Check now: with the check off (as in every test), GitHub isn't asked and About says so.
      const u = await c.call('POST', '/api/about/update-check', {});
      assert.equal(u.status, 200);
      assert.equal(u.data.enabled, false);
    });
    await t.test('sync history is per account and unknown accounts are refused', async () => {
      assert.equal((await c.call('GET', '/api/sync/history?account=nope')).status, 404);
      const cfg = await c.call('PUT', '/api/config', { accounts: [{ name: 'Down', url: 'http://127.0.0.1:9/', username: 'u', password: 'p', calendarUrl: 'http://127.0.0.1:9/cal/', itemTags: 'task' }] });
      const id = cfg.data.accounts[0].id;
      await c.call('POST', '/api/sync', {});
      const h = await c.call('GET', `/api/sync/history?account=${id}`);
      assert.equal(h.status, 200);
      assert.ok(h.data.length >= 1);
      assert.equal(h.data[0].ok, false, 'an unreachable server is recorded as a failed sync');
      assert.ok(h.data[0].error);
    });
  } finally { await srv.stop(); }
});

test('live collaboration: people editing through an editable link show their caret, and see others', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  const { call } = client(srv.base);
  const anon = client(srv.base).call;
  try {
    await call('POST', '/api/file', { path: 'Shared.md', content: 'one\ntwo\n' });
    const sh = (await call('POST', '/api/shares', { path: 'Shared.md' })).data;
    assert.equal((await anon('POST', `/api/public/${sh.token}/presence`, { id: 'g1', line: 0, col: 0 })).status, 403, 'read-only links have no caret');
    await call('PUT', '/api/shares', { token: sh.token, edit: true });
    const app = listenSSE(srv.base + '/api/events?pid=tab1');
    const guest = listenSSE(`${srv.base}/api/public/${sh.token}/events?pid=g1`);
    await call('POST', '/api/presence', { id: 'tab1', path: 'Shared.md', line: 0, col: 2 });
    assert.equal((await anon('POST', `/api/public/${sh.token}/presence`, { id: 'g1', line: 1, col: 1 })).status, 200);
    const seen = await app.until((e) => e.ev === 'presence' && e.data.people.some((p) => p.id === 'g-g1' && p.line === 1));
    assert.ok(seen, 'the app sees the guest caret');
    assert.equal(seen.data.people.find((p) => p.id === 'g-g1').name, 'Guest');
    assert.ok(!seen.data.publicViewers['Shared.md'], 'an editing guest is not also counted as a viewer');
    const g = await guest.until((e) => e.ev === 'presence' && e.data.people.some((p) => p.id === 'tab1' && p.col === 2));
    assert.ok(g, 'the guest sees the app caret');
    assert.equal(g.data.publicViewers, undefined, 'nothing else of the instance');
    await guest.close();
    assert.ok(await app.until((e) => e.ev === 'presence' && !e.data.people.some((p) => p.id === 'g-g1')), 'guest gone with its page');
    await app.close();
  } finally { await srv.stop(); }
});

/** A raw request, for headers fetch won't let a test set (Host, Origin). */
function raw(base, method, url, { headers = {}, body } = {}) {
  const u = new URL(base + url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => { let data; try { data = JSON.parse(t); } catch { data = t; } resolve({ status: res.statusCode, data, headers: res.headers }); });
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('forged requests: other sites cannot post forms or text, or send requests from their pages', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  try {
    const body = JSON.stringify({ name: 'evil', password: 'evilevil1' });
    // A form or "simple" request from another site: not JSON, so refused (and no admin is created).
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      assert.equal((await raw(srv.base, 'POST', '/api/setup/admin', { headers: { 'Content-Type': type }, body })).status, 415, type);
    }
    // JSON from another site's page carries its Origin.
    const cross = await raw(srv.base, 'POST', '/api/setup/admin', { headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body });
    assert.equal(cross.status, 403);
    assert.equal((await raw(srv.base, 'PUT', '/api/file?path=A.md', { headers: { 'Content-Type': 'application/json', Origin: 'null' }, body: '{"content":"x"}' })).status, 403);
    assert.equal((await client(srv.base).call('GET', '/api/auth/me')).data.mode, 'single', 'still single-user: nobody took over');
    // Its own page (same Origin as Host) works.
    const own = srv.base.replace('http://', '');
    assert.equal((await raw(srv.base, 'POST', '/api/file', { headers: { 'Content-Type': 'application/json', Origin: srv.base, Host: own }, body: '{"path":"A.md","content":"x"}' })).status, 200);
    // DNS rebinding: with no sign-in at all, a name it wasn't given is refused; addresses and local names work.
    assert.equal((await raw(srv.base, 'GET', '/api/tree', { headers: { Host: 'rebind.evil.example' } })).status, 421);
    for (const h of ['192.168.1.20:8087', 'notes.lan', 'nas', '[::1]:8087', 'box.tail1234.ts.net']) assert.equal((await raw(srv.base, 'GET', '/api/tree', { headers: { Host: h } })).status, 200, h);
    // The app page forbids scripts from anywhere else and framing.
    const page = await raw(srv.base, 'GET', '/');
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  } finally { await srv.stop(); }
});

test('with several users, only admins can point CalDAV inside the network', async () => {
  const dir = tmp();
  const data = path.join(dir, 'data');
  addUser(data, 'alex', 'alex password', '--admin');
  addUser(data, 'bob', 'bobs password');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: path.join(dir, 'vault') });
  try {
    const bob = client(srv.base), alex = client(srv.base);
    await bob.call('POST', '/api/auth/login', { username: 'bob', password: 'bobs password' });
    await alex.call('POST', '/api/auth/login', { username: 'alex', password: 'alex password' });
    const b = await bob.call('POST', '/api/caldav/discover', { url: 'http://127.0.0.1:1/dav/' });
    assert.equal(b.status, 403);
    assert.match(b.data.error, /inside the network/);
    assert.equal((await bob.call('POST', '/api/caldav/calendars', { url: 'http://10.0.0.1/dav/', name: 'x' })).status, 403);
    const a = await alex.call('POST', '/api/caldav/discover', { url: 'http://127.0.0.1:1/dav/' });
    assert.equal(a.status, 502, 'an admin gets through (and here finds nothing listening)');
    for (const url of ['http://[::ffff:127.0.0.1]:1/dav/', 'http://[::ffff:7f00:1]:1/', 'http://[::127.0.0.1]:1/', 'http://[64:ff9b::7f00:1]:1/', 'http://[2002:7f00:1::]:1/']) {
      assert.equal((await bob.call('POST', '/api/caldav/discover', { url })).status, 403, url);
    }
  } finally { await srv.stop(); }
});

test("a saved CalDAV password is only sent to that account's own server", async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const seen = [];
  const dav = http.createServer((req, res) => { seen.push(req.headers.authorization || ''); res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }).end(); });
  await new Promise((r) => dav.listen(0, '127.0.0.1', r));
  const { call } = client(srv.base);
  try {
    const home = `http://127.0.0.1:${dav.address().port}/dav/`;
    const cfg = (await call('PUT', '/api/config', { accounts: [{ url: home, username: 'alex', password: 'real secret', itemTags: 'task' }] })).data;
    const id = cfg.accounts[0].id;
    // Another server: refused before anything is sent.
    const r = await call('POST', '/api/caldav/discover', { accountId: id, url: `http://localhost:${dav.address().port}/elsewhere/` });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /enter the password/);
    assert.ok(!seen.some((a) => a.includes(Buffer.from('alex:real secret').toString('base64'))), 'the password never left');
    // Its own server (another path on it): the saved password is used.
    await call('POST', '/api/caldav/discover', { accountId: id, url: home + 'other/' });
    assert.ok(seen.includes('Basic ' + Buffer.from('alex:real secret').toString('base64')));
    // A password typed in goes wherever the user points it.
    assert.notEqual((await call('POST', '/api/caldav/discover', { accountId: id, url: `http://localhost:${dav.address().port}/x/`, password: 'typed' })).status, 400);
  } finally { await srv.stop(); dav.close(); }
});

test('removing a public link, or making it read-only, ends its open live pages', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  const { call } = client(srv.base);
  const ended = (url) => new Promise((resolve) => {
    fetch(srv.base + url).then(async (r) => { for await (const _ of r.body); resolve(true); }).catch(() => resolve(true));
  });
  try {
    await call('POST', '/api/file', { path: 'Shared.md', content: 'x\n' });
    const sh = (await call('POST', '/api/shares', { path: 'Shared.md' })).data;
    await call('PUT', '/api/shares', { token: sh.token, edit: true });
    // A guest caret needs the page's live stream open.
    assert.equal((await client(srv.base).call('POST', `/api/public/${sh.token}/presence`, { id: 'nobody', line: 0 })).status, 409);
    let done = ended(`/api/public/${sh.token}/events?pid=g1`);
    await new Promise((r) => setTimeout(r, 200));
    await call('PUT', '/api/shares', { token: sh.token, edit: false });
    assert.equal(await Promise.race([done, new Promise((r) => setTimeout(() => r(false), 2000))]), true, 'made read-only: stream ended');
    done = ended(`/api/public/${sh.token}/events`);
    await new Promise((r) => setTimeout(r, 200));
    await call('DELETE', `/api/shares?token=${sh.token}`);
    assert.equal(await Promise.race([done, new Promise((r) => setTimeout(() => r(false), 2000))]), true, 'removed: stream ended');
  } finally { await srv.stop(); }
});

test("admins see everyone's public links by user, and can stop any of them", async () => {
  const dir = tmp();
  const data = path.join(dir, 'data');
  addUser(data, 'alex', 'alex password', '--admin');
  addUser(data, 'bob', 'bobs password');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  try {
    const bob = client(srv.base), alex = client(srv.base);
    await bob.call('POST', '/api/auth/login', { username: 'bob', password: 'bobs password' });
    await alex.call('POST', '/api/auth/login', { username: 'alex', password: 'alex password' });
    await bob.call('POST', '/api/file', { path: 'Bob.md', content: 'b\n' });
    await alex.call('POST', '/api/file', { path: 'Alex.md', content: 'a\n' });
    const bs = (await bob.call('POST', '/api/shares', { path: 'Bob.md' })).data;
    await alex.call('POST', '/api/shares', { path: 'Alex.md' });
    assert.equal((await bob.call('GET', '/api/shares/all')).status, 403, 'not for regular users');
    assert.equal((await bob.call('DELETE', `/api/shares/all?token=${bs.token}`)).status, 403);
    const all = (await alex.call('GET', '/api/shares/all')).data;
    assert.deepEqual(all.users.map((g) => [g.owner, g.shares.map((s) => s.path)]), [['alex', ['Alex.md']], ['bob', ['Bob.md']]]);
    assert.match(all.users[1].shares[0].url, /^https:\/\/notes\.example\.com\/s\//);
    assert.equal(all.users[1].shares[0].owner, undefined, 'owner is the group, not repeated');
    assert.equal((await alex.call('DELETE', `/api/shares/all?token=${bs.token}`)).data.ok, true);
    assert.deepEqual((await bob.call('GET', '/api/shares')).data.shares, [], "bob's link is gone");
    assert.equal((await alex.call('GET', `/api/public/${bs.token}`)).status, 404);
  } finally { await srv.stop(); }
});

test('every checklist item across notes, with its state (for About)', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const { call } = client(srv.base);
  try {
    await call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n- [ ] Write #task 📅 2026-01-02\n- [/] Draft\n- [x] Done thing\n- [-] Dropped\nplain line\n' });
    await call('POST', '/api/file', { path: 'Home.md', content: '* [ ] Milk\n' });
    await call('POST', '/api/file', { path: 'Templates/Day.md', content: '- [ ] Template item\n' });
    const all = (await call('GET', '/api/tasks/all')).data;
    assert.deepEqual(all.map((t) => [t.path, t.line, t.state, t.title]), [
      ['Home.md', 0, 'todo', 'Milk'],
      ['Work/Plan.md', 1, 'todo', 'Write'], ['Work/Plan.md', 2, 'doing', 'Draft'],
      ['Work/Plan.md', 3, 'done', 'Done thing'], ['Work/Plan.md', 4, 'cancelled', 'Dropped'],
    ]);
    const w = all.find((t) => t.title === 'Write');
    assert.equal(w.due, '2026-01-02');
    assert.equal(w.synced, false, 'no CalDAV account, so nothing syncs');
  } finally { await srv.stop(); }
});

test('the overdue count: open dated items due before the browser\'s today', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const { call } = client(srv.base);
  try {
    await call('POST', '/api/file', { path: 'Plan.md', content: '- [ ] Late 📅 2026-01-02\n- [/] Late too 📅 2026-01-03 09:00\n- [x] Done late 📅 2026-01-01\n- [-] Dropped 📅 2026-01-01\n- [ ] Today 📅 2026-01-05 08:00\n- [ ] Undated\n' });
    await call('POST', '/api/file', { path: 'Templates/Day.md', content: '- [ ] Template 📅 2026-01-01\n' });
    assert.deepEqual((await call('GET', '/api/tasks/overdue?today=2026-01-05')).data, { overdue: 2 });
    assert.deepEqual((await call('GET', '/api/tasks/overdue?today=2026-01-06')).data, { overdue: 3 });
    // The same number the full list gives (what the Calendar link counted before).
    const all = (await call('GET', '/api/tasks/all')).data;
    assert.equal(all.filter((t) => t.due && t.due.slice(0, 10) < '2026-01-06' && (t.state === 'todo' || t.state === 'doing')).length, 3);
    assert.equal((await call('GET', '/api/tasks/overdue?today=nonsense')).status, 200, 'a bad date falls back to the server\'s');
  } finally { await srv.stop(); }
});

test('the app\'s files go out compressed when the browser accepts it; API answers never do', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const zlib = await import('node:zlib');
  try {
    for (const [file, mark] of [['/app.js', 'initHabits'], ['/style.css', '.hb-cell'], ['/', '<html'], ['/vendor/marked.esm.js', 'marked'], ['/shared/tasks.js', 'export']]) {
      for (const enc of ['br', 'gzip']) {
        const r = await fetch(srv.base + file, { headers: { 'Accept-Encoding': enc } });
        assert.equal(r.headers.get('content-encoding'), enc, `${file} as ${enc}`);
        assert.match(r.headers.get('vary') || '', /Accept-Encoding/);
        const raw = Buffer.from(await r.arrayBuffer()); // fetch leaves it compressed only when it can't decode; node decodes br and gzip
        assert.ok(raw.toString('utf8').includes(mark) || (enc === 'br' ? zlib.brotliDecompressSync(raw) : zlib.gunzipSync(raw)).toString().includes(mark), file);
      }
      const plain = await new Promise((resolve, reject) => http.get(srv.base + file, (res) => { const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => resolve({ h: res.headers, body: Buffer.concat(b).toString() })); }).on('error', reject));
      assert.equal(plain.h['content-encoding'], undefined, `${file} plain when not asked`);
      assert.ok(plain.body.includes(mark));
      assert.equal(+plain.h['content-length'], Buffer.byteLength(plain.body));
    }
    const api = await fetch(srv.base + '/api/tree', { headers: { 'Accept-Encoding': 'br, gzip' } });
    assert.equal(api.headers.get('content-encoding'), null, 'API answers are never compressed');
    const png = await fetch(srv.base + '/icon-192.png', { headers: { 'Accept-Encoding': 'br, gzip' } });
    if (png.status === 200) assert.equal(png.headers.get('content-encoding'), null, 'images as they are');
  } finally { await srv.stop(); }
});

test('theme and editor preferences are saved with the user\'s settings', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const c = client(srv.base);
  try {
    let r = await c.call('PUT', '/api/config', { prefs: { theme: 'dracula', vim: true } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.prefs, { theme: 'dracula', vim: true });
    r = await c.call('PUT', '/api/config', { prefs: { lineNumbers: true, zen: 'yes', junk: 1 } });
    assert.deepEqual(r.data.prefs, { theme: 'dracula', vim: true, lineNumbers: true, zen: false }, 'merged; odd values dropped');
    assert.equal((await c.call('PUT', '/api/config', { prefs: { theme: '"><x' } })).status, 400);
    r = await c.call('PUT', '/api/config', { prefs: { themes: { dark: 'nord', odd: 1 } } });
    assert.deepEqual(r.data.prefs.themes, { light: 'light', dark: 'nord' });
    r = await c.call('PUT', '/api/config', { prefs: { themes: { light: 'sepia' } } });
    assert.deepEqual(r.data.prefs.themes, { light: 'sepia', dark: 'nord' }, 'one side at a time');
    for (const themes of [null, [], 'dark', { light: '"><x' }]) assert.equal((await c.call('PUT', '/api/config', { prefs: { themes } })).status, 400);
    assert.deepEqual((await c.call('GET', '/api/config')).data.prefs.theme, 'dracula');
  } finally { await srv.stop(); }
});

test('start page: saved as a pref, checked, and follows its note when renamed', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const c = client(srv.base);
  try {
    for (const home of ['none', 'calendar', 'habits', 'last', 'note:Work/Plan.md']) {
      const r = await c.call('PUT', '/api/config', { prefs: { home } });
      assert.equal(r.status, 200, home);
      assert.equal(r.data.prefs.home, home);
    }
    for (const home of ['somewhere', 'note:', 'note:../x.md', 'note:a//b.md', 'note:a\nb.md']) {
      assert.equal((await c.call('PUT', '/api/config', { prefs: { home } })).status, 400, home);
    }
    await c.call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n' });
    await c.call('POST', '/api/rename', { from: 'Work', to: 'Jobs' });
    assert.equal((await c.call('GET', '/api/config')).data.prefs.home, 'note:Jobs/Plan.md', 'folder move');
    await c.call('POST', '/api/rename', { from: 'Jobs/Plan.md', to: 'Plan 2027.md' });
    assert.equal((await c.call('GET', '/api/config')).data.prefs.home, 'note:Plan 2027.md', 'note rename');
    await c.call('POST', '/api/file', { path: 'Other.md', content: 'x\n' });
    await c.call('POST', '/api/rename', { from: 'Other.md', to: 'Else.md' });
    assert.equal((await c.call('GET', '/api/config')).data.prefs.home, 'note:Plan 2027.md', 'other renames leave it');
  } finally { await srv.stop(); }
});

test('start page per device: homes keyed by device id, checked, capped, and follow renames', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const c = client(srv.base);
  try {
    let r = await c.call('PUT', '/api/config', { prefs: { homes: { phone1234: 'habits', desk5678: 'note:Work/Plan.md' } } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.prefs.homes, { phone1234: 'habits', desk5678: 'note:Work/Plan.md' });
    r = await c.call('PUT', '/api/config', { prefs: { homes: { phone1234: 'calendar' } } });
    assert.deepEqual(r.data.prefs.homes, { desk5678: 'note:Work/Plan.md', phone1234: 'calendar' }, 'merged per device');
    r = await c.call('PUT', '/api/config', { prefs: { homes: { phone1234: null } } });
    assert.deepEqual(r.data.prefs.homes, { desk5678: 'note:Work/Plan.md' }, 'null forgets a device');
    for (const homes of [{ 'Bad Id!': 'last' }, { short: 'last' }, { okdevice1: 'somewhere' }, { okdevice1: 'note:../x.md' }, ['x']]) {
      assert.equal((await c.call('PUT', '/api/config', { prefs: { homes } })).status, 400, JSON.stringify(homes));
    }
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`device${String(i).padStart(3, '0')}`, 'last']));
    r = await c.call('PUT', '/api/config', { prefs: { homes: many } });
    assert.equal(Object.keys(r.data.prefs.homes).length, 30, 'only the newest 30 devices kept');
    assert.ok(r.data.prefs.homes.device039 && !r.data.prefs.homes.desk5678);
    await c.call('PUT', '/api/config', { prefs: { homes: { desk5678: 'note:Work/Plan.md', phone1234: 'note:Other.md' } } });
    await c.call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n' });
    await c.call('POST', '/api/rename', { from: 'Work', to: 'Jobs' });
    const homes = (await c.call('GET', '/api/config')).data.prefs.homes;
    assert.equal(homes.desk5678, 'note:Jobs/Plan.md', 'the device whose note moved follows it');
    assert.equal(homes.phone1234, 'note:Other.md', 'other devices are left alone');
  } finally { await srv.stop(); }
});

test('pinned notes and folders: checked, de-duplicated, and follow renames', async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const c = client(srv.base);
  try {
    let r = await c.call('PUT', '/api/config', { prefs: { pinned: ['Inbox.md', 'Work/', 'inbox.md', 'Work/Plan.md'] } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.prefs.pinned, ['Inbox.md', 'Work/', 'Work/Plan.md'], 'duplicates (case ignored) dropped');
    for (const pinned of ['Inbox.md', ['../x.md'], ['Notes'], [''], ['a//b.md'], Array(201).fill('x.md')]) {
      assert.equal((await c.call('PUT', '/api/config', { prefs: { pinned } })).status, 400, JSON.stringify(pinned).slice(0, 60));
    }
    await c.call('POST', '/api/file', { path: 'Inbox.md', content: '# Inbox\n' });
    await c.call('POST', '/api/file', { path: 'Work/Plan.md', content: '# Plan\n' });
    await c.call('POST', '/api/rename', { from: 'Work', to: 'Jobs' });
    assert.deepEqual((await c.call('GET', '/api/config')).data.prefs.pinned, ['Inbox.md', 'Jobs/', 'Jobs/Plan.md'], 'a pinned folder and the notes in it follow');
    await c.call('POST', '/api/rename', { from: 'Inbox.md', to: 'Jobs/In.md' });
    assert.deepEqual((await c.call('GET', '/api/config')).data.prefs.pinned, ['Jobs/In.md', 'Jobs/', 'Jobs/Plan.md'], 'a pinned note follows');
  } finally { await srv.stop(); }
});

test('demo mode: a private sandbox per visitor, CalDAV and server settings off', async () => {
  const dir = tmp();
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  fs.writeFileSync(path.join(seed, 'Welcome.md'), '# Hi\n');
  const data = path.join(dir, 'data'), vault = path.join(dir, 'vault');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: vault, TICKMARK_DEMO: 'true', TICKMARK_DEMO_SEED: seed, TICKMARK_DEMO_MAX_MB: '1', TICKMARK_DEMO_MAX_SESSIONS: '2' });
  const a = client(srv.base), b = client(srv.base);
  try {
    const me = await a.call('GET', '/api/auth/me');
    assert.equal(me.data.demo.idleMinutes, 60);
    assert.ok(a.jar.get('tm_demo'), 'sandbox cookie set');
    assert.equal((await a.call('GET', '/api/file?path=Welcome.md')).data.content, '# Hi\n', 'starts from the seed');
    assert.equal((await a.call('POST', '/api/file', { path: 'Mine.md', content: 'secret' })).status, 200);
    await b.call('GET', '/api/auth/me');
    assert.notEqual(a.jar.get('tm_demo'), b.jar.get('tm_demo'));
    assert.equal((await b.call('GET', '/api/file?path=Mine.md')).status, 404, 'other visitors can\'t see it');
    assert.ok(!fs.existsSync(path.join(vault, 'Mine.md')), 'the real vault is untouched');
    // Off in the demo
    assert.equal((await a.call('PUT', '/api/config', { accounts: [{ name: 'x', url: 'https://dav.example/', calendarUrl: 'https://dav.example/c/', itemTags: 'task' }] })).status, 403);
    for (const [m, u, body] of [['POST', '/api/caldav/discover', { url: 'http://127.0.0.1/' }], ['POST', '/api/sync', {}], ['GET', '/api/shares'],
      ['PUT', '/api/branding', { name: 'x' }], ['POST', '/api/setup/admin', { username: 'x', password: 'yyyyyyyy' }], ['GET', '/api/users']]) {
      assert.equal((await a.call(m, u, body)).status, 403, `${m} ${u}`);
    }
    assert.equal((await a.call('PUT', '/api/config', { prefs: { theme: 'nord' } })).status, 200, 'prefs still save');
    // Size cap
    assert.equal((await a.call('POST', '/api/file', { path: 'Big.md', content: 'x'.repeat(1_100_000) })).status, 200);
    assert.equal((await a.call('POST', '/api/file', { path: 'More.md', content: 'y' })).status, 413);
    // Session cap: a third visitor pushes out the longest-unused sandbox (a's, used before b's last call)
    await b.call('GET', '/api/tree');
    const c3 = client(srv.base);
    await c3.call('GET', '/api/auth/me');
    const again = await a.call('GET', '/api/file?path=Mine.md');
    assert.equal(again.status, 404, 'a got a fresh sandbox');
  } finally { await srv.stop(); }
});

// ---------------------------------------------------------------- REST API
test('REST API: tokens, notes and checklist items', async (t) => {
  const dir = tmp();
  const data = path.join(dir, 'data');
  addUser(data, 'alex', 'alex password', '--admin');
  addUser(data, 'sam', 'sam password');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: path.join(dir, 'vault') });
  const alex = client(srv.base), sam = client(srv.base);
  await alex.call('POST', '/api/auth/login', { username: 'alex', password: 'alex password' });
  await sam.call('POST', '/api/auth/login', { username: 'sam', password: 'sam password' });
  const api = (token) => async (method, url, body) => {
    const r = await fetch(srv.base + url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    let a, ro;
    await t.test('tokens are made in the app and shown once', async () => {
      const r = await alex.call('POST', '/api/tokens', { name: 'Shortcuts', scope: 'write' });
      assert.equal(r.status, 200);
      assert.match(r.data.token, /^tm_[\w-]{30,}$/);
      a = api(r.data.token);
      ro = api((await alex.call('POST', '/api/tokens', { name: 'Dashboard', scope: 'read' })).data.token);
      const list = (await alex.call('GET', '/api/tokens')).data;
      assert.deepEqual(list.map((x) => x.name), ['Shortcuts', 'Dashboard']);
      assert.ok(list.every((x) => !x.token && !x.hash), 'secrets never listed');
      assert.equal((await sam.call('GET', '/api/tokens')).data.length, 0, "each user's own");
    });

    await t.test('without a valid token or session: 401', async () => {
      assert.equal((await fetch(srv.base + '/api/v1/notes')).status, 401);
      assert.equal((await api('tm_' + 'x'.repeat(32))('GET', '/api/v1/notes')).status, 401);
      assert.equal((await alex.call('GET', '/api/v1')).status, 200, 'the app session works too');
    });

    await t.test('notes: write, append under a heading, read, list', async () => {
      assert.equal((await a('PUT', '/api/v1/note?path=Work/Plan', { content: '# Plan\n\n## Today\n- [ ] Call Jo\n' })).data.created, true);
      await a('POST', '/api/v1/note/append?path=Work/Plan.md', { text: 'Notes from the call', heading: 'Log' });
      const r = await a('GET', '/api/v1/note?path=Work/Plan.md');
      assert.equal(r.data.content, '# Plan\n\n## Today\n- [ ] Call Jo\n\n## Log\nNotes from the call\n');
      assert.deepEqual((await a('GET', '/api/v1/notes?folder=Work')).data.map((n) => n.path), ['Work/Plan.md']);
      assert.equal((await api((await sam.call('POST', '/api/tokens', { name: 's' })).data.token)('GET', '/api/v1/note?path=Work/Plan.md')).status, 404, "not in sam's vault");
    });

    await t.test('tasks: add, list, refuse to finish a parent early, complete, delete', async () => {
      const add = await a('POST', '/api/v1/tasks?path=Work/Plan.md', { text: 'Send the report', heading: 'Today', due: '2026-12-01', priority: 'high' });
      assert.equal(add.status, 200);
      assert.deepEqual([add.data.text, add.data.state, add.data.heading, add.data.due, add.data.priority], ['Send the report ⏫ 📅 2026-12-01', 'todo', 'Today', '2026-12-01', 'high']);
      await a('POST', '/api/v1/note/append?path=Work/Plan.md', { text: '  - [ ] Check the numbers', heading: 'Today' });
      const open = (await a('GET', '/api/v1/tasks?path=Work/Plan.md&state=todo')).data;
      assert.deepEqual(open.map((x) => x.text), ['Call Jo', 'Send the report ⏫ 📅 2026-12-01', 'Check the numbers']);
      assert.equal((await a('GET', '/api/v1/tasks?due_before=2026-12-31')).data.length, 1);
      const r = await a('PUT', '/api/v1/task?path=Work/Plan.md', { match: 'Send the report', state: 'done' });
      assert.equal(r.status, 409);
      assert.match(r.data.error, /Finish its 1 sub-item first/);
      await a('PUT', '/api/v1/task?path=Work/Plan.md', { match: 'Check the numbers', state: 'done' });
      const done = await a('PUT', '/api/v1/task?path=Work/Plan.md', { match: 'Send the report', state: 'done' });
      assert.equal(done.data.state, 'done');
      assert.equal(done.data.heading, 'Complete', 'filed like a click');
      const stale = await a('PUT', '/api/v1/task?path=Work/Plan.md', { line: 3, expect: 'Something else', state: 'doing' });
      assert.equal(stale.status, 409);
      assert.equal((await a('PUT', '/api/v1/task?path=Work/Plan.md', { match: 'Call Jo', text: 'Call Jo back' })).data.text, 'Call Jo back');
      assert.equal((await a('DELETE', '/api/v1/task?path=Work/Plan.md&match=Call%20Jo')).data.removedLines, 1);
      assert.doesNotMatch((await a('GET', '/api/v1/note?path=Work/Plan.md')).data.content, /Call Jo/);
      assert.equal((await a('GET', '/api/v1/search?q=report')).data[0].path, 'Work/Plan.md');
    });

    await t.test('tasks: a new due date re-sorts a note kept in due-date order', async () => {
      await a('PUT', '/api/v1/note?path=Sorted.md', { content: '---\nsort-tasks: due\n---\n- [ ] Alpha 📅 2026-12-10\n- [ ] Beta 📅 2026-12-20\n- [ ] Gamma\n' });
      const r = await a('PUT', '/api/v1/task?path=Sorted.md', { match: 'Beta', due: '2026-12-01' });
      assert.equal(r.status, 200);
      assert.equal(r.data.line, 3, 'the reply points at the item where it went');
      assert.equal((await a('GET', '/api/v1/note?path=Sorted.md')).data.content, '---\nsort-tasks: due\n---\n- [ ] Beta 📅 2026-12-01\n- [ ] Alpha 📅 2026-12-10\n- [ ] Gamma\n');
      await a('PUT', '/api/v1/note?path=Plain.md', { content: '- [ ] Alpha 📅 2026-12-10\n- [ ] Beta 📅 2026-12-20\n' });
      await a('PUT', '/api/v1/task?path=Plain.md', { match: 'Beta', due: '2026-12-01' });
      assert.match((await a('GET', '/api/v1/note?path=Plain.md')).data.content, /^- \[ \] Alpha/, 'a note without the setting keeps its order');
    });

    await t.test('tasks: repeat rules, notes, and setting or clearing fields', async () => {
      const add = await a('POST', '/api/v1/tasks?path=Home.md', { text: 'Water the plants #task', due: '2026-12-01', priority: 'highest', recur: 'every week on monday', notes: 'The big fern\nand the cactus' });
      assert.equal(add.status, 200);
      assert.equal(add.data.text, 'Water the plants #task 🔺 🔁 every week on Monday 📅 2026-12-01');
      assert.deepEqual([add.data.title, add.data.tags, add.data.recur, add.data.rrule, add.data.notes], ['Water the plants', ['task'], 'every week on Monday', 'FREQ=WEEKLY;BYDAY=MO', 'The big fern\nand the cactus']);
      assert.equal((await a('POST', '/api/v1/tasks?path=Home.md', { text: 'x', recur: 'now and then' })).status, 400);
      assert.equal((await a('POST', '/api/v1/tasks?path=Home.md', { text: 'Bins', recur: 'FREQ=WEEKLY;BYDAY=TH' })).data.recur, 'every week on Thursday');
      const nth = await a('POST', '/api/v1/tasks?path=Plain.md', { text: 'Lunch', recur: 'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1' });
      assert.deepEqual([nth.data.recur, nth.data.rrule], ['every month on the last Friday', 'FREQ=MONTHLY;BYDAY=-1FR']);
      // Each field changes only its own part of the line (dates far ahead, so a tick moves one step); 🔺 stays 🔺.
      let r = await a('PUT', '/api/v1/task?path=Home.md', { match: 'Water', recur: 'every 2 weeks', due: '2099-12-07' });
      assert.equal(r.data.text, 'Water the plants #task 🔺 🔁 every 2 weeks 📅 2099-12-07');
      r = await a('PUT', '/api/v1/task?path=Home.md', { match: 'Water', recur: null, priority: '', notes: 'Only the fern' });
      assert.equal(r.data.text, 'Water the plants #task 📅 2099-12-07');
      assert.equal(r.data.notes, 'Only the fern');
      assert.equal((await a('PUT', '/api/v1/task?path=Home.md', { match: 'Water', due: 'tomorrow' })).status, 400);
      for (const bad of [{ priority: '__proto__' }, { priority: 'constructor' }, { state: '__proto__' }, { state: 'toString' }, { recur: 'every '.repeat(80) }]) {
        assert.equal((await a('POST', '/api/v1/tasks?path=Home.md', { text: 'nope', ...bad })).status, 400, JSON.stringify(bad));
      }
      // Done on a repeating item moves it on to its next date, like a click.
      await a('PUT', '/api/v1/task?path=Home.md', { match: 'Water', recur: 'every week', notes: '' });
      r = await a('PUT', '/api/v1/task?path=Home.md', { match: 'Water', state: 'done' });
      assert.deepEqual([r.data.state, r.data.due, r.data.notes], ['todo', '2099-12-14', null]);
      assert.equal((await a('GET', '/api/v1/note?path=Home.md')).data.content, '- [ ] Water the plants #task 🔁 every week 📅 2099-12-14\n- [ ] Bins 🔁 every week on Thursday\n');
    });

    await t.test('a read-only token can read but not write', async () => {
      assert.equal((await ro('GET', '/api/v1/tasks')).status, 200);
      assert.equal((await ro('POST', '/api/v1/tasks?path=X.md', { text: 'nope' })).status, 403);
    });

    await t.test('deleting a token, or its user, stops it', async () => {
      const id = (await alex.call('GET', '/api/tokens')).data.find((x) => x.name === 'Dashboard').id;
      await alex.call('DELETE', `/api/tokens?id=${id}`);
      assert.equal((await ro('GET', '/api/v1/notes')).status, 401);
      const s = api((await sam.call('POST', '/api/tokens', { name: 'gone soon' })).data.token);
      assert.equal((await s('GET', '/api/v1/notes')).status, 200);
      await alex.call('DELETE', '/api/users?name=sam');
      assert.equal((await s('GET', '/api/v1/notes')).status, 401);
    });
  } finally { await srv.stop(); }
});

test('attachments: pasted files, served only to their owner and to links that use them', async () => {
  const dir = tmp();
  const data = path.join(dir, 'data');
  addUser(data, 'alex', 'alex password', '--admin');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  const c = client(srv.base);
  try {
    await c.call('POST', '/api/auth/login', { username: 'alex', password: 'alex password' });
    const png = Buffer.from('\x89PNG\r\n\x1a\nfake image').toString('base64');
    await c.call('POST', '/api/file', { path: 'Trip.md', content: '# Trip\n' });
    const a = (await c.call('POST', '/api/attachments', { name: '../My Screenshot!.png', data: png, note: 'Trip.md' })).data;
    assert.deepEqual([a.name, a.url, a.image], ['My-Screenshot.png', '/attachments/My-Screenshot.png', true]);
    assert.equal((await c.call('POST', '/api/attachments', { name: 'My Screenshot.png', data: png })).data.name, 'My-Screenshot-1.png', 'never overwrites');
    const svg = (await c.call('POST', '/api/attachments', { name: 'x.svg', data: Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64') })).data;
    const got = await fetch(srv.base + a.url, { headers: { Cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await got.arrayBuffer()).toString('base64'), png);
    const s = await fetch(srv.base + svg.url, { headers: { Cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.match(s.headers.get('content-security-policy'), /sandbox/, 'an SVG opened on its own runs nothing');
    assert.equal((await fetch(srv.base + a.url)).status, 401, 'signed out: no');
    assert.equal((await fetch(srv.base + '/attachments/..%2Fdata%2Fusers.json', { headers: { Cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } })).status, 404);

    await c.call('PUT', '/api/file?path=Trip.md', { content: `# Trip\n![map](${a.url})\n` });
    let list = (await c.call('GET', '/api/attachments')).data;
    assert.deepEqual(list.find((x) => x.name === a.name).usedIn, ['Trip.md']);
    assert.deepEqual(list.find((x) => x.name === 'My-Screenshot-1.png').usedIn, []);
    assert.equal((await c.call('GET', '/api/tree')).data.files.length, 1, 'hidden from the sidebar');

    // Renaming rewrites the links.
    const r = (await c.call('PUT', '/api/attachments', { from: a.name, to: 'route map' })).data;
    assert.deepEqual([r.name, r.notes], ['route-map.png', 1]);
    assert.equal((await c.call('GET', '/api/file?path=Trip.md')).data.content, '# Trip\n![map](/attachments/route-map.png)\n');

    // A public link serves the files its note links to, and no others.
    const share = (await c.call('POST', '/api/shares', { path: 'Trip.md' })).data;
    const tok = share.url.split('/s/')[1];
    assert.equal((await fetch(`${srv.base}/api/public/${tok}/attachments/route-map.png`)).status, 200);
    assert.equal((await fetch(`${srv.base}/api/public/${tok}/attachments/My-Screenshot-1.png`)).status, 404);
    // Linking another note's file into the shared note (as a guest with edit rights could) doesn't expose it.
    await c.call('PUT', '/api/file?path=Trip.md', { content: `# Trip\n![map](/attachments/route-map.png)\n![x](/attachments/My-Screenshot-1.png)\n` });
    assert.equal((await fetch(`${srv.base}/api/public/${tok}/attachments/My-Screenshot-1.png`)).status, 404, 'only files pasted into a shared note');
    // Renaming the note keeps its files public through the link.
    await c.call('POST', '/api/rename', { from: 'Trip.md', to: 'Trips/Trip 2027.md' });
    assert.equal((await fetch(`${srv.base}/api/public/${tok}/attachments/route-map.png`)).status, 200);

    await c.call('DELETE', '/api/attachments?name=My-Screenshot-1.png');
    list = (await c.call('GET', '/api/attachments')).data;
    assert.deepEqual(list.map((x) => x.name).sort(), ['route-map.png', 'x.svg']);
  } finally { await srv.stop(); }
});

test('hardening: password-change lockout, forwarded host, private data, paths, symlinks, about', async () => {
  const dir = tmp();
  const data = path.join(dir, 'data'), vault = path.join(dir, 'vault');
  addUser(data, 'alex', 'correct horse');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: vault });
  try {
    const c = client(srv.base);
    await c.call('POST', '/api/auth/login', { username: 'alex', password: 'correct horse' });
    assert.equal((await c.call('POST', '/api/users', { name: 'bob', password: 'bobs password' })).status, 200);
    const bob = client(srv.base);
    await bob.call('POST', '/api/auth/login', { username: 'bob', password: 'bobs password' });
    // Ten wrong current passwords lock password changes out, even with the right one.
    for (let i = 0; i < 10; i++) assert.equal((await bob.call('PUT', '/api/account/password', { current: 'nope' + i, password: 'new password 1' })).status, 403);
    assert.equal((await bob.call('PUT', '/api/account/password', { current: 'bobs password', password: 'new password 1' })).status, 429);
    // X-Forwarded-Host doesn't make another site "own" without TICKMARK_TRUST_PROXY.
    const forged = await fetch(srv.base + '/api/file', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; '), Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example' }, body: JSON.stringify({ path: 'X.md', content: '' }) });
    assert.equal(forged.status, 403);
    // Data folders are private to the server's user.
    await c.call('GET', '/api/tree'); // opens alex's workspace (and folders)
    assert.equal(fs.statSync(data).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(data, 'users', 'alex')).mode & 0o777, 0o700);
    // Odd paths are clean 400s; the vault root can't be trashed or moved.
    assert.equal((await c.call('GET', '/api/file?path=' + encodeURIComponent('A.md\0.md'))).status, 400);
    assert.equal((await c.call('DELETE', '/api/file?path=/')).status, 400);
    assert.equal((await c.call('POST', '/api/rename', { from: '/', to: 'x' })).status, 400);
    // A symlink in the vault can't lead out of it.
    fs.writeFileSync(path.join(dir, 'outside.md'), 'secret');
    fs.symlinkSync(path.join(dir, 'outside.md'), path.join(vault, 'alex', 'link.md'));
    fs.symlinkSync(dir, path.join(vault, 'alex', 'out'));
    assert.equal((await c.call('GET', '/api/file?path=link.md')).status, 400);
    assert.equal((await c.call('GET', '/api/file?path=out/outside.md')).status, 400);
    assert.equal((await c.call('PUT', '/api/file?path=link.md', { content: 'x' })).status, 400);
    assert.equal(fs.readFileSync(path.join(dir, 'outside.md'), 'utf8'), 'secret');
    // A saved CalDAV password never follows the account (or its task list or events calendar) to another server.
    const acct = (extra) => ({ accounts: [{ name: 'Home', url: 'https://dav.example.com/u/', username: 'u', calendarUrl: 'https://dav.example.com/u/tasks/', itemTags: 'task', ...extra }] });
    assert.equal((await c.call('PUT', '/api/config', acct({ password: 'pw' }))).status, 200);
    const id = (await c.call('GET', '/api/config')).data.accounts[0].id;
    assert.equal((await c.call('PUT', '/api/config', acct({ id, url: 'https://evil.example/u/' }))).status, 400);
    assert.equal((await c.call('PUT', '/api/config', acct({ id, eventsUrl: 'https://evil.example/ev/' }))).status, 400);
    assert.equal((await c.call('PUT', '/api/config', acct({ id, eventsUrl: 'https://dav.example.com/u/events/' }))).status, 200, 'same server is fine');
    // Event hrefs stay inside the events calendar, encoded tricks included.
    for (const href of ['/u/events/..%2ftasks/x.ics', '/u/events/%2e%2e/x.ics', '//evil.example/x.ics', '/u/tasks/x.ics']) {
      const r = await c.call('DELETE', `/api/calendar/events?account=${id}&href=${encodeURIComponent(href)}`);
      assert.equal(r.status, 400, href);
      assert.match(r.data.error, /Not an event/, href);
    }
    assert.equal((await c.call('PUT', '/api/config', acct({ id, url: 'https://new.example/u/', calendarUrl: 'https://new.example/u/t/', password: 'typed again' }))).status, 200);
    // The raw share page isn't served outside /s/<token>; runtime details are for admins.
    assert.equal((await c.call('GET', '/share.html')).status, 404);
    assert.ok((await c.call('GET', '/api/about')).data.node, 'admin sees the runtime');
    const about = (await bob.call('GET', '/api/about')).data;
    assert.equal(about.version !== undefined && about.node === undefined && about.os === undefined, true);
    assert.ok(about.update, 'everyone sees whether a newer version is out');
    assert.equal((await bob.call('POST', '/api/about/update-check', {})).status, 200, 'and can press Check now');
  } finally { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('add-ons (Settings → Features): off on a new setup, on for an older one, and refused by the server when off', async () => {
  const data = tmp(), vault = tmp();
  let srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: vault, TICKMARK_FEATURES: 'none' });
  try {
    const c = client(srv.base);
    const cfg = (await c.call('GET', '/api/config')).data;
    assert.deepEqual(cfg.features, { calendar: false, kanban: false, vim: false, api: false, collab: false, publicLinks: false, habits: false, outline: false, wordGoal: false, writingStats: false, dailyNote: false, mentions: false, meetingNotes: false, folderShare: false }, 'a new setup starts with every add-on off');
    assert.equal((await c.call('GET', '/api/habits')).status, 404);
    // No public URL with a domain: public links (and, without sign-in, live collaboration) can't work yet.
    assert.match(cfg.featureNeeds.publicLinks, /public URL/);
    assert.match(cfg.featureNeeds.collab, /public links/);
    assert.equal(cfg.featureNeeds.calendar, undefined, 'the others need nothing');
    const range = `from=${encodeURIComponent('2026-11-01T00:00:00Z')}&to=${encodeURIComponent('2026-12-01T00:00:00Z')}`;
    assert.equal((await c.call('GET', `/api/calendar/events?${range}`)).status, 404);
    assert.match((await c.call('GET', `/api/calendar/events?${range}`)).data.error, /switched off/);
    assert.equal((await c.call('GET', '/api/calendar/event-notes')).status, 404);
    assert.equal((await c.call('GET', '/api/v1')).status, 404);
    assert.equal((await c.call('POST', '/api/shares', { path: 'x.md' })).status, 404);
    assert.equal((await c.call('POST', '/api/presence', { id: 'tab1', path: 'x.md' })).data.allowed, false);
    // Switched on: the server answers again; unknown names are ignored.
    const on = await c.call('PUT', '/api/config', { features: { calendar: true, api: true, bogus: true } });
    assert.equal(on.data.features.calendar, true);
    assert.equal(on.data.features.bogus, undefined);
    assert.equal(on.data.features.kanban, false, 'the others are left as they were');
    assert.equal((await c.call('GET', `/api/calendar/events?${range}`)).status, 200);
    assert.equal((await c.call('GET', '/api/v1')).status, 200);
    assert.equal((await c.call('PUT', '/api/config', { features: 'all' })).status, 400);
  } finally { await srv.stop(); }

  // A setup saved before add-ons existed (no features in its config) keeps them all on.
  const old = tmp();
  fs.writeFileSync(path.join(old, 'config.json'), JSON.stringify({ accounts: [], prefs: { vim: true } }));
  srv = await startServer({ TICKMARK_DATA: old, TICKMARK_VAULT: tmp(), TICKMARK_FEATURES: 'none' });
  try {
    const f = (await client(srv.base).call('GET', '/api/config')).data.features;
    assert.ok(Object.entries(f).every(([k, v]) => v === !['habits', 'outline', 'wordGoal', 'writingStats', 'dailyNote', 'mentions', 'meetingNotes', 'folderShare'].includes(k)), 'an upgrade takes nothing away (and adds nothing new)');
  } finally { await srv.stop(); }
  // A setup that already had switches gets a newer add-on (Habits) switched off.
  const had = tmp();
  fs.writeFileSync(path.join(had, 'config.json'), JSON.stringify({ accounts: [], features: { calendar: true, kanban: false } }));
  srv = await startServer({ TICKMARK_DATA: had, TICKMARK_VAULT: tmp(), TICKMARK_FEATURES: 'none' });
  try {
    const f = (await client(srv.base).call('GET', '/api/config')).data.features;
    assert.deepEqual(Object.keys(f).filter((k) => f[k]), ['calendar']);
  } finally { await srv.stop(); }
  // Writing tools were one switch: a setup that had them on keeps each on, and they part from there.
  const wrote = tmp();
  fs.writeFileSync(path.join(wrote, 'config.json'), JSON.stringify({ accounts: [], features: { writing: true, themes: false } }));
  srv = await startServer({ TICKMARK_DATA: wrote, TICKMARK_VAULT: tmp(), TICKMARK_FEATURES: 'none' });
  try {
    const c = client(srv.base), onNow = (f) => Object.keys(f).filter((k) => f[k]);
    assert.deepEqual(onNow((await c.call('GET', '/api/config')).data.features), ['outline', 'wordGoal', 'writingStats', 'dailyNote', 'mentions']);
    assert.deepEqual(onNow((await c.call('PUT', '/api/config', { features: { writingStats: false, dailyNote: false } })).data.features), ['outline', 'wordGoal', 'mentions']);
    assert.equal((await c.call('GET', '/api/writing/stats')).status, 404);
    assert.equal((await c.call('GET', '/api/writing/mentions?path=x.md')).status, 200);
    assert.match((await c.call('GET', '/api/changelog')).data.markdown, /^# Changelog/);
  } finally { await srv.stop(); }
  // Unset, a new setup starts with Calendar and Kanban.
  srv = await startServer({ TICKMARK_DATA: tmp(), TICKMARK_VAULT: tmp(), TICKMARK_FEATURES: undefined });
  try {
    const f = (await client(srv.base).call('GET', '/api/config')).data.features;
    assert.deepEqual(Object.keys(f).filter((k) => f[k]), ['calendar', 'kanban']);
  } finally { await srv.stop(); }
  // TICKMARK_FEATURES picks what a new setup starts with.
  // With a public URL that has a domain, nothing is missing.
  srv = await startServer({ TICKMARK_DATA: tmp(), TICKMARK_VAULT: tmp(), TICKMARK_PUBLIC_URL: 'https://notes.example.com' });
  try {
    assert.deepEqual(Object.keys((await client(srv.base).call('GET', '/api/config')).data.featureNeeds), ['folderShare']); // …but a second person to share a folder with
  } finally { await srv.stop(); }
  srv = await startServer({ TICKMARK_DATA: tmp(), TICKMARK_VAULT: tmp(), TICKMARK_FEATURES: 'vim, API' });
  try {
    const f = (await client(srv.base).call('GET', '/api/config')).data.features;
    assert.deepEqual(Object.keys(f).filter((k) => f[k]), ['vim', 'api']);
  } finally { await srv.stop(); }
});

/** A small zip reader for the backup tests: { name → Buffer }, checking every CRC. */
function readZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'has an end record');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const method = buf.readUInt16LE(at + 10), crc = buf.readUInt32LE(at + 16), csize = buf.readUInt32LE(at + 20);
    const nlen = buf.readUInt16LE(at + 28), xlen = buf.readUInt16LE(at + 30), clen = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nlen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    assert.equal(zlib.crc32(data), crc, `CRC of ${name}`);
    out[name] = data;
    at += 46 + nlen + xlen + clen;
  }
  return out;
}

test('backups: your notes for everyone, the whole server for admins, symlinks never followed', async () => {
  const dir = tmp();
  const data = path.join(dir, 'data'), vault = path.join(dir, 'vault');
  addUser(data, 'alex', 'alex password', '--admin');
  addUser(data, 'sam', 'sam password');
  const outside = path.join(dir, 'outside-secret.txt');
  fs.writeFileSync(outside, 'not for the zip');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: vault });
  const alex = client(srv.base), sam = client(srv.base);
  await alex.call('POST', '/api/auth/login', { username: 'alex', password: 'alex password' });
  await sam.call('POST', '/api/auth/login', { username: 'sam', password: 'sam password' });
  const zip = async (c, url) => {
    const r = await fetch(srv.base + url, { headers: { Cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    return { status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition'), buf: Buffer.from(await r.arrayBuffer()) };
  };
  try {
    await alex.call('POST', '/api/file', { path: 'Plans/Trip.md', content: '# Trip\n- [ ] Pack ünïcode\n' });
    await sam.call('POST', '/api/file', { path: 'Sam.md', content: 'sam only' });
    assert.equal((await alex.call('PUT', '/api/config', { clientSyncMinutes: 7 })).status, 200);
    fs.writeFileSync(path.join(vault, 'alex', 'Big.md'), 'word '.repeat(20000));
    fs.symlinkSync(outside, path.join(vault, 'alex', 'Link.md'));
    fs.symlinkSync(path.dirname(outside), path.join(vault, 'alex', 'linked-folder'));

    const mine = await zip(alex, '/api/backup/notes');
    assert.equal(mine.status, 200);
    assert.equal(mine.type, 'application/zip');
    assert.match(mine.disp, /attachment; filename="tickmark-notes-alex-\d{4}-\d\d-\d\d\.zip"/);
    const files = readZip(mine.buf);
    assert.equal(files['notes/Plans/Trip.md'].toString(), '# Trip\n- [ ] Pack ünïcode\n');
    assert.equal(files['notes/Big.md'].length, 100000);
    assert.ok(mine.buf.length < 20000, 'compressed');
    assert.equal(JSON.parse(files['settings/config.json']).clientSyncMinutes, 7, 'with their settings');
    assert.equal(files['settings/index.sqlite'].subarray(0, 15).toString(), 'SQLite format 3', 'sync state and Deleted tasks, copied whole');
    assert.ok(!Object.keys(files).some((n) => /Link\.md|linked-folder|Sam\.md|-wal$|-shm$/.test(n)), Object.keys(files).join(', '));

    assert.ok(!Object.keys(readZip((await zip(sam, '/api/backup/notes')).buf)).includes('notes/Plans/Trip.md'), "only sam's own");
    assert.equal((await zip(sam, '/api/backup/server')).status, 403, 'not for non-admins');
    assert.equal((await fetch(srv.base + '/api/backup/notes')).status, 401, 'signed out');

    const all = readZip((await zip(alex, '/api/backup/server')).buf);
    const names = Object.keys(all);
    assert.ok(names.includes('vault/alex/Plans/Trip.md') && names.includes('vault/sam/Sam.md'), 'every vault');
    assert.ok(names.some((n) => n.startsWith('data/users')), 'the data folder: ' + names.join(', '));
    assert.ok(!names.some((n) => /history\.git|outside-secret|-wal$|-shm$/.test(n)), names.join(', '));
    assert.equal(all['data/users/alex/index.sqlite'].subarray(0, 15).toString(), 'SQLite format 3');
    await alex.call('POST', '/api/file', { path: 'Plans/Trip.md', content: '# Trip v2\n' });
    const hist = Object.keys(readZip((await zip(alex, '/api/backup/server?history=1')).buf));
    assert.ok(hist.some((n) => n.startsWith('data/users/alex/history.git/')) || !fs.existsSync(path.join(data, 'users', 'alex', 'history.git')), 'history when asked for');
  } finally { await srv.stop(); }
});

test('backups: one at a time per person', async () => {
  const dir = tmp();
  const data = path.join(dir, 'data'), vault = path.join(dir, 'vault');
  addUser(data, 'alex', 'alex password', '--admin');
  addUser(data, 'sam', 'sam password');
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: vault });
  const alex = client(srv.base), sam = client(srv.base);
  await alex.call('POST', '/api/auth/login', { username: 'alex', password: 'alex password' });
  await sam.call('POST', '/api/auth/login', { username: 'sam', password: 'sam password' });
  const get = (c, url) => fetch(srv.base + url, { headers: { Cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  try {
    await alex.call('POST', '/api/file', { path: 'A.md', content: 'a' });
    // Incompressible and bigger than the socket buffers, so an unread download stays in progress.
    fs.writeFileSync(path.join(vault, 'alex', 'noise.bin'), crypto.randomBytes(48 * 1024 * 1024));
    const first = await get(alex, '/api/backup/notes');
    assert.equal(first.status, 200);
    const second = await get(alex, '/api/backup/server');
    assert.equal(second.status, 429, 'not while one is being made');
    assert.match((await second.json()).error, /already being made/);
    const other = await get(sam, '/api/backup/notes');
    assert.equal(other.status, 200, 'someone else can');
    await other.arrayBuffer();
    await first.body.cancel();
    let again;
    for (let i = 0; i < 50; i++) { again = await get(alex, '/api/backup/notes'); if (again.status !== 429) break; await again.arrayBuffer(); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(again.status, 200, 'again once the first stopped');
    await again.arrayBuffer();
  } finally { await srv.stop(); }
});

test('backups are off in the demo', async () => {
  const dir = tmp();
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  fs.writeFileSync(path.join(seed, 'Welcome.md'), '# Hi\n');
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault'), TICKMARK_DEMO: 'true', TICKMARK_DEMO_SEED: seed });
  try {
    const a = client(srv.base);
    await a.call('GET', '/api/auth/me');
    assert.equal((await a.call('GET', '/api/backup/notes')).status, 403);
    assert.equal((await a.call('GET', '/api/backup/server')).status, 403);
  } finally { await srv.stop(); }
});

test('habits: checking a repeating task logs it, days can be ticked by hand, and habits can be hidden', async () => {
  const data = tmp(), vault = tmp();
  const srv = await startServer({ TICKMARK_DATA: data, TICKMARK_VAULT: vault });
  try {
    const c = client(srv.base);
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const today = day(0);
    const put = (content) => c.call('PUT', '/api/file?path=Daily.md', { content });
    assert.equal((await put(`# Daily\n- [ ] Stretch 🔁 every day 📅 ${today}\n- [ ] Once 📅 ${today}\n`)).status, 200);
    let r = (await c.call('GET', '/api/habits')).data;
    assert.equal(r.today, today);
    assert.equal(r.habits.length, 1, 'only repeating tasks are habits');
    const h = r.habits[0];
    assert.equal(h.title, 'Stretch');
    assert.equal(h.repeats, 'every day');
    assert.equal(h.since, today);
    assert.deepEqual(h.log, []);
    // Checking it in the app moves its date on by one: that's a completion.
    await put(`# Daily\n- [ ] Stretch 🔁 every day 📅 ${day(1)}\n- [ ] Once 📅 ${today}\n`);
    r = (await c.call('GET', '/api/habits')).data;
    assert.deepEqual(r.habits[0].log.map((e) => [e.occ, e.day]), [[today, today]]);
    // Moving the date further than one occurrence is a postponement, not a completion.
    await put(`# Daily\n- [ ] Stretch 🔁 every day 📅 ${day(5)}\n- [ ] Once 📅 ${today}\n`);
    assert.equal((await c.call('GET', '/api/habits')).data.habits[0].log.length, 1);
    // Ticked by hand, and unticked.
    assert.equal((await c.call('POST', '/api/habits/mark', { key: h.key, day: day(-2), done: true })).status, 200);
    assert.equal((await c.call('GET', '/api/habits')).data.habits[0].log.length, 2);
    await c.call('POST', '/api/habits/mark', { key: h.key, day: day(-2), done: false });
    assert.equal((await c.call('GET', '/api/habits')).data.habits[0].log.length, 1);
    assert.equal((await c.call('POST', '/api/habits/mark', { key: h.key, day: day(1), done: true })).status, 400, 'not in the future');
    assert.equal((await c.call('POST', '/api/habits/mark', { key: h.key, day: 'soon', done: true })).status, 400);
    // Skipped: logged first, so the tick that follows (its date moving on) isn't counted as done.
    let cur = `# Daily\n- [ ] Stretch 🔁 every day 📅 ${day(5)}\n- [ ] Once 📅 ${today}\n`;
    assert.equal((await c.call('POST', '/api/habits/skip', { key: h.key, occ: day(5) })).status, 200);
    await put(cur.replace(day(5), day(6)));
    r = (await c.call('GET', '/api/habits')).data;
    assert.deepEqual(r.habits[0].log.filter((e) => e.occ === day(5)).map((e) => e.source), ['skip']);
    // Undone (the tick never happened), and refused without a day.
    await c.call('POST', '/api/habits/skip', { key: h.key, occ: day(5), undo: true });
    assert.equal((await c.call('GET', '/api/habits')).data.habits[0].log.some((e) => e.source === 'skip'), false);
    assert.equal((await c.call('POST', '/api/habits/skip', { key: h.key })).status, 400);
    // A skipped day ticked by hand becomes a plain done day.
    await c.call('POST', '/api/habits/skip', { key: h.key, occ: day(-3) });
    await c.call('POST', '/api/habits/mark', { key: h.key, day: day(-3), done: true });
    assert.deepEqual((await c.call('GET', '/api/habits')).data.habits[0].log.filter((e) => e.occ === day(-3)).map((e) => e.source), ['manual']);
    // Only real habits, and days in reach: nothing made up fills the log.
    assert.equal((await c.call('POST', '/api/habits/mark', { key: 'made-up', day: today, done: true })).status, 400);
    assert.equal((await c.call('POST', '/api/habits/skip', { key: 'made-up', occ: today })).status, 400);
    assert.equal((await c.call('POST', '/api/habits/hide', { key: 'made-up', hidden: true })).status, 400);
    assert.equal((await c.call('POST', '/api/habits/mark', { key: h.key, day: '1990-01-01', done: true })).status, 400);
    assert.equal((await c.call('POST', '/api/habits/skip', { key: h.key, occ: '2999-01-01' })).status, 400);
    // Hidden, and back.
    await c.call('POST', '/api/habits/hide', { key: h.key, hidden: true });
    assert.equal((await c.call('GET', '/api/habits')).data.habits[0].hidden, true);
    await c.call('POST', '/api/habits/hide', { key: h.key, hidden: false });
    assert.equal((await c.call('GET', '/api/habits')).data.habits[0].hidden, false);
    // Renamed (Edit goal…, no ^id, so a new key): the log moves to the new key; never between two live habits.
    const logged = (await c.call('GET', '/api/habits')).data.habits[0].log.length;
    assert.equal((await c.call('POST', '/api/habits/rekey', { from: h.key, to: h.key })).status, 400);
    await put(`# Daily\n- [ ] Stretch well 🔁 every day 📅 ${day(6)}\n- [ ] Once 📅 ${today}\n`);
    let h2 = (await c.call('GET', '/api/habits')).data.habits[0];
    assert.notEqual(h2.key, h.key);
    assert.equal((await c.call('POST', '/api/habits/rekey', { from: h.key, to: 'made-up' })).status, 400);
    assert.equal((await c.call('POST', '/api/habits/rekey', { from: h.key, to: h2.key })).status, 200);
    h2 = (await c.call('GET', '/api/habits')).data.habits[0];
    assert.equal(h2.log.length, logged, 'the log carried over');
    assert.equal(h2.since, today);
    await put(`# Daily\n- [ ] Stretch 🔁 every day 📅 ${day(6)}\n- [ ] Stretch well 🔁 every day 📅 ${day(6)}\n`);
    assert.equal((await c.call('POST', '/api/habits/rekey', { from: h.key, to: h2.key })).status, 409, 'both still there');
    await put(`# Daily\n- [ ] Stretch 🔁 every day 📅 ${day(6)}\n- [ ] Once 📅 ${today}\n`);
    await c.call('POST', '/api/habits/rekey', { from: h2.key, to: h.key });
    // Templates aren't habits.
    await c.call('POST', '/api/file', { path: 'Templates/Routine.md', content: '- [ ] Floss 🔁 every day\n' });
    assert.equal((await c.call('GET', '/api/habits')).data.habits.length, 1);
  } finally { await srv.stop(); }
});

test("a tab's own saves: change notices name it, and the reply has the file's time", async () => {
  const dir = tmp();
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: path.join(dir, 'vault') });
  const { call } = client(srv.base);
  const send = (method, url, body, tab) => fetch(srv.base + url, { method, headers: { 'Content-Type': 'application/json', ...(tab ? { 'X-Tickmark-Tab': tab } : {}) }, body: JSON.stringify(body) }).then((r) => r.json());
  const a = listenSSE(srv.base + '/api/events?pid=p1');
  try {
    await new Promise((r) => setTimeout(r, 300));
    const made = await send('POST', '/api/file', { path: 'Mine.md', content: '- [ ] one\n' }, 'tabA');
    assert.ok(made.mtime > 0, 'POST reply has mtime');
    assert.ok(await a.until((e) => e.ev === 'file' && e.data.path === 'Mine.md' && e.data.by === 'tabA'), 'file notice names the tab');
    assert.ok(await a.until((e) => e.ev === 'tree' && e.data.by === 'tabA'), 'tree notice names the tab');
    const saved = await send('PUT', '/api/file?path=Mine.md', { content: '- [x] one\n', baseContent: '- [ ] one\n' }, 'tabA');
    const listed = (await call('GET', '/api/tree')).data.files.find((f) => f.path === 'Mine.md');
    assert.equal(saved.mtime, listed.mtime, 'PUT reply mtime matches the note list');
    // Without the header (another device, a sync, the API), no `by`.
    await send('PUT', '/api/file?path=Mine.md', { content: '- [x] one\n- [ ] two\n' });
    assert.ok(await a.until((e) => e.ev === 'file' && e.data.path === 'Mine.md' && !('by' in e.data)), 'a save without a tab id has no by');
  } finally { await a.close(); await srv.stop(); }
});

test('note list notices only for added, renamed or removed notes; versions for catching up', async () => {
  const dir = tmp();
  const vault = path.join(dir, 'vault');
  const srv = await startServer({ TICKMARK_DATA: path.join(dir, 'data'), TICKMARK_VAULT: vault });
  const { call } = client(srv.base);
  const a = listenSSE(srv.base + '/api/events?pid=p1');
  try {
    await new Promise((r) => setTimeout(r, 300));
    await call('POST', '/api/file', { path: 'A.md', content: 'one\n' });
    assert.ok(await a.until((e) => e.ev === 'tree'), 'a new note changes the list');
    const sig1 = (await call('GET', '/api/tree')).data.sig;
    assert.ok(sig1);
    a.events.length = 0;
    await call('PUT', '/api/file?path=A.md', { content: 'two\n', baseContent: 'one\n' });
    const f = await a.until((e) => e.ev === 'file' && e.data.path === 'A.md');
    assert.ok(f.data.mtime > 0 && f.data.size === 4, 'the notice carries the modified time and size');
    const listed = (await call('GET', '/api/tree')).data;
    assert.equal(listed.files.find((x) => x.path === 'A.md').mtime, f.data.mtime);
    assert.equal(listed.sig, sig1, 'same shape, same signature');
    // An edit outside Tickmark: a file notice, still no list notice.
    fs.writeFileSync(path.join(vault, 'A.md'), 'three\n');
    assert.ok(await a.until((e) => e.ev === 'file' && e.data.size === 6, 4000));
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(!a.events.some((e) => e.ev === 'tree'), 'no list notice for changed notes');
    // A note added outside Tickmark, and a rename: list notices.
    fs.writeFileSync(path.join(vault, 'B.md'), 'b\n');
    assert.ok(await a.until((e) => e.ev === 'tree', 4000), 'a note added outside changes the list');
    a.events.length = 0;
    await call('POST', '/api/rename', { from: 'B.md', to: 'C.md' });
    assert.ok(await a.until((e) => e.ev === 'tree'));
    const v = (await call('POST', '/api/versions', { paths: ['A.md', 'C.md', 'Gone.md', '../x'] })).data;
    assert.equal(v.files['A.md'].hash, (await call('GET', '/api/file?path=A.md')).data.hash);
    assert.ok(v.files['C.md'].mtime > 0);
    assert.equal(v.files['Gone.md'], null);
    assert.equal(v.files['../x'], null);
    assert.equal(v.tree, (await call('GET', '/api/tree')).data.sig);
    assert.notEqual(v.tree, sig1);
  } finally { await a.close(); await srv.stop(); }
});
