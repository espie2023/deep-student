import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { renderPageNumberText } from '../../model/templates';
import type {
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutInlineNode,
  ResolvedAssetBundle,
  ResolvedImageAsset,
} from '../../model/types';
import { astToPlainText, parseLatexMathAst } from '../../parser/latexMathAst';
import {
  loadKatex,
  renderHtmlBatchToJpegs,
  type HtmlBatchRenderItem,
  type HtmlBatchRenderedSlice,
} from '../../parser/assetResolver';
import { canRenderMathInlineInPdf, renderInlineMathToPdfRuns } from './pdfMathInline';

const MM_TO_PT = 2.83464567;

let pdfFontsPromise: Promise<Record<string, string>> | null = null;
let pdfMakeFontsInitialized = false;
const fastImageCache = new Map<string, string>();

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function loadBundledNotoFonts(): Promise<Record<string, string>> {
  pdfFontsPromise ??= Promise.all(
    (['Regular', 'Bold'] as const).map(async (weight) => {
      const baseUrl = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL ? import.meta.env.BASE_URL : '/';
      const resp = await fetch(`${baseUrl}fonts/paper-export/NotoSansSC-${weight}.ttf`);
      if (!resp.ok || resp.headers.get('content-type')?.includes('text/html')) {
        throw new Error(`无法加载内置中文字体 NotoSansSC-${weight}.ttf`);
      }
      return [`NotoSansSC-${weight}.ttf`, await blobToBase64(await resp.blob())] as const;
    }),
  )
    .then((entries) => Object.fromEntries(entries))
    .catch((err) => {
      pdfFontsPromise = null;
      throw err;
    });
  return pdfFontsPromise;
}

/**
 * pdfkit 在嵌入含 Alpha 通道（colorType 4/6）的 PNG 时，会为每张图启动 WebWorker 做
 * splitAlphaChannel + 双重 deflateSync，极慢且耗内存。
 * 将含透明通道的 PNG 预先铺白底转为 JPEG，pdfkit 可零拷贝直嵌（~0.05ms/张）。
 */
