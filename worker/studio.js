import { products, isPhoto } from '../shared/studio.js';

// Never accept a caller-provided URL, redirects, cookies or provider credentials.
export async function productImage(sku) {
  if (!products.some((p) => p.sku === sku)) return new Response(null, { status: 404 });
  const response = await fetch('https://www.vboxlab.com/catalog/v2/' + sku + '.png', {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    cf: { cacheTtl: 86400, cacheEverything: true },
  });
  if (
    response.status !== 200 ||
    response.headers.get('content-type')?.split(';')[0] !== 'image/png' ||
    Number(response.headers.get('content-length')) > 5000000
  )
    return new Response(null, { status: 502 });
  return new Response(response.body, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
export function studioPayload(data) {
  if (
    data.reference_image !== undefined ||
    !Array.isArray(data.images) ||
    data.images.length < 1 ||
    data.images.length > 3
  )
    return null;
  if (!data.images.every(isPhoto)) return null;
  if (new Set(data.images).size !== data.images.length) return null;
  return { model: 'muse-video-2.0', images: data.images.map((url) => ({ url })) };
}

// Fail closed: some legacy gateways ignore unknown model and images fields.
export async function supportsStudio(config, signal) {
  const response = await fetch(config.base + '/v1/models', {
    headers: { Authorization: 'Bearer ' + config.key },
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return false;
  }
  const data = await response.json().catch(() => null);
  return Array.isArray(data?.data) && data.data.some((row) => row?.id === 'muse-video-2.0');
}

// A short atomic D1 lease covers concurrent tabs. Never replay a paid POST.
export async function reserveVideo(db, fingerprint, now) {
  const result = await db
    .prepare(
      `INSERT INTO rate_limits(key,count,reset_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET reset_at=excluded.reset_at
    WHERE rate_limits.reset_at <= ?`,
    )
    .bind('studio:' + fingerprint, now + 60, now)
    .run();
  return result.meta.changes === 1;
}
