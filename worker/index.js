import { productImage, studioPayload, supportsStudio, reserveVideo } from './studio.js';
import { ratios } from '../shared/studio.js';
import { chatParts, collectMedia, explainFailure, safeMediaPath } from './outputs.js';
export { safeMediaPath };

const SESSION_AGE = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const fail = (message, status = 400) => json({ error: message }, status);
const now = () => Math.floor(Date.now() / 1000);
const normalizeEmail = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null;
const fromHex = hex => Uint8Array.from(hex.match(/../g) || [], value => parseInt(value, 16));
const toHex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const base64ToBytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

async function digest(value) { return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
async function dataKey(env) {
  if (!env.DATA_KEY) throw new Error('DATA_KEY is not configured');
  const bytes = base64ToBytes(env.DATA_KEY);
  if (bytes.length !== 32) throw new Error('DATA_KEY must be a base64-encoded 32-byte key');
  return bytes;
}
async function hmacKey(env) { return crypto.subtle.importKey('raw', await dataKey(env), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
async function otpHash(env, email, purpose, code) {
  const key = await hmacKey(env);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(`${purpose}:${email}:${code}`)));
}
async function verifyOtp(env, email, purpose, code, hash) {
  return crypto.subtle.verify('HMAC', await hmacKey(env), fromHex(hash), encoder.encode(`${purpose}:${email}:${code}`));
}
async function encrypt(env, text) {
  const key = await crypto.subtle.importKey('raw', await dataKey(env), 'AES-GCM', false, ['encrypt']);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, encoder.encode(text));
  return `${toHex(nonce)}:${toHex(cipher)}`;
}
async function decrypt(env, text) {
  const [nonce, cipher] = text.split(':');
  const key = await crypto.subtle.importKey('raw', await dataKey(env), 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(nonce) }, key, fromHex(cipher)));
}
async function bodyOf(request, limit = 32000) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error('请提交 JSON 数据。');
  if (Number(request.headers.get('Content-Length')) > limit * 4) throw new Error('请求过长。');
  const text = await request.text();
  if (text.length > limit) throw new Error('请求过长。');
  return JSON.parse(text);
}
function originAllowed(request) {
  const origin = request.headers.get('Origin');
  return origin === new URL(request.url).origin;
}
async function rateLimit(env, key, max, seconds) {
  const time = now();
  await env.DB.prepare(`INSERT INTO rate_limits (key,count,reset_at) VALUES (?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN reset_at <= ? THEN 1 ELSE count+1 END,
    reset_at=CASE WHEN reset_at <= ? THEN ? ELSE reset_at END`)
    .bind(key, time + seconds, time, time, time + seconds).run();
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE key=?').bind(key).first();
  return row.count <= max;
}
function publicUser(row) { return { id: row.id, email: row.email, role: row.role, status: row.status }; }
async function currentUser(request, env) {
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)lvovl_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) return null;
  const row = await env.DB.prepare(`SELECT u.id,u.email,u.role,u.status FROM sessions s
    JOIN users u ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>? AND u.status='approved'`)
    .bind(await digest(token), now()).first();
  return row || null;
}
async function sendCode(env, email, code, purpose) {
  await env.EMAIL.send({ to: email, from: env.EMAIL_FROM, subject: `lvovl Ai ${purpose === 'register' ? '注册验证' : '登录验证'}`, text: `你的验证码：${code}\n10 分钟内有效。若不是你本人操作，请忽略此邮件。` });
}
async function requestCode(request, env, purpose) {
  const data = await bodyOf(request);
  const email = normalizeEmail(data.email);
  if (!email) return fail('请输入有效的邮箱地址。');
  if (purpose === 'register' && email === env.ADMIN_EMAIL.toLowerCase()) return fail('管理员请使用登录入口。');
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const [ipAllowed, emailAllowed] = await Promise.all([
    rateLimit(env, `ip:${purpose}:${ip}`, 15, 3600),
    rateLimit(env, `email:${purpose}:${email}`, 5, 3600),
  ]);
  if (!ipAllowed || !emailAllowed) return fail('请求过于频繁，请稍后再试。', 429);
  const user = await env.DB.prepare('SELECT status FROM users WHERE email=?').bind(email).first();
  if (purpose === 'register' && user || purpose === 'login' && email !== env.ADMIN_EMAIL.toLowerCase() && user?.status !== 'approved') {
    return json({ message: '如果邮箱符合条件，验证码将发送至邮箱。' });
  }
  if (!env.EMAIL || !env.DATA_KEY) return fail('邮件服务尚未配置，请稍后再试。', 503);
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  const hash = await otpHash(env, email, purpose, code);
  await env.DB.prepare(`INSERT INTO challenges(email,purpose,code_hash,expires_at,attempts) VALUES(?,?,?,?,0)
    ON CONFLICT(email,purpose) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0`)
    .bind(email, purpose, hash, now() + 600).run();
  try { await sendCode(env, email, code, purpose); }
  catch (error) {
    console.error(JSON.stringify({ event: 'email_send_failed', code: error?.code || 'unknown' }));
    await env.DB.prepare('DELETE FROM challenges WHERE email=? AND purpose=?').bind(email, purpose).run();
    return fail('邮件发送失败，请稍后重试。', 503);
  }
  return json({ message: '如果邮箱符合条件，验证码将发送至邮箱。' });
}
async function verifyCode(request, env, ctx) {
  const data = await bodyOf(request);
  const email = normalizeEmail(data.email);
  const purpose = data.purpose;
  const code = data.code;
  if (!email || !['register', 'login'].includes(purpose) || typeof code !== 'string' || !/^\d{6}$/.test(code)) return fail('验证码无效。');
  const challenge = await env.DB.prepare('SELECT code_hash,expires_at,attempts FROM challenges WHERE email=? AND purpose=?').bind(email, purpose).first();
  if (!challenge || challenge.expires_at <= now() || challenge.attempts >= 5) return fail('验证码无效或已过期。', 401);
  await env.DB.prepare('UPDATE challenges SET attempts=attempts+1 WHERE email=? AND purpose=?').bind(email, purpose).run();
  if (!await verifyOtp(env, email, purpose, code, challenge.code_hash)) return fail('验证码无效或已过期。', 401);
  await env.DB.prepare('DELETE FROM challenges WHERE email=? AND purpose=? AND code_hash=?').bind(email, purpose, challenge.code_hash).run();
  if (purpose === 'register') {
    if (email === env.ADMIN_EMAIL.toLowerCase()) return fail('管理员请使用登录入口。');
    await env.DB.prepare(`INSERT OR IGNORE INTO users(id,email,role,status,created_at) VALUES(?,?,'user','pending',?)`).bind(crypto.randomUUID(), email, now()).run();
    if (env.EMAIL) ctx.waitUntil(env.EMAIL.send({ to: env.ADMIN_EMAIL, from: env.EMAIL_FROM, subject: 'lvovl Ai 新用户待审核', text: `有新用户申请：${email}\n请登录管理后台审批。` }).catch(error => console.error(JSON.stringify({ event: 'admin_notice_failed', code: error?.code || 'unknown' }))));
    return json({ status: 'pending', message: '注册申请已提交，等待管理员批准后才能登录。' });
  }
  if (email === env.ADMIN_EMAIL.toLowerCase()) {
    await env.DB.prepare(`INSERT OR IGNORE INTO users(id,email,role,status,created_at,approved_at) VALUES(?,?,'admin','approved',?,?)`).bind(crypto.randomUUID(), email, now(), now()).run();
  }
  const user = await env.DB.prepare('SELECT id,email,role,status FROM users WHERE email=?').bind(email).first();
  if (!user || user.status !== 'approved') return fail('该账户尚未获得登录许可。', 403);
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await digest(token), user.id, now() + SESSION_AGE).run();
  return json({ user: publicUser(user) }, 200, { 'Set-Cookie': `lvovl_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_AGE}` });
}
async function authRoute(request, env, ctx, path) {
  if (request.method === 'POST' && path === '/api/auth/register') return requestCode(request, env, 'register');
  if (request.method === 'POST' && path === '/api/auth/login') return requestCode(request, env, 'login');
  if (request.method === 'POST' && path === '/api/auth/verify') return verifyCode(request, env, ctx);
  const user = await currentUser(request, env);
  if (path === '/api/auth/me' && request.method === 'GET') return json({ user: user && publicUser(user) });
  if (path === '/api/auth/logout' && request.method === 'POST') {
    const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)lvovl_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await digest(token)).run();
    return json({ ok: true }, 200, { 'Set-Cookie': 'lvovl_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' });
  }
  return fail('找不到接口。', 404);
}
async function adminRoute(request, env, ctx, path) {
  const cursorValue = new URL(request.url).searchParams.get('cursor') || '0';
  if (!/^\d{1,8}$/.test(cursorValue)) return fail('无效的分页参数。');
  const cursor = Number(cursorValue);
  if (path === '/api/admin/diagnostics' && request.method === 'POST') return diagnostics(env);
  if (path === '/api/admin/users' && request.method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT u.id,u.email,u.role,u.status,u.created_at,
      COALESCE(COUNT(e.id),0) AS requests, COALESCE(SUM(e.request_chars),0) AS input_chars,
      COALESCE(SUM(e.response_chars),0) AS output_chars,
      COALESCE(SUM(e.input_tokens),0) AS input_tokens, COALESCE(SUM(e.output_tokens),0) AS output_tokens
      FROM users u LEFT JOIN usage_events e ON e.user_id=u.id GROUP BY u.id ORDER BY u.created_at DESC,u.id LIMIT 200 OFFSET ?`).bind(cursor).all();
    return json({ users: results, nextCursor: results.length === 200 ? cursor + 200 : null });
  }
  const match = path.match(/^\/api\/admin\/users\/([a-f0-9-]{36})$/);
  if (match && request.method === 'PATCH') {
    const data = await bodyOf(request);
    if (!['approved', 'rejected'].includes(data.status)) return fail('无效的审批结果。');
    const user = await env.DB.prepare('SELECT email,role FROM users WHERE id=?').bind(match[1]).first();
    if (!user || user.role === 'admin' || user.email === env.ADMIN_EMAIL.toLowerCase()) return fail('不能修改该账户。', 403);
    await env.DB.prepare('UPDATE users SET status=?,approved_at=? WHERE id=?').bind(data.status, data.status === 'approved' ? now() : null, match[1]).run();
    if (data.status === 'rejected') await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(match[1]).run();
    if (env.EMAIL) ctx.waitUntil(env.EMAIL.send({ to: user.email, from: env.EMAIL_FROM, subject: `lvovl Ai 申请${data.status === 'approved' ? '已批准' : '未通过'}`, text: data.status === 'approved' ? '你的申请已获批准，现在可以使用邮箱验证码登录 lvovl Ai。' : '你的 lvovl Ai 申请未通过审核。如有疑问，请联系管理员。' }).catch(error => console.error(JSON.stringify({ event: 'approval_notice_failed', code: error?.code || 'unknown' }))));
    return json({ ok: true });
  }
  if (path === '/api/admin/usage' && request.method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT u.email,e.kind,DATE(e.created_at,'unixepoch') AS day,COUNT(*) AS requests,
      SUM(CASE WHEN e.status >= 400 THEN 1 ELSE 0 END) AS failures,
      SUM(e.request_chars) AS input_chars,SUM(e.response_chars) AS output_chars,
      SUM(COALESCE(e.input_tokens,0)) AS input_tokens,SUM(COALESCE(e.output_tokens,0)) AS output_tokens
      FROM usage_events e JOIN users u ON u.id=e.user_id WHERE e.created_at>?
      GROUP BY u.id,e.kind,day ORDER BY day DESC,u.email,e.kind LIMIT 200 OFFSET ?`)
      .bind(now() - 30 * 86400, cursor).all();
    return json({ usage: results, nextCursor: results.length === 200 ? cursor + 200 : null });
  }
  if (path === '/api/admin/settings' && request.method === 'GET') {
    const settings = await env.DB.prepare('SELECT base_url,encrypted_key,updated_at FROM app_settings WHERE id=1').first();
    return json({ baseUrl: settings?.base_url ? settings.base_url + '/v1' : '', hasKey: !!settings?.encrypted_key, updatedAt: settings?.updated_at || null });
  }
  if (path === '/api/admin/settings' && request.method === 'PUT') {
    const data = await bodyOf(request);
    // Store only the origin. All API and media routes already include /v1.
    const input = typeof data.baseUrl === 'string' ? data.baseUrl.trim() : '';
    let url;
    try { url = new URL(input); } catch { return fail('请输入有效的 HTTPS 接口地址。'); }
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') ||
        !/^https:\/\/[^/?#@\\\s]+(?:\/v1)?\/?$/i.test(input) || !['/', '/v1', '/v1/'].includes(url.pathname)) {
      return fail('请使用 HTTPS 域名或以 /v1 结尾的地址，不要包含凭据、参数或其他路径。');
    }
    if (data.apiKey !== undefined && (typeof data.apiKey !== 'string' || data.apiKey.length > 512)) return fail('API Key 格式无效。');
    const existing = await env.DB.prepare('SELECT base_url,encrypted_key FROM app_settings WHERE id=1').first();
    const key = data.apiKey?.trim();
    if (!data.clearKey && !key && (!existing?.encrypted_key || existing.base_url !== url.origin)) {
      return fail('首次配置或更换接口域名时，请填写 API Key。');
    }
    const sealed = data.clearKey ? '' : key ? await encrypt(env, key) : existing.encrypted_key;
    await env.DB.prepare(`INSERT INTO app_settings(id,base_url,encrypted_key,updated_at) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url,encrypted_key=excluded.encrypted_key,updated_at=excluded.updated_at`)
      .bind(url.origin, sealed, now()).run();
    return json({ ok: true, baseUrl: url.origin + '/v1', hasKey: !!sealed });
  }
  return fail('找不到接口。', 404);
}
async function settingsForRequest(env) {
  const settings = await env.DB.prepare('SELECT base_url,encrypted_key FROM app_settings WHERE id=1').first();
  if (!settings?.base_url || !settings?.encrypted_key) return null;
  return { base: settings.base_url, key: await decrypt(env, settings.encrypted_key) };
}
export async function upstream(request, config, endpoint, body) {
  return fetch(`${config.base}${endpoint}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: request.signal, redirect: 'manual' });
}
async function recordUsage(env, user, kind, input, output, status, usage = null, event = crypto.randomUUID()) {
  try {
    await env.DB.prepare(`INSERT INTO usage_events(id,user_id,kind,request_chars,response_chars,input_tokens,output_tokens,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(event, user.id, kind, input, output, usage?.prompt_tokens ?? null, usage?.completion_tokens ?? null, status, now()).run();
    return true;
  } catch {
    console.error(JSON.stringify({ event: 'usage_write_failed', kind }));
    return false;
  }
}
async function diagnostics(env) {
  const config = await settingsForRequest(env);
  if (!config) return fail('请先保存接口地址和密钥。');
  const checks = await Promise.all(['/healthz','/readyz','/v1/models','/openapi.json'].map(async path => {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(config.base + path, {
        signal: controller.signal, redirect: 'manual',
        headers: path === '/v1/models' ? { Authorization: 'Bearer ' + config.key } : {}
      });
      const result = { path, status: response.status, ms: Date.now() - started };
      if (response.ok) {
        const data = await response.json().catch(() => null);
        if (path === '/readyz') {
          result.warning = data?.status !== 'ready' || data?.browser_running === false || data?.accounts === 0;
          const state = data?.status === 'ready' ? '服务就绪' : data?.status === 'no_account' ? '没有可用账号' : '未确认就绪状态';
          const accounts = Number.isInteger(data?.accounts) ? ' · 启用账号 ' + data.accounts : '';
          const browser = typeof data?.browser_running === 'boolean' ? ' · 浏览器' + (data.browser_running ? '运行中' : '未运行') : '';
          result.detail = state + accounts + browser;
        } else if (path === '/healthz') {
          result.detail = data?.status === 'ok' ? '服务响应正常' : '未确认健康状态';
        } else if (path === '/v1/models') {
          result.detail = Array.isArray(data?.data)
            ? data.data.map(m => m?.id).filter(id => typeof id === 'string' && /^[\w./:-]{1,90}$/.test(id) && id !== config.key).slice(0,16).join('、') || '没有可用模型'
            : '模型列表格式异常';
        } else {
          const capabilities = {
            '/v1/chat/completions':'对话', '/v1/images/generations':'生图', '/v1/images/tasks':'异步生图',
            '/v1/images/edits':'编辑', '/v1/videos':'视频', '/v1/responses':'Responses', '/v1/messages':'Messages'
          };
          const version = String(data?.info?.version || '');
          result.detail = (data?.paths ? (/^[\d.]{1,20}$/.test(version) ? version + ' · ' : '') +
            Object.entries(capabilities).filter(([key]) => data.paths[key]?.post).map(([,label]) => label).join('、') : '未获取到 OpenAPI 描述');
        }
      } else await response.body?.cancel();
      return result;
    } catch { return { path, status: 0, ms: Date.now() - started, detail: '连接失败或超时' }; }
    finally { clearTimeout(timer); }
  }));
  return json({ checks });
}

