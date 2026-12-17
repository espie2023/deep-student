import { createHash, randomUUID } from 'node:crypto';
import type { AuthPrincipal } from '../workspace-auth/types.ts';
import { TeachingError, type WorkspaceTeachingStore } from './store.ts';
import { findInheritedDiagnosisFolderShare } from './diagnosis-folders.ts';
import { markdown, type Draft, type PageRef } from '../../../src/features/diagnosis/analysis.ts';

export const MAX_DIAGNOSIS_PAGES = 30;

type Entry = {
  status: string;
  id: string;
  owner_id: string;
  subject_id: string;
  title: string;
  revision: number;
  updated_at: string;
  body: string;
};

type PageBlobRow = {
  page_hash: string;
  mime: string;
  image_data: string;
  width: number | null;
  height: number | null;
};

type CacheKeyRow = {
  cache_key: string;
  model: string;
};

export function assertDiagnosisAccess(p: AuthPrincipal): void {
  if (!p.scopes.includes('qbank:item:manage:own') && !p.scopes.includes('admin:org:manage')) {
    throw new TeachingError(403, '仅教师可用');
  }
}

export function sha256Base64(base64: string): string {
  return createHash('sha256').update(base64).digest('hex').slice(0, 32);
}

export function parseDataUrl(input: string): { mime: string; base64: string } {
  const m = /^data:([^;]+);base64,(.+)$/s.exec(input);
  if (m && m[1] && m[2]) return { mime: m[1], base64: m[2] };
  return { mime: 'image/jpeg', base64: input };
}

/** Bump whenever Stage-1 multimodal fact-extraction schema/prompt significantly upgrades. */
export const FACT_CACHE_VERSION = 'v3';

export function cacheKeyOf(hash: string, rotation = 0): string {
  const norm = ((Math.round(rotation) % 360) + 360) % 360;
  return `${FACT_CACHE_VERSION}:${hash}:${norm}`;
}

function getAuthorizedRow(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  id: string,
  requireOwner: boolean,
): { row: Entry; mine: boolean } {
  const db = store.db;
  const row = db
    .prepare('SELECT * FROM teacher_diagnoses WHERE school_id=? AND id=?')
    .get(p.schoolId, id) as Entry | undefined;
  if (!row) throw new TeachingError(404, '记录不存在');
  const mine = row.owner_id === p.userId;
  if (!mine) {
    if (requireOwner) throw new TeachingError(403, '仅创建者可修改该诊断记录');
    const directlyShared = store
      .listSharedResourcesForUser(p, { resourceType: 'diagnosis' })
      .some((s) => s.resourceId === id && s.granterId === row.owner_id);
    const folderShared = !directlyShared && Boolean(findInheritedDiagnosisFolderShare(store, p, id));
    if (!directlyShared && !folderShared) throw new TeachingError(403, '无权访问该记录');
  }
  return { row, mine };
}

function enrichPages(store: WorkspaceTeachingStore, diagnosisId: string, rawPages: unknown[]): PageRef[] {
  const db = store.db;
  const cachedRows = db
    .prepare('SELECT cache_key, model FROM diagnosis_fact_cache WHERE diagnosis_id=?')
    .all(diagnosisId) as CacheKeyRow[];
  const cacheMap = new Map(cachedRows.map((c) => [c.cache_key, c.model]));

  return rawPages.map((raw, idx) => {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    let hash = typeof p.hash === 'string' && p.hash ? p.hash : '';
    const rotation = typeof p.rotation === 'number' && Number.isFinite(p.rotation) ? ((p.rotation % 360) + 360) % 360 : 0;
    // Seamlessly migrate legacy inline base64 images into `diagnosis_pages`
    if (!hash && typeof p.image === 'string' && p.image.length > 32) {
      const { mime, base64 } = parseDataUrl(p.image);
      hash = sha256Base64(base64);
      db.prepare(
        'INSERT OR IGNORE INTO diagnosis_pages(diagnosis_id, page_hash, mime, image_data, width, height, created_at) VALUES(?,?,?,?,?,?,?)',
      ).run(diagnosisId, hash, mime, base64, null, null, new Date().toISOString());
    }
    const ck = hash ? cacheKeyOf(hash, rotation) : '';
    const factModel = ck ? cacheMap.get(ck) : undefined;
    return {
      hash,
      name: typeof p.name === 'string' ? p.name : `第 ${idx + 1} 页`,
      role: typeof p.role === 'string' ? p.role : '自动识别',
      rotation,
      ...(typeof p.width === 'number' ? { width: p.width } : {}),
      ...(typeof p.height === 'number' ? { height: p.height } : {}),
      hasFacts: Boolean(factModel),
      ...(factModel ? { factModel } : {}),
      ...(hash
        ? { imageUrl: `/api/teaching/diagnoses/page?id=${encodeURIComponent(diagnosisId)}&hash=${encodeURIComponent(hash)}` }
        : {}),
      ...(p.ocr && typeof p.ocr === 'object' ? { ocr: p.ocr as PageRef['ocr'] } : {}),
    };
  });
}

