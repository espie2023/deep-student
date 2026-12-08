/**
 * 多范围分批抽取（source_ranges batching）与草稿无损合并。
 *
 * 用户勾选多个范围（或单个范围超出安全页数/字节预算）时，将所选范围拆分为若干安全批次
 * 逐批调用 `runDocument`，最后重映射 `local_id` 及其引用、合并 `coverage` 与元数据，
 * 并对合并结果执行完整 `validateDocument` 校验。
 */
import type { JsonValue } from '../../../platform/errors/api.ts';
import type { DraftGroup, DraftMaterial, DraftQuestion, QuestionDocument, SourceRange } from '../api.ts';
import { validateDocument } from './document.ts';
import type { OcrBundleResult } from './question-import-service.ts';
import { expectedCoverageMetadata, originalCoverageMetadata } from './source-bundle-identity.ts';
import {
  asU64, coverageKey, isScoped, scopeComplete, scopeMetadata, type SourceBundle,
} from './source-bundle.ts';
import {
  DEFAULT_MAX_REQUEST_BYTES_PER_RANGE, estimatePageRequestBytes, pageSizeKey,
} from './source-range-plan.ts';

type JsonObject = { [key: string]: JsonValue };

export interface BatchSplitOptions {
  maxPagesPerBatch?: number;
  /** 单批估算请求体字节上限；为 null 时不按字节切分（例如 OCR 完整覆盖的纯文本模式）。 */
  maxBytesPerBatch?: number | null;
  pageByteSizes?: ReadonlyMap<string, number> | null;
  /** 单批文本字符数上限（防单次输出超出模型 max_output_tokens 导致抽样漏题或截断）；为 null 时不按字符切分。 */
  maxCharsPerBatch?: number | null;
  /** 每页字符数（键为 `pageSizeKey(source_id, page)`），缺省时回退读取 `page.text_hint.length`。 */
  pageCharCounts?: ReadonlyMap<string, number> | null;
}

export interface AutoBatchBudget {
  maxPagesPerBatch: number;
  maxCharsPerBatch: number;
}

/**
 * 根据当前选中模型的 `maxOutputTokens` / `maxTokensLimit` 与 `contextWindow` 动态计算单批预算，
 * 输入侧与输出侧统一保留 60% 安全系数，避免大文档单批过载导致截断或静默抽样漏题。
 */
export function computeAutoBatchBudget(config: {
  maxOutputTokens?: number | null;
  maxTokensLimit?: number | null;
  contextWindow?: number | null;
}): AutoBatchBudget {
  const configuredOut = typeof config.maxOutputTokens === 'number' && config.maxOutputTokens > 0
    ? config.maxOutputTokens : 32_768;
  const effectiveOut = typeof config.maxTokensLimit === 'number' && config.maxTokensLimit > 0
    ? Math.min(configuredOut, config.maxTokensLimit)
    : configuredOut;
  const outChars = Math.floor(effectiveOut * 0.6);
  const contextWindow = typeof config.contextWindow === 'number' && config.contextWindow > 0
    ? config.contextWindow : null;
  const inChars = contextWindow !== null
    ? Math.floor(Math.max(4_000, contextWindow - effectiveOut) * 0.6)
    : outChars;
  const maxCharsPerBatch = Math.min(50_000, Math.max(6_000, Math.min(outChars, inChars)));
  const maxPagesPerBatch = Math.min(25, Math.max(4, Math.round(maxCharsPerBatch / 2_000)));
  return { maxPagesPerBatch, maxCharsPerBatch };
}

/** 构造覆盖完整原始来源的 `SourceRange[]`（含分页来源与无分页来源），用于整本自动分批。 */
export function buildFullSourceRanges(bundle: SourceBundle): SourceRange[] {
  const ranges: SourceRange[] = [];
  for (const source of bundle.sources) {
    const sourceId = typeof source.source_id === 'string' ? source.source_id : '';
    if (!sourceId) continue;
    const pageCount = asU64(source.page_count);
    if (pageCount !== null && pageCount > 0) {
      ranges.push({ source_id: sourceId, start_page: 1, end_page: pageCount });
    } else if (source.page_count === null || source.page_count === undefined) {
      ranges.push({ source_id: sourceId, start_page: null, end_page: null });
    }
  }
  return ranges;
}

/** 当单个批次仍触发超限或输出截断时，将其二分拆分为两个更小的批次；不可再分时返回 null。 */
export function bisectBatchRanges(batchRanges: readonly SourceRange[]): [SourceRange[], SourceRange[]] | null {
  if (batchRanges.length === 1) {
    const only = batchRanges[0]!;
    const start = only.start_page ?? null;
    const end = only.end_page ?? null;
    if (start === null || end === null || end <= start) return null;
    const mid = Math.floor((start + end) / 2);
    return [
      [{ source_id: only.source_id, start_page: start, end_page: mid }],
      [{ source_id: only.source_id, start_page: mid + 1, end_page: end }],
    ];
  }
  if (batchRanges.length > 1) {
    const mid = Math.floor(batchRanges.length / 2);
    return [batchRanges.slice(0, mid), batchRanges.slice(mid)];
  }
  return null;
}

