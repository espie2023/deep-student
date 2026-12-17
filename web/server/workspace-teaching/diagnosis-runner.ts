import { randomUUID } from 'node:crypto';
import type { AuthPrincipal } from '../workspace-auth/types.ts';
import { TeachingError, type WorkspaceTeachingStore } from './store.ts';
import {
  guides,
  markdown,
  needsTeacherReview,
  normalizeQuestionId,
  reconcileLocalMarks,
  round,
  validate,
  type BackgroundJobState,
  type Draft,
  type InlineEdit,
  type PageFacts,
  type PageRef,
  type RequestAuditEntry,
  type RevisionPatch,
  type Version,
} from '../../../src/features/diagnosis/analysis.ts';
import { assertDiagnosisAccess, cacheKeyOf } from './diagnosis.ts';

export type HostCommandInvoker = (cmd: string, args: unknown, principal?: AuthPrincipal) => Promise<unknown>;

export type RunDiagnosisInput = {
  action?: 'diagnose' | 'reanalyze' | 'reextract';
  reextractHashes?: string[];
  teacherPrompt?: string;
  inlineEdits?: InlineEdit[];
  confirmTotal?: number | null;
  template?: string;
  target?: string;
  png?: boolean;
  html?: boolean;
};

type ActiveJobRecord = {
  state: BackgroundJobState;
  ownerId: string;
  schoolId: string;
  controller: AbortController;
};

type CachedFactRow = {
  cache_key: string;
  model: string;
  facts_json: string;
};

type PageBlobRow = {
  page_hash: string;
  mime: string;
  image_data: string;
};

function chunkPages<T extends { role: string }>(items: T[]): T[][] {
  // High-precision batching:
  // - Pure printed exam sheets (`试卷`) batch at 2 pages/request;
  // - Answer cards, marked sheets, mixed or auto-detected pages run 1 page/request
  //   so every handwritten formula, bubble grid, and thin red slash gets 100% VLM visual budget.
  // Total images sent across the exam remains strictly 1 image per effective page!
  const batches: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    const isPureExam = item.role === '试卷';
    if (!isPureExam) {
      if (current.length) {
        batches.push(current);
        current = [];
      }
      batches.push([item]);
      continue;
    }
    current.push(item);
    if (current.length >= 2) {
      batches.push(current);
      current = [];
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

function extractCoreStudentName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Strip parenthetical / bracketed annotations (e.g. school, class, barcode, bleed-through notes)
  let cleaned = trimmed
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
  // Drop fragment-only or uncertain hints
  if (!cleaned || /^(未见|无|空白|模糊|不清|不可辨|左边缘|右边缘|邻页|残片|透印)/.test(cleaned)) {
    return '';
  }
  // Strip leading labels & trailing metadata fields
  cleaned = cleaned
    .replace(/^(学生姓名|姓名|学生|考生)[:：\s]*/i, '')
    .split(/(?:学校|班级|考号|准考证|条码|学号|座号|残片|透印|，|；|,|;|\s)/)[0]!
    .replace(/[·\-_:：“”"'`~.。…]/g, '')
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned.length < 2 || /^\d+$/.test(cleaned)) return '';
  return cleaned;
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]!;
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j]!, dp[j - 1]!);
      prev = temp;
    }
  }
  return dp[n]!;
}

function isLikelySameStudent(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  // Allow 1-character handwriting recognition variance on 3+ character names (e.g. 王杨淑雅 vs 王树淑雅)
  if (Math.min(a.length, b.length) >= 3 && editDistance(a, b) <= 1) return true;
  return false;
}

export function detectMixedStudents(facts: PageFacts[]): string[] {
  const groups: Array<{ core: string; label: string; pages: number[] }> = [];
  for (const pf of facts) {
    const core = extractCoreStudentName(pf.studentHint ?? '');
    if (!core) continue;
    const match = groups.find((g) => isLikelySameStudent(g.core, core));
    if (match) {
      if (!match.pages.includes(pf.page)) match.pages.push(pf.page);
      if (core.length > match.core.length) {
        match.core = core;
        match.label = core;
      }
    } else {
      groups.push({ core, label: core, pages: [pf.page] });
    }
  }
  if (groups.length <= 1) return [];
  return groups.map((g) => `${g.label}（第 ${g.pages.join('、')} 页）`);
}

function formatErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as { error_type?: string; message?: string };
    if (parsed && typeof parsed.message === 'string') {
      const prefix =
        parsed.error_type === 'Network'
          ? '网络连接波动：'
          : parsed.error_type === 'Timeout'
            ? '模型响应超时：'
            : '';
      return `${prefix}${parsed.message}（已完成页面的视觉缓存已保留，直接重试即可从断点继续）`;
    }
  } catch {
    // Plain text error
  }
  return raw;
}

function isRetryableNetworkError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return /fetch failed|econnreset|etimedout|socket hang up|network|timeout|429|502|503|504|temporarily unavailable/.test(
    msg,
  );
}

/**
 * Automatically locates a standard rectangular OMR multiple-choice box on an answer-card scan
 * and produces a crisp enlarged JPEG crop (`width=1600`) so vision models read dense multi-column
 * bubbles and small margin scores accurately within the same single extract_facts request.
 * Returns null gracefully for non-OMR pages, small images, or mock test buffers.
 */