function failure(status) {
  const reason = {
    401: '上游鉴权失败，请管理员检查 API Key。',
    403: '上游拒绝访问，请管理员检查隧道、访问策略和密钥权限。',
    404: '上游接口或任务不存在，请检查服务地址和版本。',
    422: '上游不接受当前参数，请调整输入或生成设置。',
    429: '上游请求过多或额度不足，请稍后重试。'
  }[status] || '上游服务暂时不可用，请稍后重试。';
  return fail(reason + '（上游 HTTP ' + status + '）', status === 429 ? 429 : status >= 500 ? 503 : 502);
}

async function mediaRoute(request, config, endpoint, authenticated = false) {
  const headers = new Headers();
  const range = request.headers.get('Range');
  if (range && /^bytes=\d*-\d*$/.test(range)) headers.set('Range', range);
  if (authenticated) headers.set('Authorization', 'Bearer ' + config.key);
  const response = await fetch(config.base + endpoint, { headers, signal: request.signal, redirect: 'manual' });
  if (!response.ok) return failure(response.status);
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (!type || !/^(image\/(png|jpeg|webp|gif|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|wav|x-wav|ogg|mp4|flac)|application\/(octet-stream|pdf|zip))$/.test(type)) return fail('媒体格式不可用。', 502);
  const output = new Headers({ 'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  for (const name of ['Content-Range','Accept-Ranges','Content-Length']) {
    if (response.headers.has(name)) output.set(name, response.headers.get(name));
  }
  return new Response(response.body, { status: response.status, headers: output });
}

const validTask = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,132}$/.test(id);
const taskEvent = (config, user, kind, id) => digest(JSON.stringify([config.base, user.id, kind, id]));