/** 将来源范围（全量或用户选中的 `source_ranges`）拆分为可直接交由 `scopedBundle` + `runDocument` 执行的安全批次。 */
export function splitSourceRangesForExecution(
  originalBundle: SourceBundle,
  selectedRanges: readonly SourceRange[],
  options: BatchSplitOptions = {},
): SourceRange[][] {
  if (selectedRanges.length === 0) return [];
  const maxPages = Math.max(1, options.maxPagesPerBatch ?? 20);
  const pageByteSizes = options.pageByteSizes ?? null;
  const maxBytes = options.maxBytesPerBatch === undefined
    ? (pageByteSizes && pageByteSizes.size > 0 ? DEFAULT_MAX_REQUEST_BYTES_PER_RANGE : null)
    : options.maxBytesPerBatch;
  const pageCharCounts = options.pageCharCounts ?? null;
  const maxChars = options.maxCharsPerBatch != null && options.maxCharsPerBatch > 0
    ? options.maxCharsPerBatch : null;

  const pageTextByKey = new Map<string, string>();
  for (const page of originalBundle.pages) {
    pageTextByKey.set(pageSizeKey(page.source_id, page.page), page.text_hint ?? '');
  }

  interface RangeChunk {
    range: SourceRange;
    pages: number;
    bytes: number;
    chars: number;
  }

  const chunks: RangeChunk[] = [];
  for (const range of selectedRanges) {
    const start = range.start_page ?? null;
    const end = range.end_page ?? null;
    if (start === null || end === null) {
      chunks.push({ range, pages: 0, bytes: 0, chars: 0 });
      continue;
    }
    let cursor = start;
    while (cursor <= end) {
      let batchEnd = cursor;
      let batchBytes = 0;
      let batchChars = 0;
      while (batchEnd <= end && batchEnd - cursor < maxPages) {
        const key = pageSizeKey(range.source_id, batchEnd);
        const textHint = pageTextByKey.get(key) ?? '';
        const pageBytes = estimatePageRequestBytes(pageByteSizes?.get(key) ?? 0, textHint);
        const pageChars = pageCharCounts?.get(key) ?? textHint.length;
        if (batchEnd > cursor && maxBytes !== null && maxBytes > 0 && batchBytes + pageBytes > maxBytes) {
          break;
        }
        if (batchEnd > cursor && maxChars !== null && batchChars + pageChars > maxChars) {
          break;
        }
        batchBytes += pageBytes;
        batchChars += pageChars;
        batchEnd += 1;
      }
      const chunkEnd = Math.max(cursor, batchEnd - 1);
      chunks.push({
        range: { source_id: range.source_id, start_page: cursor, end_page: chunkEnd },
        pages: chunkEnd - cursor + 1,
        bytes: batchBytes,
        chars: batchChars,
      });
      cursor = chunkEnd + 1;
    }
  }

  // 将多个小来源（例如批量上传的 5 张独立图片 `file1_s1`..`file5_s1`）在预算内合并到同一批，
  // 避免把本可一次解析的多页试卷硬拆成每张图 1 批，导致跨页题目被腰斩。
  const batches: SourceRange[][] = [];
  let currentRanges: SourceRange[] = [];
  let currentPages = 0;
  let currentBytes = 0;
  let currentChars = 0;
  for (const chunk of chunks) {
    const fitsPages = currentPages + chunk.pages <= maxPages;
    const fitsBytes = maxBytes === null || maxBytes <= 0 || currentBytes + chunk.bytes <= maxBytes;
    const fitsChars = maxChars === null || currentChars + chunk.chars <= maxChars;
    if (currentRanges.length > 0 && fitsPages && fitsBytes && fitsChars) {
      currentRanges.push(chunk.range);
      currentPages += chunk.pages;
      currentBytes += chunk.bytes;
      currentChars += chunk.chars;
    } else {
      if (currentRanges.length > 0) batches.push(currentRanges);
      currentRanges = [chunk.range];
      currentPages = chunk.pages;
      currentBytes = chunk.bytes;
      currentChars = chunk.chars;
    }
  }
  if (currentRanges.length > 0) batches.push(currentRanges);
  return batches;
}

/** 按当前批次 `batchBundle.pages` 切片前置 OCR 结果，避免重复 OCR 与跨批冗余文本。 */
export function sliceOcrResultForBundle(
  ocrResult: OcrBundleResult | null,
  batchBundle: SourceBundle,
): OcrBundleResult | null {
  if (!ocrResult) return null;
  if (!ocrResult.pagesText) return ocrResult;
  const wanted = new Set(batchBundle.pages.map(page => coverageKey(page.source_id, page.page)));
  return {
    ...ocrResult,
    pagesText: ocrResult.pagesText.filter(entry => wanted.has(coverageKey(entry.source_id, entry.page))),
  };
}

