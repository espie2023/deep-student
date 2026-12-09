import { invoke } from '@tauri-apps/api/core';
import type {
  GraphicKind,
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutInlineNode,
  ResolvedAssetBundle,
  ResolvedGraphicAsset,
  ResolvedImageAsset,
} from '../model/types';
import { extractSvgVectorPrimitives } from './svgToVectorPrimitives';

const formulaPngCache = new Map<string, ResolvedImageAsset>();
const graphicAssetCache = new Map<string, ResolvedGraphicAsset>();

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function detectImageDimensions(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg'): { width: number; height: number } {
  // PNG IHDR
  if (mime === 'image/png' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }
  // JPEG SOF0/SOF2
  if (mime === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        return { width, height };
      }
      const len = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (len < 2) break;
      offset += 2 + len;
    }
  }
  return { width: 600, height: 400 };
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function normalizeToPngOrJpeg(dataUrl: string, key: string, alt?: string): Promise<ResolvedImageAsset> {
  const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (!match) {
    throw new Error(`无法解析图片数据: ${key}`);
  }
  const rawMime = match[1].toLowerCase();
  if (rawMime === 'image/png' || rawMime === 'image/jpeg' || rawMime === 'image/jpg') {
    const mime: 'image/png' | 'image/jpeg' = rawMime === 'image/png' ? 'image/png' : 'image/jpeg';
    const bytes = base64ToUint8Array(match[2].replace(/\s+/g, ''));
    const { width, height } = detectImageDimensions(bytes, mime);
    return { key, dataUrl: `data:${mime};base64,${match[2].replace(/\s+/g, '')}`, bytes, mime, widthPx: width, heightPx: height, alt };
  }

  // WebP / SVG / GIF 等通过浏览器 Canvas 转 PNG（确保 Word / PDF / WSD 100% 兼容）
  if (typeof document !== 'undefined') {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.naturalWidth || 600);
    canvas.height = Math.max(1, img.naturalHeight || 400);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      const pngDataUrl = canvas.toDataURL('image/png');
      const pngBase64 = pngDataUrl.split(',')[1] ?? '';
      const bytes = base64ToUint8Array(pngBase64);
      return {
        key,
        dataUrl: pngDataUrl,
        bytes,
        mime: 'image/png',
        widthPx: canvas.width,
        heightPx: canvas.height,
        alt,
      };
    }
  }

  const bytes = base64ToUint8Array(match[2].replace(/\s+/g, ''));
  return { key, dataUrl, bytes, mime: 'image/png', widthPx: 600, heightPx: 400, alt };
}

export async function resolveImageSrc(src: string, alt?: string): Promise<ResolvedImageAsset | null> {
  try {
    if (src.startsWith('data:image/')) {
      return await normalizeToPngOrJpeg(src, src, alt);
    }
    if (src.startsWith('attachment://')) {
      const id = src.slice('attachment://'.length);
      const result = await invoke<{ found: boolean; content: string | null; mime?: string | null }>(
        'vfs_get_attachment_content',
        { attachmentId: id },
      );
      if (!result.found || !result.content) return null;
      const mime = result.mime || 'image/png';
      return await normalizeToPngOrJpeg(`data:${mime};base64,${result.content}`, src, alt);
    }
    const resp = await fetch(src);
    if (!resp.ok) return null;
    const dataUrl = await blobToDataUrl(await resp.blob());
    return await normalizeToPngOrJpeg(dataUrl, src, alt);
  } catch {
    return null;
  }
}

