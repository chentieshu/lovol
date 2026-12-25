// Shared by the Worker and the chat stream reader. Never fetch an arbitrary URL.
export function safeMediaPath(value, base) {
  if (typeof value !== 'string' || !value || !base) return null;
  try {
    const parsed = new URL(value, base), target = new URL(base);
    const sameHost = parsed.origin === target.origin || (parsed.protocol === 'http:' && parsed.host === target.host);
    if (sameHost && !parsed.username && !parsed.password && /^\/v1\/media\/[a-zA-Z0-9_./-]+$/.test(parsed.pathname) && !parsed.pathname.includes('..')) return '/api/media' + parsed.pathname.slice(9);
  } catch { /* Invalid URL. */ }
  return null;
}

export function mediaItem(value, base, fallback = 'file') {
  if (typeof value !== 'string' || !value) return null;
  const inline = /^data:(image\/(?:png|jpeg|gif|webp|avif)|audio\/(?:mpeg|wav|ogg|mp4)|video\/(?:mp4|webm));base64,/i.exec(value);
  if (inline && value.length <= 12000000 && /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(inline[0].length))) {
    return { kind: inline[1].split('/')[0].toLowerCase(), url: value };
  }
  if (value.length > 8192) return null;
  let url = safeMediaPath(value, base);
  if (!url && /^\/(?:v1|api)\/media\/[\w./-]+$/.test(value) && !value.includes('..')) url = value.replace(/^\/v1\//, '/api/');
  if (!url && /^\/api\/video\/[\w-]+\/content$/.test(value)) url = value;
  if (!url) {
    try {
      const target = new URL(value);
      if (target.protocol !== 'https:' || target.username || target.password) return null;
      url = target.href;
    } catch { return null; }
  }
  const path = url.split(/[?#]/)[0];
  const kind = /\.(png|jpe?g|webp|gif|avif)$/i.test(path) ? 'image'
    : /\.(mp4|webm|mov)$/i.test(path) ? 'video'
    : /\.(mp3|wav|ogg|m4a|flac)$/i.test(path) ? 'audio' : fallback;
  return { kind, url };
}

export function collectMedia(input, base, fallback = 'file') {
  const items = [];
  let budget = 180;
  function walk(node, kind, depth = 0) {
    if (!node || depth > 5 || items.length >= 12 || --budget < 0) return;
    if (Array.isArray(node)) {
      for (const part of node.slice(0, 24)) walk(part, kind, depth + 1);
      return;
    }
    let value = node;
    if (typeof node === 'object') {
      const type = String(node.type || node.kind || '');
      const hint = type.match(/image|audio|video|file/i)?.[0]?.toLowerCase() || kind;
      for (const key of ['image','audio','video','file']) {
        walk(node[key + '_url'] || node[key], key, depth + 1);
        walk(node[key + 's'], key, depth + 1);
      }
      for (const key of ['data','result','output','artifacts','attachments','content','media']) {
        if (key !== 'content' || Array.isArray(node[key])) walk(node[key], hint, depth + 1);
      }
      kind = hint;
      value = node.url || node.uri;
      const bytes = node.b64_json || node.inlineData?.data || node.inline_data?.data ||
        (node.type === 'image_generation_call' ? node.result : null) ||
        (kind === 'audio' && typeof node.data === 'string' ? node.data : null);
      if (!value && typeof bytes === 'string' && bytes.length <= 12000000) {
        const mime = node.inlineData?.mimeType || node.inline_data?.mime_type || node.mime_type ||
          (kind === 'audio' ? 'audio/' + (node.format === 'mp3' ? 'mpeg' : node.format || 'wav') :
            bytes.startsWith('/9j/') ? 'image/jpeg' : bytes.startsWith('UklGR') ? 'image/webp' :
            bytes.startsWith('R0lGOD') ? 'image/gif' : 'image/png');
        value = 'data:' + mime + ';base64,' + bytes;
      }
    }
    const item = mediaItem(value, base, kind);
    if (item && !items.some(x => x.url === item.url)) items.push(item);
  }
  walk(input, fallback);
  return items;
}

export function chatParts(data, base = '') {
  const choice = data?.choices?.[0];
  const body = choice?.delta ?? choice?.message ?? data;
  const parts = body?.content ?? body?.parts ?? data?.candidates?.[0]?.content?.parts;
  function read(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(read).join('');
    if (value?.type === 'thinking' || value?.type === 'reasoning') return '';
    if (value?.content) return read(value.content);
    if (typeof value?.text === 'string') return value.text;
    return typeof value?.text?.value === 'string' ? value.text.value : '';
  }
  let text = read(parts) || read(choice?.text) || read(data?.output_text) || read(data?.output) ||
    read(data?.delta) || read(data?.text) || read(body?.refusal) || read(body?.audio?.transcript);
  const media = collectMedia([body, data?.candidates?.[0]?.content?.parts], base);
  if (typeof parts === 'string' && /^data:(image|video|audio)\//i.test(parts)) {
    const inline = mediaItem(parts,base);
    if (inline) { media.push(inline); text = ''; }
  }
  if (!text && !media.length && parts && !Array.isArray(parts) && typeof parts === 'object' && !parts.type) {
    text = '```json\n' + JSON.stringify(parts, null, 2) + '\n```';
  }
  if (data?.type === 'response.output_item.done' && data?.item?.type !== 'message') {
    media.push(...collectMedia(data.item, base));
  }
  return { text, media, done: Boolean(choice?.finish_reason || data?.candidates?.[0]?.finishReason ||
    ['message_stop','response.completed'].includes(data?.type)), failed: Boolean(data?.error ||
      ['error','response.failed','response.incomplete'].includes(data?.type)) };
}

export function explainFailure(data) {
  if (data?.error?.code === 'binary_too_large') return '媒体超过 8 MiB，请管理员使用返回文件链接的接口。';
  const message = [data?.error?.code, data?.error?.message, data?.error, data?.detail, data?.message, data?.reason].join(' ');
  if (/地区|国家|地域|region|country|geographic/i.test(message)) return '上游报告所在地区暂不支持此功能。请管理员核对账号权限与服务可用地区。';
  if (/quota|credit|limit|额度|用尽|冷却|余额|限流/i.test(message)) return '生成额度不足或请求受限，请稍后再试或联系管理员核对额度。';
  if (/no.account|无可用|没有可用|未登录|session expired/i.test(message)) return '上游暂无可用账号，请联系管理员检查登录状态。';
  if (/policy|safety|审核|安全策略|违规/i.test(message)) return '上游内容审核未通过，请调整描述。';
  if (/timeout|timed out|超时/i.test(message)) return '上游处理超时，请先检查原任务状态。';
  if (/cancel|取消|expired/i.test(message + ' ' + data?.status)) return '任务已取消或过期。';
  return '';
}