function coverageStatusRank(status: unknown): number {
  switch (status) {
    case 'processed': return 4;
    case 'uncertain': return 3;
    case 'unprocessed': return 2;
    case 'not_selected': return 1;
    default: return 0;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeUsage(metadatas: readonly JsonObject[]): JsonValue {
  const totals: Record<string, number> = {};
  let hasAny = false;
  for (const meta of metadatas) {
    const usage = meta.usage;
    if (!isObject(usage)) continue;
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        totals[key] = (totals[key] ?? 0) + value;
        hasAny = true;
      }
    }
  }
  return hasAny ? (totals as JsonObject) : null;
}

export interface BatchDocumentOutput {
  document: QuestionDocument;
  metadata: JsonObject;
}

/** 合并多批次抽取草稿，重映射 `local_id` 引用并执行完整文档校验。 */
export function mergeBatchDocuments(
  batches: readonly BatchDocumentOutput[],
  fullScopedBundle: SourceBundle,
): [QuestionDocument, JsonObject] {
  if (batches.length === 0) {
    throw new Error('mergeBatchDocuments requires at least one batch');
  }
  if (batches.length === 1) {
    const [only] = batches;
    validateDocument(only!.document);
    return [only!.document, only!.metadata];
  }

  const materials: DraftMaterial[] = [];
  const groups: DraftGroup[] = [];
  const questions: DraftQuestion[] = [];
  const unmatchedAnswers: unknown[] = [];
  const issues: unknown[] = [];
  const coverageByKey = new Map<string, { source_id: string; page: number | null; entry: Record<string, unknown> }>();

  for (let index = 0; index < batches.length; index += 1) {
    const doc = batches[index]!.document;
    const prefix = `b${index + 1}_`;
    const mapId = (id: string): string => `${prefix}${id}`;

    for (const material of doc.materials) {
      materials.push({
        ...material,
        local_id: mapId(material.local_id),
      });
    }
    for (const group of doc.groups) {
      groups.push({
        ...group,
        local_id: mapId(group.local_id),
        material_ids: group.material_ids.map(mapId),
        question_ids: group.question_ids.map(mapId),
      });
    }
    for (const question of doc.questions) {
      questions.push({
        ...question,
        local_id: mapId(question.local_id),
        group_id: question.group_id != null ? mapId(question.group_id) : null,
        parent_local_id: question.parent_local_id != null ? mapId(question.parent_local_id) : null,
      });
    }
    unmatchedAnswers.push(...doc.unmatched_answers);
    issues.push(...doc.issues);

    for (const rawEntry of doc.coverage) {
      if (!isObject(rawEntry)) continue;
      const sourceId = typeof rawEntry.source_id === 'string' ? rawEntry.source_id : '';
      const page = asU64(rawEntry.page as JsonValue | undefined);
      const key = coverageKey(sourceId, page);
      const existing = coverageByKey.get(key);
      if (!existing || coverageStatusRank(rawEntry.status) > coverageStatusRank(existing.entry.status)) {
        coverageByKey.set(key, {
          source_id: sourceId,
          page,
          entry: { ...rawEntry },
        });
      }
    }
  }

  const coverage = [...coverageByKey.values()]
    .sort((left, right) => {
      if (left.source_id !== right.source_id) return left.source_id < right.source_id ? -1 : 1;
      if (left.page === right.page) return 0;
      if (left.page === null) return -1;
      if (right.page === null) return 1;
      return left.page - right.page;
    })
    .map(item => item.entry);

  const firstDoc = batches[0]!.document;
  const mergedDocument: QuestionDocument = {
    schema_version: firstDoc.schema_version,
    mode: firstDoc.mode,
    materials,
    groups,
    questions,
    unmatched_answers: unmatchedAnswers,
    coverage,
    issues,
  };

  validateDocument(mergedDocument);

  const metadatas = batches.map(batch => batch.metadata);
  const firstMeta = metadatas[0]!;
  const lastMeta = metadatas[metadatas.length - 1]!;
  const mergedMetadata: JsonObject = {
    sources: fullScopedBundle.sources,
    pages: fullScopedBundle.pages.map(page => ({
      source_id: page.source_id,
      page: page.page,
      blob_hash: page.blob_hash,
      width: page.width,
      height: page.height,
      text_hint: page.text_hint,
    })),
    source_route: isScoped(fullScopedBundle) ? 'scoped_original_range' : 'whole_original_source',
    source_scope: scopeMetadata(fullScopedBundle),
    complete_document: scopeComplete(fullScopedBundle),
    expected_coverage: expectedCoverageMetadata(fullScopedBundle),
    original_coverage: originalCoverageMetadata(fullScopedBundle),
    main_requests: batches.length,
    batch_count: batches.length,
    model: firstMeta.model ?? null,
    visual_fallback: firstMeta.visual_fallback ?? null,
    json_mode: metadatas.every(meta => meta.json_mode === true),
    finish_reason: lastMeta.finish_reason ?? null,
    usage: mergeUsage(metadatas),
  };

  return [mergedDocument, mergedMetadata];
}