export async function svgMarkupToPngAsset(
  svgMarkup: string,
  key: string,
  scale = 3,
): Promise<ResolvedImageAsset | undefined> {
  if (typeof document === 'undefined') return undefined;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
    const svgEl = doc.documentElement;
    if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') return undefined;

    if (!svgEl.getAttribute('xmlns')) {
      svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }
    const vb = svgEl.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    const baseW = parseFloat(svgEl.getAttribute('width') ?? '') || (vb && vb[2] > 0 ? vb[2] : 480);
    const baseH = parseFloat(svgEl.getAttribute('height') ?? '') || (vb && vb[3] > 0 ? vb[3] : 300);
    svgEl.setAttribute('width', String(baseW));
    svgEl.setAttribute('height', String(baseH));

    const serialized = new XMLSerializer().serializeToString(svgEl);
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(baseW * scale));
      canvas.height = Math.max(1, Math.round(baseH * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, baseW, baseH);
      const dataUrl = canvas.toDataURL('image/png');
      const base64 = dataUrl.split(',')[1] ?? '';
      return {
        key,
        dataUrl,
        bytes: base64ToUint8Array(base64),
        mime: 'image/png',
        widthPx: canvas.width,
        heightPx: canvas.height,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return undefined;
  }
}

async function renderGraphicToSvgMarkup(kind: GraphicKind, source: string): Promise<string | undefined> {
  if (kind === 'svg') return source.trim();
  if (typeof document === 'undefined') return undefined;

  try {
    if (kind === 'mermaid') {
      const { default: mermaid } = await import('mermaid');
      mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' });
      const id = `handout-mmd-${Math.random().toString(36).slice(2, 9)}`;
      const { svg } = await mermaid.render(id, source);
      return svg;
    }
    if (kind === 'dot') {
      const { instance } = await import('@viz-js/viz');
      const viz = await instance();
      const svgEl = viz.renderSVGElement(source);
      return new XMLSerializer().serializeToString(svgEl);
    }
    if (kind === 'molecule-2d') {
      const firstRecord = source.split(/^\s*\$\$\$\$\s*$/m)[0];
      const ocl: any = await import('openchemlib');
      const mol = ocl.Molecule.fromMolfile(firstRecord);
      return mol.toSVG(460, 280);
    }
    if (kind === 'smiles') {
      const ocl: any = await import('openchemlib');
      const mol = ocl.Molecule.fromSmiles(source.trim());
      return mol.toSVG(260, 140);
    }
    if (kind === 'abc') {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-9999px;top:0;width:540px;';
      document.body.appendChild(host);
      try {
        const abcModule: any = await import('abcjs/src/api/abc_tunebook_svg.js');
        const renderAbc = abcModule.default ?? abcModule;
        renderAbc(host, source, { responsive: 'resize', add_classes: false });
        const svgEl = host.querySelector('svg');
        return svgEl ? new XMLSerializer().serializeToString(svgEl) : undefined;
      } finally {
        host.remove();
      }
    }
    if (kind === 'wavedrom') {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(host);
      try {
        const waveModule: any = await import('wavedrom');
        const wave = waveModule.default ?? waveModule;
        wave.renderWaveElement(0, JSON.parse(source), host, wave.waveSkin);
        const svgEl = host.querySelector('svg');
        return svgEl ? new XMLSerializer().serializeToString(svgEl) : undefined;
      } finally {
        host.remove();
      }
    }
    if (kind === 'vega-lite') {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(host);
      try {
        const [embedModule, { expressionInterpreter }] = await Promise.all([
          import('vega-embed'),
          import('vega-interpreter'),
        ]);
        const embed: any = embedModule.default ?? embedModule;
        const result = await embed(host, JSON.parse(source), {
          actions: false,
          renderer: 'svg',
          ast: true,
          expr: expressionInterpreter,
        });
        const svgEl = host.querySelector('svg');
        const out = svgEl ? new XMLSerializer().serializeToString(svgEl) : undefined;
        result.finalize?.();
        return out;
      } finally {
        host.remove();
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

let katexModulePromise: Promise<typeof import('katex').default> | null = null;
let katexInlinedCssPromise: Promise<string> | null = null;

export async function loadKatex(): Promise<typeof import('katex').default> {
  katexModulePromise ??= (async () => {
    const { default: katex } = await import('katex');
    await import('katex/contrib/mhchem');
    await import('katex/dist/katex.min.css');
    return katex;
  })().catch((err) => {
    katexModulePromise = null;
    throw err;
  });
  return katexModulePromise;
}

/**
 * 一次性抽取 KaTeX 样式规则与 `.woff2` 字体并内联为 data URL（约 350 KB），
 * 全生命周期仅执行一次，避免每次渲染都扫描全页 Tailwind/Noto 样式表导致卡死与内存膨胀。
 */
export async function getInlinedKatexCss(): Promise<string> {
  if (typeof document === 'undefined' || typeof fetch === 'undefined') return '';
  katexInlinedCssPromise ??= (async () => {
    await loadKatex();
    const styleRules: string[] = [];
    const fontFaceRules: Array<{ cssText: string; baseHref: string }> = [];

    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      const baseHref = sheet.href || window.location.href;
      for (const rule of Array.from(rules)) {
        if (rule.type === CSSRule.FONT_FACE_RULE) {
          if (/KaTeX_/i.test(rule.cssText)) {
            fontFaceRules.push({ cssText: rule.cssText, baseHref });
          }
        } else if (rule.type === CSSRule.STYLE_RULE) {
          const sr = rule as CSSStyleRule;
          if (sr.selectorText && sr.selectorText.includes('.katex')) {
            styleRules.push(sr.cssText);
          }
        }
      }
    }

    // 仅抓取 woff2 字体并并行转为 data URL（共 ~296 KB）
    const urlToDataUrl = new Map<string, string>();
    const urlsToFetch = new Set<string>();
    const woff2Extract = fontFaceRules.map(({ cssText, baseHref }) => {
      const m = cssText.match(/url\((['"]?)([^'")\s]+\.woff2(?:\?[^'")\s]*)?)\1\)/i);
      if (!m) return { cssText, absUrl: null as string | null };
      try {
        const absUrl = new URL(m[2], baseHref).href;
        urlsToFetch.add(absUrl);
        return { cssText, absUrl };
      } catch {
        return { cssText, absUrl: null as string | null };
      }
    });

    await Promise.all(
      [...urlsToFetch].map(async (absUrl) => {
        try {
          const resp = await fetch(absUrl);
          if (!resp.ok) return;
          const dataUrl = await blobToDataUrl(await resp.blob());
          urlToDataUrl.set(absUrl, dataUrl);
        } catch {
          // ignore individual font failure
        }
      }),
    );

    const inlinedFontFaces: string[] = [];
    for (const item of woff2Extract) {
      if (!item.absUrl) continue;
      const dataUrl = urlToDataUrl.get(item.absUrl);
      if (!dataUrl) continue;
      const rewritten = item.cssText.replace(/src\s*:[^;}]+/i, `src: url("${dataUrl}") format("woff2")`);
      inlinedFontFaces.push(rewritten);
    }

    return `${inlinedFontFaces.join('\n')}\n${styleRules.join('\n')}`;
  })().catch(() => {
    katexInlinedCssPromise = null;
    return '';
  });
  return katexInlinedCssPromise;
}