// Small binary responses can be rendered inline. Use task URLs for large media.
async function readProvider(response) {
  const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (!response.ok || !/^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/(mpeg|wav|ogg|mp4))$/.test(type)) {
    return response.json().catch(() => null);
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const pieces = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 8 * 1024 * 1024) {
      await reader.cancel();
      return { error: { code: 'binary_too_large' } };
    }
    for (let i = 0; i < value.length; i += 16384) pieces.push(String.fromCharCode(...value.subarray(i, i+16384)));
  }
  return total ? { url: 'data:' + type + ';base64,' + btoa(pieces.join('')) } : null;
}

export function normalizeTask(kind, data, base, id = data?.id ?? data?.task_id ?? data?.taskId ?? data?.data?.id) {
  if (!data) return null;
  const status = String(data.status ?? data.state ?? data.data?.status ?? '').toLowerCase();
  if (['failed','error','cancelled','canceled','expired','rejected'].includes(status) || data.error) {
    return { status: 'failed', error: explainFailure(data) || '上游未完成生成，请检查任务状态和参数。' };
  }
  const media = collectMedia(data, base, kind);
  const finished = ['completed','succeeded','success','done','finished','ready'].includes(status);
  if (finished || (!status && media.length)) {
    if (kind === 'video' && validTask(id) && !media.some(x => x.url.startsWith('/api/') || x.url.startsWith('data:'))) {
      media.unshift({ kind, url: '/api/video/' + id + '/content' });
    }
    if (!media.length) return { status: 'failed', error: '任务已结束，但上游未返回可用的媒体文件。请检查输出格式和媒体地址。' };
    const url = media[0].url;
    return { status: 'succeeded', url, result: { url }, media };
  }
  if (!validTask(id) || (!status && !data.id && !data.task_id && !data.taskId && !data.data?.id)) return null;
  const progress = Number(data.progress ?? data.data?.progress);
  return { status: ['queued','pending','waiting'].includes(status) ? 'queued' : 'processing', id,
    ...(Number.isFinite(progress) && progress >= 0 && progress < 100 ? { progress: Math.floor(progress) } : {}) };
}

