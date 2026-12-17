import type { PageRef } from './analysis';

export const DEFAULT_PAGE_MAX_EDGE = 2048;

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w);
  c.height = Math.ceil(h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  return { c, ctx };
}

export async function hashDataUrl(dataUrl: string): Promise<string> {
  const payload = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
  const bytes = new TextEncoder().encode(payload);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32);
  }
  // Deterministic fallback hash for non-secure contexts
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i]!, 0x01000193);
    h2 = Math.imul(h2 ^ bytes[i]!, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).slice(0, 32);
}

/**
 * High-resolution image transform (default 2048px long edge, quality 0.92).
 * Preserves thin red teacher marks, negative signs, bubble grids, and subscripts.
 */
export async function transform(
  source: string | Blob,
  rotate = false,
  limit = DEFAULT_PAGE_MAX_EDGE,
): Promise<{ dataUrl: string; width: number; height: number; hash: string }> {
  let width = 0;
  let height = 0;
  let draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  let cleanup: (() => void) | undefined;

  if (source instanceof Blob && typeof createImageBitmap === 'function') {
    try {
      // Automatically corrects EXIF orientation on mobile photos
      const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
      width = bitmap.width;
      height = bitmap.height;
      draw = (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h);
      cleanup = () => bitmap.close();
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  if (!width) {
    const img = new Image();
    let objectUrl = '';
    if (source instanceof Blob) {
      objectUrl = URL.createObjectURL(source);
      img.src = objectUrl;
    } else {
      img.crossOrigin = 'anonymous';
      img.src = source;
    }
    try {
      await img.decode();
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
    width = img.naturalWidth || img.width;
    height = img.naturalHeight || img.height;
    draw = (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h);
  }

  try {
    const scale = Math.min(1, limit / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const outW = rotate ? h : w;
    const outH = rotate ? w : h;
    const { ctx, c } = canvas(outW, outH);
    if (rotate) {
      ctx.translate(h, 0);
      ctx.rotate(Math.PI / 2);
    }
    draw!(ctx, w, h);
    const dataUrl = c.toDataURL('image/jpeg', 0.92);
    const hash = await hashDataUrl(dataUrl);
    return { dataUrl, width: outW, height: outH, hash };
  } finally {
    cleanup?.();
  }
}

export async function importPages(files: FileList | File[]): Promise<PageRef[]> {
  const result: PageRef[] = [];
  for (const f of Array.from(files)) {
    const guessedRole = /答题卡|卡/.test(f.name)
      ? '答题卡'
      : /答案|解析|评分/.test(f.name)
        ? '答案与批改'
        : /试卷|卷/.test(f.name)
          ? '试卷'
          : '自动识别';
    if (/\.pdf$/i.test(f.name)) {
      const pdf = await import('pdfjs-dist');
      pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      const task = pdf.getDocument({ data: await f.arrayBuffer(), isEvalSupported: false });
      try {
        const doc = await task.promise;
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          const size = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({
            scale: DEFAULT_PAGE_MAX_EDGE / Math.max(size.width, size.height),
          });
          const { c } = canvas(viewport.width, viewport.height);
          await page.render({ canvas: c, viewport }).promise;
          const dataUrl = c.toDataURL('image/jpeg', 0.92);
          const hash = await hashDataUrl(dataUrl);
          result.push({
            hash,
            name: `${f.name} · 第 ${n} 页`,
            role: guessedRole,
            rotation: 0,
            width: c.width,
            height: c.height,
            image: dataUrl,
          });
          page.cleanup();
        }
      } finally {
        await task.destroy();
      }
    } else {
      if (!/\.(png|jpg|jpeg)$/i.test(f.name)) throw Error('仅支持 PDF、JPG 和 PNG 文件');
      const rendered = await transform(f, false, DEFAULT_PAGE_MAX_EDGE);
      result.push({
        hash: rendered.hash,
        name: f.name,
        role: guessedRole,
        rotation: 0,
        width: rendered.width,
        height: rendered.height,
        image: rendered.dataUrl,
      });
    }
  }
  return result;
}