export interface HtmlBatchRenderItem {
  id: string;
  html: string;
  widthPt: number;
  fontSizePt: number;
  color: string;
  align?: 'left' | 'center' | 'right';
}

export interface HtmlBatchRenderedSlice {
  dataUrl: string;
  widthPt: number;
  heightPt: number;
}

const PT_TO_PX = 4 / 3;
const PX_TO_PT = 0.75;

/**
 * 将多个含复杂 KaTeX 行内/行间公式的段落按宽度分组、每批 16 条合并渲染到单张 SVG `<foreignObject>`
 * 并切片输出无 alpha 通道的 2.2x 高清 JPEG（pdfkit 零拷贝直嵌，0 WebWorker 开销）。
 */
export async function renderHtmlBatchToJpegs(
  items: readonly HtmlBatchRenderItem[],
  opts?: {
    scale?: number;
    maxSliceHeightPt?: number;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<Map<string, HtmlBatchRenderedSlice[]>> {
  const result = new Map<string, HtmlBatchRenderedSlice[]>();
  if (items.length === 0 || typeof document === 'undefined') return result;

  const scale = opts?.scale ?? 2.2;
  const maxSliceHeightPx = Math.max(240, Math.round((opts?.maxSliceHeightPt ?? 540) * PT_TO_PX));
  const inlinedCss = await getInlinedKatexCss();

  // 按目标宽度分桶（通常仅有正文宽度、双列选项宽度、四列选项宽度 2~3 个桶）
  const buckets = new Map<number, HtmlBatchRenderItem[]>();
  for (const item of items) {
    const wKey = Math.max(60, Math.round(item.widthPt));
    const list = buckets.get(wKey) ?? [];
    list.push(item);
    buckets.set(wKey, list);
  }

  let doneCount = 0;
  const totalCount = items.length;
  const BATCH_SIZE = 16;

  for (const [widthPt, group] of buckets.entries()) {
    const widthPx = Math.max(80, Math.round(widthPt * PT_TO_PX));

    for (let start = 0; start < group.length; start += BATCH_SIZE) {
      const sliceItems = group.slice(start, start + BATCH_SIZE);
      const host = document.createElement('div');
      host.className = 'h-b-sheet';
      host.style.cssText =
        `all:initial;position:fixed;left:-10000px;top:0;display:block;width:${widthPx}px;background:#ffffff;color:#111827;`
        + `font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",-apple-system,BlinkMacSystemFont,sans-serif;`
        + `box-sizing:border-box;`;

      const measureStyle = document.createElement('style');
      measureStyle.textContent = `.h-b-sheet .h-b-item .katex{font-size:1.05em;}`;
      host.appendChild(measureStyle);

      const itemEls: HTMLDivElement[] = [];
      for (const it of sliceItems) {
        const fsPx = (it.fontSizePt * PT_TO_PX).toFixed(2);
        const align = it.align ?? 'left';
        const div = document.createElement('div');
        div.className = 'h-b-item';
        div.style.cssText =
          `box-sizing:border-box;width:${widthPx}px;padding:4px 0 5px 0;margin:0;background:#ffffff;color:${it.color};`
          + `font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",-apple-system,BlinkMacSystemFont,sans-serif;`
          + `font-size:${fsPx}px;line-height:1.65;text-align:${align};word-break:break-word;overflow-wrap:anywhere;`;
        div.innerHTML = it.html;
        host.appendChild(div);
        itemEls.push(div);
      }

      document.body.appendChild(host);
      let sheet: HTMLCanvasElement | null = null;
      let tile: HTMLCanvasElement | null = null;
      try {
        await document.fonts.ready;
        // 测量每个段落的真实高度，并分配严格互不重叠的绝对定位槽位，彻底消除批次内纵向漂移
        let cursorY = 0;
        const SLOT_GAP = 6;
        const itemMetrics = itemEls.map((el, idx) => {
          const r = el.getBoundingClientRect();
          const measuredH = Math.max(12, Math.ceil(r.height) + 4);
          let lineBoxes: Array<{ top: number; bottom: number }> | null = null;
          if (measuredH > maxSliceHeightPx) {
            const boxes: Array<{ top: number; bottom: number }> = [];
            const walk = (node: Node) => {
              if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const cr of Array.from(range.getClientRects())) {
                  if (cr.height > 0) boxes.push({ top: cr.top - r.top, bottom: cr.bottom - r.top });
                }
              } else if (node instanceof HTMLElement) {
                if (node.classList.contains('katex') || node.tagName === 'IMG') {
                  const cr = node.getBoundingClientRect();
                  if (cr.height > 0) boxes.push({ top: cr.top - r.top, bottom: cr.bottom - r.top });
                } else {
                  node.childNodes.forEach(walk);
                }
              }
            };
            walk(el);
            lineBoxes = boxes;
          }
          const slotTop = cursorY;
          cursorY += measuredH + SLOT_GAP;
          return { id: sliceItems[idx].id, top: slotTop, height: measuredH, lineBoxes };
        });

        const totalH = Math.max(16, cursorY);
        // 用绝对定位锁定每个槽位坐标，确保即使个别字体微差也绝不会串行或裁切相邻段落
        const positionedStage = document.createElement('div');
        positionedStage.className = 'h-b-sheet';
        positionedStage.style.cssText = `position:relative;width:${widthPx}px;height:${totalH}px;background:#ffffff;margin:0;padding:0;`;
        itemEls.forEach((el, idx) => {
          const m = itemMetrics[idx];
          el.style.position = 'absolute';
          el.style.left = '0';
          el.style.top = `${m.top}px`;
          el.style.height = `${m.height}px`;
          el.style.overflow = 'hidden';
          positionedStage.appendChild(el);
        });
        const xhtml = new XMLSerializer().serializeToString(positionedStage);
        host.remove();

        const safeCss = `${inlinedCss}\n.h-b-sheet .h-b-item .katex{font-size:1.05em;}`.replace(/\]\]>/g, ']]]]><![CDATA[>');
        const svg =
          `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${totalH}">`
          + `<foreignObject width="100%" height="100%">`
          + `<div xmlns="http://www.w3.org/1999/xhtml"><style><![CDATA[${safeCss}]]></style>${xhtml}</div>`
          + `</foreignObject></svg>`;

        const img = new Image();
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        await img.decode();

        sheet = document.createElement('canvas');
        sheet.width = Math.max(2, Math.round(widthPx * scale));
        sheet.height = Math.max(2, Math.round(totalH * scale));
        const sctx = sheet.getContext('2d');
        if (!sctx) continue;
        sctx.fillStyle = '#ffffff';
        sctx.fillRect(0, 0, sheet.width, sheet.height);
        sctx.scale(scale, scale);
        sctx.drawImage(img, 0, 0);

        tile = document.createElement('canvas');
        const tctx = tile.getContext('2d');
        if (!tctx) continue;

        for (const m of itemMetrics) {
          const slices: HtmlBatchRenderedSlice[] = [];
          let curY = 0;
          while (curY < m.height - 0.5) {
            let endY = Math.min(m.height, curY + maxSliceHeightPx);
            if (endY < m.height && m.lineBoxes && m.lineBoxes.length > 0) {
              const safeCuts = m.lineBoxes
                .map((b) => b.bottom + 1.5)
                .filter(
                  (y) =>
                    y > curY + 24
                    && y <= endY
                    && !m.lineBoxes!.some((b) => b.top < y - 0.5 && b.bottom > y + 0.5),
                );
              if (safeCuts.length > 0) {
                endY = Math.max(...safeCuts);
              }
            }
            const segH = Math.max(4, endY - curY);
            const sy = Math.max(0, Math.floor((m.top + curY) * scale));
            const sh = Math.max(2, Math.min(sheet.height - sy, Math.ceil(segH * scale)));
            if (sh <= 0) break;

            tile.width = sheet.width;
            tile.height = sh;
            tctx.fillStyle = '#ffffff';
            tctx.fillRect(0, 0, tile.width, tile.height);
            tctx.drawImage(sheet, 0, sy, sheet.width, sh, 0, 0, tile.width, sh);

            slices.push({
              dataUrl: tile.toDataURL('image/jpeg', 0.95),
              widthPt,
              heightPt: Math.max(6, Math.round(segH * PX_TO_PT * 10) / 10),
            });
            curY = endY;
          }
          if (slices.length > 0) result.set(m.id, slices);
        }
      } catch (err) {
        console.warn('[HandoutPDF] batch KaTeX render fallback:', err);
      } finally {
        if (host.parentNode) host.remove();
        if (sheet) {
          sheet.width = 0;
          sheet.height = 0;
        }
        if (tile) {
          tile.width = 0;
          tile.height = 0;
        }
      }

      doneCount += sliceItems.length;
      opts?.onProgress?.(doneCount, totalCount);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return result;
}