function taskResponse(result) {
  // Avoid sending large embedded outputs three times for legacy URL fields.
  if (result.url?.startsWith('data:')) return json({ status: result.status, media: result.media });
  return json(result);
}

async function pollTask(request, env, config, user, kind, id, content) {
  const event = await taskEvent(config, user, kind, id);
  const row = await env.DB.prepare('SELECT id FROM usage_events WHERE id=? AND user_id=?').bind(event,user.id).first();
  if (!row) return fail('找不到该账号的任务。', 404);
  const path = (kind === 'image' ? '/v1/images/tasks/' : '/v1/videos/') + id;
  if (content) return kind === 'video' ? mediaRoute(request, config, path + '/content', true) : fail('无效的任务路径。');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 20000);
  request.signal.addEventListener('abort', cancel, { once: true });
  let result;
  try {
    const response = await upstream({ signal: controller.signal }, config, path);
    if (response.status === 410) {
      result = { status:'failed', error:'上游未找到原任务，任务可能已过期。' };
    } else {
      if (!response.ok) return failure(response.status);
      result = normalizeTask(kind, await readProvider(response), config.base, id);
    }
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', cancel);
  }

  if (!result) return fail('无法解析上游任务结果。', 502);
  if (!result.id) {
    await env.DB.prepare('UPDATE usage_events SET status=?, response_chars=? WHERE id=? AND status=202')
      .bind(result.error ? 502 : 200, result.url?.startsWith('data:') ? 0 : result.url?.length || 0, event).run();
  }
  return taskResponse(result);
}

