import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, CommandError } from '../../../platform/errors/api.ts';
import type { ApiConfig } from '../../llm/api.ts';
import type { QuestionDocument, QuestionImportProgress } from '../api.ts';
import {
  buildFullSourceRanges,
  computeAutoBatchBudget,
  mergeBatchDocuments,
  sliceOcrResultForBundle,
  splitSourceRangesForExecution,
} from '../src/merge-drafts.ts';
import { normalizeIncompleteChoiceQuestions } from '../src/document.ts';
import { splitPdfForOcr } from '../src/pdf-ocr-split.ts';
import {
  EXTRACTION_PROMPT,
  ocrCompletelyCoversBundle,
  runDocument,
  runOcr,
  type ImportRunnerHost,
} from '../src/question-import-runner.ts';
import {
  ImportRun,
  importRequestOf,
  prepareDocument,
  toAppError,
  type DocumentAuthoring,
  type ImportServiceHost,
  type OcrBundleResult,
} from '../src/question-import-service.ts';
import { serviceCallAsync } from '../src/plugin-deps.ts';
import { scopedBundle } from '../src/source-bundle-scope.ts';
import type { SourceBundle } from '../src/source-bundle.ts';
import {
  defaultRangePlanOptions,
  detectProviderLimit,
  detectRangePlanReason,
  pageSizeKey,
  planAfterProviderLimit,
  planSourceRanges,
  validatePlan,
} from '../src/source-range-plan.ts';
import { nodeQbankLocalRuntime } from '../src/local-runtime.node.ts';
import { setQbankLocalRuntime } from '../src/local-runtime.ts';
import { createMigratedStorage } from './support/storage.ts';
import { vfsTestPorts } from './support/vfs-ports.ts';

setQbankLocalRuntime(nodeQbankLocalRuntime);

const HASH_64 = 'a'.repeat(64);
const TEMP_DIRS: string[] = [];

afterEach(() => {
  while (TEMP_DIRS.length > 0) {
    rmSync(TEMP_DIRS.pop()!, { recursive: true, force: true });
  }
});

async function makePdf(pageCount: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([400, 600]);
    page.drawText(`Page ${i + 1}`, { x: 40, y: 540, size: 18 });
  }
  return doc.save();
}

function makeMultimodalConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    id: 'builtin-deepseek-flash',
    name: 'DeepSeek V4.1 Flash',
    model: 'deepseek-flash',
    apiKey: 'enc-key',
    baseUrl: 'https://api.deepseek.com/v1',
    providerType: 'deepseek',
    apiProtocol: 'openai',
    isMultimodal: true,
    isReasoning: true,
    isEmbedding: false,
    supportsTools: true,
    enabled: true,
    maxOutputTokens: 65536,
    temperature: 0.6,
    contextWindow: 128000,
    ...overrides,
  } as ApiConfig;
}

function makeBaiduOcrConfig(): ApiConfig {
  return {
    id: 'baidu-ocr-1',
    name: '百度 PaddleOCR-VL',
    model: 'PaddleOCR-VL-1.8',
    apiKey: 'enc-baidu-ak',
    baseUrl: 'https://aip.baidubce.com/rest/2.0/brain/online/v2/paddle-vl-parser/task',
    headers: { 'X-Baidu-Secret-Key': 'secret-sk' },
    providerType: 'baidu_ocr',
    apiProtocol: 'baidu_paddleocr_vl',
    isMultimodal: true,
    isReasoning: false,
    isEmbedding: false,
    supportsTools: false,
    enabled: true,
    maxOutputTokens: 0,
    temperature: 0,
  } as unknown as ApiConfig;
}