export async function renderFormulaToPng(latex: string, display: boolean): Promise<ResolvedImageAsset | null> {
  const cacheKey = `${display ? 'D' : 'I'}:${latex}`;
  const cached = formulaPngCache.get(cacheKey);
  if (cached) return cached;
  if (typeof document === 'undefined') return null;

  try {
    const [katex, inlinedCss] = await Promise.all([loadKatex(), getInlinedKatexCss()]);
    const scale = 2.5;
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;left:-10000px;top:0;display:inline-block;width:max-content;max-width:650px;padding:3px 4px;color:#000000;background:#ffffff;font-size:15px;line-height:1.4;';
    el.innerHTML = katex.renderToString(latex, {
      output: 'html',
      displayMode: display,
      throwOnError: false,
      trust: false,
      strict: 'ignore',
    });
    document.body.appendChild(el);
    let canvas: HTMLCanvasElement | null = null;
    try {
      await document.fonts.ready;
      const bounds = el.getBoundingClientRect();
      const w = Math.max(8, Math.ceil(bounds.width) + 2);
      const h = Math.max(8, Math.ceil(bounds.height) + 2);
      const xhtml = new XMLSerializer().serializeToString(el);
      el.remove();

      const normalizedXhtml = xhtml.replace(/position:\s*fixed;[^"]*?display:/i, 'position:static;display:');
      const safeCss = inlinedCss.replace(/\]\]>/g, ']]]]><![CDATA[>');
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">`
        + `<foreignObject width="100%" height="100%">`
        + `<div xmlns="http://www.w3.org/1999/xhtml"><style><![CDATA[${safeCss}]]></style>${normalizedXhtml}</div>`
        + `</foreignObject></svg>`;

      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await img.decode();

      canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);

      const dataUrl = canvas.toDataURL('image/png');
      const base64 = dataUrl.split(',')[1] ?? '';
      const bytes = base64ToUint8Array(base64);
      const asset: ResolvedImageAsset = {
        key: cacheKey,
        dataUrl,
        bytes,
        mime: 'image/png',
        widthPx: canvas.width,
        heightPx: canvas.height,
      };
      formulaPngCache.set(cacheKey, asset);
      return asset;
    } finally {
      if (el.parentNode) el.remove();
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  } catch {
    return null;
  }
}