async function generate(request, env, config, user, kind) {
  const data = await bodyOf(request, kind === 'video' ? 4250000 : 2850000);
  if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 4000) return fail('请输入描述（最多 4000 字）。');
  const image = kind === 'image';
  const size = data.size ?? (image ? '1:1' : '16:9');
  if (!(image ? ['1:1','16:9','9:16','4:3','3:4'] : ratios).includes(size)) return fail('不支持此画面比例。');
  const duration = data.duration ?? 5;
  if (!image && (!Number.isInteger(duration) || duration < 4 || duration > 30)) return fail('视频时长应为 4 至 30 秒。');
  const payload = { prompt: data.prompt, size, ...(image ? { model: 'muse-image', response_format: 'url' } : { model: 'muse-video', duration }) };
  if (data.images !== undefined) {
    const studio = !image && studioPayload(data);
    if (!studio) return fail('参考图应为 1 至 3 张不同的 JPEG，且不可混用单图参数。');
    Object.assign(payload,studio);
    if (!await supportsStudio(config,request.signal)) return fail('上游未声明 Muse Video 2，请管理员检查模型列表和网关版本。本次未发起生成。', 422);
    const fingerprint = await digest(JSON.stringify([user.id,config.base,payload]));
    if (!await reserveVideo(env.DB,fingerprint,now())) return fail('一分钟内已提交相同方案，请先查看原任务。',409);
  }
  if (data.reference_image !== undefined) {
    const ref = data.reference_image;
    if (typeof ref !== 'string' || ref.length > 2796230 || !/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/.test(ref)) return fail('请上传 2 MB 以内的 PNG、JPEG 或 WebP 图片。');
    payload.reference_image = ref;
  }
  const asyncImage = image && data.async === true;
  let response = await upstream(request, config, image ? asyncImage ? '/v1/images/tasks' : '/v1/images/generations' : '/v1/videos',
    asyncImage ? { ...payload, timeout: 600 } : payload);
  // Retry creation only if the async route is explicitly unavailable.
  if (asyncImage && [404,405].includes(response.status)) {
    await response.body?.cancel();
    response = await upstream(request, config, '/v1/images/generations', payload);
  }
  const raw = await readProvider(response);
  const result = normalizeTask(kind, raw, config.base);
  const id = result?.id || (result?.url?.endsWith('/content') ? (raw?.id ?? raw?.task_id ?? raw?.taskId ?? raw?.data?.id) : null);
  const event = id ? await taskEvent(config, user, kind, id) : crypto.randomUUID();
  const status = !response.ok ? Math.max(400,response.status) : !result || result.error ? 502 : result.id ? 202 : 200;
  const saved = await recordUsage(env, user, kind, data.prompt.length, result?.url?.startsWith('data:') ? 0 : result?.url?.length || 0, status, raw?.usage, event);
  if (id && !saved) return fail('上游已接收任务，但无法保存任务记录。请联系管理员，避免重复提交。', 503);
  if (!response.ok) {
    const detail = explainFailure(raw);
    return detail && ![401,403].includes(response.status) ? fail(detail, response.status === 429 ? 429 : 502) : failure(response.status);
  }
  if (!result) return fail('上游没有返回可用的媒体链接或任务编号。', 502);
  return taskResponse(result);
}