function stripInlineImages(store: WorkspaceTeachingStore, diagnosisId: string, rawPages: unknown[]): PageRef[] {
  const db = store.db;
  const now = new Date().toISOString();
  return rawPages.map((raw, idx) => {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    let hash = typeof p.hash === 'string' && p.hash ? p.hash : '';
    const rotation = typeof p.rotation === 'number' && Number.isFinite(p.rotation) ? ((p.rotation % 360) + 360) % 360 : 0;
    if (typeof p.image === 'string' && p.image.length > 32) {
      const { mime, base64 } = parseDataUrl(p.image);
      if (!hash) hash = sha256Base64(base64);
      db.prepare(
        'INSERT OR IGNORE INTO diagnosis_pages(diagnosis_id, page_hash, mime, image_data, width, height, created_at) VALUES(?,?,?,?,?,?,?)',
      ).run(diagnosisId, hash, mime, base64, typeof p.width === 'number' ? p.width : null, typeof p.height === 'number' ? p.height : null, now);
    }
    return {
      hash,
      name: typeof p.name === 'string' ? p.name : `第 ${idx + 1} 页`,
      role: typeof p.role === 'string' ? p.role : '自动识别',
      rotation,
      ...(typeof p.width === 'number' ? { width: p.width } : {}),
      ...(typeof p.height === 'number' ? { height: p.height } : {}),
      ...(p.ocr && typeof p.ocr === 'object' ? { ocr: p.ocr as PageRef['ocr'] } : {}),
    };
  });
}