async function ensurePdfFastImage(img: ResolvedImageAsset): Promise<string> {
  if (img.mime === 'image/jpeg') return img.dataUrl;
  const cached = fastImageCache.get(img.key);
  if (cached) return cached;

  // 检测 PNG IHDR colorType (offset 25): 0=Gray, 2=RGB 无透明通道，可直接走 pdfkit 快速通道
  const hasAlpha =
    img.bytes.length >= 26
    && img.bytes[0] === 0x89
    && img.bytes[1] === 0x50
    && (img.bytes[25] === 4 || img.bytes[25] === 6);

  if (!hasAlpha || typeof document === 'undefined') {
    return img.dataUrl;
  }

  let canvas: HTMLCanvasElement | null = null;
  try {
    const el = new Image();
    el.src = img.dataUrl;
    await el.decode();
    const w = Math.max(1, el.naturalWidth || img.widthPx || 600);
    const h = Math.max(1, el.naturalHeight || img.heightPx || 400);
    canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return img.dataUrl;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(el, 0, 0, w, h);
    const jpegUrl = canvas.toDataURL('image/jpeg', 0.94);
    fastImageCache.set(img.key, jpegUrl);
    return jpegUrl;
  } catch {
    return img.dataUrl;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

function fitImagePt(img: ResolvedImageAsset, maxWidthPt: number, maxHeightPt = 115): [number, number] {
  const wPt = Math.max(10, img.widthPx * 0.75);
  const hPt = Math.max(10, img.heightPx * 0.75);
  const scale = Math.min(1, maxWidthPt / wPt, maxHeightPt / hPt);
  return [Math.max(10, Math.round(wPt * scale)), Math.max(10, Math.round(hPt * scale))];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function runsNeedKatexParagraph(runs: readonly HandoutInlineNode[]): boolean {
  for (const run of runs) {
    if (run.kind === 'math' && !canRenderMathInlineInPdf(run.latex, run.display)) {
      return true;
    }
    if (run.kind === 'graphic_inline') {
      return true;
    }
  }
  return false;
}

interface BatchPlaceholder {
  readonly __handoutBatchId: string;
  readonly fallback: Content;
  readonly margin?: [number, number, number, number];
  readonly alignment?: 'left' | 'center' | 'right';
}

function isBatchPlaceholder(node: unknown): node is BatchPlaceholder {
  return Boolean(node && typeof node === 'object' && '__handoutBatchId' in node);
}

export async function exportHandoutToPdf(
  ir: HandoutDocumentIR,
  assets: ResolvedAssetBundle,
  opts?: { vfsFonts?: Record<string, string>; onProgress?: (stage: string) => void },
): Promise<Uint8Array> {
  const tStart = performance.now();
  opts?.onProgress?.('正在初始化 PDF 排版引擎与中文字体…');

  const [{ default: pdfMake }, vfsFonts] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    opts?.vfsFonts ? Promise.resolve(opts.vfsFonts) : loadBundledNotoFonts(),
  ]);

  if (!pdfMakeFontsInitialized || opts?.vfsFonts) {
    pdfMake.addVirtualFileSystem(vfsFonts);
    pdfMake.addFonts({
      HandoutFont: {
        normal: 'NotoSansSC-Regular.ttf',
        bold: 'NotoSansSC-Bold.ttf',
        italics: 'NotoSansSC-Regular.ttf',
        bolditalics: 'NotoSansSC-Bold.ttf',
      },
    });
    if (!opts?.vfsFonts) pdfMakeFontsInitialized = true;
  }

  const tFonts = performance.now();

  const pageW = Math.round(ir.pageSetup.widthMm * MM_TO_PT);
  const pageH = Math.round(ir.pageSetup.heightMm * MM_TO_PT);
  const mL = Math.round(ir.pageSetup.marginLeftMm * MM_TO_PT);
  const mR = Math.round(ir.pageSetup.marginRightMm * MM_TO_PT);
  const mT = Math.round(ir.pageSetup.marginTopMm * MM_TO_PT);
  const mB = Math.round(ir.pageSetup.marginBottomMm * MM_TO_PT);
  const usableW = Math.max(200, pageW - mL - mR);
  const usableH = Math.max(300, pageH - mT - mB);
  const bodyFontSize = ir.pageSetup.bodyFontPt;

  // 预先检查是否需要加载 KaTeX（仅当存在复杂公式时加载，纯文本/简单公式 0 开销）
  const katexRef: { instance: typeof import('katex').default | null } = { instance: null };
  const ensureKatex = async () => {
    if (!katexRef.instance && typeof document !== 'undefined') {
      katexRef.instance = await loadKatex();
    }
    return katexRef.instance;
  };

  const batchItems: HtmlBatchRenderItem[] = [];
  const batchKeyToId = new Map<string, string>();
  let batchSeq = 0;
  const enqueueBatchHtml = (item: Omit<HtmlBatchRenderItem, 'id'>): string => {
    const dedupKey = `${Math.round(item.widthPt)}|${item.fontSizePt}|${item.color}|${item.align ?? 'left'}|${item.html}`;
    const existing = batchKeyToId.get(dedupKey);
    if (existing) return existing;
    const id = `hb_${++batchSeq}`;
    batchKeyToId.set(dedupKey, id);
    batchItems.push({ ...item, id });
    return id;
  };

  const runsToPlainFallback = (
    runs: readonly HandoutInlineNode[],
    defaultColor?: string,
    forceBold?: boolean,
  ): Content => {
    const textRuns: Content[] = [];
    for (const run of runs) {
      if (run.kind === 'text') {
        textRuns.push({
          text: run.text,
          bold: forceBold || run.bold ? true : undefined,
          italics: run.italic ? true : undefined,
          decoration: run.underline ? 'underline' : undefined,
          color: run.color ?? defaultColor,
        });
      } else if (run.kind === 'line_break') {
        textRuns.push({ text: '\n' });
      } else if (run.kind === 'choice_box') {
        textRuns.push({ text: '（', color: '#111827' });
        textRuns.push({
          text: run.showAnswer && run.answer ? ` ${run.answer} ` : '　　',
          bold: run.showAnswer ? true : undefined,
          color: run.showAnswer ? '#C00000' : '#111827',
        });
        textRuns.push({ text: '）', color: '#111827' });
      } else if (run.kind === 'blank_box') {
        textRuns.push({
          text: run.showAnswer && run.answer.trim() ? `　${run.answer.trim()}　` : '　　　　　　',
          bold: run.showAnswer ? true : undefined,
          color: run.showAnswer ? '#C00000' : '#111827',
          decoration: 'underline',
        });
      } else if (run.kind === 'math') {
        const inlineRuns = renderInlineMathToPdfRuns(run.latex, defaultColor, forceBold);
        if (inlineRuns) {
          textRuns.push(...inlineRuns);
        } else {
          textRuns.push({
            text: astToPlainText(parseLatexMathAst(run.latex)),
            italics: true,
            color: defaultColor,
          });
        }
      }
    }
    return { text: textRuns.length > 0 ? textRuns : '' };
  };

  const runsToHtml = async (
    runs: readonly HandoutInlineNode[],
    defaultColor?: string,
    forceBold?: boolean,
  ): Promise<string> => {
    const katex = await ensureKatex();
    const parts: string[] = [];
    for (const run of runs) {
      if (run.kind === 'text') {
        const styles: string[] = [];
        if (forceBold || run.bold) styles.push('font-weight:700');
        if (run.italic) styles.push('font-style:italic');
        if (run.underline) styles.push('text-decoration:underline');
        if (run.color && run.color !== defaultColor) styles.push(`color:${run.color}`);
        if (run.code) styles.push('font-family:monospace;background:#f3f4f6;padding:0 3px;border-radius:2px');
        const escaped = escapeHtml(run.text).replace(/\n/g, '<br/>');
        parts.push(styles.length > 0 ? `<span style="${styles.join(';')}">${escaped}</span>` : escaped);
      } else if (run.kind === 'line_break') {
        parts.push('<br/>');
      } else if (run.kind === 'choice_box') {
        const inner = run.showAnswer && run.answer
          ? `<span style="color:#C00000;font-weight:700">\u00A0${escapeHtml(run.answer)}\u00A0</span>`
          : '\u3000\u3000';
        parts.push(`<span style="color:#111827">（${inner}）</span>`);
      } else if (run.kind === 'blank_box') {
        const inner = run.showAnswer && run.answer.trim()
          ? `<span style="color:#C00000;font-weight:700">\u00A0${escapeHtml(run.answer.trim())}\u00A0</span>`
          : '\u3000\u3000\u3000';
        parts.push(
          `<span style="display:inline-block;min-width:54px;border-bottom:1px solid #111827;text-align:center;padding:0 4px">${inner}</span>`,
        );
      } else if (run.kind === 'math') {
        if (katex) {
          parts.push(
            katex.renderToString(run.latex, {
              output: 'html',
              displayMode: run.display,
              throwOnError: false,
              trust: false,
              strict: 'ignore',
            }),
          );
        } else {
          parts.push(`<i>${escapeHtml(astToPlainText(parseLatexMathAst(run.latex)))}</i>`);
        }
      } else if (run.kind === 'graphic_inline') {
        const g = assets.graphics.get(run.assetKey);
        if (g?.pngAsset) {
          const [wPt, hPt] = fitImagePt(g.pngAsset, 90, 48);
          parts.push(
            `<img src="${g.pngAsset.dataUrl}" style="display:inline-block;vertical-align:middle;width:${Math.round(wPt * 1.333)}px;height:${Math.round(hPt * 1.333)}px;margin:0 2px" />`,
          );
        }
      } else if (run.kind === 'image') {
        const img = assets.images.get(run.assetKey);
        if (img) {
          const [wPt, hPt] = fitImagePt(img, 140, 90);
          parts.push(
            `<img src="${img.dataUrl}" style="display:inline-block;vertical-align:middle;width:${Math.round(wPt * 1.333)}px;height:${Math.round(hPt * 1.333)}px;margin:0 2px" />`,
          );
        }
      }
    }
    return parts.join('');
  };

  /**
   * 混合渲染一段行内节点：
   * - 若不含复杂二维公式，直接输出 100% 原生 pdfmake 行内矢量文本（0ms、可复制、永不断行）；
   * - 若含分式/根式/向量/矩阵等复杂公式，整段入队做批量 KaTeX 行内流式渲染（彻底解决逐公式换行问题）。
   */
  const buildInlineContent = async (
    runs: readonly HandoutInlineNode[],
    ctx: {
      widthPt: number;
      fontSizePt: number;
      color?: string;
      forceBold?: boolean;
      align?: 'left' | 'center' | 'right';
      margin?: [number, number, number, number];
    },
  ): Promise<Content[]> => {
    const hasInlineImg = runs.some((r) => r.kind === 'image');
    const needsBatch = typeof document !== 'undefined' && runsNeedKatexParagraph(runs);

    if (needsBatch && !hasInlineImg) {
      const html = await runsToHtml(runs, ctx.color, ctx.forceBold);
      const id = enqueueBatchHtml({
        html,
        widthPt: Math.max(60, ctx.widthPt),
        fontSizePt: ctx.fontSizePt,
        color: ctx.color ?? '#111827',
        align: ctx.align,
      });
      const placeholder: BatchPlaceholder = {
        __handoutBatchId: id,
        fallback: runsToPlainFallback(runs, ctx.color, ctx.forceBold),
        margin: ctx.margin,
        alignment: ctx.align,
      };
      return [placeholder as unknown as Content];
    }

    // 原生行内文本路径（含内联图片时仅在图片处分段）
    const out: Content[] = [];
    let textRuns: Content[] = [];
    const flushText = () => {
      if (textRuns.length > 0) {
        out.push({
          text: textRuns,
          fontSize: ctx.fontSizePt,
          alignment: ctx.align,
          margin: ctx.margin,
        });
        textRuns = [];
      }
    };

    for (const run of runs) {
      if (run.kind === 'image') {
        const img = assets.images.get(run.assetKey);
        if (img) {
          flushText();
          const fastUrl = await ensurePdfFastImage(img);
          out.push({
            image: fastUrl,
            fit: fitImagePt(img, Math.min(ctx.widthPt * 0.38, (run.maxWidthMm ?? 52) * MM_TO_PT, 145), 105),
            margin: [0, 3, 0, 4],
          });
        }
      } else if (run.kind === 'text') {
        textRuns.push({
          text: run.text,
          bold: ctx.forceBold || run.bold ? true : undefined,
          italics: run.italic ? true : undefined,
          decoration: run.underline ? 'underline' : undefined,
          color: run.color ?? ctx.color,
        });
      } else if (run.kind === 'line_break') {
        textRuns.push({ text: '\n' });
      } else if (run.kind === 'choice_box') {
        textRuns.push({ text: '（', color: '#111827' });
        textRuns.push({
          text: run.showAnswer && run.answer ? ` ${run.answer} ` : '　　',
          bold: run.showAnswer ? true : undefined,
          color: run.showAnswer ? '#C00000' : '#111827',
        });
        textRuns.push({ text: '）', color: '#111827' });
      } else if (run.kind === 'blank_box') {
        textRuns.push({
          text: run.showAnswer && run.answer.trim() ? `　${run.answer.trim()}　` : '　　　　　　',
          bold: run.showAnswer ? true : undefined,
          color: run.showAnswer ? '#C00000' : '#111827',
          decoration: 'underline',
        });
      } else if (run.kind === 'math') {
        const inlineRuns = renderInlineMathToPdfRuns(run.latex, ctx.color, ctx.forceBold);
        if (inlineRuns) {
          textRuns.push(...inlineRuns);
        } else {
          textRuns.push({
            text: astToPlainText(parseLatexMathAst(run.latex)),
            italics: true,
            color: ctx.color,
          });
        }
      }
    }
    flushText();
    return out.length > 0 ? out : [{ text: '' }];
  };

  const renderBlocks = async (
    blocks: readonly HandoutBlockIR[],
    defaultColor?: string,
    containerWidthPt = usableW,
  ): Promise<Content[]> => {
    const content: Content[] = [];

    for (const block of blocks) {
      if (block.kind === 'heading') {
        if (block.level === 1) {
          content.push({
            text: block.text,
            fontSize: 18,
            bold: true,
            alignment: block.align ?? 'center',
            margin: [0, 0, 0, 4],
          });
          if (block.subtitle) {
            content.push({
              text: block.subtitle,
              fontSize: 10,
              color: '#4B5563',
              alignment: 'center',
              margin: [0, 0, 0, 8],
            });
          }
          if (ir.options.showToc && ir.tocEntries.length > 0 && block.id === 'doc-title') {
            content.push({
              toc: {
                title: {
                  text: ir.options.tocTitle || '目 录',
                  fontSize: 13,
                  bold: true,
                  alignment: 'center',
                  margin: [0, 6, 0, 6],
                },
                numberStyle: { bold: true },
              },
              margin: [0, 4, 0, 10],
            } as Content);
          }
        } else {
          content.push({
            text: block.text,
            fontSize: block.level === 2 ? 12.5 : 11,
            bold: true,
            alignment: block.align ?? 'left',
            pageBreak: block.pageBreakBefore ? 'before' : undefined,
            tocItem: block.includeInToc ? true : undefined,
            tocStyle: block.includeInToc ? { fontSize: 10 } : undefined,
            margin: [0, 10, 0, 5],
            unbreakable: true,
          } as Content);
        }
      } else if (block.kind === 'paragraph') {
        const fs = block.role === 'meta' || block.role === 'notice' ? Math.max(8.5, bodyFontSize - 1) : bodyFontSize;
        const bottomGap = block.role === 'meta' ? 7 : 4;
        const elems = await buildInlineContent(block.runs, {
          widthPt: containerWidthPt,
          fontSizePt: fs,
          color: block.color ?? defaultColor,
          align: block.align,
          margin: [0, 0, 0, bottomGap],
        });
        content.push(...elems);
      } else if (block.kind === 'math_block') {
        if (typeof document !== 'undefined') {
          const katex = await ensureKatex();
          const html = katex
            ? katex.renderToString(block.latex, {
                output: 'html',
                displayMode: true,
                throwOnError: false,
                trust: false,
                strict: 'ignore',
              })
            : escapeHtml(astToPlainText(parseLatexMathAst(block.latex)));
          const id = enqueueBatchHtml({
            html,
            widthPt: containerWidthPt,
            fontSizePt: bodyFontSize,
            color: defaultColor ?? '#111827',
            align: 'center',
          });
          const placeholder: BatchPlaceholder = {
            __handoutBatchId: id,
            fallback: {
              text: astToPlainText(parseLatexMathAst(block.latex)),
              alignment: 'center',
              italics: true,
              margin: [0, 3, 0, 5],
            },
            margin: [0, 3, 0, 5],
            alignment: 'center',
          };
          content.push(placeholder as unknown as Content);
        } else {
          content.push({
            text: astToPlainText(parseLatexMathAst(block.latex)),
            alignment: 'center',
            italics: true,
            margin: [0, 3, 0, 5],
          });
        }
      } else if (block.kind === 'image_block') {
        const img = assets.images.get(block.assetKey);
        if (img) {
          const fastUrl = await ensurePdfFastImage(img);
          const maxW = Math.min(containerWidthPt * 0.36, (block.maxWidthMm ?? 55) * MM_TO_PT, 150);
          content.push({
            image: fastUrl,
            fit: fitImagePt(img, maxW, 115),
            alignment: 'center',
            margin: [0, 3, 0, 5],
          });
        }
      } else if (block.kind === 'graphic_block') {
        const g = assets.graphics.get(block.assetKey);
        if (g?.pngAsset) {
          const fastUrl = await ensurePdfFastImage(g.pngAsset);
          content.push({
            image: fastUrl,
            fit: fitImagePt(g.pngAsset, Math.min(containerWidthPt * 0.55, 220), 150),
            alignment: 'center',
            margin: [0, 3, 0, 5],
          });
        }
      } else if (block.kind === 'option_grid') {
        const cols = Math.min(block.columns, Math.max(1, block.options.length));
        if (cols === 1) {
          const optW = Math.max(120, containerWidthPt - 14);
          for (const opt of block.options) {
            const mergedRuns: HandoutInlineNode[] = [
              { kind: 'text', text: `${opt.key}. `, bold: true, color: '#111827' },
              ...opt.runs,
            ];
            const elems = await buildInlineContent(mergedRuns, {
              widthPt: optW,
              fontSizePt: bodyFontSize,
              margin: [14, 1, 0, 2.5],
            });
            content.push(...elems);
          }
        } else {
          const rowsCount = Math.ceil(block.options.length / cols);
          const cellW = Math.max(70, (containerWidthPt - 12) / cols - 8);
          const body: Content[][] = [];
          for (let r = 0; r < rowsCount; r++) {
            const rowCells: Content[] = [];
            for (let c = 0; c < cols; c++) {
              const opt = block.options[r * cols + c];
              if (opt) {
                const mergedRuns: HandoutInlineNode[] = [
                  { kind: 'text', text: `${opt.key}. `, bold: true, color: '#111827' },
                  ...opt.runs,
                ];
                const elems = await buildInlineContent(mergedRuns, {
                  widthPt: cellW,
                  fontSizePt: bodyFontSize,
                  margin: [2, 1.5, 4, 1.5],
                });
                rowCells.push({ stack: elems });
              } else {
                rowCells.push({ text: '' });
              }
            }
            body.push(rowCells);
          }
          content.push({
            table: {
              widths: Array.from({ length: cols }, () => '*'),
              body,
            },
            layout: 'noBorders',
            margin: [10, 1, 0, 5],
          });
        }
      } else if (block.kind === 'table') {
        const allRows = [...(block.headers.length > 0 ? [block.headers] : []), ...block.rows];
        if (allRows.length === 0) continue;
        const cols = Math.max(1, ...allRows.map((r) => r.length));
        const cellW = Math.max(40, containerWidthPt / cols - 10);
        const body: Content[][] = [];
        for (let rIdx = 0; rIdx < allRows.length; rIdx++) {
          const isHeader = block.headers.length > 0 && rIdx === 0;
          const rowCells: Content[] = [];
          for (let cIdx = 0; cIdx < cols; cIdx++) {
            const elems = await buildInlineContent(allRows[rIdx][cIdx] ?? [], {
              widthPt: cellW,
              fontSizePt: Math.max(8.5, bodyFontSize - 0.5),
              forceBold: isHeader,
              align: 'center',
            });
            rowCells.push({
              stack: elems,
              alignment: 'center',
              fillColor: isHeader ? '#F1F5F9' : undefined,
              margin: [3, 3, 3, 3],
            });
          }
          body.push(rowCells);
        }
        content.push({
          table: {
            headerRows: block.headers.length > 0 ? 1 : 0,
            widths: Array.from({ length: cols }, () => '*'),
            body,
          },
          layout: block.borderless
            ? 'noBorders'
            : {
                hLineColor: () => '#CBD5E1',
                vLineColor: () => '#CBD5E1',
                hLineWidth: () => 0.5,
                vLineWidth: () => 0.5,
              },
          margin: [0, 4, 0, 8],
        });
      } else if (block.kind === 'answer_box') {
        const innerW = block.bordered ? Math.max(120, containerWidthPt - 16) : containerWidthPt;
        const inner: Content[] = [];
        if (block.answerBlocks && block.answerBlocks.length > 0) {
          inner.push({ text: block.prompt, bold: true, color: '#C00000', margin: [0, 0, 0, 2] });
          inner.push(...(await renderBlocks(block.answerBlocks, '#C00000', innerW)));
        } else {
          inner.push({ text: `${block.prompt}${'\n'.repeat(Math.max(2, block.blankLines))}` });
        }
        if (block.bordered) {
          content.push({
            table: {
              widths: ['*'],
              body: [[{ stack: inner, margin: [6, 5, 6, 5] }]],
            },
            layout: {
              hLineColor: () => '#94A3B8',
              vLineColor: () => '#94A3B8',
              hLineWidth: () => 0.6,
              vLineWidth: () => 0.6,
            },
            margin: [0, 3, 0, 6],
          });
        } else {
          content.push({ stack: inner, margin: [0, 3, 0, 6] });
        }
      } else if (block.kind === 'callout') {
        const color =
          block.color ?? (block.variant === 'answer' ? '#C00000' : block.variant === 'explanation' ? '#0070C0' : '#374151');
        const indentLeft = block.variant === 'material' ? 6 : 0;
        const innerW = Math.max(120, containerWidthPt - indentLeft);
        const first = block.blocks[0];

        // 将【答案】【解析】【笔记】直接并入首段行内，紧凑自然且无多余空行
        if (block.variant !== 'material' && first && first.kind === 'paragraph') {
          const mergedFirst: HandoutBlockIR = {
            ...first,
            runs: [{ kind: 'text', text: `${block.label} `, bold: true, color }, ...first.runs],
          };
          const inner = await renderBlocks([mergedFirst, ...block.blocks.slice(1)], color, innerW);
          content.push({
            stack: inner,
            margin: [indentLeft, 1, 0, 4],
          });
        } else {
          const inner = await renderBlocks(block.blocks, color, innerW);
          content.push({
            stack: [
              { text: block.label, bold: true, color, margin: [0, 0, 0, 2] },
              ...inner,
            ],
            margin: [indentLeft, 2, 0, 5],
          });
        }
      } else if (block.kind === 'spacer') {
        content.push({ text: '\n'.repeat(Math.max(1, block.lines)), fontSize: bodyFontSize });
      } else if (block.kind === 'page_break') {
        content.push({ text: '', pageBreak: 'before' });
      }
    }

    return content;
  };

  opts?.onProgress?.('正在构建 PDF 排版结构…');
  const rawPdfContent = await renderBlocks(ir.blocks);
  const tTree = performance.now();

  // Pass 2: 批量渲染含复杂公式的段落（每批 16 段合并单次 SVG -> 2.2x JPEG，约 0.3~1.5s）
  let renderedMap = new Map<string, HtmlBatchRenderedSlice[]>();
  if (batchItems.length > 0 && typeof document !== 'undefined') {
    opts?.onProgress?.(`正在批量渲染含公式段落 (0/${batchItems.length})…`);
    renderedMap = await renderHtmlBatchToJpegs(batchItems, {
      scale: 2.2,
      maxSliceHeightPt: Math.max(240, usableH - 48),
      onProgress: (done, total) => {
        opts?.onProgress?.(`正在批量渲染含公式段落 (${done}/${total})…`);
      },
    });
  }
  const tBatch = performance.now();

  // 将占位符回填为最终 JPEG 图像切片（Node/jsdom 降级为纯文本 fallback）
  const hydrate = (node: Content): Content => {
    if (Array.isArray(node)) {
      return node.map(hydrate);
    }
    if (isBatchPlaceholder(node)) {
      const slices = renderedMap.get(node.__handoutBatchId);
      if (!slices || slices.length === 0) return node.fallback;
      if (slices.length === 1) {
        return {
          image: slices[0].dataUrl,
          width: slices[0].widthPt,
          height: slices[0].heightPt,
          alignment: node.alignment,
          margin: node.margin,
        };
      }
      return {
        stack: slices.map((s, idx) => ({
          image: s.dataUrl,
          width: s.widthPt,
          height: s.heightPt,
          alignment: node.alignment,
          margin: idx === slices.length - 1 ? node.margin : [0, 0, 0, 0],
        })),
      };
    }
    if (node && typeof node === 'object') {
      const obj = node as unknown as Record<string, unknown>;
      if (Array.isArray(obj.stack)) {
        return { ...obj, stack: obj.stack.map((c) => hydrate(c as Content)) } as Content;
      }
      if (obj.table && typeof obj.table === 'object') {
        const tbl = obj.table as { body?: Content[][] };
        if (Array.isArray(tbl.body)) {
          return {
            ...obj,
            table: {
              ...tbl,
              body: tbl.body.map((row) => row.map((cell) => hydrate(cell))),
            },
          } as Content;
        }
      }
      if (Array.isArray(obj.columns)) {
        return { ...obj, columns: obj.columns.map((c) => hydrate(c as Content)) } as Content;
      }
    }
    return node;
  };

  const pdfContent = rawPdfContent.map(hydrate);

  opts?.onProgress?.(`正在生成 PDF 文件（共 ${ir.totalQuestions} 题）…`);
  const spec: TDocumentDefinitions = {
    pageSize: { width: pageW, height: pageH },
    pageMargins: [mL, mT, mR, mB],
    defaultStyle: {
      font: 'HandoutFont',
      fontSize: bodyFontSize,
      lineHeight: 1.4,
      color: '#111827',
    },
    info: {
      title: ir.options.title,
      creator: 'DeepStudent Handout Studio',
    },
    header: (currentPage, pageCount): Content => {
      const showPn =
        ir.options.showPageNumbers
        && ir.options.pageNumberPosition === 'top_right'
        && (currentPage > 1 || ir.options.showPageNumberOnFirstPage);
      const hasHdr = Boolean(ir.options.headerText.trim());
      if (!hasHdr && !showPn) return { text: '' };
      return {
        columns: [
          {
            text: hasHdr ? ir.options.headerText.trim() : '',
            alignment: showPn ? 'left' : 'center',
            fontSize: 8.5,
            color: '#6B7280',
          },
          ...(showPn
            ? [
                {
                  text: renderPageNumberText(ir.options.pageNumberFormat, currentPage, pageCount),
                  alignment: 'right' as const,
                  fontSize: 8.5,
                  color: '#6B7280',
                },
              ]
            : []),
        ],
        margin: [mL, Math.max(14, Math.round(mT * 0.45)), mR, 0],
      };
    },
    footer: (currentPage, pageCount): Content => {
      const showPn =
        ir.options.showPageNumbers
        && ir.options.pageNumberPosition !== 'top_right'
        && (currentPage > 1 || ir.options.showPageNumberOnFirstPage);
      const hasFtr = Boolean(ir.options.footerText.trim());
      if (!hasFtr && !showPn) return { text: '' };
      const pnText = showPn ? renderPageNumberText(ir.options.pageNumberFormat, currentPage, pageCount) : '';
      if (!hasFtr) {
        return {
          text: pnText,
          alignment: ir.options.pageNumberPosition === 'bottom_right' ? 'right' : 'center',
          fontSize: 8.5,
          color: '#6B7280',
          margin: [mL, 10, mR, 0],
        };
      }
      return {
        columns: [
          { text: ir.options.footerText.trim(), alignment: 'left', fontSize: 8.5, color: '#6B7280' },
          { text: pnText, alignment: 'right', fontSize: 8.5, color: '#6B7280' },
        ],
        margin: [mL, 10, mR, 0],
      };
    },
    content: pdfContent,
  };

  const buffer = await pdfMake.createPdf(spec).getBuffer();
  const tEnd = performance.now();
  console.info(
    `[HandoutPDF] 导出完成: ${ir.totalQuestions} 题, 复杂公式段 ${batchItems.length} 条, 耗时 ${Math.round(tEnd - tStart)}ms `
    + `(字体 ${Math.round(tFonts - tStart)}ms, 树构建 ${Math.round(tTree - tFonts)}ms, 公式批渲染 ${Math.round(tBatch - tTree)}ms, pdfmake ${Math.round(tEnd - tBatch)}ms), `
    + `体积 ${(buffer.byteLength / 1024).toFixed(1)} KB`,
  );
  return new Uint8Array(buffer);
}