function collectAssetsFromInlines(
  runs: HandoutInlineNode[],
  imageRefs: Map<string, { src: string; alt?: string }>,
  graphicRefs: Map<string, { kind: GraphicKind; source: string }>,
  formulaRefs: Map<string, { latex: string; display: boolean }>,
): void {
  for (const run of runs) {
    if (run.kind === 'image') {
      imageRefs.set(run.assetKey, { src: run.src, alt: run.alt });
    } else if (run.kind === 'graphic_inline') {
      graphicRefs.set(run.assetKey, { kind: run.graphicKind, source: run.source });
    } else if (run.kind === 'math') {
      formulaRefs.set(`${run.display ? 'D' : 'I'}:${run.latex}`, { latex: run.latex, display: run.display });
    }
  }
}

function collectAssetsFromBlocks(
  blocks: HandoutBlockIR[],
  imageRefs: Map<string, { src: string; alt?: string }>,
  graphicRefs: Map<string, { kind: GraphicKind; source: string }>,
  formulaRefs: Map<string, { latex: string; display: boolean }>,
): void {
  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      collectAssetsFromInlines(block.runs, imageRefs, graphicRefs, formulaRefs);
    } else if (block.kind === 'math_block') {
      formulaRefs.set(`D:${block.latex}`, { latex: block.latex, display: true });
    } else if (block.kind === 'image_block') {
      imageRefs.set(block.assetKey, { src: block.src, alt: block.alt });
    } else if (block.kind === 'graphic_block') {
      graphicRefs.set(block.assetKey, { kind: block.graphicKind, source: block.source });
    } else if (block.kind === 'table') {
      block.headers.forEach((h) => collectAssetsFromInlines(h, imageRefs, graphicRefs, formulaRefs));
      block.rows.forEach((row) => row.forEach((cell) => collectAssetsFromInlines(cell, imageRefs, graphicRefs, formulaRefs)));
    } else if (block.kind === 'option_grid') {
      block.options.forEach((opt) => collectAssetsFromInlines(opt.runs, imageRefs, graphicRefs, formulaRefs));
    } else if (block.kind === 'callout') {
      collectAssetsFromBlocks(block.blocks, imageRefs, graphicRefs, formulaRefs);
    } else if (block.kind === 'answer_box' && block.answerBlocks) {
      collectAssetsFromBlocks(block.answerBlocks, imageRefs, graphicRefs, formulaRefs);
    }
  }
}