export function diagnosisRequest(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  method: string,
  url: URL,
  data: Record<string, unknown>,
  activeJobLookup?: (id: string) => Draft['activeJob'],
) {
  assertDiagnosisAccess(p);
  const db = store.db,
    id = url.searchParams.get('id'),
    school = p.schoolId,
    owner = p.userId;
  const shares = () => store.listSharedResourcesForUser(p, { resourceType: 'diagnosis' });

  if (method === 'GET' && !id) {
    const shared = url.searchParams.has('shared');
    const levels = shared ? shares() : [];
    const usersById = new Map(store.authStore.listUsers(school).map((u) => [u.id, u.displayName]));
    const rows = db
      .prepare(
        "SELECT id,title,owner_id,subject_id,revision,updated_at,json_extract(body,'$.status') AS status,json_extract(body,'$.subject') AS subject,json_extract(body,'$.grade') AS grade,json_extract(body,'$.student') AS student,json_extract(body,'$.exam') AS exam FROM teacher_diagnoses WHERE school_id=? AND owner_id " +
          (shared ? '<>' : '=') +
          ' ? ORDER BY updated_at DESC',
      )
      .all(school, owner) as Array<Entry & { subject?: string; grade?: string; student?: string; exam?: string }>;
    return rows.flatMap((r) => {
      const matches = levels.filter((s) => s.resourceId === r.id && s.granterId === r.owner_id);
      if (shared && !matches.length) return [];
      const job = activeJobLookup?.(r.id) ?? null;
      return [
        {
          id: r.id,
          title: r.title,
          ownerId: r.owner_id,
          ownerName: usersById.get(r.owner_id) ?? r.owner_id,
          subjectId: r.subject_id,
          status: job?.running ? job.stageLabel : r.status,
          subject: r.subject ?? '',
          grade: r.grade ?? '',
          student: r.student ?? '',
          exam: r.exam ?? '',
          date: r.updated_at,
          levels: matches.map((s) => s.shareLevel),
          activeJob: job,
        },
      ];
    });
  }

  if (method === 'GET' && id) {
    const { row, mine } = getAuthorizedRow(store, p, id, false);
    const body = JSON.parse(row.body) as Draft;
    // V0.7 Section 7: shared teachers get read-only access to original pages via authenticated image endpoint
    body.pages = enrichPages(store, id, Array.isArray(body.pages) ? body.pages : []);
    body.activeJob = activeJobLookup?.(id) ?? null;
    return { id, revision: row.revision, mine, body };
  }

  if (method === 'PATCH' && id) {
    const { row } = getAuthorizedRow(store, p, id, true);
    const nextTitle = typeof data.title === 'string' ? data.title.trim().slice(0, 500) : '';
    if (!nextTitle) throw new TeachingError(400, '标题不能为空');
    const body = JSON.parse(row.body) as Draft;
    body.title = nextTitle;
    const revision = row.revision + 1;
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('UPDATE teacher_diagnoses SET title=?, updated_at=?, revision=?, body=? WHERE id=? AND owner_id=? AND school_id=?')
        .run(nextTitle, now, revision, JSON.stringify(body), id, owner, school);
      db.prepare("UPDATE resource_shares SET resource_title=? WHERE school_id=? AND resource_type='diagnosis' AND resource_id=? AND revoked_at IS NULL")
        .run(nextTitle, school, id);
    })();
    return { id, title: nextTitle, revision, updatedAt: now };
  }

  if (method === 'DELETE' && id) {
    const { mine } = getAuthorizedRow(store, p, id, true);
    if (!mine) throw new TeachingError(403, '无权删除该记录');
    db.transaction(() => {
      db.prepare(
        "UPDATE resource_shares SET revoked_at=? WHERE resource_type='diagnosis' AND resource_id=? AND school_id=? AND revoked_at IS NULL",
      ).run(new Date().toISOString(), id, school);
      db.prepare('DELETE FROM diagnosis_folder_items WHERE diagnosis_id=? AND school_id=?').run(id, school);
      db.prepare('DELETE FROM diagnosis_fact_cache WHERE diagnosis_id=?').run(id);
      db.prepare('DELETE FROM diagnosis_pages WHERE diagnosis_id=?').run(id);
      db.prepare('DELETE FROM teacher_diagnoses WHERE id=? AND owner_id=?').run(id, owner);
    })();
    return { id };
  }

  if (method !== 'POST') throw new TeachingError(405, '操作不支持');
  const { title, subjectId } = data;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 500 ||
    typeof subjectId !== 'string' ||
    !Array.isArray(data.pages) ||
    !Array.isArray(data.history)
  ) {
    throw new TeachingError(400, '诊断数据不完整');
  }
  if (data.pages.length > MAX_DIAGNOSIS_PAGES) {
    throw new TeachingError(400, `单次诊断最多支持 ${MAX_DIAGNOSIS_PAGES} 页，请精选有效页或分批导入`);
  }

  let row: Entry | undefined;
  if (id) {
    row = getAuthorizedRow(store, p, id, true).row;
    if (row.revision !== Number(url.searchParams.get('revision')) || row.subject_id !== subjectId) {
      throw new TeachingError(409, '记录已更新或学科发生变化，请重新打开');
    }
  }
  const key = row?.id ?? randomUUID();
  const revision = (row?.revision ?? 0) + 1;
  const cleanPages = stripInlineImages(store, key, data.pages);
  const cleanBody = {
    ...data,
    pages: cleanPages,
    activeJob: undefined,
  };
  db.prepare(
    'INSERT INTO teacher_diagnoses(id,school_id,owner_id,subject_id,title,updated_at,revision,body) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,updated_at=excluded.updated_at,revision=excluded.revision,body=excluded.body WHERE teacher_diagnoses.owner_id=excluded.owner_id AND teacher_diagnoses.school_id=excluded.school_id',
  ).run(key, school, owner, subjectId, title, new Date().toISOString(), revision, JSON.stringify(cleanBody));

  return {
    id: key,
    revision,
    pages: enrichPages(store, key, cleanPages),
  };
}