describe('P1-1: splitPdfForOcr & PaddleOCR-VL PDF vs image routing', () => {
  it('passes whole PDF untouched when within page and byte limits', async () => {
    const pdf = await makePdf(4);
    const chunks = await splitPdfForOcr(pdf, [1, 2, 3, 4], { totalSourcePages: 4 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.bytes).toBe(pdf);
    expect(chunks[0]!.originalPages).toEqual([1, 2, 3, 4]);
  });

  it('splits PDF into multiple valid sub-PDFs when page count or byte limit is exceeded', async () => {
    const pdf = await makePdf(5);
    const chunks = await splitPdfForOcr(pdf, [1, 2, 3, 4, 5], {
      totalSourcePages: 5,
      maxPagesPerChunk: 2,
    });
    expect(chunks.map(c => c.originalPages)).toEqual([[1, 2], [3, 4], [5]]);
    for (const chunk of chunks) {
      const loaded = await PDFDocument.load(chunk.bytes);
      expect(loaded.getPageCount()).toBe(chunk.originalPages.length);
    }
  });

  it('extracts only selected subset pages when splitting scoped PDF ranges', async () => {
    const pdf = await makePdf(5);
    const chunks = await splitPdfForOcr(pdf, [2, 4], { totalSourcePages: 5 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.originalPages).toEqual([2, 4]);
    const loaded = await PDFDocument.load(chunks[0]!.bytes);
    expect(loaded.getPageCount()).toBe(2);
  });

  it('throws clear validation error when a single PDF page exceeds hard 50MB limit', async () => {
    const pdf = await makePdf(2);
    await expect(
      splitPdfForOcr(pdf, [1, 2], { maxBytesPerChunk: 100, hardSinglePageBytes: 200 }),
    ).rejects.toThrow(/超过百度 PaddleOCR-VL 单文件 50 MB 上限/);
  });

  it('runOcr submits PDF once via document API and submits images per-image with true MIME', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qbank-ocr-test-'));
    TEMP_DIRS.push(dir);
    const pdfBytes = await makePdf(2);
    const pdfPath = join(dir, 'doc.pdf');
    writeFileSync(pdfPath, pdfBytes);
    // Minimal JPEG magic header bytes
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const img1Path = join(dir, 'img1.jpg');
    const img2Path = join(dir, 'img2.jpg');
    writeFileSync(img1Path, jpgBytes);
    writeFileSync(img2Path, jpgBytes);

    const blobPaths: Record<string, string> = {
      pdf_blob: pdfPath,
      img1_blob: img1Path,
      img2_blob: img2Path,
    };

    const submittedTasks: Array<{ fileName: string }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth/2.0/token')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/paddle-vl-parser/task/query')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const taskId = params.get('task_id') ?? '';
        return new Response(JSON.stringify({
          error_code: 0,
          result: { task_id: taskId, status: 'success', parse_result_url: `https://bos.local/${taskId}.json` },
        }), { status: 200 });
      }
      if (url.includes('/paddle-vl-parser/task')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const fileName = params.get('file_name') ?? '';
        const idx = submittedTasks.length + 1;
        submittedTasks.push({ fileName });
        return new Response(JSON.stringify({ error_code: 0, result: { task_id: `t-${idx}` } }), { status: 200 });
      }
      if (url === 'https://bos.local/t-1.json') {
        return new Response(JSON.stringify({
          pages: [
            { page_num: 0, text: 'PDF 第1页内容', meta: { page_width: 400, page_height: 600 }, layouts: [] },
            { page_num: 1, text: 'PDF 第2页内容', meta: { page_width: 400, page_height: 600 }, layouts: [] },
          ],
        }), { status: 200 });
      }
      if (url === 'https://bos.local/t-2.json') {
        return new Response(JSON.stringify({ pages: [{ page_num: 0, text: '图片1内容', layouts: [] }] }), { status: 200 });
      }
      if (url === 'https://bos.local/t-3.json') {
        return new Response(JSON.stringify({ pages: [{ page_num: 0, text: '图片2内容', layouts: [] }] }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const baiduCfg = makeBaiduOcrConfig();
    const host: ImportRunnerHost = {
      sources: {} as never,
      figures: {
        db: {} as never,
        blobsDir: dir,
        repos: {
          blobs: { getBlobPath: (_db: unknown, _dir: string, hash: string) => blobPaths[hash] ?? null } as never,
          files: {} as never,
        },
        nativeImage: null,
      },
      llm: {
        getApiConfigs: async () => [baiduCfg],
        decryptApiKey: async () => `client-id-${Date.now()}`,
      } as never,
      ocr: undefined,
      questionAuthoring: {} as never,
      fetch: fetcher as typeof fetch,
    };

    // 1) PDF source -> 1 task submitted with .pdf filename
    const pdfBundle: SourceBundle = {
      sources: [{ source_id: 's1', name: '选修1同步进阶.pdf', format: 'pdf', page_count: 2, blob_hash: 'pdf_blob', content_hash: HASH_64 }],
      pages: [
        { source_id: 's1', page: 1, blob_hash: 'img1_blob', width: 400, height: 600, text_hint: null },
        { source_id: 's1', page: 2, blob_hash: 'img2_blob', width: 400, height: 600, text_hint: null },
      ],
      text: '',
      format: 'pdf',
    };
    const pdfOcr = await runOcr(host, pdfBundle, baiduCfg.id, null, null);
    expect(submittedTasks).toEqual([{ fileName: 'document.pdf' }]);
    expect(pdfOcr?.pagesText).toEqual([
      { source_id: 's1', page: 1, text: 'PDF 第1页内容' },
      { source_id: 's1', page: 2, text: 'PDF 第2页内容' },
    ]);

    // 2) Batch images -> per-image loop preserved, with real JPEG MIME (page.jpg, not page.png)
    const imageBundle: SourceBundle = {
      sources: [{ source_id: 's1', name: '照片集', format: 'image', page_count: 2, blob_hash: 'img1_blob', content_hash: HASH_64 }],
      pages: [
        { source_id: 's1', page: 1, blob_hash: 'img1_blob', width: 400, height: 600, text_hint: null },
        { source_id: 's1', page: 2, blob_hash: 'img2_blob', width: 400, height: 600, text_hint: null },
      ],
      text: '',
      format: 'image',
    };
    const imgOcr = await runOcr(host, imageBundle, baiduCfg.id, null, null);
    expect(submittedTasks.slice(1)).toEqual([{ fileName: 'page.jpg' }, { fileName: 'page.jpg' }]);
    expect(imgOcr?.pagesText).toEqual([
      { source_id: 's1', page: 1, text: '图片1内容' },
      { source_id: 's1', page: 2, text: '图片2内容' },
    ]);
  });

  it('runOcr automatically bisects a multi-page PDF chunk when Baidu returns HTTP 500 on submit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qbank-ocr-bisect-'));
    TEMP_DIRS.push(dir);
    const pdfBytes = await makePdf(4);
    const pdfPath = join(dir, 'big.pdf');
    writeFileSync(pdfPath, pdfBytes);

    const submittedNames: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth/2.0/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-bisect', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/paddle-vl-parser/task/query')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const taskId = params.get('task_id') ?? '';
        return new Response(JSON.stringify({
          error_code: 0,
          result: { task_id: taskId, status: 'success', parse_result_url: `https://bos.local/${taskId}.json` },
        }), { status: 200 });
      }
      if (url.includes('/paddle-vl-parser/task')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const fileName = params.get('file_name') ?? '';
        submittedNames.push(fileName);
        if (fileName === 'document.pdf') {
          return new Response('', { status: 500 });
        }
        return new Response(JSON.stringify({ error_code: 0, result: { task_id: fileName } }), { status: 200 });
      }
      if (url === 'https://bos.local/document_p1-2.pdf.json') {
        return new Response(JSON.stringify({
          pages: [
            { page_num: 0, text: 'P1', layouts: [] },
            { page_num: 1, text: 'P2', layouts: [] },
          ],
        }), { status: 200 });
      }
      if (url === 'https://bos.local/document_p3-4.pdf.json') {
        return new Response(JSON.stringify({
          pages: [
            { page_num: 0, text: 'P3', layouts: [] },
            { page_num: 1, text: 'P4', layouts: [] },
          ],
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const baiduCfg = makeBaiduOcrConfig();
    const host: ImportRunnerHost = {
      sources: {} as never,
      figures: {
        db: {} as never,
        blobsDir: dir,
        repos: {
          blobs: { getBlobPath: (_db: unknown, _dir: string, hash: string) => (hash === 'pdf_blob' ? pdfPath : null) } as never,
          files: {} as never,
        },
        nativeImage: null,
      },
      llm: {
        getApiConfigs: async () => [baiduCfg],
        decryptApiKey: async () => `bisect-client-${Date.now()}`,
      } as never,
      ocr: undefined,
      questionAuthoring: {} as never,
      fetch: fetcher as typeof fetch,
    };

    const pdfBundle: SourceBundle = {
      sources: [{ source_id: 's1', name: '选修1同步进阶(4).pdf', format: 'pdf', page_count: 4, blob_hash: 'pdf_blob', content_hash: HASH_64 }],
      pages: [1, 2, 3, 4].map(page => ({
        source_id: 's1', page, blob_hash: `p${page}`, width: 400, height: 600, text_hint: null,
      })),
      text: '',
      format: 'pdf',
    };

    const ocr = await runOcr(host, pdfBundle, baiduCfg.id, null, null);
    expect(submittedNames).toEqual(['document.pdf', 'document_p1-2.pdf', 'document_p3-4.pdf']);
    expect(ocr?.pagesText).toEqual([
      { source_id: 's1', page: 1, text: 'P1' },
      { source_id: 's1', page: 2, text: 'P2' },
      { source_id: 's1', page: 3, text: 'P3' },
      { source_id: 's1', page: 4, text: 'P4' },
    ]);
  }, 20_000);
});

describe('P0-1: OCR complete coverage sends text-only input to multimodal main model', () => {
  it('omits page base64 images and avoids duplicating text_hint when OCR covers all pages', async () => {
    const bundle: SourceBundle = {
      sources: [{ source_id: 's1', name: 'book.pdf', format: 'pdf', page_count: 2, blob_hash: 'pdf_h', content_hash: HASH_64 }],
      pages: [
        { source_id: 's1', page: 1, blob_hash: 'missing_if_read_1', width: 1000, height: 1400, text_hint: 'DUPLICATE_TEXT_LAYER_P1' },
        { source_id: 's1', page: 2, blob_hash: 'missing_if_read_2', width: 1000, height: 1400, text_hint: 'FALLBACK_TEXT_LAYER_P2' },
      ],
      text: '',
      format: 'pdf',
    };
    const ocrResult: OcrBundleResult = {
      id: 'baidu-ocr-1',
      name: '百度 PaddleOCR-VL',
      model: 'PaddleOCR-VL-1.8',
      pagesText: [
        { source_id: 's1', page: 1, text: '1. 已知集合 A={1,2}' },
        { source_id: 's1', page: 2, text: '' },
      ],
    };

    expect(ocrCompletelyCoversBundle(ocrResult, bundle)).toBe(true);

    let capturedContent: unknown = null;
    const blobReadSpy = vi.fn(() => null);
    const host: ImportRunnerHost = {
      sources: {} as never,
      figures: {
        db: {} as never,
        blobsDir: '/nonexistent',
        repos: {
          blobs: { getBlobPath: blobReadSpy } as never,
          files: {} as never,
        },
        nativeImage: null,
      },
      llm: {} as never,
      ocr: undefined,
      questionAuthoring: {
        buildDebugPersistConfig: () => null,
        runQuestionJson: async (_cfg, _sys, userContent) => {
          capturedContent = userContent;
          return {
            content: JSON.stringify({
              schema_version: 2,
              mode: 'extract',
              materials: [],
              groups: [],
              questions: [{
                local_id: 'q1', group_id: null, original_label: '1', section_path: [],
                content: '已知集合 A={1,2}', question_type: 'short_answer',
                options: null, answer: null, answer_origin: 'missing',
                explanation: null, structured_data: null, difficulty: 'easy', tags: [],
                source_refs: [{ source_id: 's1', page: 1 }],
                answer_source_refs: [], figures: [],
              }],
              unmatched_answers: [],
              coverage: [
                { source_id: 's1', page: 1, status: 'processed' },
                { source_id: 's1', page: 2, status: 'processed' },
              ],
              issues: [],
            }),
            jsonMode: true,
            finishReason: 'stop',
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          };
        },
      },
    };

    const [doc] = await runDocument(host, bundle, makeMultimodalConfig(), null, ocrResult);
    expect(doc.questions).toHaveLength(1);
    // Page images were NEVER even read from disk!
    expect(blobReadSpy).not.toHaveBeenCalled();
    // Payload is pure text string, not multimodal image_url array
    expect(typeof capturedContent).toBe('string');
    expect(String(capturedContent)).toContain('1. 已知集合 A={1,2}');
    // Page 1 had OCR text -> text_hint NOT duplicated
    expect(String(capturedContent)).not.toContain('DUPLICATE_TEXT_LAYER_P1');
    // Page 2 had empty OCR text -> text_hint included as fallback
    expect(String(capturedContent)).toContain('FALLBACK_TEXT_LAYER_P2');
  });
});

describe('P0-2: Multi-range batching & lossless draft merge', () => {
  function makePagedBundle(pageCount: number): SourceBundle {
    return {
      sources: [{ source_id: 's1', name: '136p.pdf', format: 'pdf', page_count: pageCount, blob_hash: 'h_pdf', content_hash: HASH_64 }],
      pages: Array.from({ length: pageCount }, (_, i) => ({
        source_id: 's1', page: i + 1, blob_hash: `h_p${i + 1}`, width: 1000, height: 1400, text_hint: `第 ${i + 1} 页`,
      })),
      text: '',
      format: 'pdf',
    };
  }

  it('computes dynamic batch budgets from model maxOutputTokens and contextWindow', () => {
    // 8K output / 128K context -> clamped to 6000 chars / 4 pages
    expect(computeAutoBatchBudget({ maxOutputTokens: 8192, contextWindow: 128_000 }))
      .toEqual({ maxPagesPerBatch: 4, maxCharsPerBatch: 6_000 });
    // 32K output / 1M context -> ~19660 chars / 10 pages
    expect(computeAutoBatchBudget({ maxOutputTokens: 32_768, contextWindow: 1_000_000 }))
      .toEqual({ maxPagesPerBatch: 10, maxCharsPerBatch: 19_660 });
    // 64K output / 1M context -> ~39321 chars / 20 pages
    expect(computeAutoBatchBudget({ maxOutputTokens: 65_536, contextWindow: 1_000_000 }))
      .toEqual({ maxPagesPerBatch: 20, maxCharsPerBatch: 39_321 });
    // 128K output / 1M context -> capped at 50000 chars / 25 pages
    expect(computeAutoBatchBudget({ maxOutputTokens: 131_072, contextWindow: 1_000_000 }))
      .toEqual({ maxPagesPerBatch: 25, maxCharsPerBatch: 50_000 });
    // Small context window (32K context, 16K output) -> input-bound (9830 chars / 5 pages)
    expect(computeAutoBatchBudget({ maxOutputTokens: 16_384, contextWindow: 32_768 }))
      .toEqual({ maxPagesPerBatch: 5, maxCharsPerBatch: 9_830 });
  });

  it('packs multiple single-page image sources into a single batch when within page and char budget', () => {
    const multiImageBundle: SourceBundle = {
      sources: Array.from({ length: 5 }, (_, i) => ({
        source_id: `file${i + 1}_s1`, name: `第 ${i + 1} 页.png`, format: 'image', page_count: 1,
        blob_hash: `h${i + 1}`, content_hash: HASH_64,
      })),
      pages: Array.from({ length: 5 }, (_, i) => ({
        source_id: `file${i + 1}_s1`, page: 1, blob_hash: `h${i + 1}`, width: 1000, height: 1400, text_hint: null,
      })),
      text: '',
      format: 'bundle',
    };
    const charCounts = new Map<string, number>();
    for (let i = 1; i <= 5; i += 1) charCounts.set(pageSizeKey(`file${i}_s1`, 1), 3_300);

    const ranges = buildFullSourceRanges(multiImageBundle);
    const batches = splitSourceRangesForExecution(multiImageBundle, ranges, {
      maxPagesPerBatch: 19,
      maxCharsPerBatch: 38_400,
      pageCharCounts: charCounts,
      maxBytesPerBatch: null,
    });
    // All 5 images (total 5 pages, 16,500 chars) pack into 1 batch instead of 5 isolated 1-page batches!
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(5);
  });

  it('downgrades choice questions with fewer than 2 valid options to other with an issue instead of failing the draft', () => {
    const raw = {
      schema_version: 2,
      mode: 'extract',
      questions: [
        {
          local_id: 'q1',
          content: '跨页截断选择题题干',
          question_type: 'single_choice',
          options: [{ key: 'A', content: '仅剩一个选项' }],
        },
        {
          local_id: 'q2',
          content: '正常选择题',
          question_type: 'single_choice',
          options: [{ key: 'A', content: '一' }, { key: 'B', content: '二' }],
        },
      ],
      issues: [],
    };
    normalizeIncompleteChoiceQuestions(raw as never);
    expect(raw.questions[0]!.question_type).toBe('other');
    expect(raw.questions[0]!.options).toBeNull();
    expect(raw.questions[0]!.content).toContain('A. 仅剩一个选项');
    expect(raw.questions[1]!.question_type).toBe('single_choice');
    expect(raw.issues).toHaveLength(1);
  });

  it('splits user-selected ranges by page and byte budgets and slices OCR per batch', () => {
    const bundle = makePagedBundle(45);
    const pageSizes = new Map<string, number>();
    for (let p = 1; p <= 45; p += 1) pageSizes.set(pageSizeKey('s1', p), 3 * 1024 * 1024); // 3 MiB raw ≈ 4 MiB base64

    // Selecting 1..25 as one big range with 10 MiB byte budget splits into chunks of 2 pages each
    const byteBatches = splitSourceRangesForExecution(bundle, [{ source_id: 's1', start_page: 1, end_page: 6 }], {
      maxPagesPerBatch: 20,
      maxBytesPerBatch: 10 * 1024 * 1024,
      pageByteSizes: pageSizes,
    });
    expect(byteBatches).toEqual([
      [{ source_id: 's1', start_page: 1, end_page: 2 }],
      [{ source_id: 's1', start_page: 3, end_page: 4 }],
      [{ source_id: 's1', start_page: 5, end_page: 6 }],
    ]);

    // With full OCR (no byte cap), selecting 3 planned ranges executes as 3 batches
    const ocrBatches = splitSourceRangesForExecution(bundle, [
      { source_id: 's1', start_page: 1, end_page: 20 },
      { source_id: 's1', start_page: 21, end_page: 40 },
      { source_id: 's1', start_page: 41, end_page: 45 },
    ], { maxPagesPerBatch: 20, maxBytesPerBatch: null });
    expect(ocrBatches).toHaveLength(3);

    const batchBundle = scopedBundle(bundle, ocrBatches[1]!);
    const fullOcr: OcrBundleResult = {
      id: 'ocr-1', name: 'OCR', model: 'm',
      pagesText: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, text: `p${p.page}` })),
    };
    const sliced = sliceOcrResultForBundle(fullOcr, batchBundle);
    expect(sliced?.pagesText?.map(p => p.page)).toEqual(Array.from({ length: 20 }, (_, i) => 21 + i));
  });

  it('merges multi-batch drafts including empty-question answer-key batches with complete_document=true', () => {
    const full = makePagedBundle(30);
    const selectedAll = scopedBundle(full, [
      { source_id: 's1', start_page: 1, end_page: 10 },
      { source_id: 's1', start_page: 11, end_page: 20 },
      { source_id: 's1', start_page: 21, end_page: 30 },
    ]);

    const makeBatchDoc = (pages: number[], withQuestion: boolean): QuestionDocument => ({
      schema_version: 2,
      mode: 'extract',
      materials: withQuestion ? [{
        local_id: 'm1', content: `共享材料 p${pages[0]}`, source_refs: [{ source_id: 's1', page: pages[0]!, bbox: null }],
        figures: [], images: [],
      }] : [],
      groups: withQuestion ? [{
        local_id: 'g1', label: '题组', material_ids: ['m1'], question_ids: ['q1'],
      }] : [],
      questions: withQuestion ? [{
        local_id: 'q1', group_id: 'g1', original_label: '1', section_path: [],
        content: `题干 p${pages[0]}`, question_type: 'short_answer', options: null,
        answer: null, explanation: null, structured_data: null, difficulty: 'medium',
        tags: [], source_refs: [{ source_id: 's1', page: pages[0]!, bbox: null }],
        answer_source_refs: [], figures: [], images: [], answer_origin: 'missing',
        smiles: null, smiles_caption: null, parent_id: null, parent_local_id: null, source_ref: null,
      }, {
        local_id: 'q2', group_id: null, original_label: '2', section_path: [],
        content: `变式题 p${pages[0]}`, question_type: 'short_answer', options: null,
        answer: null, explanation: null, structured_data: null, difficulty: 'medium',
        tags: [], source_refs: [{ source_id: 's1', page: pages[0]!, bbox: null }],
        answer_source_refs: [], figures: [], images: [], answer_origin: 'missing',
        smiles: null, smiles_caption: null, parent_id: null, parent_local_id: 'q1', source_ref: null,
      }] : [],
      unmatched_answers: withQuestion ? [] : [{ label: '1', answer: 'A', page: 21 }],
      coverage: pages.map(p => ({ source_id: 's1', page: p, status: 'processed' })),
      issues: [],
    });

    const [merged, meta] = mergeBatchDocuments([
      { document: makeBatchDoc([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true), metadata: { json_mode: true, usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } } },
      { document: makeBatchDoc([11, 12, 13, 14, 15, 16, 17, 18, 19, 20], true), metadata: { json_mode: true, usage: { prompt_tokens: 15, completion_tokens: 25, total_tokens: 40 } } },
      { document: makeBatchDoc([21, 22, 23, 24, 25, 26, 27, 28, 29, 30], false), metadata: { json_mode: true, usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } } },
    ], selectedAll);

    expect(merged.questions.map(q => q.local_id)).toEqual(['b1_q1', 'b1_q2', 'b2_q1', 'b2_q2']);
    expect(merged.questions[0]!.group_id).toBe('b1_g1');
    expect(merged.questions[1]!.parent_local_id).toBe('b1_q1');
    expect(merged.groups.map(g => [g.local_id, g.material_ids, g.question_ids])).toEqual([
      ['b1_g1', ['b1_m1'], ['b1_q1']],
      ['b2_g1', ['b2_m1'], ['b2_q1']],
    ]);
    expect(merged.unmatched_answers).toHaveLength(1);
    expect(merged.coverage).toHaveLength(30);
    expect(meta).toMatchObject({
      complete_document: true,
      main_requests: 3,
      batch_count: 3,
      usage: { prompt_tokens: 30, completion_tokens: 50, total_tokens: 80 },
    });
  });

  it('prepareDocument executes selected multi-ranges in batches, slices OCR, and emits ChunkStart/ChunkCompleted', async () => {
    const { storage, base } = await createMigratedStorage('qbank-batch-');
    TEMP_DIRS.push(base);
    try {
      const db = storage.database('vfs');
      const ports = vfsTestPorts(db);
      const full = makePagedBundle(40);
      const seenBatchPages: number[][] = [];
      const seenOcrPages: number[][] = [];
      const events: QuestionImportProgress[] = [];

      const documents: DocumentAuthoring = {
        loadSourceBundle: async () => full,
        scoped: (bundle, ranges) => scopedBundle(bundle, ranges),
        resolveAuthoringConfig: async () => makeMultimodalConfig(),
        runOcr: async (bundle) => ({
          id: 'ocr-1', name: 'OCR', model: 'm',
          pagesText: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, text: `ocr p${p.page}` })),
        }),
        runDocument: async (bundle, _cfg, _cancel, ocrResult, options) => {
          expect(options?.allowEmptyQuestions).toBe(true);
          seenBatchPages.push(bundle.pages.map(p => p.page));
          seenOcrPages.push((ocrResult?.pagesText ?? []).map(p => p.page));
          const firstPage = bundle.pages[0]!.page;
          // Make the 2nd batch simulate a pure answer-key batch (0 questions)
          const questions = firstPage === 21 ? [] : [{
            local_id: 'q1', group_id: null, original_label: String(firstPage), section_path: [],
            content: `题目 p${firstPage}`, question_type: 'short_answer', options: null,
            answer: null, explanation: null, structured_data: null, difficulty: 'easy',
            tags: [], source_refs: [{ source_id: 's1', page: firstPage, bbox: null }],
            answer_source_refs: [], figures: [], images: [], answer_origin: 'missing',
            smiles: null, smiles_caption: null, parent_id: null, parent_local_id: null, source_ref: null,
          }];
          return [{
            schema_version: 2,
            mode: 'extract',
            materials: [],
            groups: [],
            questions,
            unmatched_answers: firstPage === 21 ? [{ label: '1', answer: 'B' }] : [],
            coverage: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, status: 'processed' })),
            issues: [],
          }, { json_mode: true, usage: { total_tokens: 100 } }];
        },
      };

      const host: ImportServiceHost = {
        db,
        blobsDir: join(base, 'vfs_blobs'),
        exams: ports.exams as never,
        questions: ports.questions as never,
        portable: {} as never,
        authoring: { db, exams: ports.exams, questions: ports.questions },
        documents,
      };

      const request = importRequestOf({
        content: Buffer.from('dummy').toString('base64'),
        format: 'pdf',
        name: '40页同步练习',
        source_ranges: [
          { source_id: 's1', start_page: 1, end_page: 15 },
          { source_id: 's1', start_page: 16, end_page: 30 },
        ],
      });
      const result = await prepareDocument(host, request, event => events.push(event), null, new ImportRun(null, '已取消'));

      expect(seenBatchPages).toEqual([
        Array.from({ length: 15 }, (_, i) => i + 1),
        Array.from({ length: 15 }, (_, i) => i + 16),
      ]);
      expect(seenOcrPages).toEqual(seenBatchPages);
      expect(result.draft_job_id).not.toBeNull();
      expect(result.model_route).toMatchObject({
        complete_document: false,
        main_requests: 2,
        batch_count: 2,
      });
      const chunkEvents = events.filter(e => e.type === 'ChunkStart' || e.type === 'ChunkCompleted');
      expect(chunkEvents).toEqual([
        { type: 'ChunkStart', chunk_index: 0, total_chunks: 2 },
        { type: 'ChunkCompleted', chunk_index: 0, total_chunks: 2, questions_in_chunk: 1, total_parsed: 1 },
        { type: 'ChunkStart', chunk_index: 1, total_chunks: 2 },
        { type: 'ChunkCompleted', chunk_index: 1, total_chunks: 2, questions_in_chunk: 1, total_parsed: 2 },
      ]);
    } finally {
      storage.dispose();
    }
  });

  it('prepareDocument automatically batches a whole dense PDF by char/page budget without manual source_ranges', async () => {
    const { storage, base } = await createMigratedStorage('qbank-autobatch-');
    TEMP_DIRS.push(base);
    try {
      const db = storage.database('vfs');
      const ports = vfsTestPorts(db);
      const full = makePagedBundle(30);
      const seenBatchPages: number[][] = [];
      const denseText = '题干内容示例'.repeat(420); // ~2520 chars per page

      const documents: DocumentAuthoring = {
        loadSourceBundle: async () => full,
        scoped: (bundle, ranges) => scopedBundle(bundle, ranges),
        resolveAuthoringConfig: async () => makeMultimodalConfig({ maxOutputTokens: 32768 }),
        runOcr: async (bundle) => ({
          id: 'ocr-1', name: 'OCR', model: 'm',
          pagesText: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, text: `p${p.page}:${denseText}` })),
        }),
        runDocument: async (bundle, _cfg, _cancel, _ocrResult, options) => {
          expect(options?.allowEmptyQuestions).toBe(true);
          seenBatchPages.push(bundle.pages.map(p => p.page));
          const firstPage = bundle.pages[0]!.page;
          return [{
            schema_version: 2,
            mode: 'extract',
            materials: [],
            groups: [],
            questions: [{
              local_id: 'q1', group_id: null, original_label: String(firstPage), section_path: [],
              content: `自动分批题 p${firstPage}`, question_type: 'short_answer', options: null,
              answer: null, explanation: null, structured_data: null, difficulty: 'easy',
              tags: [], source_refs: [{ source_id: 's1', page: firstPage, bbox: null }],
              answer_source_refs: [], figures: [], images: [], answer_origin: 'missing',
              smiles: null, smiles_caption: null, parent_id: null, parent_local_id: null, source_ref: null,
            }],
            unmatched_answers: [],
            coverage: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, status: 'processed' })),
            issues: [],
          }, { json_mode: true, usage: { total_tokens: 200 } }];
        },
      };

      const host: ImportServiceHost = {
        db,
        blobsDir: join(base, 'vfs_blobs'),
        exams: ports.exams as never,
        questions: ports.questions as never,
        portable: {} as never,
        authoring: { db, exams: ports.exams, questions: ports.questions },
        documents,
      };

      // Note: NO source_ranges passed! Whole 30-page dense PDF auto-splits by 24,576-char budget (~9 pages/batch)
      const request = importRequestOf({
        content: Buffer.from('dummy').toString('base64'),
        format: 'pdf',
        name: '整本自动分批',
      });
      const result = await prepareDocument(host, request, null, null, new ImportRun(null, '已取消'));

      expect(seenBatchPages.length).toBeGreaterThanOrEqual(4);
      expect(seenBatchPages.flat()).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
      expect(result.model_route).toMatchObject({
        source_route: 'whole_original_source',
        complete_document: true,
        main_requests: seenBatchPages.length,
        batch_count: seenBatchPages.length,
      });
    } finally {
      storage.dispose();
    }
  });

  it('prepareDocument automatically bisects a batch when INCOMPLETE_OUTPUT occurs', async () => {
    const { storage, base } = await createMigratedStorage('qbank-bisect-doc-');
    TEMP_DIRS.push(base);
    try {
      const db = storage.database('vfs');
      const ports = vfsTestPorts(db);
      const full = makePagedBundle(6);
      const attempts: number[][] = [];

      const documents: DocumentAuthoring = {
        loadSourceBundle: async () => full,
        scoped: (bundle, ranges) => scopedBundle(bundle, ranges),
        resolveAuthoringConfig: async () => makeMultimodalConfig({ maxOutputTokens: 32768 }),
        runOcr: async (bundle) => ({
          id: 'ocr-1', name: 'OCR', model: 'm',
          pagesText: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, text: `第${p.page}页短文本` })),
        }),
        runDocument: async (bundle) => {
          const pages = bundle.pages.map(p => p.page);
          attempts.push(pages);
          if (pages.length > 3) {
            throw new CommandError(AppError.with_details('LLM', '题目解析结果被截断', {
              code: 'INCOMPLETE_OUTPUT',
              finish_reason: 'length',
            }));
          }
          const firstPage = pages[0]!;
          return [{
            schema_version: 2,
            mode: 'extract',
            materials: [],
            groups: [],
            questions: [{
              local_id: 'q1', group_id: null, original_label: String(firstPage), section_path: [],
              content: `二分后题目 p${firstPage}`, question_type: 'short_answer', options: null,
              answer: null, explanation: null, structured_data: null, difficulty: 'easy',
              tags: [], source_refs: [{ source_id: 's1', page: firstPage, bbox: null }],
              answer_source_refs: [], figures: [], images: [], answer_origin: 'missing',
              smiles: null, smiles_caption: null, parent_id: null, parent_local_id: null, source_ref: null,
            }],
            unmatched_answers: [],
            coverage: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, status: 'processed' })),
            issues: [],
          }, { json_mode: true, usage: { total_tokens: 150 } }];
        },
      };

      const host: ImportServiceHost = {
        db,
        blobsDir: join(base, 'vfs_blobs'),
        exams: ports.exams as never,
        questions: ports.questions as never,
        portable: {} as never,
        authoring: { db, exams: ports.exams, questions: ports.questions },
        documents,
      };

      const request = importRequestOf({
        content: Buffer.from('dummy').toString('base64'),
        format: 'pdf',
        name: '截断自动二分测试',
      });
      const result = await prepareDocument(host, request, null, null, new ImportRun(null, '已取消'));
      expect(attempts).toEqual([[1, 2, 3, 4, 5, 6], [1, 2, 3], [4, 5, 6]]);
      expect(result.model_route).toMatchObject({
        source_route: 'whole_original_source',
        complete_document: true,
        main_requests: 2,
        batch_count: 2,
      });
    } finally {
      storage.dispose();
    }
  });
});

