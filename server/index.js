import "dotenv/config";
import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const upstream = (process.env.MUSE2API_BASE_URL || 'http://fr5.switched.cloud:20188').replace(/\/+$/, '');
const keyFor = (req) => process.env.MUSE2API_KEY || req.get('x-muse-key') || '';
const upstreamUrl = new URL(upstream);
const secureUpstream = upstreamUrl.protocol === 'https:' || ['localhost', '127.0.0.1', '::1'].includes(upstreamUrl.hostname);

export function mediaPath(url) {
  try {
    const parsed = new URL(url, upstream);
    if (parsed.origin === new URL(upstream).origin && /^\/v1\/media\/[a-zA-Z0-9_./-]+$/.test(parsed.pathname) && !parsed.pathname.includes('..')) {
      return `/api/media${parsed.pathname.slice('/v1/media'.length)}`;
    }
  } catch { /* Invalid media URL. */ }
  return null;
}

async function request(req, endpoint, { method = 'POST', body, signal } = {}) {
  if (!secureUpstream) return { error: '上游使用明文 HTTP，请将 MUSE2API_BASE_URL 配置为 HTTPS 后再发送密钥。', status: 503 };
  const key = keyFor(req);
  if (!key) return { error: '请先在连接设置中填写 API Key。', status: 401 };
  try {
    const response = await fetch(`${upstream}${endpoint}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal || AbortSignal.timeout(120000),
    });
    return { response };
  } catch (error) {
    return { error: error.name === 'TimeoutError' ? '请求超时，请稍后重试。' : '无法连接 Muse 服务，请检查服务状态。', status: 502 };
  }
}

async function jsonResult(res, result) {
  if (result.error) return res.status(result.status).json({ error: result.error });
  const { response } = result;
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 500) || '上游返回了无效响应。' }; }
  return res.status(response.status).json(data);
}

app.get('/api/config', (_req, res) => res.json({ configured: !!process.env.MUSE2API_KEY, upstream: upstreamUrl.host, secure: secureUpstream }));

app.post('/api/chat', async (req, res) => {
  const messages = req.body?.messages;
  if (!Array.isArray(messages) || !messages.length || messages.length > 80 || messages.some(m => !['user', 'assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 30000)) {
    return res.status(400).json({ error: '对话内容无效或过长。' });
  }
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  const result = await request(req, '/v1/chat/completions', { body: { model: 'muse-spark', messages, stream: true }, signal: controller.signal });
  if (result.error || !result.response.ok) return jsonResult(res, result);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  try {
    for await (const chunk of result.response.body) res.write(chunk);
    res.end();
  } catch {
    if (!res.destroyed) res.end();
  }
});

app.post('/api/image', async (req, res) => {
  const prompt = req.body?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) return res.status(400).json({ error: '请输入图片描述（最多 4000 字）。' });
  const result = await request(req, '/v1/images/generations', { body: { model: 'muse-image', prompt, size: '1:1', response_format: 'url' } });
  if (result.error || !result.response.ok) return jsonResult(res, result);
  const data = await result.response.json();
  const url = mediaPath(data?.data?.[0]?.url);
  if (!url) return res.status(502).json({ error: '上游没有返回可用的图片链接。' });
  return res.json({ url });
});

app.post('/api/video', async (req, res) => {
  const prompt = req.body?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) return res.status(400).json({ error: '请输入视频描述（最多 4000 字）。' });
  return jsonResult(res, await request(req, '/v1/videos', { body: { model: 'muse-video', prompt, duration: 5, size: '16:9' } }));
});

app.get('/api/video/:id', async (req, res) => {
  if (!/^task_[a-zA-Z0-9_-]{1,128}$/.test(req.params.id)) return res.status(400).json({ error: '无效的任务 ID。' });
  const result = await request(req, `/v1/videos/${req.params.id}`, { method: 'GET' });
  if (result.error || !result.response.ok) return jsonResult(res, result);
  const data = await result.response.json();
  if (data?.result?.url) data.result.url = mediaPath(data.result.url);
  return res.json(data);
});

app.get('/api/media/*', async (req, res) => {
  const suffix = req.params[0];
  if (!suffix || !/^[a-zA-Z0-9_./-]+$/.test(suffix) || suffix.includes('..')) return res.sendStatus(400);
  try {
    const response = await fetch(`${upstream}/v1/media/${suffix}`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) return res.sendStatus(response.status);
    res.setHeader('Content-Type', response.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    for await (const chunk of response.body) res.write(chunk);
    res.end();
  } catch { if (!res.headersSent) res.sendStatus(502); else res.end(); }
});

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
app.use(express.static(dist));
app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3001;
  app.listen(port, '0.0.0.0', () => console.log(`Muse Chat listening on ${port}`));
}
