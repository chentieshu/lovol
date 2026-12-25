import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { safeMediaPath, upstream } from './index.js';

test('media URLs stay on the configured upstream', () => {
  const base = 'https://api.example.com';
  assert.equal(safeMediaPath('https://api.example.com/v1/media/image/a.png', base), '/api/media/image/a.png');
  assert.equal(safeMediaPath('https://evil.example.com/v1/media/a.png', base), null);
  assert.equal(safeMediaPath('https://api.example.com/v1/admin/users', base), null);
  assert.equal(safeMediaPath('https://api.example.com/v1/media/a.png?token=abc', base), '/api/media/a.png');
});

test('protected endpoints require login and mutations require same-origin requests', async () => {
  const env = { DB: {}, ASSETS: { fetch: () => new Response('assets') } };
  const ctx = {};
  const unauthenticated = await worker.fetch(new Request('https://lvovl.ai/api/admin/users'), env, ctx);
  assert.equal(unauthenticated.status, 401);
  const crossSite = await worker.fetch(new Request('https://lvovl.ai/api/auth/register', {
    method: 'POST', headers: { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' }, body: '{}'
  }), env, ctx);
  assert.equal(crossSite.status, 403);
  assert.equal((await worker.fetch(new Request('https://lvovl.ai/'), env, ctx)).status, 200);
});

test('upstream requests never follow redirects with bearer credentials', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers.Authorization, 'Bearer placeholder-test-key');
      return new Response(null, { status: 302, headers: { Location: 'https://other.example.com/' } });
    };
    const response = await upstream(new Request('https://lvovl.ai/api/chat'), { base: 'https://api.example.com', key: 'placeholder-test-key' }, '/v1/chat/completions', { messages: [] });
    assert.equal(response.status, 302);
  } finally { globalThis.fetch = original; }
});

test('admin saves an OpenAI base URL and chat uses exactly one /v1', async t => {
  let settings;
  const admin = { email: 'admin@example.com', role: 'admin' };
  const env = {
    ADMIN_EMAIL: admin.email,
    DATA_KEY: btoa('x'.repeat(32)),
    DB: { batch: statements => Promise.all(statements.map(s=>s.run())), prepare(sql) {
      return {
        bind(...args) { this.args = args; return this; },
        async first() { return sql.includes('FROM sessions') ? admin : settings; },
        async run() {
          if (sql.includes('INSERT INTO app_settings')) {
            const [base_url, encrypted_key] = this.args;
            settings = { base_url, encrypted_key };
          }
        }
      };
    } }
  };
  const request = (path, method, data) => worker.fetch(new Request('https://lvovl.ai' + path, {
    method, headers: { Origin: 'https://lvovl.ai', Cookie: 'lvovl_session=' + 'a'.repeat(64), 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  }), env, { waitUntil() {} });
  const save = (baseUrl, apiKey) => request('/api/admin/settings', 'PUT', { baseUrl, apiKey });
  const origin = 'https://my-tunnel.trycloudflare.com';
  assert.equal((await save(origin, ' ')).status, 400);
  for (const url of ['http://api.example.com', 'https://user:pass@api.example.com', origin + '/v1?key=x',
    origin + '/v1#frag', origin + '/v1/chat/completions', origin + '/v1/v1', origin + '/other/../v1']) {
    assert.equal((await save(url, 'test-key')).status, 400, url);
  }
  assert.equal(settings, undefined);
  for (const suffix of ['/v1', '/v1/', '', '/']) {
    const response = await save(origin + suffix, settings ? undefined : 'test-key');
    assert.deepEqual(await response.json(), { ok: true, hasKey: true, baseUrl: origin + '/v1' });
    assert.equal(settings.base_url, origin);
    assert.notEqual(settings.encrypted_key, 'test-key');
  }
  assert.equal((await save('https://other.example.com')).status, 400);
  const read = await request('/api/admin/settings', 'GET');
  assert.equal((await read.json()).baseUrl, origin + '/v1');
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('data: [DONE]\n\n'));
  const chat = await request('/api/chat', 'POST', { messages: [{ role: 'user', content: 'Hello' }] });
  assert.equal(await chat.text(), 'data: [DONE]\n\n');
  const [url, options] = mock.mock.calls[0].arguments;
  assert.equal(url, origin + '/v1/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer test-key');
});