async function apiRoute(request, env, ctx, user, path) {
  const config = await settingsForRequest(env);
  if (!config) return fail('服务尚未配置，请联系管理员设置接口地址和 API Key。', 503);
  if (path.startsWith('/api/media/') && request.method === 'GET') {
    const endpoint = path.replace('/api/media/', '/v1/media/');
    if (safeMediaPath(endpoint, config.base) !== path) return fail('无效的媒体地址。');
    return mediaRoute(request, config, endpoint);
  }
  const task = path.match(/^\/api\/(image|video)\/([a-zA-Z0-9_-]{1,132})(\/content)?$/);
  if (task && request.method === 'GET') return pollTask(request, env, config, user, task[1], task[2], task[3]);
  if (request.method === 'POST' && ['/api/image','/api/video'].includes(path)) return generate(request, env, config, user, path.slice(5));
  if (path !== '/api/chat' || request.method !== 'POST') return fail('找不到接口。', 404);
  return chat(request, env, ctx, user, config);
}
async function chat(request, env, ctx, user, config) {
  const data = await bodyOf(request);
  if (!Array.isArray(data.messages) || !data.messages.length || data.messages.length > 80 || data.messages.some(m => !['user','assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 30000)) return fail('对话内容无效或过长。');
  const kind = 'chat', endpoint = '/v1/chat/completions';
  const input = data.messages.reduce((sum,m) => sum + m.content.length, 0);
  const payload = { model: 'muse-spark', messages: data.messages, stream: true, stream_options: { include_usage: true } };
  const response = await upstream(request, config, endpoint, payload);
  if (!response.ok) {
    ctx.waitUntil(recordUsage(env, user, kind, input, 0, Math.max(response.status, 400)));
    const detail = ![401,403].includes(response.status) && explainFailure(await response.json().catch(() => null));
    return detail ? fail(detail, response.status === 429 ? 429 : 502) : failure(response.status);
  }
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('json') || /^(image|video|audio)\//.test(contentType)) {
    const data = await readProvider(response);
    const { text, media, failed } = chatParts(data, config.base);
    if (failed || (!text && !media.length)) {
      ctx.waitUntil(recordUsage(env, user, kind, input, 0, 502));
      return fail(explainFailure(data) || '上游没有返回有效的聊天内容。', 502);
    }
    ctx.waitUntil(recordUsage(env, user, kind, input, text.length, 200, data.usage));
    return json({ text, media });
  }
  if (contentType.includes('text/html') || !response.body) {
    ctx.waitUntil(recordUsage(env, user, kind, input, 0, 502));
    return fail('上游没有返回聊天流，请检查服务地址。', 502);
  }
  let buffer = '', length = 0, usage = null, failed = false, complete = false;
  let hasMedia = false;
  const decoder = new TextDecoder();
  function count(chunk, end = false) {
    buffer += decoder.decode(chunk, { stream: !end });
    const lines = buffer.split(/\r?\n/);
    buffer = end ? '' : lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') { complete = true; continue; }
      if (!payload) continue;
      try {
        const data = JSON.parse(payload);
        const parts = chatParts(data, config.base);
        length += parts.text.length;
        if (parts.media.length) hasMedia = true;
        if (parts.done) complete = true;
        if (data.usage) usage = data.usage;
        if (parts.failed) failed = true;
      } catch { failed = true; }
    }
  }
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) { count(chunk); controller.enqueue(chunk); },
    flush() {
      count(undefined, true);
      ctx.waitUntil(recordUsage(env, user, kind, input, length, failed || (!length && !hasMedia) || !complete ? 502 : 200, usage));
    }
  }));
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' } });
}
export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.DB) return fail('数据库尚未配置。', 503);
    if (!['GET','POST','PUT','PATCH'].includes(request.method)) return fail('不支持的请求方法。', 405);
    if (request.method !== 'GET' && !originAllowed(request)) return fail('跨站请求被拒绝。', 403);
    try {
      if (path.startsWith('/api/auth/')) return await authRoute(request, env, ctx, path);
      const user = await currentUser(request, env);
      if (!user) return fail('请先登录已获批准的账户。', 401);
      if (path.startsWith('/api/catalog/') && request.method === 'GET') return await productImage(path.slice('/api/catalog/'.length));
      if (path.startsWith('/api/admin/')) return user.role === 'admin' && user.email === env.ADMIN_EMAIL.toLowerCase() ? await adminRoute(request, env, ctx, path) : fail('仅管理员可以访问。', 403);
      return await apiRoute(request, env, ctx, user, path);
    } catch (error) {
      if (error instanceof SyntaxError) return fail('请求内容不是有效 JSON。');
      if (error.message === '请求过长。' || error.message === '请提交 JSON 数据。') return fail(error.message);
      console.error(JSON.stringify({ event: 'request_failed', path, message: String(error) }));
      return fail('服务暂不可用，请稍后重试。', 503);
    }
  }
};
