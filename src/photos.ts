export async function jpeg(blob: Blob) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(blob.type) || blob.size > 5_000_000)
    throw Error('请选择 5 MB 以内的 JPG、PNG 或 WebP。');
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw Error('无法解码图片，请重新选择。');
  });
  try {
    if (bitmap.width * bitmap.height > 24000000) throw Error('参考图超过 2400 万像素。');
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.88);
    if (url.length > 1400000) throw Error('压缩后仍超过 1 MB，请缩小图片。');
    return url;
  } finally {
    bitmap.close();
  }
}
