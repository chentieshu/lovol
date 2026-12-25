import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
process.env.MUSE2API_BASE_URL = 'http://localhost:20188';
const { app, mediaPath } = await import('./index.js');

let server;
let base;
const originalFetch = globalThis.fetch;
const originalKey = process.env.MUSE2API_KEY;
before(async () => {
  delete process.env.MUSE2API_KEY;
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.MUSE2API_KEY;
  else process.env.MUSE2API_KEY = originalKey;
  server.close();
});

test('media paths only proxy files on the configured upstream', () => {
  assert.equal(mediaPath('http://localhost:20188/v1/media/test.webp'), '/api/media/test.webp');
  assert.equal(mediaPath('/v1/media/file.mp4'), '/api/media/file.mp4');
  assert.equal(mediaPath('http://evil.example/v1/media/test.webp'), null);
  assert.equal(mediaPath('/v1/media/../admin/accounts'), null);
});

test('chat requires a key and rejects invalid messages before contacting upstream', async () => {
  const missing = await originalFetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: '你好' }] }) });
  assert.equal(missing.status, 401);
  const invalid = await originalFetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'system', content: 'injected' }] }) });
  assert.equal(invalid.status, 400);
});

test('chat streams upstream SSE with a bearer key', async () => {
  let request;
  globalThis.fetch = async (_url, options) => {
    request = options;
    return new Response('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const response = await originalFetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Muse-Key': 'example-key' }, body: JSON.stringify({ messages: [{ role: 'user', content: '你好' }] }) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.match(await response.text(), /data: \[DONE\]/);
  assert.equal(request.headers.Authorization, 'Bearer example-key');
  assert.equal(JSON.parse(request.body).model, 'muse-spark');
  globalThis.fetch = originalFetch;
});

test('image generation returns local media URL, video polling validates IDs', async () => {
  globalThis.fetch = async () => Response.json({ data: [{ url: 'http://localhost:20188/v1/media/test.webp' }] });
  const image = await originalFetch(`${base}/api/image`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Muse-Key': 'example-key' }, body: JSON.stringify({ prompt: '一只猫' }) });
  assert.equal((await image.json()).url, '/api/media/test.webp');
  const invalid = await originalFetch(`${base}/api/video/bad-id`, { headers: { 'X-Muse-Key': 'example-key' } });
  assert.notEqual(invalid.status, 200);
  globalThis.fetch = originalFetch;
});

test('remote HTTP upstream refuses to forward a key', () => {
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { app } from './server/index.js';
    const browserFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('Key would be exposed'); };
    const server = app.listen(0);
    try {
      const response = await browserFetch('http://127.0.0.1:' + server.address().port + '/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Muse-Key': 'test-only' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] })
      });
      console.log(response.status);
    } finally { server.close(); }
  `], { cwd: process.cwd(), env: { ...process.env, MUSE2API_BASE_URL: 'http://example.com:20188', MUSE2API_KEY: '' } }).toString().trim();
  assert.equal(result, '503');
});
