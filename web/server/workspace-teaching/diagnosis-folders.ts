import { randomUUID } from 'node:crypto';
import type { AuthPrincipal } from '../workspace-auth/types.ts';
import { TeachingError, type WorkspaceTeachingStore } from './store.ts';
import type {
  DiagnosisFolderItemEntry,
  DiagnosisWorkspaceDirectoryPayload,
  EnrichedResourceShareRecord,
  QbankFolderRecord,
  QbankFolderScope,
  SharedDiagnosisFolderContentsPayload,
} from './types.ts';

function nowIso(): string {
  return new Date().toISOString();
}

function makeFolderId(): string {
  return `dfld_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function assertDiagnosisFolderAccess(p: AuthPrincipal): void {
  if (!p.scopes.includes('qbank:item:manage:own') && !p.scopes.includes('admin:org:manage')) {
    throw new TeachingError(403, '仅教师或管理员可使用学情诊断文件夹');
  }
}

export function canManagePublicDiagnosisFolders(p: AuthPrincipal): boolean {
  return p.scopes.includes('admin:org:manage') || p.scopes.includes('resource:share:manage:all');
}

function getDiagnosisFolderAncestorIds(store: WorkspaceTeachingStore, schoolId: string, folderId: string): string[] {
  const result: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !visited.has(cursor) && result.length < 32) {
    visited.add(cursor);
    result.push(cursor);
    const row = store.db
      .prepare(`SELECT parent_id FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(cursor, schoolId) as { parent_id: string | null } | undefined;
    cursor = row?.parent_id ?? null;
  }
  return result;
}