/** Upload one or more page images into decoupled `diagnosis_pages` table (deduplicated by content hash). */
export function diagnosisUploadPages(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  diagnosisId: string,
  items: Array<{ name?: string; role?: string; image?: string; hash?: string; rotation?: number; width?: number; height?: number }>,
) {
  assertDiagnosisAccess(p);
  getAuthorizedRow(store, p, diagnosisId, true);
  const db = store.db;
  const now = new Date().toISOString();
  const uploaded: PageRef[] = [];
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO diagnosis_pages(diagnosis_id, page_hash, mime, image_data, width, height, created_at) VALUES(?,?,?,?,?,?,?)',
  );
  db.transaction(() => {
    for (const [idx, item] of items.entries()) {
      if (typeof item.image !== 'string' || !item.image.trim()) continue;
      const { mime, base64 } = parseDataUrl(item.image);
      const hash = typeof item.hash === 'string' && item.hash.trim() ? item.hash.trim() : sha256Base64(base64);
      stmt.run(diagnosisId, hash, mime, base64, item.width ?? null, item.height ?? null, now);
      uploaded.push({
        hash,
        name: item.name || `第 ${idx + 1} 页`,
        role: item.role || '自动识别',
        rotation: typeof item.rotation === 'number' ? ((item.rotation % 360) + 360) % 360 : 0,
        ...(typeof item.width === 'number' ? { width: item.width } : {}),
        ...(typeof item.height === 'number' ? { height: item.height } : {}),
        imageUrl: `/api/teaching/diagnoses/page?id=${encodeURIComponent(diagnosisId)}&hash=${encodeURIComponent(hash)}`,
      });
    }
  })();
  return { pages: uploaded };
}

/** Read a single page image binary for owner OR shared read-only teacher. */
export function diagnosisReadPageImage(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  diagnosisId: string,
  pageHash: string,
): { mime: string; buffer: Buffer } {
  assertDiagnosisAccess(p);
  getAuthorizedRow(store, p, diagnosisId, false);
  const row = store.db
    .prepare('SELECT page_hash, mime, image_data, width, height FROM diagnosis_pages WHERE diagnosis_id=? AND page_hash=?')
    .get(diagnosisId, pageHash) as PageBlobRow | undefined;
  if (!row) throw new TeachingError(404, '页面图像不存在');
  return {
    mime: row.mime || 'image/jpeg',
    buffer: Buffer.from(row.image_data, 'base64'),
  };
}

/** Update report metadata / display template / output flags and regenerate report locally with ZERO LLM calls. */
export function diagnosisSwitchTemplate(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  diagnosisId: string,
  payload: {
    student?: string;
    grade?: string;
    exam?: string;
    target?: string;
    template?: string;
    png?: boolean;
    html?: boolean;
    versionIndex?: number;
  },
) {
  assertDiagnosisAccess(p);
  const { row } = getAuthorizedRow(store, p, diagnosisId, true);
  const body = JSON.parse(row.body) as Draft;
  if (typeof payload.student === 'string' && payload.student.trim()) {
    body.student = payload.student.trim();
  }
  if (typeof payload.grade === 'string') {
    body.grade = payload.grade.trim();
  }
  if (typeof payload.exam === 'string' && payload.exam.trim()) {
    body.exam = payload.exam.trim();
  }
  if (typeof payload.target === 'string') {
    body.target = payload.target.trim();
  }
  if (typeof payload.template === 'string' && payload.template.trim()) {
    body.template = payload.template.trim();
  }
  if (typeof payload.png === 'boolean') body.png = payload.png;
  if (typeof payload.html === 'boolean') body.html = payload.html;
  if (body.student && body.exam) {
    body.title = `${body.student} · ${body.grade}${body.subject} ｜ ${body.exam}`;
  }

  if (body.history.length > 0) {
    const idx =
      typeof payload.versionIndex === 'number' && payload.versionIndex >= 0 && payload.versionIndex < body.history.length
        ? payload.versionIndex
        : body.history.length - 1;
    const targetVersion = body.history[idx]!;
    targetVersion.title = body.title;
    targetVersion.target = body.target;
    if (typeof payload.template === 'string' && payload.template.trim()) {
      targetVersion.template = payload.template.trim();
    }
    if (typeof payload.png === 'boolean') targetVersion.png = payload.png;
    if (typeof payload.html === 'boolean') targetVersion.html = payload.html;
    // Re-render MD header/report metadata purely locally (0 LLM calls)
    const draftForMd: Draft = {
      ...body,
      history: body.history.slice(0, idx),
    };
    targetVersion.log = markdown(draftForMd, targetVersion);
  }

  const revision = row.revision + 1;
  store.db
    .prepare('UPDATE teacher_diagnoses SET title=?, updated_at=?, revision=?, body=? WHERE id=? AND owner_id=? AND school_id=?')
    .run(body.title, new Date().toISOString(), revision, JSON.stringify(body), diagnosisId, p.userId, p.schoolId);

  body.pages = enrichPages(store, diagnosisId, body.pages);
  return { id: diagnosisId, revision, mine: true, body };
}
