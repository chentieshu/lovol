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
async function bodyOf(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error('请提交 JSON 数据。');
  const text = await request.text();
  if (text.length > 32000) throw new Error('请求过长。');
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
export function safeMediaPath(value, base) {
  try {
    const parsed = new URL(value, base);
    if (parsed.origin === new URL(base).origin && /^\/v1\/media\/[a-zA-Z0-9_./-]+$/.test(parsed.pathname) && !parsed.pathname.includes('..')) return `/api/media${parsed.pathname.slice('/v1/media'.length)}`;
  } catch { /* Invalid URL. */ }
  return null;
}
async function settingsForRequest(env) {
  const settings = await env.DB.prepare('SELECT base_url,encrypted_key FROM app_settings WHERE id=1').first();
  if (!settings?.base_url || !settings?.encrypted_key) return null;
  return { base: settings.base_url, key: await decrypt(env, settings.encrypted_key) };
}
export async function upstream(request, config, endpoint, body) {
  return fetch(`${config.base}${endpoint}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: request.signal, redirect: 'manual' });
}
async function recordUsage(env, user, kind, input, output, status, usage = null) {
  try {
    await env.DB.prepare(`INSERT INTO usage_events(id,user_id,kind,request_chars,response_chars,input_tokens,output_tokens,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(), user.id, kind, input, output, usage?.prompt_tokens ?? null, usage?.completion_tokens ?? null, status, now()).run();
  } catch (error) { console.error(JSON.stringify({ event: 'usage_write_failed', kind, message: String(error) })); }
}
async function mediaRoute(request, env, config, path) {
  const suffix = path.slice('/api/media/'.length);
  if (!/^[a-zA-Z0-9_./-]+$/.test(suffix) || suffix.includes('..')) return fail('无效的媒体地址。');
  const response = await fetch(`${config.base}/v1/media/${suffix}`, { signal: request.signal, redirect: 'manual' });
  if (!response.ok) return fail('媒体暂不可用。', response.status);
  return new Response(response.body, { status: response.status, headers: { 'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
}
async function apiRoute(request, env, ctx, user, path) {
  const config = await settingsForRequest(env);
  if (!config) return fail('服务尚未配置，请联系管理员设置接口地址和 API Key。', 503);
  if (path.startsWith('/api/media/') && request.method === 'GET') return mediaRoute(request, env, config, path);
  let kind, endpoint, payload, input = 0;
  if (path === '/api/chat' && request.method === 'POST') {
    const data = await bodyOf(request);
    if (!Array.isArray(data.messages) || !data.messages.length || data.messages.length > 80 || data.messages.some(m => !['user','assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 30000)) return fail('对话内容无效或过长。');
    kind = 'chat'; endpoint = '/v1/chat/completions';
    input = data.messages.reduce((sum,m) => sum + m.content.length, 0);
    payload = { model: 'muse-spark', messages: data.messages, stream: true, stream_options: { include_usage: true } };
  } else if ((path === '/api/image' || path === '/api/video') && request.method === 'POST') {
    const data = await bodyOf(request);
    if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 4000) return fail('请输入描述（最多 4000 字）。');
    kind = path === '/api/image' ? 'image' : 'video'; input = data.prompt.length;
    endpoint = kind === 'image' ? '/v1/images/generations' : '/v1/videos';
    payload = kind === 'image' ? { model: 'muse-image', prompt: data.prompt, size: '1:1', response_format: 'url' } : { model: 'muse-video', prompt: data.prompt, duration: 5, size: '16:9' };
  } else if (/^\/api\/video\/task_[a-zA-Z0-9_-]{1,128}$/.test(path) && request.method === 'GET') {
    const response = await upstream(request, config, `/v1/videos/${path.slice('/api/video/'.length)}`);
    if (!response.ok) return fail('查询视频任务失败。', response.status);
    const data = await response.json();
    if (data?.result?.url) data.result.url = safeMediaPath(data.result.url, config.base);
    return json(data);
  } else return fail('找不到接口。', 404);
  const response = await upstream(request, config, endpoint, payload);
  if (!response.ok) {
    ctx.waitUntil(recordUsage(env, user, kind, input, 0, response.status));
    return fail(response.status === 401 || response.status === 403 ? '上游 API Key 无效，请联系管理员。' : '上游请求失败，请稍后重试。', response.status);
  }
  if (kind === 'chat') {
    if (!response.body) return fail('上游没有返回流式内容。', 502);
    let resultText = '', buffer = '', usage = null;
    const decoder = new TextDecoder();
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
        const events = buffer.split('\n\n'); buffer = events.pop() || '';
        for (const event of events) for (const line of event.split('\n')) if (line.startsWith('data:')) {
          try { const data = JSON.parse(line.slice(5).trim()); resultText += data.choices?.[0]?.delta?.content || ''; if (data.usage) usage = data.usage; } catch { /* Partial event. */ }
        }
      },
      flush() { ctx.waitUntil(recordUsage(env, user, kind, input, resultText.length, 200, usage)); }
    }));
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } });
  }
  const data = await response.json();
  ctx.waitUntil(recordUsage(env, user, kind, input, JSON.stringify(data).length, response.status, data.usage));
  if (kind === 'image') {
    const media = safeMediaPath(data?.data?.[0]?.url, config.base);
    if (!media) return fail('上游没有返回可用的图片链接。', 502);
    return json({ url: media });
  }
  return json(data);
}
export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.DB) return fail('数据库尚未配置。', 503);
    if (!['GET','POST','PUT','PATCH'].includes(request.method)) return fail('不支持的请求方法。', 405);
    if (request.method !== 'GET' && !originAllowed(request)) return fail('跨站请求被拒绝。', 403);
    try {
      if (path.startsWith('/api/auth/')) return authRoute(request, env, ctx, path);
      const user = await currentUser(request, env);
      if (!user) return fail('请先登录已获批准的账户。', 401);
      if (path.startsWith('/api/admin/')) return user.role === 'admin' && user.email === env.ADMIN_EMAIL.toLowerCase() ? adminRoute(request, env, ctx, path) : fail('仅管理员可以访问。', 403);
      return apiRoute(request, env, ctx, user, path);
    } catch (error) {
      if (error instanceof SyntaxError) return fail('请求内容不是有效 JSON。');
      if (error.message === '请求过长。' || error.message === '请提交 JSON 数据。') return fail(error.message);
      console.error(JSON.stringify({ event: 'request_failed', path, message: String(error) }));
      return fail('服务暂不可用，请稍后重试。', 503);
    }
  }
};
