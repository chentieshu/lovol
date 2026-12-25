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