async function extractOmrZoomCrop(imageBase64: string): Promise<string | null> {
  if (!imageBase64 || imageBase64.length < 4000) return null;
  try {
    const rawBuf = Buffer.from(imageBase64, 'base64');
    const sharpMod = (await import('sharp')) as { default?: typeof import('sharp') };
    const sharpFn = sharpMod.default ?? (sharpMod as unknown as typeof import('sharp'));
    if (typeof sharpFn !== 'function') return null;
    const { data, info } = await sharpFn(rawBuf).greyscale().raw().toBuffer({ resolveWithObject: true });
    const w = info.width;
    const h = info.height;
    if (w < 600 || h < 800) return null;

    const x0 = Math.floor(w * 0.12);
    const x1 = Math.floor(w * 0.88);
    const span = x1 - x0;
    const hLines: number[] = [];
    for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.85); y += 2) {
      let hit = 0;
      for (let x = x0; x < x1; x += 2) {
        let dark = false;
        for (let dy = -5; dy <= 5; dy++) {
          if (data[(y + dy) * w + x]! < 160) {
            dark = true;
            break;
          }
        }
        if (dark) hit++;
      }
      if (hit / (span / 2) > 0.72) {
        if (!hLines.length || y - hLines[hLines.length - 1]! > 18) hLines.push(y);
      }
    }

    for (let i = 0; i < hLines.length - 1; i++) {
      const y1 = hLines[i]!;
      const y2 = hLines[i + 1]!;
      const bh = y2 - y1;
      if (y1 >= h * 0.3 && y2 <= h * 0.65 && bh >= h * 0.06 && bh <= h * 0.24) {
        let darkInside = 0;
        let totalInside = 0;
        for (let y = y1 + 12; y < y2 - 12; y += 3) {
          for (let x = x0; x < x1; x += 3) {
            totalInside++;
            if (data[y * w + x]! < 140) darkInside++;
          }
        }
        const ratio = totalInside ? darkInside / totalInside : 0;
        if (ratio >= 0.01 && ratio <= 0.35) {
          const top = Math.max(0, y1 - 16);
          const height = Math.min(h - top, bh + 32);
          const left = Math.floor(w * 0.08);
          const width = Math.min(w - left, Math.floor(w * 0.84));
          const cropped = await sharpFn(rawBuf)
            .extract({ left, top, width, height })
            .resize({ width: 1600 })
            .jpeg({ quality: 92 })
            .toBuffer();
          return cropped.toString('base64');
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}
function summarizePageFacts(pf: PageFacts): string {
  const itemIds = (pf.items ?? []).map((i) => i.id).filter(Boolean);
  const zoneNames = (pf.zones ?? []).map((z) => z.name).filter(Boolean);
  const parts = [
    pf.reportedTotal !== null ? `卷首读数 ${pf.reportedTotal}` : '',
    zoneNames.length ? `分区：${zoneNames.join('、')}` : '',
    itemIds.length ? `题号：${itemIds.join('、')}` : '无独立题号',
    pf.notes || '',
  ].filter(Boolean);
  return parts.join('；');
}

export class DiagnosisTaskManager {
  private readonly jobs = new Map<string, ActiveJobRecord>();
  private readonly store: WorkspaceTeachingStore;
  private readonly invokeHost: HostCommandInvoker | null;

  constructor(store: WorkspaceTeachingStore, invokeHost: HostCommandInvoker | null) {
    this.store = store;
    this.invokeHost = invokeHost;
  }

  getJob(diagnosisId: string): BackgroundJobState | null {
    const rec = this.jobs.get(diagnosisId);
    return rec ? { ...rec.state } : null;
  }

  cancel(diagnosisId: string, p: AuthPrincipal): BackgroundJobState | null {
    assertDiagnosisAccess(p);
    const rec = this.jobs.get(diagnosisId);
    if (!rec) return null;
    if (rec.ownerId !== p.userId || rec.schoolId !== p.schoolId) {
      throw new TeachingError(403, '无权取消他人的诊断任务');
    }
    if (rec.state.running) {
      rec.controller.abort(new Error('已由教师取消任务'));
      rec.state = {
        ...rec.state,
        running: false,
        stage: 'cancelled',
        stageLabel: '已取消（已完成页面的视觉缓存已保留）',
        updatedAt: new Date().toISOString(),
      };
    }
    return { ...rec.state };
  }

  start(diagnosisId: string, p: AuthPrincipal, input: RunDiagnosisInput): BackgroundJobState {
    assertDiagnosisAccess(p);
    if (!this.invokeHost) {
      throw new TeachingError(503, '后台模型调用服务未就绪，请检查宿主连接');
    }
    const existing = this.jobs.get(diagnosisId);
    if (existing?.state.running) {
      return { ...existing.state };
    }

    const db = this.store.db;
    const row = db
      .prepare('SELECT * FROM teacher_diagnoses WHERE school_id=? AND id=?')
      .get(p.schoolId, diagnosisId) as { id: string; owner_id: string; revision: number; body: string } | undefined;
    if (!row) throw new TeachingError(404, '诊断记录不存在');
    if (row.owner_id !== p.userId) throw new TeachingError(403, '仅创建者可发起学情诊断');

    const body = JSON.parse(row.body) as Draft;
    if (!body.student?.trim() || !body.exam?.trim() || !body.pages?.length) {
      throw new TeachingError(400, '请填写学生、考试名称并导入至少 1 页材料');
    }

    const controller = new AbortController();
    const initialState: BackgroundJobState = {
      jobId: randomUUID(),
      running: true,
      stage: 'queued',
      stageLabel: '后台任务已启动，准备核查页面缓存…',
      processedPages: 0,
      totalPages: body.pages.length,
      cacheHits: 0,
      sentImages: 0,
      updatedAt: new Date().toISOString(),
      revision: row.revision,
    };
    const jobRecord: ActiveJobRecord = {
      state: initialState,
      ownerId: p.userId,
      schoolId: p.schoolId,
      controller,
    };
    this.jobs.set(diagnosisId, jobRecord);

    // Fire-and-forget in server background: closing frontend window will NOT interrupt this task!
    void this.executePipeline(diagnosisId, p, input, jobRecord).catch((error: unknown) => {
      const msg = formatErrorMessage(error);
      const isCancelled = controller.signal.aborted;
      jobRecord.state = {
        ...jobRecord.state,
        running: false,
        stage: isCancelled ? 'cancelled' : 'error',
        stageLabel: isCancelled ? '已取消（已完成页面缓存已保留）' : '后台处理中断（可断点重试）',
        error: isCancelled ? undefined : msg,
        updatedAt: new Date().toISOString(),
      };
      this.updateRecordStatus(diagnosisId, p, isCancelled ? '已暂停' : '待重试');
    });

    return { ...initialState };
  }

  private updateRecordStatus(diagnosisId: string, p: AuthPrincipal, status: string): void {
    try {
      const db = this.store.db;
      const row = db
        .prepare('SELECT revision, body FROM teacher_diagnoses WHERE school_id=? AND id=? AND owner_id=?')
        .get(p.schoolId, diagnosisId, p.userId) as { revision: number; body: string } | undefined;
      if (!row) return;
      const body = JSON.parse(row.body) as Draft;
      body.status = status;
      db.prepare(
        'UPDATE teacher_diagnoses SET updated_at=?, revision=?, body=? WHERE id=? AND owner_id=? AND school_id=?',
      ).run(new Date().toISOString(), row.revision + 1, JSON.stringify(body), diagnosisId, p.userId, p.schoolId);
    } catch {
      // Best-effort status update
    }
  }

  private async callDiagnosisCommand(
    payload: Record<string, unknown>,
    p: AuthPrincipal,
    signal: AbortSignal,
    maxRetries = 2,
  ): Promise<{ data: Record<string, unknown>; retries: number }> {
    let attempt = 0;
    while (true) {
      if (signal.aborted) throw new Error('任务已取消');
      try {
        const raw = await this.invokeHost!('qbank_diagnosis', { content: JSON.stringify(payload) }, p);
        if (signal.aborted) throw new Error('任务已取消');
        const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
        return { data: JSON.parse(text) as Record<string, unknown>, retries: attempt };
      } catch (error) {
        if (signal.aborted || attempt >= maxRetries || !isRetryableNetworkError(error)) {
          throw error;
        }
        attempt += 1;
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  }

  private async executePipeline(
    diagnosisId: string,
    p: AuthPrincipal,
    input: RunDiagnosisInput,
    job: ActiveJobRecord,
  ): Promise<void> {
    const db = this.store.db;
    const signal = job.controller.signal;
    const row = db
      .prepare('SELECT revision, body FROM teacher_diagnoses WHERE school_id=? AND id=? AND owner_id=?')
      .get(p.schoolId, diagnosisId, p.userId) as { revision: number; body: string } | undefined;
    if (!row) throw new Error('诊断记录已被删除');

    const draft = JSON.parse(row.body) as Draft;
    draft.template = '失分分析与提分方案';
    if (typeof input.target === 'string') draft.target = input.target;
    if (typeof input.png === 'boolean') draft.png = input.png;
    if (typeof input.html === 'boolean') draft.html = input.html;
    draft.title = `${draft.student} · ${draft.grade}${draft.subject} ｜ ${draft.exam}`;

    const pages: PageRef[] = Array.isArray(draft.pages) ? draft.pages : [];
    const audit: RequestAuditEntry[] = [];
    const teacherPrompt = (input.teacherPrompt ?? '').trim();
    const reextractSet = new Set(input.reextractHashes ?? []);
    const isReanalyzeOnly = input.action === 'reanalyze' && reextractSet.size === 0;
    const upsertCache = db.prepare(
      'INSERT INTO diagnosis_fact_cache(diagnosis_id, cache_key, page_hash, rotation, model, facts_json, meta_json, updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(diagnosis_id, cache_key) DO UPDATE SET model=excluded.model, facts_json=excluded.facts_json, meta_json=excluded.meta_json, updated_at=excluded.updated_at',
    );
    const isMixedFileName = (name: string) => /答题卡|卡/.test(name) && /试卷|问卷|试题|卷/.test(name);

    // ------------------------------------------------------------------
    // Stage 1: Small-batch Multimodal Fact Extraction (max 1 image / page)
    // ------------------------------------------------------------------
    const cachedRows = db
      .prepare('SELECT cache_key, model, facts_json FROM diagnosis_fact_cache WHERE diagnosis_id=?')
      .all(diagnosisId) as CachedFactRow[];
    const cacheMap = new Map(cachedRows.map((c) => [c.cache_key, c]));

    const factsByPage = new Map<number, PageFacts>();
    const pendingPages: Array<{ pageNo: number; ref: PageRef; cacheKey: string }> = [];
    let visionModelName = '';
    let cacheHits = 0;

    for (const [idx, ref] of pages.entries()) {
      const pageNo = idx + 1;
      const ck = cacheKeyOf(ref.hash, ref.rotation ?? 0);
      const cached = !reextractSet.has(ref.hash) ? cacheMap.get(ck) : undefined;
      if (cached) {
        cacheHits += 1;
        if (!visionModelName) visionModelName = cached.model;
        const parsedFact = JSON.parse(cached.facts_json) as PageFacts;
        factsByPage.set(pageNo, { ...parsedFact, page: pageNo, hash: ref.hash });
      } else {
        pendingPages.push({ pageNo, ref, cacheKey: ck });
      }
    }

    job.state = {
      ...job.state,
      stage: 'extract_facts',
      stageLabel: pendingPages.length
        ? `多模态小批量读图（缓存命中 ${cacheHits} 页，待识别 ${pendingPages.length} 页）…`
        : `全部 ${cacheHits} 页命中视觉缓存，跳过原图上传…`,
      processedPages: cacheHits,
      cacheHits,
      updatedAt: new Date().toISOString(),
    };

    const extractPageBatches = async (
      targets: Array<{ pageNo: number; ref: PageRef; cacheKey: string }>,
      visualHint: string,
    ) => {
      const batches = chunkPages(targets.map((x) => ({ ...x, role: x.ref.role })));
      for (const [batchIdx, batch] of batches.entries()) {
        if (signal.aborted) throw new Error('任务已取消');
        const batchPagesPayload: Array<{
          page: number;
          hash: string;
          name: string;
          role: string;
          imageBase64: string;
          mime: string;
          omrCropBase64?: string;
        }> = [];
        for (const item of batch) {
          const blob = db
            .prepare('SELECT page_hash, mime, image_data FROM diagnosis_pages WHERE diagnosis_id=? AND page_hash=?')
            .get(diagnosisId, item.ref.hash) as PageBlobRow | undefined;
          if (!blob) throw new Error(`第 ${item.pageNo} 页（${item.ref.name}）原图缺失，请重新导入该页`);
          const resolvedRole = isMixedFileName(item.ref.name) ? '自动识别' : item.ref.role;
          const omrCropBase64 = resolvedRole !== '试卷' ? await extractOmrZoomCrop(blob.image_data) : null;
          batchPagesPayload.push({
            page: item.pageNo,
            hash: item.ref.hash,
            name: item.ref.name,
            role: resolvedRole,
            imageBase64: blob.image_data,
            mime: blob.mime || 'image/jpeg',
            ...(omrCropBase64 ? { omrCropBase64 } : {}),
          });
        }

        job.state = {
          ...job.state,
          stage: 'extract_facts',
          stageLabel: `多模态读图 第 ${batchIdx + 1}/${batches.length} 批（第 ${batch.map((b) => b.pageNo).join('、')} 页）…`,
          updatedAt: new Date().toISOString(),
        };

        const { data: resp, retries: visRetries } = await this.callDiagnosisCommand(
          {
            action: 'extract_facts',
            subject: draft.subject,
            grade: draft.grade,
            ...(visualHint ? { teacherVisualHint: visualHint } : {}),
            pages: batchPagesPayload,
          },
          p,
          signal,
        );
        const model = String(resp.model ?? '');
        if (model) visionModelName = model;
        const durationMs = Number(resp.durationMs ?? 0);
        const requestId = String(resp.requestId ?? randomUUID());
        const usage = (resp.usage ?? null) as RequestAuditEntry['usage'];
        const rawPages = Array.isArray((resp.facts as Record<string, unknown>)?.pages)
          ? ((resp.facts as Record<string, unknown>).pages as PageFacts[])
          : [];

        audit.push({
          requestId,
          stage: 'extract_facts',
          model,
          batchIndex: batchIdx + 1,
          pages: batch.map((b) => b.pageNo),
          imageCount: batchPagesPayload.length,
          cacheHits: 0,
          retries: visRetries,
          durationMs,
          usage,
          status: 'ok',
        });

        const now = new Date().toISOString();
        db.transaction(() => {
          for (const [offset, item] of batch.entries()) {
            const matched =
              rawPages.find((rp) => Number(rp.page) === item.pageNo) ?? rawPages[offset];
            // Preserve unambiguous user/filename role (`试卷` or `答题卡`),
            // but NEVER force `答题卡` on combined files like `试卷及答题卡.pdf` where per-page VLM detection is authoritative.
            const explicitRole =
              !isMixedFileName(item.ref.name) && (item.ref.role === '试卷' || item.ref.role === '答题卡')
                ? item.ref.role
                : '';
            const pageFact: PageFacts = {
              page: item.pageNo,
              hash: item.ref.hash,
              roleDetected: explicitRole || matched?.roleDetected || item.ref.role || '自动识别',
              studentHint: matched?.studentHint || '',
              reportedTotal: typeof matched?.reportedTotal === 'number' ? matched.reportedTotal : null,
              zones: Array.isArray(matched?.zones) ? matched.zones : [],
              items: Array.isArray(matched?.items) ? matched.items : [],
              notes: matched?.notes || '',
            };
            factsByPage.set(item.pageNo, pageFact);
            upsertCache.run(
              diagnosisId,
              item.cacheKey,
              item.ref.hash,
              item.ref.rotation ?? 0,
              model,
              JSON.stringify(pageFact),
              JSON.stringify({ requestId, batchIndex: batchIdx + 1, durationMs }),
              now,
            );
          }
        })();

        job.state = {
          ...job.state,
          processedPages: Math.min(pages.length, job.state.processedPages + batch.length),
          sentImages: job.state.sentImages + batchPagesPayload.length,
          updatedAt: new Date().toISOString(),
        };
      }
    };

    if (pendingPages.length > 0) {
      if (isReanalyzeOnly) {
        // Re-analysis after teacher revision should NEVER silently resend images unless cache is genuinely absent
        // Check if legacy OCR-only record lacks visual cache
        const hasAnyCache = cacheHits > 0;
        if (!hasAnyCache && draft.history.length > 0) {
          throw new Error('当前旧版记录尚未建立多模态视觉缓存，请点击「首次建立视觉缓存 / 重识别」确认后再上传原图');
        }
      }
      await extractPageBatches(pendingPages, input.action === 'reextract' ? teacherPrompt : '');
    }

    let orderedFacts = pages
      .map((_, i) => factsByPage.get(i + 1))
      .filter((x): x is PageFacts => Boolean(x));

    // Mixed-student detection: warn only (do NOT block analysis), while keeping all page caches intact
    const mixedStudents = detectMixedStudents(orderedFacts);
    const mixedWarnings =
      mixedStudents.length > 1
        ? [
            `材料中疑似出现不同学生信息：${mixedStudents.join(' 与 ')}，请核对是否混入他人页面（如需移除，请在「材料与设置」删页后重新分析，其余页缓存直接复用）。`,
          ]
        : [];

    // ------------------------------------------------------------------
    // Stage 2: Pure-text Revision Parsing & Semantic Alignment (0 images)
    // ------------------------------------------------------------------
    const prevVersion = draft.history.at(-1)?.a;
    const isTeacherSource = (src: string) =>
      src.includes('教师修订') || src.includes('教师就地修订') || src.includes('教师补充说明');
    const prevRevisedById = new Map(
      (prevVersion?.rows ?? [])
        .filter((row) => row.revised || isTeacherSource(row.source))
        .map((row) => [normalizeQuestionId(row.id), row]),
    );

    const inlineEdits: InlineEdit[] = Array.isArray(input.inlineEdits) ? input.inlineEdits : [];
    const revisions: RevisionPatch[] = inlineEdits.map((e) => {
      const nid = normalizeQuestionId(e.id) || e.id;
      const oldRow = prevRevisedById.get(nid);
      return {
        id: nid,
        ...(e.answer !== undefined
          ? { answer: e.answer }
          : oldRow?.answer !== undefined
            ? { answer: oldRow.answer }
            : {}),
        ...(e.score !== undefined
          ? { score: e.score }
          : oldRow?.score !== undefined && oldRow?.score !== null
            ? { score: oldRow.score }
            : {}),
        ...(e.max !== undefined
          ? { max: e.max }
          : oldRow?.max !== undefined && oldRow?.max !== null
            ? { max: oldRow.max }
            : {}),
        ...(e.topic !== undefined
          ? { topic: e.topic }
          : oldRow?.topic
            ? { topic: oldRow.topic }
            : {}),
        ...(e.markMeaning !== undefined
          ? { markMeaning: e.markMeaning }
          : oldRow?.mark
            ? { markMeaning: oldRow.mark }
            : {}),
        ...(e.confirmOk !== undefined ? { confirmOk: e.confirmOk } : {}),
        ...(e.note ? { note: e.note } : oldRow?.why ? { note: oldRow.why } : {}),
        source: '教师就地修订',
      };
    });

    let confirmedTotal: number | null =
      typeof input.confirmTotal === 'number' && Number.isFinite(input.confirmTotal)
        ? input.confirmTotal
        : draft.history.at(-1)?.a.confirmed ?? null;
    let alignments: unknown[] = [];
    const parseIssues: string[] = [];
    let textModelName = visionModelName;

    // Only call Stage-2 pure-text parser when the teacher actually entered natural-language instructions
    // (saves ~25s and eliminates noisy empty-prompt issues on initial diagnosis runs).
    if (teacherPrompt) {
      job.state = {
        ...job.state,
        stage: 'parse_revisions',
        stageLabel: '纯文本解析教师补充说明与题号对齐（零图片）…',
        updatedAt: new Date().toISOString(),
      };
      const { data: parseResp, retries: parseRetries } = await this.callDiagnosisCommand(
        {
          action: 'parse_revisions',
          payload: {
            teacherPrompt,
            inlineEdits,
            pageFacts: orderedFacts.map((pf) => ({
              page: pf.page,
              role: pf.roleDetected,
              reportedTotal: pf.reportedTotal,
              zones: pf.zones,
              items: pf.items.map((it) => ({
                id: it.id,
                cardId: it.cardId,
                type: it.type,
                max: it.max,
                answerState: it.answerState,
                studentAnswer: it.studentAnswer,
                marks: it.marks,
                ambiguity: it.ambiguity,
              })),
              notes: pf.notes,
            })),
          },
        },
        p,
        signal,
      );
      textModelName = String(parseResp.model ?? textModelName);
      audit.push({
        requestId: String(parseResp.requestId ?? randomUUID()),
        stage: 'parse_revisions',
        model: textModelName,
        imageCount: 0,
        cacheHits,
        retries: parseRetries,
        durationMs: Number(parseResp.durationMs ?? 0),
        usage: (parseResp.usage ?? null) as RequestAuditEntry['usage'],
        status: 'ok',
      });
      const parsed = (parseResp.result ?? {}) as Record<string, unknown>;
      if (typeof parsed.confirmTotal === 'number' && Number.isFinite(parsed.confirmTotal)) {
        confirmedTotal = parsed.confirmTotal;
      }
      if (Array.isArray(parsed.alignments)) alignments = parsed.alignments;
      if (Array.isArray(parsed.issues)) {
        for (const iss of parsed.issues) if (typeof iss === 'string' && iss.trim()) parseIssues.push(iss.trim());
      }
      if (Array.isArray(parsed.patches)) {
        for (const rawPatch of parsed.patches as Array<Record<string, unknown>>) {
          const pid = normalizeQuestionId(rawPatch.id);
          if (!pid) continue;
          revisions.push({
            id: pid,
            ...(rawPatch.answer !== undefined ? { answer: String(rawPatch.answer) } : {}),
            ...(typeof rawPatch.score === 'number' ? { score: rawPatch.score } : {}),
            ...(typeof rawPatch.max === 'number' ? { max: rawPatch.max } : {}),
            ...(typeof rawPatch.topic === 'string' && rawPatch.topic ? { topic: rawPatch.topic } : {}),
            ...(typeof rawPatch.markMeaning === 'string' && rawPatch.markMeaning
              ? { markMeaning: rawPatch.markMeaning }
              : {}),
            ...(typeof rawPatch.confirmOk === 'boolean' ? { confirmOk: rawPatch.confirmOk } : {}),
            ...(typeof rawPatch.note === 'string' && rawPatch.note ? { note: rawPatch.note } : {}),
            ...(typeof rawPatch.ambiguous === 'string' && rawPatch.ambiguous ? { ambiguous: rawPatch.ambiguous } : {}),
            source: '教师补充说明',
          });
        }
      }

      // Targeted single-page visual re-extraction (max 2 answer-card pages) ONLY when teacher's
      // natural-language convention explicitly exposes missing/corrupted visual marks in cache.
      const flaggedPages = Array.isArray(parsed.reextractPages)
        ? [...new Set(parsed.reextractPages.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= pages.length))]
            .slice(0, 2)
        : [];
      if (isReanalyzeOnly && flaggedPages.length > 0) {
        const reextractTargets = flaggedPages
          .map((pageNo) => {
            const ref = pages[pageNo - 1];
            if (!ref) return null;
            return { pageNo, ref, cacheKey: cacheKeyOf(ref.hash, ref.rotation ?? 0) };
          })
          .filter((x): x is { pageNo: number; ref: PageRef; cacheKey: string } => Boolean(x));
        if (reextractTargets.length > 0) {
          const reason = typeof parsed.reextractReason === 'string' ? parsed.reextractReason.trim() : '';
          job.state = {
            ...job.state,
            stage: 'extract_facts',
            stageLabel: `按教师口径精准重读第 ${reextractTargets.map((t) => t.pageNo).join('、')} 页原图${reason ? `（${reason}）` : ''}…`,
            updatedAt: new Date().toISOString(),
          };
          await extractPageBatches(reextractTargets, teacherPrompt);
          orderedFacts = pages
            .map((_, i) => factsByPage.get(i + 1))
            .filter((x): x is PageFacts => Boolean(x));
          // Drop stale Stage-2 ambiguous patches, stale patches targeting re-extracted page items,
          // and stale parseIssues that were solely produced from the outdated visual cache
          const refreshedItemIds = new Set<string>();
          for (const t of reextractTargets) {
            for (const it of factsByPage.get(t.pageNo)?.items ?? []) {
              const nid = normalizeQuestionId(it.id);
              if (nid) refreshedItemIds.add(nid);
            }
          }
          for (let i = revisions.length - 1; i >= 0; i--) {
            const rev = revisions[i]!;
            if (rev.source === '教师补充说明' && (rev.ambiguous || refreshedItemIds.has(normalizeQuestionId(rev.id)))) {
              revisions.splice(i, 1);
            }
          }
          parseIssues.length = 0;
        }
      }
    }

    // Preserve confirmed teacher revisions from latest version for untouched items;
    // when reanalyzing with inlineEdits only (no global teacherPrompt), also preserve ALL untouched
    // clean scored rows from prevVersion so fixing a few items NEVER destabilizes or breaks already-clean rows!
    if (prevVersion) {
      const touchedIds = new Set(revisions.map((r) => normalizeQuestionId(r.id)));
      for (const oldRow of prevVersion.rows) {
        const oid = normalizeQuestionId(oldRow.id);
        if (touchedIds.has(oid)) continue;
        const wasTeacherRevised = oldRow.revised || isTeacherSource(oldRow.source);
        const wasCleanUnchangedRow =
          isReanalyzeOnly &&
          !teacherPrompt &&
          oldRow.score !== null &&
          oldRow.max !== null &&
          oldRow.max > 0 &&
          !oldRow.issue?.trim();
        if (wasTeacherRevised || wasCleanUnchangedRow) {
          revisions.push({
            id: oid,
            answer: oldRow.answer,
            score: oldRow.score,
            max: oldRow.max,
            topic: oldRow.topic,
            markMeaning: oldRow.mark,
            confirmOk: !oldRow.issue,
            note: oldRow.why,
            source: wasTeacherRevised ? '教师就地修订' : oldRow.source || '教师原判',
          });
        }
      }
    }

    // ------------------------------------------------------------------
    // Stage 3: Deterministic Local Original-Mark Restoration & Reconciliation
    // ------------------------------------------------------------------
    job.state = {
      ...job.state,
      stage: 'reconcile_local',
      stageLabel: '本地确定性还原教师原判与总分对账…',
      updatedAt: new Date().toISOString(),
    };
    const localReconciled = reconcileLocalMarks(orderedFacts, revisions);

    // ------------------------------------------------------------------
    // Stage 4: Pure-Text Grading & Superset Diagnosis (ZERO images, ZERO prior full conclusion)
    // ------------------------------------------------------------------
    job.state = {
      ...job.state,
      stage: 'grade_and_diagnose',
      stageLabel: '纯文本逐题判卷与生成学情诊断（零图片）…',
      updatedAt: new Date().toISOString(),
    };
    const { data: gradeResp, retries: gradeRetries } = await this.callDiagnosisCommand(
      {
        action: 'grade_and_diagnose',
        payload: {
          subject: draft.subject,
          grade: draft.grade,
          exam: draft.exam,
          target: draft.target,
          guide: guides[draft.subject] || guides.自定义,
          pageCount: pages.length,
          reportedTotal: localReconciled.reportedTotal,
          confirmedTotal,
          ...(teacherPrompt ? { teacherPrompt } : {}),
          alignments,
          zoneSummaries: localReconciled.zoneSummaries,
          localMarks: [...localReconciled.resolutions.values()],
          revisions,
          pageFacts: orderedFacts,
        },
      },
      p,
      signal,
    );
    textModelName = String(gradeResp.model ?? textModelName);
    audit.push({
      requestId: String(gradeResp.requestId ?? randomUUID()),
      stage: 'grade_and_diagnose',
      model: textModelName,
      imageCount: 0,
      cacheHits,
      retries: gradeRetries,
      durationMs: Number(gradeResp.durationMs ?? 0),
      usage: (gradeResp.usage ?? null) as RequestAuditEntry['usage'],
      status: 'ok',
    });

    // ------------------------------------------------------------------
    // Stage 5: Final Local Hard Verification, Locking & Version Persistence
    // ------------------------------------------------------------------
    job.state = {
      ...job.state,
      stage: 'finalize',
      stageLabel: '复算全卷汇总与生成分析日志…',
      updatedAt: new Date().toISOString(),
    };

    const rawAnalysis = (gradeResp.analysis ?? {}) as Record<string, unknown>;
    // Build deterministic per-question page index from orderedFacts so rows never lose `pages` on Stage-4 omission
    const factPagesById = new Map<string, { all: number[]; exam: number[]; card: number[] }>();
    for (const pf of orderedFacts) {
      const isCard = /答题卡|作答/.test(pf.roleDetected || '') && !/(?:学科)?(?:问卷|试卷)/.test((pf.notes || '').replace(/问卷答题卡/g, '答题卡'));
      for (const it of pf.items ?? []) {
        const nid = normalizeQuestionId(it.id);
        if (!nid) continue;
        const bucket = factPagesById.get(nid) ?? { all: [], exam: [], card: [] };
        if (!bucket.all.includes(pf.page)) bucket.all.push(pf.page);
        if (isCard) {
          if (!bucket.card.includes(pf.page)) bucket.card.push(pf.page);
        } else if (!bucket.exam.includes(pf.page)) {
          bucket.exam.push(pf.page);
        }
        factPagesById.set(nid, bucket);
      }
    }
    // Inject locked local original marks & teacher revisions BEFORE validate() so validate() never clobbers locked rows
    if (Array.isArray(rawAnalysis.rows)) {
      for (const rawRow of rawAnalysis.rows as Array<Record<string, unknown>>) {
        const rid = normalizeQuestionId(rawRow.id);
        if (rid) rawRow.id = rid;
        const factPages = factPagesById.get(rid);
        const existingPages = Array.isArray(rawRow.pages)
          ? rawRow.pages.filter((n) => Number.isInteger(n) && Number(n) > 0 && Number(n) <= pages.length)
          : [];
        if (factPages) {
          if (!existingPages.length) {
            rawRow.pages = [...factPages.all];
          }
          if ((!Array.isArray(rawRow.examPages) || !rawRow.examPages.length) && factPages.exam.length) {
            rawRow.examPages = [...factPages.exam];
          }
          if ((!Array.isArray(rawRow.cardPages) || !rawRow.cardPages.length) && factPages.card.length) {
            rawRow.cardPages = [...factPages.card];
          }
        }
        const lock = localReconciled.resolutions.get(rid);
        if (lock && lock.locked) {
          if (lock.score !== null) rawRow.score = lock.score;
          if (lock.max !== null) rawRow.max = lock.max;
          if (lock.answer !== undefined) rawRow.answer = lock.answer;
          if (lock.answerState) rawRow.answerState = lock.answerState;
          if (lock.source) rawRow.source = lock.source;
          if (lock.mark) rawRow.mark = lock.mark;
          if (lock.why) rawRow.why = lock.why;
          rawRow.issue = lock.issue;
          rawRow.aiGraded = lock.source.includes('AI');
          if (lock.source.includes('教师就地修订') || lock.source.includes('教师补充说明')) {
            rawRow.revised = true;
          }
        }
      }
    }
    const validated = validate(rawAnalysis, pages.length, true);

    // Double-lock after validate() as well and remove locked non-AI items from aiSubjectiveIds
    for (const r of validated.rows) {
      const lock = localReconciled.resolutions.get(normalizeQuestionId(r.id));
      if (lock && lock.locked) {
        if (lock.score !== null) r.score = lock.score;
        if (lock.max !== null) r.max = lock.max;
        if (lock.answer !== undefined) r.answer = lock.answer;
        if (lock.source) r.source = lock.source;
        if (lock.mark) r.mark = lock.mark;
        if (lock.why) r.why = lock.why;
        r.issue = lock.issue;
        r.aiGraded = lock.source.includes('AI');
        if (lock.source.includes('教师就地修订') || lock.source.includes('教师补充说明')) {
          r.revised = true;
        }
      }
      // Attach exam/card page buckets based on page roles when omitted by model
      if (!r.examPages?.length && !r.cardPages?.length && r.pages.length) {
        const examP: number[] = [];
        const cardP: number[] = [];
        for (const pNo of r.pages) {
          const role = orderedFacts[pNo - 1]?.roleDetected || pages[pNo - 1]?.role || '';
          if (/卡|作答/.test(role)) cardP.push(pNo);
          else examP.push(pNo);
        }
        if (examP.length) r.examPages = examP;
        if (cardP.length) r.cardPages = cardP;
      }
    }
    validated.aiSubjectiveIds = (validated.aiSubjectiveIds ?? []).filter((id) => {
      const rowMatch = validated.rows.find((r) => r.id === id);
      return Boolean(rowMatch && rowMatch.source.includes('AI'));
    });

    if (localReconciled.reportedTotal !== null && validated.reported === null) {
      validated.reported = localReconciled.reportedTotal;
    }
    if (confirmedTotal !== null) {
      validated.confirmed = confirmedTotal;
    }
    // Guard against LLM defaulting `full` to 100 on non-100 exams (e.g. 70-point Physics/History papers)
    const allRowsHaveMax = validated.rows.length > 0 && validated.rows.every((r) => typeof r.max === 'number' && r.max > 0);
    const rowsMaxSum = allRowsHaveMax ? round(validated.rows.reduce((s, r) => s + (r.max ?? 0), 0)) : 0;
    if (allRowsHaveMax && rowsMaxSum > 0) {
      if (validated.full === null) {
        validated.full = rowsMaxSum;
      } else if (
        validated.full === 100 &&
        rowsMaxSum !== 100 &&
        (prevVersion?.full === rowsMaxSum ||
          (rowsMaxSum >= 50 &&
            (validated.reported === null || validated.reported <= rowsMaxSum)))
      ) {
        validated.full = rowsMaxSum;
      }
    }
    validated.zoneSummaries = [...new Set([...(validated.zoneSummaries ?? []), ...localReconciled.zoneSummaries])];
    validated.issues = [...new Set([...mixedWarnings, ...localReconciled.warnings, ...parseIssues, ...validated.issues])];
    validated.audit = audit;
    validated.pageSummaries = orderedFacts.map((pf, idx) => ({
      page: pf.page,
      name: pages[idx]?.name || `第 ${pf.page} 页`,
      role: pf.roleDetected || pages[idx]?.role || '自动识别',
      summary: summarizePageFacts(pf),
    }));

    const nextVersion: Version = {
      a: validated,
      title: draft.title,
      template: draft.template,
      teacher: teacherPrompt,
      ...(inlineEdits.length ? { inlineEdits } : {}),
      png: draft.png,
      html: draft.html,
      date: new Date().toISOString(),
      target: draft.target,
      model: visionModelName || textModelName,
      textModel: textModelName,
      visual: true,
      log: '',
      failed: [],
    };
    nextVersion.log = markdown(draft, nextVersion);

    const latestRow = db
      .prepare('SELECT revision, body FROM teacher_diagnoses WHERE school_id=? AND id=? AND owner_id=?')
      .get(p.schoolId, diagnosisId, p.userId) as { revision: number; body: string } | undefined;
    if (!latestRow) throw new Error('保存结果时记录已不存在');
    const latestDraft = JSON.parse(latestRow.body) as Draft;
    latestDraft.template = draft.template;
    latestDraft.target = draft.target;
    latestDraft.png = draft.png;
    latestDraft.html = draft.html;
    latestDraft.title = draft.title;
    latestDraft.history = [...(latestDraft.history ?? []), nextVersion];
    latestDraft.status = needsTeacherReview(validated) ? '待核对' : '已完成';
    latestDraft.activeJob = undefined;

    const nextRevision = latestRow.revision + 1;
    db.prepare(
      'UPDATE teacher_diagnoses SET title=?, updated_at=?, revision=?, body=? WHERE id=? AND owner_id=? AND school_id=?',
    ).run(
      latestDraft.title,
      new Date().toISOString(),
      nextRevision,
      JSON.stringify(latestDraft),
      diagnosisId,
      p.userId,
      p.schoolId,
    );

    job.state = {
      ...job.state,
      running: false,
      stage: 'done',
      stageLabel: latestDraft.status === '已完成' ? '诊断已完成' : '已完成首版分析，存在待核对事项',
      processedPages: pages.length,
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
    };
  }
}