export async function resolveHandoutAssets(
  ir: HandoutDocumentIR,
  opts: { renderFormulas?: boolean; onProgress?: (stage: string) => void } = {},
): Promise<ResolvedAssetBundle> {
  const imageRefs = new Map<string, { src: string; alt?: string }>();
  const graphicRefs = new Map<string, { kind: GraphicKind; source: string }>();
  const formulaRefs = new Map<string, { latex: string; display: boolean }>();

  collectAssetsFromBlocks(ir.blocks, imageRefs, graphicRefs, formulaRefs);

  const images = new Map<string, ResolvedImageAsset>();
  const graphics = new Map<string, ResolvedGraphicAsset>();
  const formulaImages = new Map<string, ResolvedImageAsset>();

  if (imageRefs.size > 0) {
    opts.onProgress?.(`正在加载插图（共 ${imageRefs.size} 张）…`);
    await Promise.all(
      [...imageRefs.entries()].map(async ([key, ref]) => {
        const resolved = await resolveImageSrc(ref.src, ref.alt);
        if (resolved) images.set(key, { ...resolved, key });
      }),
    );
  }

  let graphicIdx = 0;
  for (const [key, ref] of graphicRefs.entries()) {
    graphicIdx += 1;
    opts.onProgress?.(`正在解析图形对象 (${graphicIdx}/${graphicRefs.size})…`);
    const cached = graphicAssetCache.get(key);
    if (cached) {
      graphics.set(key, cached);
      continue;
    }
    const svgMarkup = await renderGraphicToSvgMarkup(ref.kind, ref.source);
    const vectorPrimitives = svgMarkup ? (extractSvgVectorPrimitives(svgMarkup) ?? undefined) : undefined;
    const pngAsset = svgMarkup ? await svgMarkupToPngAsset(svgMarkup, key, 2.5) : undefined;
    const asset: ResolvedGraphicAsset = {
      key,
      kind: ref.kind,
      source: ref.source,
      svgMarkup,
      pngAsset,
      vectorPrimitives,
    };
    graphicAssetCache.set(key, asset);
    graphics.set(key, asset);
  }

  if (opts.renderFormulas && formulaRefs.size > 0) {
    let formulaIdx = 0;
    for (const [key, ref] of formulaRefs.entries()) {
      formulaIdx += 1;
      if (formulaIdx === 1 || formulaIdx % 10 === 0 || formulaIdx === formulaRefs.size) {
        opts.onProgress?.(`正在渲染公式 (${formulaIdx}/${formulaRefs.size})…`);
      }
      const png = await renderFormulaToPng(ref.latex, ref.display);
      if (png) formulaImages.set(key, png);
    }
  }

  return { images, graphics, formulaImages };
}

export { uint8ArrayToBase64, base64ToUint8Array };
