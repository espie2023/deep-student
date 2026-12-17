import type { Page } from './analysis';
function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w);
  c.height = Math.ceil(h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  return { c, ctx };
}
export async function transform(image: string, rotate = false, limit = 1200) {
  const i = new Image();
  i.src = image;
  await i.decode();
  const s = Math.min(1, limit / Math.max(i.width, i.height)),
    w = i.width * s,
    h = i.height * s;
  const { ctx, c } = canvas(rotate ? h : w, rotate ? w : h);
  if (rotate) {
    ctx.translate(h, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.drawImage(i, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.91);
}
export async function importPages(files: FileList) {
  const result: Page[] = [];
  for (const f of Array.from(files)) {
    const role = '自动识别';
    if (/\.pdf$/i.test(f.name)) {
      const pdf = await import('pdfjs-dist');
      pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      const task = pdf.getDocument({ data: await f.arrayBuffer(), isEvalSupported: false });
      try {
        const doc = await task.promise;
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n),
            size = page.getViewport({ scale: 1 }),
            viewport = page.getViewport({ scale: 2100 / Math.max(size.width, size.height) });
          const { c } = canvas(viewport.width, viewport.height);
          await page.render({ canvas: c, viewport }).promise;
          result.push({ name: f.name + ' · ' + n, role, image: c.toDataURL('image/jpeg', 0.92) });
          page.cleanup();
        }
      } finally {
        await task.destroy();
      }
    } else {
      if (!/\.(png|jpg|jpeg)$/i.test(f.name)) throw Error('仅支持 PDF、JPG 和 PNG');
      const url = URL.createObjectURL(f);
      try {
        result.push({ name: f.name, role, image: await transform(url, false, 2200) });
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  }
  return result;
}
