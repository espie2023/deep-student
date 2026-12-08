/**
 * 将 PDF 按百度 PaddleOCR-VL-1.8 的 `file_data` 上限（≤ 500 页、原始 ≤ 35 MiB 留 base64 编码余量）
 * 切割为多个子 PDF，并保留每个子 PDF 到原始 1-based 页码的精确映射。
 */
import { PDFDocument } from 'pdf-lib';
import { AppError } from '../../../platform/errors/api.ts';
import { QbankServiceError } from './question-service.ts';

/** 百度 PaddleOCR-VL 单份 PDF 页数上限（500 页）。 */
export const BAIDU_PDF_MAX_PAGES = 500;
/**
 * 百度官方文档 `file_data` 上限为 50 MB，但实测在 `application/x-www-form-urlencoded` 下，
 * 原始 PDF 超过 ~10 MiB（14.34 / 19.84 / 28.22 MiB）易卡 102s 触发网关 HTTP 500，
 * 而 ≤ 8.4 MiB 的子 PDF 均一次成功。默认按 8 MiB（base64 后约 10.7 MiB）首次切批，
 * 既避免多次 102s 超时空耗，又保留 413/500 自动二分兜底。
 */
export const BAIDU_PDF_SAFE_RAW_BYTES = 8 * 1024 * 1024;
/** 单页 PDF 无法继续拆分时的硬上限（50 MiB）。 */
export const BAIDU_PDF_HARD_RAW_BYTES = 50 * 1024 * 1024;

export interface PdfOcrChunk {
  /** 子 PDF 原始字节。 */
  bytes: Uint8Array;
  /** 本批子 PDF 每页对应的原始 1-based 页码（顺序与子 PDF 页序一致）。 */
  originalPages: number[];
}

export interface SplitPdfForOcrOptions {
  /** 原始 PDF 总页数（提供后若整份都在安全阈值内可直接原样提交，免去 pdf-lib 重封装）。 */
  totalSourcePages?: number | null;
  maxPagesPerChunk?: number;
  maxBytesPerChunk?: number;
  hardSinglePageBytes?: number;
}

function isContiguousFullRange(pages: readonly number[], totalPages: number): boolean {
  if (pages.length !== totalPages || totalPages <= 0) return false;
  for (let i = 0; i < totalPages; i += 1) {
    if (pages[i] !== i + 1) return false;
  }
  return true;
}

export async function splitPdfForOcr(
  pdfBytes: Uint8Array,
  targetPages: readonly number[],
  options: SplitPdfForOcrOptions = {},
): Promise<PdfOcrChunk[]> {
  if (targetPages.length === 0) return [];
  const maxPages = options.maxPagesPerChunk ?? BAIDU_PDF_MAX_PAGES;
  const maxBytes = options.maxBytesPerChunk ?? BAIDU_PDF_SAFE_RAW_BYTES;
  const hardBytes = options.hardSinglePageBytes ?? BAIDU_PDF_HARD_RAW_BYTES;

  const uniqueSorted = [...new Set(targetPages)].sort((a, b) => a - b);
  const totalSource = options.totalSourcePages ?? null;
  if (
    totalSource !== null
    && isContiguousFullRange(uniqueSorted, totalSource)
    && uniqueSorted.length <= maxPages
    && pdfBytes.length <= maxBytes
  ) {
    return [{ bytes: pdfBytes, originalPages: uniqueSorted }];
  }

  let srcDoc: PDFDocument;
  try {
    srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new QbankServiceError(AppError.validation(`无法切分 PDF 用于 OCR 提交: ${reason}`));
  }

  const pdfPageCount = srcDoc.getPageCount();
  if (
    isContiguousFullRange(uniqueSorted, pdfPageCount)
    && uniqueSorted.length <= maxPages
    && pdfBytes.length <= maxBytes
  ) {
    return [{ bytes: pdfBytes, originalPages: uniqueSorted }];
  }

  for (const page of uniqueSorted) {
    if (!Number.isInteger(page) || page < 1 || page > pdfPageCount) {
      throw new QbankServiceError(
        AppError.validation(`PDF 切分请求了无效页码 ${page}（总计 ${pdfPageCount} 页）`),
      );
    }
  }

  const avgBytesPerPage = Math.max(1, Math.ceil(pdfBytes.length / Math.max(1, pdfPageCount)));
  const estimatedPagesPerChunk = Math.max(1, Math.min(maxPages, Math.floor((maxBytes * 0.9) / avgBytesPerPage)));

  const buildSubPdf = async (pages: readonly number[]): Promise<Uint8Array> => {
    const sub = await PDFDocument.create();
    const copied = await sub.copyPages(srcDoc, pages.map(page => page - 1));
    for (const page of copied) sub.addPage(page);
    return sub.save();
  };

  const chunks: PdfOcrChunk[] = [];
  let offset = 0;
  while (offset < uniqueSorted.length) {
    const remaining = uniqueSorted.length - offset;
    let count = Math.min(remaining, maxPages, estimatedPagesPerChunk);
    let slice = uniqueSorted.slice(offset, offset + count);
    let chunkBytes = await buildSubPdf(slice);

    while (chunkBytes.length > maxBytes && slice.length > 1) {
      count = Math.max(1, Math.floor(slice.length / 2));
      slice = uniqueSorted.slice(offset, offset + count);
      chunkBytes = await buildSubPdf(slice);
    }

    if (chunkBytes.length > hardBytes) {
      const sizeMb = (chunkBytes.length / (1024 * 1024)).toFixed(1);
      throw new QbankServiceError(AppError.validation(
        `PDF 第 ${slice[0]} 页单独体积约 ${sizeMb} MiB，超过百度 PaddleOCR-VL 单文件 50 MB 上限，无法提交`,
      ));
    }

    chunks.push({ bytes: chunkBytes, originalPages: slice });
    offset += slice.length;
  }

  return chunks;
}