function mapDiagnosisFolderRows(
  store: WorkspaceTeachingStore,
  schoolId: string,
  rows: readonly Record<string, unknown>[],
  shareCountByFolderId?: Map<string, number>,
): QbankFolderRecord[] {
  if (rows.length === 0) return [];
  const usersById = new Map(store.authStore.listUsers(schoolId).map((u) => [u.id, u.displayName]));
  const subjectsById = new Map(store.authStore.listSubjects(schoolId).map((s) => [s.id, s.name]));
  return rows.map((r) => {
    const id = String(r.id);
    const ownerId = String(r.owner_id);
    const subjectId = r.subject_id ? String(r.subject_id) : null;
    return {
      id,
      schoolId: String(r.school_id),
      scope: String(r.scope) as QbankFolderScope,
      ownerId,
      ownerName: usersById.get(ownerId) ?? ownerId,
      parentId: r.parent_id ? String(r.parent_id) : null,
      subjectId,
      subjectName: subjectId ? (subjectsById.get(subjectId) ?? subjectId) : null,
      name: String(r.name),
      sortOrder: Number(r.sort_order ?? 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      shareCount: shareCountByFolderId?.get(id) ?? 0,
    };
  });
}

function findInheritedFolderShareForDiagnosisFolder(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  folderId: string,
): EnrichedResourceShareRecord | null {
  const sharedFolders = store.listSharedResourcesForUser(p, { resourceType: 'diagnosis_folder' });
  if (sharedFolders.length === 0) return null;
  const byId = new Map(sharedFolders.map((s) => [s.resourceId, s]));
  const ancestors = getDiagnosisFolderAncestorIds(store, p.schoolId, folderId);
  for (const ancId of ancestors) {
    const hit = byId.get(ancId);
    if (hit) return hit;
  }
  return null;
}

/** Check whether a diagnosis record is accessible via an inherited `diagnosis_folder` share. */
export function findInheritedDiagnosisFolderShare(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  diagnosisId: string,
): EnrichedResourceShareRecord | null {
  const itemRows = store.db
    .prepare(
      `SELECT folder_id FROM diagnosis_folder_items WHERE school_id = ? AND diagnosis_id = ? AND folder_id IS NOT NULL`,
    )
    .all(p.schoolId, diagnosisId) as Array<{ folder_id: string }>;
  if (itemRows.length === 0) return null;
  const sharedFolders = store.listSharedResourcesForUser(p, { resourceType: 'diagnosis_folder' });
  if (sharedFolders.length === 0) return null;
  const sharedByFolderId = new Map(sharedFolders.map((s) => [s.resourceId, s]));
  for (const item of itemRows) {
    const ancestors = getDiagnosisFolderAncestorIds(store, p.schoolId, item.folder_id);
    for (const ancId of ancestors) {
      const hit = sharedByFolderId.get(ancId);
      if (hit) return hit;
    }
  }
  return null;
}

export function listDiagnosisWorkspace(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
): DiagnosisWorkspaceDirectoryPayload {
  assertDiagnosisFolderAccess(p);
  const schoolId = p.schoolId;

  const personalRows = store.db
    .prepare(
      `SELECT * FROM diagnosis_folders
       WHERE school_id = ? AND scope = 'personal' AND owner_id = ? AND deleted_at IS NULL
       ORDER BY sort_order ASC, name ASC`,
    )
    .all(schoolId, p.userId) as Record<string, unknown>[];

  const schoolRows = store.db
    .prepare(
      `SELECT * FROM diagnosis_folders
       WHERE school_id = ? AND scope = 'school' AND deleted_at IS NULL
       ORDER BY sort_order ASC, name ASC`,
    )
    .all(schoolId) as Record<string, unknown>[];

  const subjectRows = store.db
    .prepare(
      `SELECT * FROM diagnosis_folders
       WHERE school_id = ? AND scope = 'subject' AND deleted_at IS NULL
       ORDER BY sort_order ASC, name ASC`,
    )
    .all(schoolId) as Record<string, unknown>[];

  const myDiagnosisShares = store.listMyResourceShares(p, { resourceType: 'diagnosis' });
  const myFolderShares = store.listMyResourceShares(p, { resourceType: 'diagnosis_folder' });
  const myShares = [...myDiagnosisShares, ...myFolderShares];

  const shareCountByFolderId = new Map<string, number>();
  for (const s of myFolderShares) {
    shareCountByFolderId.set(s.resourceId, (shareCountByFolderId.get(s.resourceId) ?? 0) + 1);
  }

  const itemRows = store.db
    .prepare(`SELECT diagnosis_id, folder_id FROM diagnosis_folder_items WHERE school_id = ? AND owner_id = ?`)
    .all(schoolId, p.userId) as Array<{ diagnosis_id: string; folder_id: string | null }>;
  const itemFolderMap: Record<string, string | null> = {};
  for (const row of itemRows) {
    itemFolderMap[row.diagnosis_id] = row.folder_id;
  }

  const usersById = new Map(store.authStore.listUsers(schoolId).map((u) => [u.id, u.displayName]));
  const diagOwners = store.db
    .prepare(`SELECT id, owner_id FROM teacher_diagnoses WHERE school_id = ?`)
    .all(schoolId) as Array<{ id: string; owner_id: string }>;
  const ownerNamesByDiagnosisId: Record<string, string> = {};
  for (const row of diagOwners) {
    ownerNamesByDiagnosisId[row.id] = usersById.get(row.owner_id) ?? row.owner_id;
  }

  const receivedDiagnosisShares = store.listSharedResourcesForUser(p, { resourceType: 'diagnosis' });
  const receivedFolderShares = store.listSharedResourcesForUser(p, { resourceType: 'diagnosis_folder' });

  return {
    personalFolders: mapDiagnosisFolderRows(store, schoolId, personalRows, shareCountByFolderId),
    publicSchoolFolders: mapDiagnosisFolderRows(store, schoolId, schoolRows),
    publicSubjectFolders: mapDiagnosisFolderRows(store, schoolId, subjectRows),
    itemFolderMap,
    ownerNamesByDiagnosisId,
    myShares,
    receivedDiagnosisShares,
    receivedFolderShares,
    canManagePublicFolders: canManagePublicDiagnosisFolders(p),
  };
}

export function createDiagnosisFolder(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  input: {
    scope?: QbankFolderScope;
    name: string;
    parentId?: string | null;
    subjectId?: string | null;
  },
): QbankFolderRecord {
  assertDiagnosisFolderAccess(p);
  const scope: QbankFolderScope = input.scope ?? 'personal';
  if (scope !== 'personal' && !canManagePublicDiagnosisFolders(p)) {
    throw new TeachingError(403, '仅管理员可创建学校或同科公共目录');
  }
  const name = input.name.trim().slice(0, 80);
  if (!name) {
    throw new TeachingError(400, '文件夹名称不能为空');
  }
  const parentId = input.parentId?.trim() || null;
  if (parentId) {
    const parent = store.db
      .prepare(`SELECT id, scope, owner_id FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(parentId, p.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
    if (!parent || parent.scope !== scope || (scope === 'personal' && parent.owner_id !== p.userId)) {
      throw new TeachingError(404, '父级文件夹不存在或无权访问');
    }
  }
  const id = makeFolderId();
  const now = nowIso();
  const subjectId = scope === 'subject' ? (input.subjectId?.trim() || null) : null;
  store.db
    .prepare(
      `INSERT INTO diagnosis_folders (
        id, school_id, scope, owner_id, parent_id, subject_id, name, sort_order, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
    )
    .run(id, p.schoolId, scope, p.userId, parentId, subjectId, name, now, now);
  const row = store.db.prepare(`SELECT * FROM diagnosis_folders WHERE id = ?`).get(id) as Record<string, unknown>;
  return mapDiagnosisFolderRows(store, p.schoolId, [row])[0]!;
}

export function updateDiagnosisFolder(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  folderId: string,
  patch: { name?: string; parentId?: string | null; subjectId?: string | null },
): QbankFolderRecord {
  assertDiagnosisFolderAccess(p);
  const existing = store.db
    .prepare(`SELECT * FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
    .get(folderId, p.schoolId) as Record<string, unknown> | undefined;
  if (!existing) {
    throw new TeachingError(404, '文件夹不存在');
  }
  const scope = String(existing.scope) as QbankFolderScope;
  if (scope === 'personal' && String(existing.owner_id) !== p.userId) {
    throw new TeachingError(403, '仅文件夹创建人可修改');
  }
  if (scope !== 'personal' && !canManagePublicDiagnosisFolders(p)) {
    throw new TeachingError(403, '仅管理员可修改公共目录');
  }
  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 80) : String(existing.name);
  if (!nextName) {
    throw new TeachingError(400, '文件夹名称不能为空');
  }
  let nextParentId: string | null = existing.parent_id ? String(existing.parent_id) : null;
  if (patch.parentId !== undefined) {
    const candidate = patch.parentId?.trim() || null;
    if (candidate === folderId) {
      throw new TeachingError(400, '不能将文件夹移动到自身下');
    }
    if (candidate) {
      const ancestors = getDiagnosisFolderAncestorIds(store, p.schoolId, candidate);
      if (ancestors.includes(folderId)) {
        throw new TeachingError(400, '不能将文件夹移动到其子文件夹下');
      }
      const parentRow = store.db
        .prepare(`SELECT id, scope, owner_id FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
        .get(candidate, p.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
      if (!parentRow || parentRow.scope !== scope || (scope === 'personal' && parentRow.owner_id !== p.userId)) {
        throw new TeachingError(404, '目标父文件夹不存在');
      }
    }
    nextParentId = candidate;
  }
  const nextSubjectId =
    patch.subjectId !== undefined
      ? (scope === 'subject' ? patch.subjectId?.trim() || null : null)
      : (existing.subject_id ? String(existing.subject_id) : null);

  const now = nowIso();
  store.db
    .prepare(`UPDATE diagnosis_folders SET name = ?, parent_id = ?, subject_id = ?, updated_at = ? WHERE id = ?`)
    .run(nextName, nextParentId, nextSubjectId, now, folderId);

  if (nextName !== String(existing.name)) {
    store.db
      .prepare(
        `UPDATE resource_shares SET resource_title = ?
         WHERE school_id = ? AND resource_type = 'diagnosis_folder' AND resource_id = ? AND revoked_at IS NULL`,
      )
      .run(nextName, p.schoolId, folderId);
  }

  const row = store.db.prepare(`SELECT * FROM diagnosis_folders WHERE id = ?`).get(folderId) as Record<string, unknown>;
  return mapDiagnosisFolderRows(store, p.schoolId, [row])[0]!;
}

export function deleteDiagnosisFolder(store: WorkspaceTeachingStore, p: AuthPrincipal, folderId: string): void {
  assertDiagnosisFolderAccess(p);
  const existing = store.db
    .prepare(`SELECT * FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
    .get(folderId, p.schoolId) as Record<string, unknown> | undefined;
  if (!existing) {
    throw new TeachingError(404, '文件夹不存在');
  }
  const scope = String(existing.scope) as QbankFolderScope;
  if (scope === 'personal' && String(existing.owner_id) !== p.userId) {
    throw new TeachingError(403, '仅文件夹创建人可删除');
  }
  if (scope !== 'personal' && !canManagePublicDiagnosisFolders(p)) {
    throw new TeachingError(403, '仅管理员可删除公共目录');
  }
  const parentId = existing.parent_id ? String(existing.parent_id) : null;
  const now = nowIso();
  store.db.transaction(() => {
    // Safe non-destructive delete: move child folders & diagnosis items up to parent/root, never delete diagnoses
    store.db
      .prepare(
        `UPDATE diagnosis_folders SET parent_id = ?, updated_at = ? WHERE school_id = ? AND parent_id = ? AND deleted_at IS NULL`,
      )
      .run(parentId, now, p.schoolId, folderId);
    store.db
      .prepare(`UPDATE diagnosis_folder_items SET folder_id = ?, updated_at = ? WHERE school_id = ? AND folder_id = ?`)
      .run(parentId, now, p.schoolId, folderId);
    store.db
      .prepare(
        `UPDATE resource_shares SET revoked_at = ? WHERE school_id = ? AND resource_type = 'diagnosis_folder' AND resource_id = ? AND revoked_at IS NULL`,
      )
      .run(now, p.schoolId, folderId);
    store.db
      .prepare(`UPDATE diagnosis_folders SET deleted_at = ?, updated_at = ? WHERE id = ?`)
      .run(now, now, folderId);
  })();
}

export function moveDiagnosisToFolder(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  input: { diagnosisId: string; folderId: string | null },
): { diagnosisId: string; folderId: string | null; inheritedShares: EnrichedResourceShareRecord[] } {
  assertDiagnosisFolderAccess(p);
  const diagnosisId = input.diagnosisId.trim();
  if (!diagnosisId) throw new TeachingError(400, '缺少诊断记录标识');
  const diagRow = store.db
    .prepare(`SELECT id FROM teacher_diagnoses WHERE id = ? AND school_id = ? AND owner_id = ?`)
    .get(diagnosisId, p.schoolId, p.userId) as { id: string } | undefined;
  if (!diagRow) {
    throw new TeachingError(404, '仅创建者可移动该学情诊断记录');
  }
  const folderId = input.folderId?.trim() || null;
  if (folderId) {
    const folder = store.db
      .prepare(`SELECT id, scope, owner_id FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(folderId, p.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
    if (!folder || folder.scope !== 'personal' || folder.owner_id !== p.userId) {
      throw new TeachingError(404, '目标文件夹不存在或无权操作');
    }
  }
  const stamp = nowIso();
  store.db
    .prepare(
      `INSERT INTO diagnosis_folder_items (school_id, owner_id, diagnosis_id, folder_id, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(school_id, owner_id, diagnosis_id) DO UPDATE SET
         folder_id = excluded.folder_id,
         updated_at = excluded.updated_at`,
    )
    .run(p.schoolId, p.userId, diagnosisId, folderId, stamp);

  const inheritedShares: EnrichedResourceShareRecord[] = [];
  if (folderId) {
    const ancestors = new Set(getDiagnosisFolderAncestorIds(store, p.schoolId, folderId));
    const myFolderShares = store.listMyResourceShares(p, { resourceType: 'diagnosis_folder' });
    for (const s of myFolderShares) {
      if (ancestors.has(s.resourceId)) inheritedShares.push(s);
    }
  }
  return { diagnosisId, folderId, inheritedShares };
}

export function listSharedDiagnosisFolderContents(
  store: WorkspaceTeachingStore,
  p: AuthPrincipal,
  folderId: string,
): SharedDiagnosisFolderContentsPayload {
  assertDiagnosisFolderAccess(p);
  const folderRow = store.db
    .prepare(`SELECT * FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
    .get(folderId, p.schoolId) as Record<string, unknown> | undefined;
  if (!folderRow) {
    throw new TeachingError(404, '共享文件夹不存在或已被删除');
  }
  const isOwner = String(folderRow.owner_id) === p.userId;
  const isAdmin = canManagePublicDiagnosisFolders(p);
  const grantShare = findInheritedFolderShareForDiagnosisFolder(store, p, folderId);
  if (!isOwner && !isAdmin && !grantShare) {
    throw new TeachingError(403, '无权访问该共享文件夹');
  }

  const folder = mapDiagnosisFolderRows(store, p.schoolId, [folderRow])[0]!;
  const subRows = store.db
    .prepare(
      `SELECT * FROM diagnosis_folders
       WHERE school_id = ? AND parent_id = ? AND deleted_at IS NULL
       ORDER BY sort_order ASC, name ASC`,
    )
    .all(p.schoolId, folderId) as Record<string, unknown>[];
  const subfolders = mapDiagnosisFolderRows(store, p.schoolId, subRows);

  const diagRows = store.db
    .prepare(
      `SELECT d.id, d.title, d.owner_id, d.updated_at, dfi.folder_id,
              json_extract(d.body, '$.status') AS status,
              json_extract(d.body, '$.subject') AS subject,
              json_extract(d.body, '$.grade') AS grade,
              json_extract(d.body, '$.student') AS student,
              json_extract(d.body, '$.exam') AS exam
       FROM diagnosis_folder_items dfi
       JOIN teacher_diagnoses d ON d.id = dfi.diagnosis_id AND d.school_id = dfi.school_id
       WHERE dfi.school_id = ? AND dfi.folder_id = ?
       ORDER BY d.updated_at DESC`,
    )
    .all(p.schoolId, folderId) as Array<{
      id: string;
      title: string;
      owner_id: string;
      updated_at: string;
      folder_id: string | null;
      status: string | null;
      subject: string | null;
      grade: string | null;
      student: string | null;
      exam: string | null;
    }>;

  const usersById = new Map(store.authStore.listUsers(p.schoolId).map((u) => [u.id, u.displayName]));
  const diagnoses: DiagnosisFolderItemEntry[] = diagRows.map((r) => ({
    diagnosisId: r.id,
    title: r.title,
    status: r.status ?? '',
    subject: r.subject ?? '',
    grade: r.grade ?? '',
    student: r.student ?? '',
    exam: r.exam ?? '',
    folderId: r.folder_id,
    ownerId: r.owner_id,
    ownerName: usersById.get(r.owner_id) ?? r.owner_id,
    updatedAt: r.updated_at,
  }));

  const stopAtId = grantShare?.resourceId ?? null;
  const breadcrumbs: Array<{ id: string; name: string }> = [];
  const visited = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !visited.has(cursor) && breadcrumbs.length < 16) {
    visited.add(cursor);
    const row = store.db
      .prepare(`SELECT id, name, parent_id FROM diagnosis_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(cursor, p.schoolId) as { id: string; name: string; parent_id: string | null } | undefined;
    if (!row) break;
    breadcrumbs.unshift({ id: row.id, name: row.name });
    if (stopAtId && row.id === stopAtId) break;
    cursor = row.parent_id;
  }

  return { folder, breadcrumbs, subfolders, diagnoses, grantShare };
}