describe('P0-3, P1-2, P2-1: Range planning improvements', () => {
  it('detectRangePlanReason maps INCOMPLETE_OUTPUT to output_limit while keeping detectProviderLimit unchanged', () => {
    const truncated = { message: '题目解析结果被截断', details: { code: 'INCOMPLETE_OUTPUT', finish_reason: 'length' } };
    expect(detectProviderLimit(truncated)).toBeNull();
    expect(detectRangePlanReason(truncated)).toBe('output_limit');
  });

  it('splits ranges by real page blob byte sizes even when page count is under 20', () => {
    const pages = Array.from({ length: 10 }, (_, idx) => ({
      source_id: 's1', page: idx + 1, blob_hash: `h${idx + 1}`, width: 2550, height: 3300,
      text_hint: `第 ${idx + 1} 页内容`,
    }));
    const bundle: SourceBundle = {
      sources: [{ source_id: 's1', page_count: 10 }],
      pages,
      text: '',
      format: 'pdf',
    };
    // Each page is 4.5 MiB raw -> ~6 MiB base64; with 15 MiB budget max 2 pages per range
    const sizes = new Map<string, number>();
    for (const page of pages) sizes.set(pageSizeKey('s1', page.page), Math.round(4.5 * 1024 * 1024));
    const plan = planAfterProviderLimit(bundle, 'request_size', {
      context_window: null,
      max_output_tokens: 65536,
      page_byte_sizes: sizes,
      max_request_bytes_per_range: 15 * 1024 * 1024,
    });
    validatePlan(plan, bundle);
    expect(plan.ranges).toHaveLength(5);
    expect(plan.ranges.every(r => r.page_count === 2)).toBe(true);
  });

  it('skips leading page numbers when detecting chapter headings', () => {
    const pages = Array.from({ length: 30 }, (_, idx) => {
      const page = idx + 1;
      let text = `${page}\n普通练习题内容`;
      if (page === 1) text = `1\n第1章 集合与常用逻辑用语\n例题1`;
      if (page === 11) text = `- 11 -\n第2讲 同步进阶训练\n例题2`;
      if (page === 21) text = `第 21 页\n题型3 函数单调性\n例题3`;
      return { source_id: 's1', page, blob_hash: `h${page}`, width: 1000, height: 1400, text_hint: text };
    });
    const bundle: SourceBundle = {
      sources: [{ source_id: 's1', page_count: 30 }],
      pages,
      text: '',
      format: 'pdf',
    };
    const plan = planSourceRanges(bundle, 'request_size', defaultRangePlanOptions());
    validatePlan(plan, bundle);
    expect(plan.chapter_boundaries.map(b => [b.page, b.label])).toEqual([
      [1, '第1章 集合与常用逻辑用语'],
      [11, '第2讲 同步进阶训练'],
      [21, '题型3 函数单调性'],
    ]);
    expect(plan.automatic).toBe(true);
    expect(plan.requires_user_selection).toBe(false);
  });

  it('runDocument enriches INCOMPLETE_OUTPUT on multi-page bundle into SOURCE_RANGE_PLAN_REQUIRED', async () => {
    const bundle: SourceBundle = {
      sources: [{ source_id: 's1', name: 'big.pdf', format: 'pdf', page_count: 30, blob_hash: 'h_pdf', content_hash: HASH_64 }],
      pages: Array.from({ length: 30 }, (_, idx) => ({
        source_id: 's1', page: idx + 1, blob_hash: `h${idx + 1}`, width: 1000, height: 1400, text_hint: `第 ${idx + 1} 页`,
      })),
      text: '',
      format: 'pdf',
    };
    const ocrResult: OcrBundleResult = {
      id: 'ocr-1', name: 'OCR', model: 'm',
      pagesText: bundle.pages.map(p => ({ source_id: p.source_id, page: p.page, text: `正文 ${p.page}` })),
    };
    const host: ImportRunnerHost = {
      sources: {} as never,
      figures: {
        db: {} as never,
        blobsDir: '',
        repos: { blobs: { getBlobPath: () => null } as never, files: {} as never },
        nativeImage: null,
      },
      llm: {} as never,
      ocr: undefined,
      questionAuthoring: {
        buildDebugPersistConfig: () => null,
        runQuestionJson: async () => {
          throw new CommandError(AppError.with_details('LLM', '题目解析结果被截断', {
            code: 'INCOMPLETE_OUTPUT',
            finish_reason: 'length',
          }));
        },
      },
    };

    await expect(runDocument(host, bundle, makeMultimodalConfig(), null, ocrResult)).rejects.toMatchObject({
      appError: {
        details: {
          code: 'SOURCE_RANGE_PLAN_REQUIRED',
          reason: 'PROVIDER_OUTPUT_LIMIT',
        },
      },
    });
  });

  it('preserves plain AppError wire objects from Baidu OCR instead of stringifying to [object Object]', async () => {
    const plainWire = Object.assign(
      AppError.llm('百度 PaddleOCR-VL 提交任务失败: [282003] missing parameters'),
      { details: { status: 400, error_code: 282003 } },
    );
    expect(toAppError(plainWire)).toEqual(plainWire);
    await expect(serviceCallAsync(async () => { throw plainWire; })).rejects.toMatchObject({
      value: {
        error_type: 'LLM',
        message: '百度 PaddleOCR-VL 提交任务失败: [282003] missing parameters',
      },
    });
  });

  it('EXTRACTION_PROMPT excludes non-question study-guide sections while including worked examples with solutions', () => {
    expect(EXTRACTION_PROMPT).toContain('例题/典例');
    expect(EXTRACTION_PROMPT).toContain('知识储备');
    expect(EXTRACTION_PROMPT).toContain('不得抽取为 questions，也不得建为 materials 或 groups');
    expect(EXTRACTION_PROMPT).toContain('严禁输出无子题的空题组');
  });

  it('runDocument validates group invariants BEFORE cropping figures so failures leave no orphan VFS files', async () => {
    const bundle: SourceBundle = {
      sources: [{ source_id: 's1', name: 'guide.pdf', format: 'pdf', page_count: 1, blob_hash: 'h_pdf', content_hash: HASH_64 }],
      pages: [{ source_id: 's1', page: 1, blob_hash: 'h1', width: 1000, height: 1400, text_hint: '第 1 页' }],
      text: '',
      format: 'pdf',
    };
    const ocrResult: OcrBundleResult = {
      id: 'ocr-1', name: 'OCR', model: 'm',
      pagesText: [{ source_id: 's1', page: 1, text: '知识储备与题目' }],
    };
    const storeBlob = vi.fn();
    const createFile = vi.fn();
    const warn = vi.fn();
    const host: ImportRunnerHost = {
      sources: {} as never,
      figures: {
        db: {} as never,
        blobsDir: '',
        repos: {
          blobs: { getBlobPath: () => '/tmp/unused.png', storeBlob } as never,
          files: { createFile } as never,
        },
        nativeImage: {
          decodeRgba: vi.fn(),
          cropRgba: vi.fn(),
          encode: vi.fn(),
        } as never,
      },
      llm: {} as never,
      ocr: undefined,
      log: { warn, error: vi.fn(), debug: vi.fn() },
      questionAuthoring: {
        buildDebugPersistConfig: () => null,
        runQuestionJson: async () => ({
          content: JSON.stringify({
            schema_version: 2,
            mode: 'extract',
            materials: [{
              local_id: 'm1',
              content: '某共享材料',
              source_refs: [{ source_id: 's1', page: 1, bbox: null }],
              figures: [{ source_id: 's1', page: 1, bbox: [0.1, 0.1, 0.5, 0.5], label: '图1', role: 'material' }],
            }],
            groups: [{ local_id: 'g_t1', label: '题组1', material_ids: ['m1'], question_ids: ['q3_1'] }],
            questions: [{
              local_id: 'q3_1',
              group_id: null,
              original_label: '3(1)',
              section_path: [],
              content: '求解题干',
              question_type: 'short_answer',
              options: null,
              answer: null,
              answer_origin: 'missing',
              explanation: null,
              structured_data: null,
              difficulty: 'medium',
              tags: [],
              source_refs: [{ source_id: 's1', page: 1, bbox: null }],
              answer_source_refs: [],
              figures: [{ source_id: 's1', page: 1, bbox: [0.1, 0.2, 0.6, 0.6], label: '图2', role: 'question' }],
            }],
            unmatched_answers: [],
            coverage: [{ source_id: 's1', page: 1, status: 'processed' }],
            issues: [],
          }),
          finishReason: 'stop',
          usage: null,
          jsonMode: true,
        }),
      },
    };

    await expect(runDocument(host, bundle, makeMultimodalConfig(), null, ocrResult)).rejects.toMatchObject({
      appError: {
        error_type: 'Validation',
        message: '题目文档校验失败: groups[g_t1].question_ids 的成员 q3_1 的 group_id 不一致（实际为 null）',
      },
    });
    expect(storeBlob).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('抽取文档校验失败'));
  });
});
