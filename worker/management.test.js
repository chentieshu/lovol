import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from './index.js';

const sqlite = process.getBuiltinModule?.('node:sqlite');
const check = sqlite ? test : test.skip;
const origin = 'https://lvovl.ai';
const admin = 'owner@example.net',
  email = 'person@example.net';
function fixture(t) {
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const migration of ['0001_init', '0002_owner'])
    db.exec(readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
  const inbox = [];
  const env = {
    ADMIN_EMAIL: admin,
    EMAIL_FROM: 'app@example.net',
    DATA_KEY: btoa('z'.repeat(32)),
    EMAIL: { send: async (msg) => inbox.push(msg) },
    DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          args: [],
          bind(...args) {
            this.args = args;
            return this;
          },
          first() {
            return stmt.get(...this.args);
          },
          all() {
            return { results: stmt.all(...this.args) };
          },
          run() {
            return { meta: stmt.run(...this.args) };
          },
          execute() {
            return sql.trim().startsWith('SELECT') ? this.all() : this.run();
          },
        };
      },
      batch(statements) {
        db.exec('BEGIN');
        try {
          const result = statements.map((s) => s.execute());
          db.exec('COMMIT');
          return result;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
    },
  };
  async function call(path, body, cookie = '', method = body ? 'POST' : 'GET') {
    return worker.fetch(
      new Request(origin + '/api/' + path, {
        method,
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
      { waitUntil() {} },
    );
  }
  async function otp(email, purpose) {
    const count = inbox.length;
    const r = await call('auth/' + purpose, { email });
    assert.equal(r.status, 200);
    if (count === inbox.length) return;
    return { email, purpose, code: inbox.at(-1).text.match(/\d{6}/)[0] };
  }
  async function login(email) {
    const data = await otp(email, 'login');
    assert.ok(data);
    const r = await call('auth/verify', data);
    assert.equal(r.status, 200);
    return r.headers.get('Set-Cookie').split(';')[0];
  }
  async function signup() {
    const r = await call('auth/verify', await otp(email, 'register'));
    assert.equal((await r.json()).status, 'pending');
    assert.equal(r.headers.has('Set-Cookie'), false);
  }
  const row = () => db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const patch = (cookie, action, extras = {}) =>
    call('admin/users/' + row().id, { action, revision: row().revision, mask: 7, ...extras }, cookie, 'PATCH');
  return { env, db, otp, login, signup, row, patch, call };
}
check(
  'pending and rejected applicants cannot sign in, only owner can approve, audit and stale writes',
  async (t) => {
    const { call, login, signup, otp, row, patch } = fixture(t);
    const root = await login(admin);
    await signup();
    assert.equal(await otp(email, 'login'), undefined);
    assert.equal((await patch('', 'approve')).status, 401);
    assert.equal((await patch(root, 'reject', { note: 'review later' })).status, 200);
    assert.equal(await otp(email, 'login'), undefined);
    assert.equal((await patch(root, 'approve')).status, 400);
    assert.equal((await patch(root, 'reopen')).status, 200);
    const rev = row().revision;
    const results = await Promise.all([
      patch(root, 'approve', { revision: rev }),
      patch(root, 'approve', { revision: rev }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const user = await login(email);
    assert.equal((await patch(user, 'disable')).status, 403);
    assert.equal((await call('admin/audit', undefined, user)).status, 403);
    const events = await (await call('admin/audit?q=person', undefined, root)).json();
    assert.equal(events.events.length, 3);
    assert.ok(events.events.some((e) => e.note === 'review later' && e.actor === admin));
    const list = await (await call('admin/users?status=approved&q=person', undefined, root)).json();
    assert.equal(list.users[0].sessions, 1);
    const self = await (await call('auth/me', undefined, root)).json();
    assert.equal(
      (await call('admin/users/' + self.user.id, { action: 'disable', revision: '0' }, root, 'PATCH')).status,
      403,
    );
  },
);
check('capabilities, logout-all, disable and restore do not resurrect sessions or codes', async (t) => {
  const { call, login, signup, otp, patch, db } = fixture(t);
  const root = await login(admin);
  await signup();
  await patch(root, 'approve');
  const a = await login(email),
    b = await login(email);
  assert.equal((await patch(root, 'permissions', { mask: 0 })).status, 200);
  for (const path of ['video', 'image', 'chat', 'catalog/mini', 'video/abc'])
    assert.equal((await call(path, path.includes('/') ? undefined : {}, a)).status, 403);
  const code = await otp(email, 'login');
  await patch(root, 'revoke');
  assert.equal((await call('auth/verify', code)).status, 401);
  for (const cookie of [a, b]) assert.equal((await call('chat', {}, cookie)).status, 401);
  const c = await login(email);
  await patch(root, 'disable');
  assert.equal(await otp(email, 'login'), undefined);
  assert.equal((await call('video', {}, c)).status, 401);
  await patch(root, 'restore');
  assert.equal((await call('chat', {}, c)).status, 401);
  assert.equal((await call('auth/login', { email })).status, 429);
  db.exec('UPDATE rate_limits SET reset_at=0');
  assert.ok(await login(email));
});
check(
  'single-use codes, attempt ceiling, approval cannot be skipped and policy changes are versioned',
  async (t) => {
    const { call, login, otp } = fixture(t);
    const root = await login(admin);
    const data = await otp(email, 'register');
    const policy = { registration: false, revision: '0', sessionDays: 1 };
    assert.equal((await call('admin/policy', policy, root, 'PUT')).status, 200);
    assert.equal((await call('admin/policy', policy, root, 'PUT')).status, 409);
    assert.equal((await call('auth/verify', data)).status, 409);
    assert.equal((await call('auth/register', { email })).status, 403);
    const info = await (await call('admin/overview', undefined, root)).json();
    assert.equal(info.policy.registration, 0);
    assert.equal((await call('admin/usage?days=7', undefined, root)).status, 200);
    const bad = await otp(admin, 'login');
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await call('auth/verify', { ...bad, code: bad.code === '123456' ? '654321' : '123456' })).status,
        401,
      );
    assert.equal((await call('auth/verify', bad)).status, 401);
    const token = await otp(admin, 'login');
    const responses = await Promise.all([call('auth/verify', token), call('auth/verify', token)]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401]);
  },
);
check('audit errors roll back changes, notification errors never roll back access control', async (t) => {
  const { login, signup, patch, env, row, db } = fixture(t);
  const root = await login(admin);
  await signup();
  env.EMAIL.send = async () => {
    throw Error('unavailable');
  };
  assert.equal((await (await patch(root, 'approve')).json()).notification, 'failed');
  assert.equal(row().status, 'approved');
  db.exec(
    "CREATE TRIGGER audit_failure BEFORE INSERT ON admin_events BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;",
  );
  t.mock.method(console, 'error', () => {});
  assert.equal((await patch(root, 'disable')).status, 503);
  assert.equal(row().disabled, 0);
});
