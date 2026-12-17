/**
 * Core transactional store & authorization enforcement for Phase 2:
 * - Teacher Question Bank & 3-level (School / Subject+Grade / Class) + Targeted sharing
 * - Assignment authoring, permission re-check, frozen snapshots, idempotent publishing, grading & revisions
 * - Student Mistake Book (auto-collection, manual, student self-authored, corrections)
 * - Student Directed Snapshot Shares & Teacher Feedback with live revocation checks
 */
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { hasScope } from '../workspace-auth/scopes.ts';
import type { WorkspaceAuthStore } from '../workspace-auth/store.ts';
import type { AuthPrincipal } from '../workspace-auth/types.ts';
import { initializeWorkspaceTeachingSchema } from './schema.ts';
import type {
  AdminAssignmentOverview,
  AdminStudentShareOverview,
  AnswerReleasePolicy,
  AssignmentItemDraft,
  AssignmentItemSnapshot,
  AssignmentRecord,
  AssignmentSubmissionRecord,
  EnrichedResourceShareRecord,
  ErrorReasonType,
  MasteryStatus,
  MistakeOriginType,
  MistakeSourceRecord,
  NotificationRecord,
  QbankFolderExamEntry,
  QbankFolderRecord,
  QbankFolderScope,
  QbankWorkspaceDirectoryPayload,
  QuestionStatus,
  QuestionType,
  ResourceShareRecord,
  ShareableResourceType,
  ShareCommentRecord,
  SharedFolderContentsPayload,
  ShareLevel,
  SharePermission,
  SharedQuestionView,
  StudentAssignmentRecord,
  StudentMistakeRecord,
  StudentShareRecord,
  SubmissionAnswerRecord,
  TeacherQuestionRecord,
} from './types.ts';

export class TeachingError extends Error {
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'TeachingError';
    this.status = status;
    this.details = details;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[] = []): T[] {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function normalizeAnswerForAutoGrade(questionType: QuestionType, raw: string): string {
  const trimmed = raw.trim();
  if (questionType === 'multi_choice') {
    return trimmed
      .toUpperCase()
      .split(/[\s,;，、]+/)
      .filter(Boolean)
      .sort()
      .join(',');
  }
  if (questionType === 'single_choice' || questionType === 'true_false') {
    return trimmed.toUpperCase();
  }
  return trimmed.toLowerCase().replace(/\s+/g, ' ');
}

function autoGradeObjective(questionType: QuestionType, expectedAnswer: string, studentAnswer: string, maxScore: number): {
  autoScore: number | null;
  isCorrect: boolean | null;
} {
  if (questionType === 'subjective') return { autoScore: null, isCorrect: null };
  if (!expectedAnswer.trim()) return { autoScore: null, isCorrect: null };
  const normExpected = normalizeAnswerForAutoGrade(questionType, expectedAnswer);
  const normStudent = normalizeAnswerForAutoGrade(questionType, studentAnswer);
  const correct = normExpected === normStudent;
  return { autoScore: correct ? maxScore : 0, isCorrect: correct };
}

export class WorkspaceTeachingStore {
  readonly db: Database.Database;
  readonly dbPath: string;
  readonly authStore: WorkspaceAuthStore;

  constructor(dbPath: string, authStore: WorkspaceAuthStore) {
    this.dbPath = dbPath;
    this.authStore = authStore;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    initializeWorkspaceTeachingSchema(this.db);
  }

  close(): void {
    this.db.close();
  }

  // =========================================================================
  // 1. TEACHER QUESTION BANK & 3-LEVEL + TARGETED SHARING
  // =========================================================================

  createQuestion(
    principal: AuthPrincipal,
    input: {
      subjectId: string;
      gradeId?: string | null;
      questionType: QuestionType;
      stem: string;
      options?: readonly string[];
      answer?: string;
      explanation?: string;
      difficulty?: 'easy' | 'medium' | 'hard';
      knowledgePoints?: readonly string[];
      tags?: readonly string[];
      attachments?: readonly string[];
      status?: QuestionStatus;
    },
  ): TeacherQuestionRecord {
    if (!hasScope(principal, 'qbank:item:manage:own')) {
      throw new TeachingError(403, '无权创建题库题目');
    }
    if (!input.subjectId.trim() || !input.stem.trim()) {
      throw new TeachingError(400, '科目与题干不能为空');
    }
    const status: QuestionStatus = input.status ?? 'draft';
    if (status === 'published' && !(input.answer ?? '').trim()) {
      throw new TeachingError(400, '发布题目时参考答案不能为空');
    }
    const id = makeId('tq');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO teacher_questions (
          id, school_id, owner_id, subject_id, grade_id, question_type, stem, options_json,
          answer, explanation, difficulty, knowledge_points_json, tags_json, attachments_json,
          status, version, origin_question_id, origin_owner_id, allow_reshare, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, 1, ?, ?)`,
      )
      .run(
        id,
        principal.schoolId,
        principal.userId,
        input.subjectId.trim(),
        input.gradeId ?? null,
        input.questionType,
        input.stem.trim(),
        JSON.stringify(input.options ?? []),
        (input.answer ?? '').trim(),
        (input.explanation ?? '').trim(),
        input.difficulty ?? 'medium',
        JSON.stringify(input.knowledgePoints ?? []),
        JSON.stringify(input.tags ?? []),
        JSON.stringify(input.attachments ?? []),
        status,
        now,
        now,
      );
    return this.getRawQuestionById(id)!;
  }

  updateQuestion(
    principal: AuthPrincipal,
    questionId: string,
    patch: {
      subjectId?: string;
      gradeId?: string | null;
      questionType?: QuestionType;
      stem?: string;
      options?: readonly string[];
      answer?: string;
      explanation?: string;
      difficulty?: 'easy' | 'medium' | 'hard';
      knowledgePoints?: readonly string[];
      tags?: readonly string[];
      attachments?: readonly string[];
      status?: QuestionStatus;
    },
  ): TeacherQuestionRecord {
    const existing = this.getRawQuestionById(questionId);
    if (!existing || existing.schoolId !== principal.schoolId) {
      throw new TeachingError(404, '题目不存在');
    }
    if (existing.ownerId !== principal.userId) {
      throw new TeachingError(403, '仅题目拥有者可编辑原题，被授权老师可复制到个人题库后编辑');
    }
    const nextStem = patch.stem !== undefined ? patch.stem.trim() : existing.stem;
    const nextAnswer = patch.answer !== undefined ? patch.answer.trim() : existing.answer;
    const nextStatus = patch.status ?? existing.status;
    if (nextStatus === 'published' && (!nextStem || !nextAnswer)) {
      throw new TeachingError(400, '题干和参考答案齐备后才可发布用于组卷');
    }
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE teacher_questions SET
          subject_id = ?, grade_id = ?, question_type = ?, stem = ?, options_json = ?,
          answer = ?, explanation = ?, difficulty = ?, knowledge_points_json = ?,
          tags_json = ?, attachments_json = ?, status = ?, version = version + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.subjectId?.trim() ?? existing.subjectId,
        patch.gradeId !== undefined ? patch.gradeId : existing.gradeId,
        patch.questionType ?? existing.questionType,
        nextStem,
        JSON.stringify(patch.options ?? existing.options),
        nextAnswer,
        patch.explanation !== undefined ? patch.explanation.trim() : existing.explanation,
        patch.difficulty ?? existing.difficulty,
        JSON.stringify(patch.knowledgePoints ?? existing.knowledgePoints),
        JSON.stringify(patch.tags ?? existing.tags),
        JSON.stringify(patch.attachments ?? existing.attachments),
        nextStatus,
        now,
        questionId,
      );
    return this.getRawQuestionById(questionId)!;
  }

  listMyQuestions(
    principal: AuthPrincipal,
    filter: { subjectId?: string; gradeId?: string; questionType?: string; difficulty?: string; status?: string } = {},
  ): TeacherQuestionRecord[] {
    if (!hasScope(principal, 'qbank:item:manage:own')) {
      throw new TeachingError(403, '无权访问教师题库');
    }
    const clauses = ['school_id = ?', 'owner_id = ?'];
    const params: unknown[] = [principal.schoolId, principal.userId];
    if (filter.subjectId) {
      clauses.push('subject_id = ?');
      params.push(filter.subjectId);
    }
    if (filter.gradeId) {
      clauses.push('grade_id = ?');
      params.push(filter.gradeId);
    }
    if (filter.questionType) {
      clauses.push('question_type = ?');
      params.push(filter.questionType);
    }
    if (filter.difficulty) {
      clauses.push('difficulty = ?');
      params.push(filter.difficulty);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    const rows = this.db
      .prepare(`SELECT * FROM teacher_questions WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.mapQuestionRow(r));
  }

  shareQuestion(
    principal: AuthPrincipal,
    questionId: string,
    input: {
      shareLevel: ShareLevel;
      targetUserId?: string | null;
      targetClassId?: string | null;
      targetGradeId?: string | null;
      permission?: SharePermission;
    },
  ): ResourceShareRecord {
    const question = this.getRawQuestionById(questionId);
    if (!question || question.schoolId !== principal.schoolId) {
      throw new TeachingError(404, '题目不存在');
    }
    if (question.ownerId !== principal.userId) {
      throw new TeachingError(403, '仅题目拥有者可发起共享');
    }
    if (!question.allowReshare) {
      throw new TeachingError(403, '复制自共享题的题目受转授权限制，不可再次共享');
    }

    const permission: SharePermission = input.permission ?? 'use_in_assignment';
    if (permission === 'edit') {
      throw new TeachingError(403, '教师题库共享默认不开放原题编辑权限');
    }

    let targetUserId: string | null = null;
    let targetClassId: string | null = null;
    let targetSubjectId: string | null = null;
    let targetGradeId: string | null = null;

    if (input.shareLevel === 'user') {
      if (!hasScope(principal, 'qbank:item:share:teacher')) {
        throw new TeachingError(403, '缺少定向共享给同科老师的权限');
      }
      targetUserId = input.targetUserId?.trim() ?? null;
      if (!targetUserId || targetUserId === principal.userId) {
        throw new TeachingError(400, '请选择有效的收件老师');
      }
      const targetPrincipal = this.authStore.resolvePrincipal(targetUserId);
      if (!targetPrincipal || targetPrincipal.schoolId !== principal.schoolId || targetPrincipal.status !== 'active') {
        throw new TeachingError(404, '目标老师不存在或已停用');
      }
      if (!hasScope(targetPrincipal, 'qbank:item:read:shared')) {
        throw new TeachingError(403, '目标账号不具备教师共享题库权限');
      }
      if (!this.authStore.teacherHasSubject(targetUserId, question.subjectId, principal.schoolId)) {
        throw new TeachingError(403, '仅可共享给本校具备该学科任教权限的同科老师');
      }
    } else if (input.shareLevel === 'class') {
      if (!hasScope(principal, 'qbank:item:share:class')) {
        throw new TeachingError(403, '缺少班级共享权限');
      }
      targetClassId = input.targetClassId?.trim() ?? null;
      if (!targetClassId) throw new TeachingError(400, '请选择共享目标班级');
    } else if (input.shareLevel === 'subject_grade') {
      if (!hasScope(principal, 'qbank:item:share:subject_grade')) {
        throw new TeachingError(403, '缺少同科（按年级）共享权限');
      }
      targetSubjectId = question.subjectId;
      targetGradeId = input.targetGradeId !== undefined ? input.targetGradeId : question.gradeId;
    } else if (input.shareLevel === 'school') {
      if (!hasScope(principal, 'qbank:item:share:school')) {
        throw new TeachingError(403, '缺少全校共享库发布权限');
      }
    }

    const id = makeId('shr');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO resource_shares (
          id, school_id, resource_type, resource_id, resource_title, resource_meta_json, granter_id, share_level,
          target_user_id, target_class_id, target_subject_id, target_grade_id,
          permission, allow_reshare, created_at, revoked_at
        ) VALUES (?, ?, 'question', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
      )
      .run(
        id,
        principal.schoolId,
        question.id,
        question.stem.slice(0, 80),
        JSON.stringify({ subjectId: question.subjectId, gradeId: question.gradeId, questionType: question.questionType }),
        principal.userId,
        input.shareLevel,
        targetUserId,
        targetClassId,
        targetSubjectId,
        targetGradeId,
        permission,
        now,
      );

    this.authStore.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'qbank.question.share',
      targetType: 'question',
      targetId: question.id,
      result: 'success',
      detail: { shareId: id, shareLevel: input.shareLevel, targetUserId, targetClassId, targetSubjectId, targetGradeId },
    });

    return this.getShareById(id)!;
  }

  revokeShare(principal: AuthPrincipal, shareId: string): boolean {
    const share = this.getShareById(shareId);
    if (!share || share.schoolId !== principal.schoolId) {
      throw new TeachingError(404, '共享记录不存在');
    }
    const isAdminOverride =
      share.granterId !== principal.userId &&
      (hasScope(principal, 'resource:share:manage:all') || hasScope(principal, 'admin:org:manage'));
    if (share.granterId !== principal.userId && !isAdminOverride) {
      throw new TeachingError(403, '仅共享发起者或管理员可撤销共享');
    }
    const info = this.db
      .prepare(`UPDATE resource_shares SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(nowIso(), shareId);
    if (info.changes > 0) {
      this.authStore.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: isAdminOverride ? 'admin.resource.revoke_share' : 'resource.revoke_share',
        targetType: 'resource_share',
        targetId: shareId,
        result: 'success',
        detail: {
          resourceType: share.resourceType,
          resourceId: share.resourceId,
          granterId: share.granterId,
          shareLevel: share.shareLevel,
          adminOverride: isAdminOverride,
        },
      });
    }
    return info.changes > 0;
  }

  // =========================================================================
  // 1b. UNIFIED MULTI-OBJECT RESOURCE SHARING (Class-A Objects) & ADMIN GOVERNANCE
  // =========================================================================

  createResourceShare(
    principal: AuthPrincipal,
    input: {
      resourceType: ShareableResourceType;
      resourceId: string;
      resourceTitle?: string;
      resourceMeta?: Record<string, unknown>;
      shareLevel: ShareLevel;
      targetUserId?: string | null;
      targetClassId?: string | null;
      targetSubjectId?: string | null;
      targetGradeId?: string | null;
      permission?: SharePermission;
    },
  ): EnrichedResourceShareRecord {
    const resourceId = input.resourceId.trim();
    if (!resourceId) {
      throw new TeachingError(400, '缺少资源标识');
    }
    if (input.resourceType === 'diagnosis') {
      const record = this.db.prepare('SELECT subject_id FROM teacher_diagnoses WHERE id=? AND owner_id=? AND school_id=?')
        .get(resourceId, principal.userId, principal.schoolId) as {subject_id:string} | undefined;
      if (!record || (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage'))) throw new TeachingError(403, '仅创建老师可共享诊断');
      if (input.shareLevel === 'user' && (!input.targetUserId ||
          !this.authStore.teacherHasSubject(input.targetUserId, record.subject_id, principal.schoolId))) {
        throw new TeachingError(403, '请选择本校同科老师');
      }
      if (input.shareLevel === 'subject_grade' && input.targetSubjectId !== record.subject_id) {
        throw new TeachingError(400, '请选择诊断所属学科');
      }
    }
    if (input.resourceType === 'diagnosis_folder') {
      const folder = this.db
        .prepare('SELECT id, scope, owner_id FROM diagnosis_folders WHERE id=? AND school_id=? AND deleted_at IS NULL')
        .get(resourceId, principal.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
      if (
        !folder ||
        folder.scope !== 'personal' ||
        folder.owner_id !== principal.userId ||
        (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage'))
      ) {
        throw new TeachingError(403, '仅创建老师可共享学情诊断文件夹');
      }
    }
    const allowedTypes = new Set<ShareableResourceType>([
      'diagnosis',
      'diagnosis_folder',
      'question',
      'exam',
      'exam_sheet',
      'note',
      'mindmap',
      'translation',
      'file',
      'folder',
      'media',
      'deck',
      'rubric',
    ]);
    if (!allowedTypes.has(input.resourceType)) {
      throw new TeachingError(400, `不支持共享的资源类型: ${String(input.resourceType)}`);
    }

    const permission: SharePermission = input.permission ?? 'view';
    if (permission === 'edit') {
      throw new TeachingError(403, '共享对象默认只读/可复制，不开放原件编辑权限');
    }

    let targetUserId: string | null = null;
    let targetClassId: string | null = null;
    let targetSubjectId: string | null = null;
    let targetGradeId: string | null = null;

    if (input.shareLevel === 'user') {
      if (!hasScope(principal, 'resource:share:teacher') && !hasScope(principal, 'qbank:item:share:teacher')) {
        throw new TeachingError(403, '缺少定向共享给同科老师的权限');
      }
      targetUserId = input.targetUserId?.trim() ?? null;
      if (!targetUserId || targetUserId === principal.userId) {
        throw new TeachingError(400, '请选择有效的收件老师');
      }
      const targetPrincipal = this.authStore.resolvePrincipal(targetUserId);
      if (!targetPrincipal || targetPrincipal.schoolId !== principal.schoolId || targetPrincipal.status !== 'active') {
        throw new TeachingError(404, '目标老师不存在或已停用');
      }
      if (!hasScope(targetPrincipal, 'qbank:item:read:shared') && !hasScope(targetPrincipal, 'resource:share:class')) {
        throw new TeachingError(403, '仅可定向共享给本校教师账号');
      }
      targetSubjectId = input.targetSubjectId?.trim() || null;
    } else if (input.shareLevel === 'class') {
      if (!hasScope(principal, 'resource:share:class') && !hasScope(principal, 'qbank:item:share:class')) {
        throw new TeachingError(403, '缺少班级共享权限');
      }
      targetClassId = input.targetClassId?.trim() ?? null;
      if (!targetClassId) {
        throw new TeachingError(400, '请选择目标班级');
      }
      targetSubjectId = input.targetSubjectId?.trim() || null;
    } else if (input.shareLevel === 'subject_grade') {
      if (!hasScope(principal, 'resource:share:subject_grade') && !hasScope(principal, 'qbank:item:share:subject_grade')) {
        throw new TeachingError(403, '缺少同科（按年级）共享权限');
      }
      targetSubjectId = input.targetSubjectId?.trim() || null;
      if (!targetSubjectId) {
        throw new TeachingError(400, '同科共享必须指定学科');
      }
      targetGradeId = input.targetGradeId?.trim() || null;
    } else if (input.shareLevel === 'school') {
      if (!hasScope(principal, 'resource:share:school') && !hasScope(principal, 'qbank:item:share:school')) {
        throw new TeachingError(403, '缺少全校共享权限');
      }
      targetSubjectId = input.targetSubjectId?.trim() || null;
      targetGradeId = input.targetGradeId?.trim() || null;
    }

    const id = makeId('shr');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO resource_shares (
          id, school_id, resource_type, resource_id, resource_title, resource_meta_json, granter_id, share_level,
          target_user_id, target_class_id, target_subject_id, target_grade_id,
          permission, allow_reshare, created_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
      )
      .run(
        id,
        principal.schoolId,
        input.resourceType,
        resourceId,
        (input.resourceTitle ?? '').trim().slice(0, 200),
        JSON.stringify(input.resourceMeta ?? {}),
        principal.userId,
        input.shareLevel,
        targetUserId,
        targetClassId,
        targetSubjectId,
        targetGradeId,
        permission,
        now,
      );

    this.authStore.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'resource.share',
      targetType: input.resourceType,
      targetId: resourceId,
      result: 'success',
      detail: {
        shareId: id,
        resourceTitle: (input.resourceTitle ?? '').trim().slice(0, 120),
        shareLevel: input.shareLevel,
        targetUserId,
        targetClassId,
        targetSubjectId,
        targetGradeId,
      },
    });

    return this.enrichShares(principal.schoolId, [this.getShareById(id)!])[0]!;
  }

  listMyResourceShares(
    principal: AuthPrincipal,
    filter: { resourceType?: ShareableResourceType; resourceId?: string; includeRevoked?: boolean } = {},
  ): EnrichedResourceShareRecord[] {
    const clauses = ['school_id = ?', 'granter_id = ?'];
    const params: unknown[] = [principal.schoolId, principal.userId];
    if (filter.resourceType) {
      clauses.push('resource_type = ?');
      params.push(filter.resourceType);
    }
    if (filter.resourceId) {
      clauses.push('resource_id = ?');
      params.push(filter.resourceId);
    }
    if (!filter.includeRevoked) {
      clauses.push('revoked_at IS NULL');
    }
    const rows = this.db
      .prepare(`SELECT * FROM resource_shares WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return this.enrichShares(principal.schoolId, rows.map((r) => this.mapShareRow(r)));
  }

  listSharedResourcesForUser(
    principal: AuthPrincipal,
    filter: {
      resourceType?: ShareableResourceType;
      category?: 'class' | 'school' | 'teacher';
      classId?: string;
      subjectId?: string;
      gradeId?: string;
    } = {},
  ): EnrichedResourceShareRecord[] {
    const clauses = ['school_id = ?', 'revoked_at IS NULL'];
    const params: unknown[] = [principal.schoolId];
    if (filter.resourceType) {
      clauses.push('resource_type = ?');
      params.push(filter.resourceType);
    }
    const rows = this.db
      .prepare(`SELECT * FROM resource_shares WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];
    const allShares = rows.map((r) => this.mapShareRow(r));

    const memberships = this.authStore
      .listClassMemberships(principal.schoolId)
      .filter((m) => m.userId === principal.userId && m.status === 'active');
    const myClassIds = new Set(memberships.map((m) => m.classId));
    const classesById = new Map(this.authStore.listClasses(principal.schoolId).map((c) => [c.id, c]));
    const myGradeIds = new Set<string>();
    for (const cid of myClassIds) {
      const cls = classesById.get(cid);
      if (cls?.gradeId) myGradeIds.add(cls.gradeId);
    }
    const teacherSubjects = this.authStore.listTeacherSubjects(principal.schoolId, principal.userId);
    const studentLinks = this.authStore.listTeacherStudentLinks({
      schoolId: principal.schoolId,
      studentId: principal.userId,
    });
    const mySubjectIds = new Set<string>([
      ...teacherSubjects.map((ts) => ts.subjectId),
      ...studentLinks.map((l) => l.subjectId),
    ]);
    const isAdmin = hasScope(principal, 'resource:share:manage:all');

    const visible = allShares.filter((s) => {
      if (s.granterId === principal.userId) return false;
      if (s.resourceType === 'diagnosis' || s.resourceType === 'diagnosis_folder') {
        if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) return false;
        if (s.shareLevel === 'user') return s.targetUserId === principal.userId;
        if (s.shareLevel === 'class') return !!s.targetClassId && myClassIds.has(s.targetClassId);
        if (s.shareLevel === 'subject_grade') return teacherSubjects.some(ts =>
          ts.subjectId === s.targetSubjectId && (!s.targetGradeId || !ts.gradeId || ts.gradeId === s.targetGradeId));
      }
      if (filter.subjectId && s.targetSubjectId !== filter.subjectId) return false;
      if (filter.gradeId && s.targetGradeId !== filter.gradeId) return false;
      if (filter.classId && s.targetClassId !== filter.classId) return false;

      if (s.shareLevel === 'school') return true;
      if (s.shareLevel === 'user') return s.targetUserId === principal.userId || isAdmin;
      if (s.shareLevel === 'class') return Boolean(s.targetClassId && (myClassIds.has(s.targetClassId) || isAdmin));
      if (s.shareLevel === 'subject_grade') {
        if (isAdmin) return true;
        const subjectOk = !s.targetSubjectId || mySubjectIds.size === 0 || mySubjectIds.has(s.targetSubjectId);
        const gradeOk =
          !s.targetGradeId ||
          myGradeIds.has(s.targetGradeId) ||
          teacherSubjects.some((ts) => ts.subjectId === s.targetSubjectId && (ts.gradeId === null || ts.gradeId === s.targetGradeId));
        return subjectOk && gradeOk;
      }
      return false;
    });

    const enriched = this.enrichShares(principal.schoolId, visible);
    if (filter.category) {
      return enriched.filter((e) => e.category === filter.category);
    }
    return enriched;
  }

  canUserAccessResource(
    principal: AuthPrincipal,
    resourceType: ShareableResourceType,
    resourceId: string,
  ): { allowed: boolean; share?: EnrichedResourceShareRecord } {
    if (hasScope(principal, 'resource:share:manage:all')) {
      return { allowed: true };
    }
    const mine = this.listMyResourceShares(principal, { resourceType, resourceId });
    if (mine.length > 0) return { allowed: true, share: mine[0] };
    const shared = this.listSharedResourcesForUser(principal, { resourceType });
    const matched = shared.find((s) => s.resourceId === resourceId);
    if (matched) return { allowed: true, share: matched };
    if (resourceType === 'exam' || resourceType === 'exam_sheet') {
      const inherited = this.findInheritedFolderShareForExam(principal, resourceId);
      if (inherited) return { allowed: true, share: inherited };
    }
    if (resourceType === 'folder') {
      const inherited = this.findInheritedFolderShareForFolder(principal, resourceId);
      if (inherited) return { allowed: true, share: inherited };
    }
    return { allowed: false };
  }

  listAllResourceSharesForAdmin(
    principal: AuthPrincipal,
    filter: {
      resourceType?: ShareableResourceType;
      shareLevel?: ShareLevel;
      granterId?: string;
      targetClassId?: string;
      targetSubjectId?: string;
      targetGradeId?: string;
      includeRevoked?: boolean;
    } = {},
  ): EnrichedResourceShareRecord[] {
    if (!hasScope(principal, 'resource:share:manage:all')) {
      throw new TeachingError(403, '需要全校共享治理权限 (resource:share:manage:all)');
    }
    const clauses = ['school_id = ?'];
    const params: unknown[] = [principal.schoolId];
    if (filter.resourceType) {
      clauses.push('resource_type = ?');
      params.push(filter.resourceType);
    }
    if (filter.shareLevel) {
      clauses.push('share_level = ?');
      params.push(filter.shareLevel);
    }
    if (filter.granterId) {
      clauses.push('granter_id = ?');
      params.push(filter.granterId);
    }
    if (filter.targetClassId) {
      clauses.push('target_class_id = ?');
      params.push(filter.targetClassId);
    }
    if (filter.targetSubjectId) {
      clauses.push('target_subject_id = ?');
      params.push(filter.targetSubjectId);
    }
    if (filter.targetGradeId) {
      clauses.push('target_grade_id = ?');
      params.push(filter.targetGradeId);
    }
    if (!filter.includeRevoked) {
      clauses.push('revoked_at IS NULL');
    }
    const rows = this.db
      .prepare(`SELECT * FROM resource_shares WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 500`)
      .all(...params) as Record<string, unknown>[];
    return this.enrichShares(principal.schoolId, rows.map((r) => this.mapShareRow(r)));
  }

  listAllAssignmentsForAdmin(
    principal: AuthPrincipal,
    filter: { teacherId?: string; subjectId?: string; status?: string } = {},
  ): AdminAssignmentOverview[] {
    if (!hasScope(principal, 'assignment:manage:all')) {
      throw new TeachingError(403, '需要全校作业治理权限 (assignment:manage:all)');
    }
    const clauses = ['school_id = ?'];
    const params: unknown[] = [principal.schoolId];
    if (filter.teacherId) {
      clauses.push('teacher_id = ?');
      params.push(filter.teacherId);
    }
    if (filter.subjectId) {
      clauses.push('subject_id = ?');
      params.push(filter.subjectId);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    const rows = this.db
      .prepare(`SELECT * FROM assignments WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 500`)
      .all(...params) as Record<string, unknown>[];
    const usersById = new Map(this.authStore.listUsers(principal.schoolId).map((u) => [u.id, u.displayName]));
    const subjectsById = new Map(this.authStore.listSubjects(principal.schoolId).map((s) => [s.id, s.name]));
    const statsStmt = this.db.prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status IN ('submitted', 'graded') THEN 1 ELSE 0 END) AS submitted,
        SUM(CASE WHEN status = 'graded' THEN 1 ELSE 0 END) AS graded
       FROM student_assignments WHERE assignment_id = ?`,
    );

    return rows.map((r) => {
      const asg = this.mapAssignmentRow(r);
      const stats = statsStmt.get(asg.id) as { total: number; submitted: number | null; graded: number | null };
      return {
        ...asg,
        teacherName: usersById.get(asg.teacherId) ?? asg.teacherId,
        subjectName: subjectsById.get(asg.subjectId) ?? asg.subjectId,
        totalRecipients: Number(stats?.total ?? 0),
        submittedCount: Number(stats?.submitted ?? 0),
        gradedCount: Number(stats?.graded ?? 0),
      };
    });
  }

  listAllStudentSharesForAdmin(
    principal: AuthPrincipal,
    filter: { teacherId?: string; studentId?: string; subjectId?: string; status?: 'active' | 'revoked' } = {},
  ): AdminStudentShareOverview[] {
    if (!hasScope(principal, 'feedback:read:all')) {
      throw new TeachingError(403, '需要全校师生反馈查阅权限 (feedback:read:all)');
    }
    const clauses = ['school_id = ?'];
    const params: unknown[] = [principal.schoolId];
    if (filter.teacherId) {
      clauses.push('teacher_id = ?');
      params.push(filter.teacherId);
    }
    if (filter.studentId) {
      clauses.push('student_id = ?');
      params.push(filter.studentId);
    }
    if (filter.subjectId) {
      clauses.push('subject_id = ?');
      params.push(filter.subjectId);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    const rows = this.db
      .prepare(`SELECT * FROM student_shares WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 500`)
      .all(...params) as Record<string, unknown>[];
    const usersById = new Map(this.authStore.listUsers(principal.schoolId).map((u) => [u.id, u.displayName]));
    const subjectsById = new Map(this.authStore.listSubjects(principal.schoolId).map((s) => [s.id, s.name]));
    const commentCountStmt = this.db.prepare(`SELECT COUNT(*) AS cnt FROM share_comments WHERE share_id = ?`);

    return rows.map((r) => {
      const share = this.mapStudentShareRow(r);
      const cnt = (commentCountStmt.get(share.id) as { cnt: number } | undefined)?.cnt ?? 0;
      return {
        ...share,
        studentName: usersById.get(share.studentId) ?? share.studentId,
        teacherName: usersById.get(share.teacherId) ?? share.teacherId,
        subjectName: subjectsById.get(share.subjectId) ?? share.subjectId,
        commentCount: Number(cnt),
      };
    });
  }

  private enrichShares(schoolId: string, shares: readonly ResourceShareRecord[]): EnrichedResourceShareRecord[] {
    if (shares.length === 0) return [];
    const usersById = new Map(this.authStore.listUsers(schoolId).map((u) => [u.id, u.displayName]));
    const classesById = new Map(this.authStore.listClasses(schoolId).map((c) => [c.id, c.name]));
    const subjectsById = new Map(this.authStore.listSubjects(schoolId).map((s) => [s.id, s.name]));
    const gradesById = new Map(this.authStore.listGrades(schoolId).map((g) => [g.id, g.name]));
    const folderRows = this.db
      .prepare(`SELECT id, name FROM qbank_folders WHERE school_id = ? AND deleted_at IS NULL`)
      .all(schoolId) as Array<{ id: string; name: string }>;
    const diagFolderRows = this.db
      .prepare(`SELECT id, name FROM diagnosis_folders WHERE school_id = ? AND deleted_at IS NULL`)
      .all(schoolId) as Array<{ id: string; name: string }>;
    const foldersById = new Map([...folderRows, ...diagFolderRows].map((f) => [f.id, f.name]));
    return shares.map((s) => {
      const targetFolderId =
        typeof s.resourceMeta?.targetFolderId === 'string' && s.resourceMeta.targetFolderId.trim()
          ? s.resourceMeta.targetFolderId.trim()
          : null;
      return {
        ...s,
        granterName: usersById.get(s.granterId) ?? s.granterId,
        targetUserName: s.targetUserId ? (usersById.get(s.targetUserId) ?? s.targetUserId) : null,
        targetClassName: s.targetClassId ? (classesById.get(s.targetClassId) ?? s.targetClassId) : null,
        targetSubjectName: s.targetSubjectId ? (subjectsById.get(s.targetSubjectId) ?? s.targetSubjectId) : null,
        targetGradeName: s.targetGradeId ? (gradesById.get(s.targetGradeId) ?? s.targetGradeId) : null,
        targetFolderId,
        targetFolderName: targetFolderId ? (foldersById.get(targetFolderId) ?? null) : null,
        category: s.shareLevel === 'school' ? 'school' : s.shareLevel === 'user' ? 'teacher' : 'class',
      };
    });
  }

  listSharesForQuestion(principal: AuthPrincipal, questionId: string): ResourceShareRecord[] {
    const question = this.getRawQuestionById(questionId);
    if (!question || question.schoolId !== principal.schoolId || question.ownerId !== principal.userId) {
      throw new TeachingError(403, '无权查看该题目的共享记录');
    }
    const rows = this.db
      .prepare(`SELECT * FROM resource_shares WHERE school_id = ? AND resource_type = 'question' AND resource_id = ? ORDER BY created_at DESC`)
      .all(principal.schoolId, questionId) as Record<string, unknown>[];
    return rows.map((r) => this.mapShareRow(r));
  }

  /**
   * Check whether a teacher currently has access to a question (either owner or via active share).
   */
  canTeacherAccessQuestion(
    principal: AuthPrincipal,
    questionId: string,
  ): { allowed: boolean; isOwner: boolean; share?: ResourceShareRecord; question?: TeacherQuestionRecord } {
    if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'qbank:item:read:shared')) {
      return { allowed: false, isOwner: false };
    }
    const question = this.getRawQuestionById(questionId);
    if (!question || question.schoolId !== principal.schoolId) {
      return { allowed: false, isOwner: false };
    }
    if (question.ownerId === principal.userId) {
      return { allowed: true, isOwner: true, question };
    }
    if (!hasScope(principal, 'qbank:item:read:shared') || question.status === 'archived') {
      return { allowed: false, isOwner: false };
    }

    const activeShares = (
      this.db
        .prepare(
          `SELECT * FROM resource_shares
           WHERE school_id = ? AND resource_type = 'question' AND resource_id = ? AND revoked_at IS NULL`,
        )
        .all(principal.schoolId, questionId) as Record<string, unknown>[]
    ).map((r) => this.mapShareRow(r));

    const teacherSubjects = this.authStore.listTeacherSubjects(principal.schoolId, principal.userId);
    const teacherClassIds = new Set(
      this.authStore
        .listClassMemberships(principal.schoolId)
        .filter((m) => m.userId === principal.userId && m.status === 'active')
        .map((m) => m.classId),
    );

    for (const share of activeShares) {
      if (share.shareLevel === 'school') {
        return { allowed: true, isOwner: false, share, question };
      }
      if (share.shareLevel === 'user' && share.targetUserId === principal.userId) {
        if (this.authStore.teacherHasSubject(principal.userId, question.subjectId, principal.schoolId)) {
          return { allowed: true, isOwner: false, share, question };
        }
      }
      if (share.shareLevel === 'class' && share.targetClassId && teacherClassIds.has(share.targetClassId)) {
        return { allowed: true, isOwner: false, share, question };
      }
      if (share.shareLevel === 'subject_grade' && share.targetSubjectId) {
        const matchesSubjGrade = teacherSubjects.some(
          (ts) =>
            ts.subjectId === share.targetSubjectId &&
            (share.targetGradeId === null || ts.gradeId === null || ts.gradeId === share.targetGradeId),
        );
        if (matchesSubjGrade) {
          return { allowed: true, isOwner: false, share, question };
        }
      }
    }

    return { allowed: false, isOwner: false };
  }

  getQuestionForTeacher(principal: AuthPrincipal, questionId: string): TeacherQuestionRecord {
    const access = this.canTeacherAccessQuestion(principal, questionId);
    if (!access.allowed || !access.question) {
      throw new TeachingError(403, '无权访问该题目');
    }
    return access.question;
  }

  listSharedQuestionsForTeacher(
    principal: AuthPrincipal,
    filter: { shareLevel?: ShareLevel; subjectId?: string; gradeId?: string } = {},
  ): SharedQuestionView[] {
    if (!hasScope(principal, 'qbank:item:read:shared')) {
      throw new TeachingError(403, '无权访问共享题库');
    }
    const rows = this.db
      .prepare(
        `SELECT q.*, s.id AS share_id, s.share_level, s.permission AS share_permission, s.granter_id AS shared_by
         FROM resource_shares s
         JOIN teacher_questions q ON q.id = s.resource_id
         WHERE s.school_id = ? AND s.resource_type = 'question' AND s.revoked_at IS NULL
           AND q.owner_id != ? AND q.status = 'published'
         ORDER BY s.created_at DESC`,
      )
      .all(principal.schoolId, principal.userId) as Record<string, unknown>[];

    const seen = new Set<string>();
    const results: SharedQuestionView[] = [];
    for (const row of rows) {
      const qid = String(row.id);
      if (seen.has(qid)) continue;
      const shareLevel = row.share_level as ShareLevel;
      if (filter.shareLevel && shareLevel !== filter.shareLevel) continue;
      if (filter.subjectId && String(row.subject_id) !== filter.subjectId) continue;
      if (filter.gradeId && String(row.grade_id ?? '') !== filter.gradeId) continue;

      const access = this.canTeacherAccessQuestion(principal, qid);
      if (!access.allowed || access.isOwner || !access.share) continue;
      seen.add(qid);

      const personalTagRow = this.db
        .prepare(`SELECT tags_json FROM question_personal_tags WHERE question_id = ? AND user_id = ?`)
        .get(qid, principal.userId) as { tags_json: string } | undefined;

      results.push({
        ...this.mapQuestionRow(row),
        shareId: access.share.id,
        shareLevel: access.share.shareLevel,
        sharePermission: access.share.permission,
        sharedBy: access.share.granterId,
        personalTags: parseJsonArray<string>(personalTagRow?.tags_json),
      });
    }
    return results;
  }

  copySharedQuestion(principal: AuthPrincipal, questionId: string): TeacherQuestionRecord {
    if (!hasScope(principal, 'qbank:item:manage:own')) {
      throw new TeachingError(403, '无权复制题目到个人题库');
    }
    const access = this.canTeacherAccessQuestion(principal, questionId);
    if (!access.allowed || !access.question || access.isOwner) {
      throw new TeachingError(403, '无法复制未获共享授权的题目');
    }
    const src = access.question;
    const id = makeId('tq');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO teacher_questions (
          id, school_id, owner_id, subject_id, grade_id, question_type, stem, options_json,
          answer, explanation, difficulty, knowledge_points_json, tags_json, attachments_json,
          status, version, origin_question_id, origin_owner_id, allow_reshare, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 1, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        principal.schoolId,
        principal.userId,
        src.subjectId,
        src.gradeId,
        src.questionType,
        src.stem,
        JSON.stringify(src.options),
        src.answer,
        src.explanation,
        src.difficulty,
        JSON.stringify(src.knowledgePoints),
        JSON.stringify(src.tags),
        JSON.stringify(src.attachments),
        src.id,
        src.ownerId,
        now,
        now,
      );
    return this.getRawQuestionById(id)!;
  }

  setQuestionPersonalTags(principal: AuthPrincipal, questionId: string, tags: readonly string[]): string[] {
    const access = this.canTeacherAccessQuestion(principal, questionId);
    if (!access.allowed) throw new TeachingError(403, '无权给该题目加标签');
    const clean = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
    this.db
      .prepare(
        `INSERT INTO question_personal_tags (question_id, user_id, tags_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(question_id, user_id) DO UPDATE SET tags_json = excluded.tags_json, updated_at = excluded.updated_at`,
      )
      .run(questionId, principal.userId, JSON.stringify(clean), nowIso());
    return clean;
  }

  // =========================================================================
  // 2. ASSIGNMENTS, SNAPSHOTS, SUBMISSIONS & GRADING
  // =========================================================================

  createAssignmentDraft(
    principal: AuthPrincipal,
    input: {
      subjectId: string;
      title: string;
      instructions?: string;
      dueAt?: string | null;
      answerReleasePolicy?: AnswerReleasePolicy;
      items?: readonly AssignmentItemDraft[];
      studentIds?: readonly string[];
      classIds?: readonly string[];
    },
  ): AssignmentRecord {
    if (!hasScope(principal, 'assignment:manage:own')) {
      throw new TeachingError(403, '无权创建作业');
    }
    if (!input.subjectId.trim() || !input.title.trim()) {
      throw new TeachingError(400, '作业名称与科目不能为空');
    }
    const id = makeId('asg');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO assignments (
          id, school_id, teacher_id, subject_id, title, instructions, status, due_at,
          answer_release_policy, recall_reason, publish_idempotency_key,
          draft_items_json, draft_student_ids_json, draft_class_ids_json,
          published_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        principal.schoolId,
        principal.userId,
        input.subjectId.trim(),
        input.title.trim(),
        (input.instructions ?? '').trim(),
        input.dueAt ?? null,
        input.answerReleasePolicy ?? 'after_grade',
        JSON.stringify(input.items ?? []),
        JSON.stringify(input.studentIds ?? []),
        JSON.stringify(input.classIds ?? []),
        now,
        now,
      );
    return this.getRawAssignmentById(id)!;
  }

  updateAssignmentDraft(
    principal: AuthPrincipal,
    assignmentId: string,
    patch: {
      title?: string;
      instructions?: string;
      dueAt?: string | null;
      answerReleasePolicy?: AnswerReleasePolicy;
      items?: readonly AssignmentItemDraft[];
      studentIds?: readonly string[];
      classIds?: readonly string[];
    },
  ): AssignmentRecord {
    const existing = this.getRawAssignmentById(assignmentId);
    if (!existing || existing.schoolId !== principal.schoolId || existing.teacherId !== principal.userId) {
      throw new TeachingError(404, '作业不存在或无权操作');
    }
    if (existing.status !== 'draft') {
      throw new TeachingError(400, '已发布作业不可修改题目内容，如需换题请新发一份作业');
    }
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE assignments SET
          title = ?, instructions = ?, due_at = ?, answer_release_policy = ?,
          draft_items_json = ?, draft_student_ids_json = ?, draft_class_ids_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title?.trim() ?? existing.title,
        patch.instructions !== undefined ? patch.instructions.trim() : existing.instructions,
        patch.dueAt !== undefined ? patch.dueAt : existing.dueAt,
        patch.answerReleasePolicy ?? existing.answerReleasePolicy,
        JSON.stringify(patch.items ?? existing.draftItems),
        JSON.stringify(patch.studentIds ?? existing.draftStudentIds),
        JSON.stringify(patch.classIds ?? existing.draftClassIds),
        now,
        assignmentId,
      );
    return this.getRawAssignmentById(assignmentId)!;
  }

  /**
   * Publish an assignment draft:
   * - Idempotent on repeated publish clicks (A04).
   * - Re-validates every question's live share/owner permission (A03).
   * - Re-validates every recipient student's active teaching link (A08).
   * - Freezes immutable question & answer snapshots into `assignment_items`.
   */
  publishAssignment(
    principal: AuthPrincipal,
    assignmentId: string,
    options: { idempotencyKey?: string; studentIds?: readonly string[]; classIds?: readonly string[] } = {},
  ): { assignment: AssignmentRecord; studentAssignments: StudentAssignmentRecord[]; items: AssignmentItemSnapshot[] } {
    if (!hasScope(principal, 'assignment:manage:own')) {
      throw new TeachingError(403, '无权发布作业');
    }
    const assignment = this.getRawAssignmentById(assignmentId);
    if (!assignment || assignment.schoolId !== principal.schoolId || assignment.teacherId !== principal.userId) {
      throw new TeachingError(404, '作业不存在或无权发布');
    }

    // Idempotent replay: if already published, return the existing batch without duplicating records (A04)
    if (assignment.status === 'published') {
      return {
        assignment,
        studentAssignments: this.listStudentAssignmentsForAssignment(assignment.id),
        items: this.listAssignmentItems(assignment.id),
      };
    }
    if (assignment.status === 'recalled') {
      throw new TeachingError(400, '已撤回的作业不可重新发布');
    }

    const draftItems = assignment.draftItems;
    if (draftItems.length === 0) {
      throw new TeachingError(400, '请至少选择一道题目再发布');
    }

    // 1. Re-validate live permission for every question (A03)
    const invalidQuestionIds: string[] = [];
    const resolvedQuestions: Array<{ draft: AssignmentItemDraft; question: TeacherQuestionRecord }> = [];
    for (const draft of draftItems) {
      const access = this.canTeacherAccessQuestion(principal, draft.questionId);
      if (!access.allowed || !access.question || access.question.status !== 'published' || !access.question.answer.trim()) {
        invalidQuestionIds.push(draft.questionId);
      } else {
        resolvedQuestions.push({ draft, question: access.question });
      }
    }
    if (invalidQuestionIds.length > 0) {
      throw new TeachingError(403, '发布被拦截：草稿中包含无权限或已失效/撤销共享的题目', {
        invalidQuestionIds,
      });
    }

    // 2. Expand target classes + explicit students into concrete student list
    const targetClassIds = options.classIds ?? assignment.draftClassIds;
    const explicitStudentIds = options.studentIds ?? assignment.draftStudentIds;
    const studentIdSet = new Set<string>(explicitStudentIds.map((s) => s.trim()).filter(Boolean));
    for (const classId of targetClassIds) {
      const members = this.authStore.listClassMemberships(principal.schoolId, classId);
      for (const m of members) {
        if (m.memberRole === 'student' && m.status === 'active') {
          studentIdSet.add(m.userId);
        }
      }
    }
    const targetStudentIds = [...studentIdSet];
    if (targetStudentIds.length === 0) {
      throw new TeachingError(400, '请至少选择一名收件学生');
    }

    // 3. Re-validate active teacher-student teaching link for every recipient (A08)
    const unauthorizedStudentIds: string[] = [];
    for (const studentId of targetStudentIds) {
      const studentUser = this.authStore.getUserById(studentId);
      const hasLink =
        studentUser &&
        studentUser.status === 'active' &&
        studentUser.schoolId === principal.schoolId &&
        this.authStore.hasActiveTeachingLink({
          schoolId: principal.schoolId,
          subjectId: assignment.subjectId,
          teacherId: principal.userId,
          studentId,
        });
      if (!hasLink) unauthorizedStudentIds.push(studentId);
    }
    if (unauthorizedStudentIds.length > 0) {
      throw new TeachingError(403, '发布被拦截：包含与你无该科目教学关系的学生', {
        unauthorizedStudentIds,
      });
    }

    // 4. Freeze snapshots & fan-out student_assignments atomically
    const now = nowIso();
    const idemKey = options.idempotencyKey?.trim() || `pub_${assignment.id}`;
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE assignments SET status = 'published', publish_idempotency_key = ?, published_at = ?, updated_at = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(idemKey, now, now, assignment.id);

      const insertItem = this.db.prepare(
        `INSERT INTO assignment_items (
          id, assignment_id, sort_order, score, source_question_id, source_question_version,
          question_snapshot_json, answer_snapshot_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      resolvedQuestions.forEach(({ draft, question }, idx) => {
        insertItem.run(
          makeId('ai'),
          assignment.id,
          draft.sortOrder ?? idx,
          draft.score > 0 ? draft.score : 10,
          question.id,
          question.version,
          JSON.stringify({
            questionType: question.questionType,
            stem: question.stem,
            options: question.options,
            knowledgePoints: question.knowledgePoints,
            attachments: question.attachments,
          }),
          JSON.stringify({
            answer: question.answer,
            explanation: question.explanation,
          }),
        );
      });

      const insertSa = this.db.prepare(
        `INSERT OR IGNORE INTO student_assignments (
          id, assignment_id, student_id, status, due_at_override, latest_submission_id,
          final_score, published_at, updated_at
        ) VALUES (?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)`,
      );
      const insertNotif = this.db.prepare(
        `INSERT INTO notifications (id, school_id, recipient_id, type, title, ref_type, ref_id, is_read, created_at)
         VALUES (?, ?, ?, 'assignment_published', ?, 'student_assignment', ?, 0, ?)`,
      );

      for (const studentId of targetStudentIds) {
        const saId = makeId('sa');
        const info = insertSa.run(saId, assignment.id, studentId, now, now);
        if (info.changes > 0) {
          insertNotif.run(
            makeId('ntf'),
            principal.schoolId,
            studentId,
            `收到新作业：${assignment.title}`,
            saId,
            now,
          );
        }
      }
    })();

    this.authStore.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'assignment.publish',
      targetType: 'assignment',
      targetId: assignment.id,
      result: 'success',
      detail: { studentCount: targetStudentIds.length, questionCount: resolvedQuestions.length },
    });

    return {
      assignment: this.getRawAssignmentById(assignment.id)!,
      studentAssignments: this.listStudentAssignmentsForAssignment(assignment.id),
      items: this.listAssignmentItems(assignment.id),
    };
  }

  recallAssignment(principal: AuthPrincipal, assignmentId: string, reason: string): AssignmentRecord {
    const assignment = this.getRawAssignmentById(assignmentId);
    const isAdminOverride = Boolean(
      assignment &&
        assignment.schoolId === principal.schoolId &&
        assignment.teacherId !== principal.userId &&
        hasScope(principal, 'assignment:manage:all'),
    );
    if (!assignment || assignment.schoolId !== principal.schoolId || (assignment.teacherId !== principal.userId && !isAdminOverride)) {
      throw new TeachingError(404, '作业不存在或无权撤回');
    }
    if (!reason.trim()) throw new TeachingError(400, '撤回作业必须填写原因');
    const now = nowIso();
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE assignments SET status = 'recalled', recall_reason = ?, updated_at = ? WHERE id = ?`)
        .run(reason.trim(), now, assignmentId);
      // Only stop unsubmitted students; submitted/graded records are preserved
      this.db
        .prepare(
          `UPDATE student_assignments SET status = 'recalled', updated_at = ?
           WHERE assignment_id = ? AND status IN ('pending', 'expired')`,
        )
        .run(now, assignmentId);
      const recipients = this.listStudentAssignmentsForAssignment(assignmentId);
      const insertNotif = this.db.prepare(
        `INSERT INTO notifications (id, school_id, recipient_id, type, title, ref_type, ref_id, is_read, created_at)
         VALUES (?, ?, ?, 'assignment_recalled', ?, 'student_assignment', ?, 0, ?)`,
      );
      for (const sa of recipients) {
        insertNotif.run(
          makeId('ntf'),
          principal.schoolId,
          sa.studentId,
          `作业已撤回：${assignment.title}（${reason.trim()}）`,
          sa.id,
          now,
        );
      }
    })();
    this.authStore.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'assignment.recall',
      targetType: 'assignment',
      targetId: assignmentId,
      result: 'success',
      detail: { reason: reason.trim() },
    });
    return this.getRawAssignmentById(assignmentId)!;
  }

  extendAssignmentDeadline(
    principal: AuthPrincipal,
    assignmentId: string,
    newDueAt: string,
    studentId?: string,
  ): AssignmentRecord {
    const assignment = this.getRawAssignmentById(assignmentId);
    if (!assignment || assignment.schoolId !== principal.schoolId || assignment.teacherId !== principal.userId) {
      throw new TeachingError(404, '作业不存在或无权操作');
    }
    const now = nowIso();
    if (studentId) {
      this.db
        .prepare(
          `UPDATE student_assignments SET due_at_override = ?, status = CASE WHEN status = 'expired' THEN 'pending' ELSE status END, updated_at = ?
           WHERE assignment_id = ? AND student_id = ?`,
        )
        .run(newDueAt, now, assignmentId, studentId);
    } else {
      this.db.prepare(`UPDATE assignments SET due_at = ?, updated_at = ? WHERE id = ?`).run(newDueAt, now, assignmentId);
      this.db
        .prepare(
          `UPDATE student_assignments SET status = 'pending', updated_at = ?
           WHERE assignment_id = ? AND status = 'expired'`,
        )
        .run(now, assignmentId);
    }
    return this.getRawAssignmentById(assignmentId)!;
  }

  /**
   * Called when an admin revokes a teacher-student link (A09):
   * unsubmitted student assignments turn recalled; already submitted/graded records stay intact.
   */
  handleTeachingLinkRevoked(schoolId: string, teacherId: string, studentId: string, subjectId: string): number {
    const now = nowIso();
    const info = this.db
      .prepare(
        `UPDATE student_assignments
         SET status = 'recalled', updated_at = ?
         WHERE student_id = ? AND status IN ('pending', 'expired')
           AND assignment_id IN (
             SELECT id FROM assignments WHERE school_id = ? AND teacher_id = ? AND subject_id = ?
           )`,
      )
      .run(now, studentId, schoolId, teacherId, subjectId);
    return info.changes;
  }

  listTeacherAssignments(principal: AuthPrincipal): AssignmentRecord[] {
    if (!hasScope(principal, 'assignment:manage:own')) {
      throw new TeachingError(403, '无权查看教师作业列表');
    }
    const rows = this.db
      .prepare(`SELECT * FROM assignments WHERE school_id = ? AND teacher_id = ? ORDER BY created_at DESC`)
      .all(principal.schoolId, principal.userId) as Record<string, unknown>[];
    return rows.map((r) => this.mapAssignmentRow(r));
  }

  listAssignmentSubmissionsForTeacher(
    principal: AuthPrincipal,
    assignmentId: string,
  ): {
    assignment: AssignmentRecord;
    items: AssignmentItemSnapshot[];
    records: Array<{
      studentAssignment: StudentAssignmentRecord;
      studentName: string;
      submissions: AssignmentSubmissionRecord[];
    }>;
  } {
    const assignment = this.getRawAssignmentById(assignmentId);
    const isAdminViewer = Boolean(
      assignment &&
        assignment.schoolId === principal.schoolId &&
        assignment.teacherId !== principal.userId &&
        hasScope(principal, 'assignment:manage:all'),
    );
    if (!assignment || assignment.schoolId !== principal.schoolId || (assignment.teacherId !== principal.userId && !isAdminViewer)) {
      throw new TeachingError(403, '仅发布老师或管理员可查看本作业的提交与批改记录');
    }
    const items = this.listAssignmentItems(assignment.id);
    const sas = this.listStudentAssignmentsForAssignment(assignment.id);
    const records = sas.map((sa) => {
      const user = this.authStore.getUserById(sa.studentId);
      return {
        studentAssignment: sa,
        studentName: user?.displayName ?? sa.studentId,
        submissions: this.listSubmissionsForStudentAssignment(sa.id),
      };
    });
    return { assignment, items, records };
  }

  // ---------------- Student Assignment Operations ----------------

  listStudentAssignments(principal: AuthPrincipal): Array<{
    studentAssignment: StudentAssignmentRecord;
    title: string;
    subjectId: string;
    teacherId: string;
    dueAt: string | null;
    answerReleasePolicy: AnswerReleasePolicy;
    recallReason: string | null;
  }> {
    if (!hasScope(principal, 'assignment:take:assigned')) {
      throw new TeachingError(403, '无权查看学生作业');
    }
    const rows = this.db
      .prepare(
        `SELECT sa.*, a.title, a.subject_id, a.teacher_id, a.due_at, a.answer_release_policy, a.recall_reason
         FROM student_assignments sa
         JOIN assignments a ON a.id = sa.assignment_id
         WHERE a.school_id = ? AND sa.student_id = ?
         ORDER BY sa.published_at DESC`,
      )
      .all(principal.schoolId, principal.userId) as Record<string, unknown>[];

    return rows.map((r) => ({
      studentAssignment: this.mapStudentAssignmentRow(r),
      title: String(r.title),
      subjectId: String(r.subject_id),
      teacherId: String(r.teacher_id),
      dueAt: (r.due_at_override as string | null) ?? (r.due_at as string | null),
      answerReleasePolicy: r.answer_release_policy as AnswerReleasePolicy,
      recallReason: (r.recall_reason as string | null) ?? null,
    }));
  }

  getStudentAssignmentDetail(
    principal: AuthPrincipal,
    studentAssignmentId: string,
  ): {
    studentAssignment: StudentAssignmentRecord;
    assignment: Pick<
      AssignmentRecord,
      'id' | 'title' | 'subjectId' | 'teacherId' | 'instructions' | 'dueAt' | 'answerReleasePolicy' | 'recallReason'
    >;
    answersVisible: boolean;
    items: Array<Omit<AssignmentItemSnapshot, 'answer' | 'explanation'> & { answer?: string; explanation?: string }>;
    submissions: AssignmentSubmissionRecord[];
  } {
    const sa = this.getRawStudentAssignmentById(studentAssignmentId);
    if (!sa) throw new TeachingError(404, '作业记录不存在');
    if (sa.studentId !== principal.userId) {
      throw new TeachingError(403, '无权查看他人的作业记录');
    }
    const assignment = this.getRawAssignmentById(sa.assignmentId)!;
    if (assignment.schoolId !== principal.schoolId) {
      throw new TeachingError(403, '无权跨校区访问');
    }
    const effectiveDueAt = sa.dueAtOverride ?? assignment.dueAt;
    const answersVisible =
      assignment.answerReleasePolicy === 'after_grade'
        ? sa.status === 'graded'
        : effectiveDueAt !== null && Date.now() >= Date.parse(effectiveDueAt);

    const rawItems = this.listAssignmentItems(assignment.id);
    const items = rawItems.map((item) => {
      if (answersVisible) return item;
      const { answer: _a, explanation: _e, ...redacted } = item;
      return redacted;
    });

    return {
      studentAssignment: sa,
      assignment: {
        id: assignment.id,
        title: assignment.title,
        subjectId: assignment.subjectId,
        teacherId: assignment.teacherId,
        instructions: assignment.instructions,
        dueAt: effectiveDueAt,
        answerReleasePolicy: assignment.answerReleasePolicy,
        recallReason: assignment.recallReason,
      },
      answersVisible,
      items,
      submissions: this.listSubmissionsForStudentAssignment(sa.id),
    };
  }

  saveOrSubmitStudentAssignment(
    principal: AuthPrincipal,
    studentAssignmentId: string,
    input: {
      submit: boolean;
      answers: ReadonlyArray<{ assignmentItemId: string; answerText: string; attachments?: readonly string[] }>;
    },
  ): AssignmentSubmissionRecord {
    const sa = this.getRawStudentAssignmentById(studentAssignmentId);
    if (!sa) throw new TeachingError(404, '作业记录不存在');
    if (sa.studentId !== principal.userId) {
      throw new TeachingError(403, '无权提交他人的作业');
    }
    const assignment = this.getRawAssignmentById(sa.assignmentId)!;
    if (sa.status === 'recalled' || assignment.status === 'recalled') {
      throw new TeachingError(400, '该作业已撤回，无法继续作答');
    }
    if (sa.status === 'submitted' || sa.status === 'graded') {
      throw new TeachingError(400, '本次作业已提交并锁定，如需重做请联系老师退回');
    }
    const effectiveDueAt = sa.dueAtOverride ?? assignment.dueAt;
    if (input.submit && effectiveDueAt && Date.now() > Date.parse(effectiveDueAt)) {
      this.db
        .prepare(`UPDATE student_assignments SET status = 'expired', updated_at = ? WHERE id = ?`)
        .run(nowIso(), sa.id);
      throw new TeachingError(400, '作业已截止，请联系老师延长截止时间后再提交');
    }

    const items = this.listAssignmentItems(assignment.id);
    const itemMap = new Map(items.map((i) => [i.id, i]));
    const now = nowIso();

    const submissionId = this.db.transaction(() => {
      // Find existing draft submission or create next attempt_no
      const existingDraft = this.db
        .prepare(
          `SELECT id FROM assignment_submissions
           WHERE student_assignment_id = ? AND status = 'draft'
           ORDER BY attempt_no DESC LIMIT 1`,
        )
        .get(sa.id) as { id: string } | undefined;

      let subId = existingDraft?.id;
      if (!subId) {
        const maxAttempt = (
          this.db
            .prepare(`SELECT COALESCE(MAX(attempt_no), 0) AS mx FROM assignment_submissions WHERE student_assignment_id = ?`)
            .get(sa.id) as { mx: number }
        ).mx;
        subId = makeId('sub');
        this.db
          .prepare(
            `INSERT INTO assignment_submissions (
              id, student_assignment_id, attempt_no, status, submitted_at, graded_at,
              graded_by, total_score, teacher_comment, created_at, updated_at
            ) VALUES (?, ?, ?, 'draft', NULL, NULL, NULL, NULL, '', ?, ?)`,
          )
          .run(subId, sa.id, maxAttempt + 1, now, now);
      }

      const upsertAns = this.db.prepare(
        `INSERT INTO submission_answers (
          id, submission_id, assignment_item_id, answer_text, attachments_json,
          auto_score, final_score, is_correct, teacher_feedback, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)
        ON CONFLICT(submission_id, assignment_item_id) DO UPDATE SET
          answer_text = excluded.answer_text,
          attachments_json = excluded.attachments_json,
          auto_score = excluded.auto_score,
          final_score = excluded.final_score,
          is_correct = excluded.is_correct,
          updated_at = excluded.updated_at`,
      );

      for (const ans of input.answers) {
        const item = itemMap.get(ans.assignmentItemId);
        if (!item) continue;
        const auto = input.submit
          ? autoGradeObjective(item.questionType, item.answer, ans.answerText, item.score)
          : { autoScore: null, isCorrect: null };
        upsertAns.run(
          makeId('ans'),
          subId,
          ans.assignmentItemId,
          ans.answerText ?? '',
          JSON.stringify(ans.attachments ?? []),
          auto.autoScore,
          auto.autoScore,
          auto.isCorrect === null ? null : auto.isCorrect ? 1 : 0,
          now,
        );
      }

      if (input.submit) {
        this.db
          .prepare(`UPDATE assignment_submissions SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ?`)
          .run(now, now, subId);
        this.db
          .prepare(`UPDATE student_assignments SET status = 'submitted', latest_submission_id = ?, updated_at = ? WHERE id = ?`)
          .run(subId, now, sa.id);
      } else {
        this.db
          .prepare(`UPDATE student_assignments SET latest_submission_id = ?, updated_at = ? WHERE id = ?`)
          .run(subId, now, sa.id);
      }
      return subId;
    })();

    return this.getSubmissionById(submissionId)!;
  }

  /**
   * Grade or re-grade a student submission (A05).
   * Records grading revisions and automatically synchronizes student mistake sources.
   */
  gradeSubmission(
    principal: AuthPrincipal,
    submissionId: string,
    input: {
      teacherComment?: string;
      grades: ReadonlyArray<{ assignmentItemId: string; score: number; teacherFeedback?: string; reason?: string }>;
    },
  ): AssignmentSubmissionRecord {
    if (!hasScope(principal, 'assignment:grade:own')) {
      throw new TeachingError(403, '无权批改作业');
    }
    const submission = this.getSubmissionById(submissionId);
    if (!submission) throw new TeachingError(404, '提交记录不存在');
    const sa = this.getRawStudentAssignmentById(submission.studentAssignmentId)!;
    const assignment = this.getRawAssignmentById(sa.assignmentId)!;
    if (assignment.teacherId !== principal.userId || assignment.schoolId !== principal.schoolId) {
      throw new TeachingError(403, '仅发布老师可批改本作业');
    }
    if (submission.status === 'draft') {
      throw new TeachingError(400, '学生尚未提交，无法批改');
    }

    const items = this.listAssignmentItems(assignment.id);
    const itemMap = new Map(items.map((i) => [i.id, i]));
    const now = nowIso();

    this.db.transaction(() => {
      for (const g of input.grades) {
        const item = itemMap.get(g.assignmentItemId);
        if (!item) continue;
        const clampedScore = Math.max(0, Math.min(item.score, g.score));
        const isCorrect = clampedScore >= item.score ? 1 : 0;

        let existingAns = this.db
          .prepare(`SELECT id, final_score FROM submission_answers WHERE submission_id = ? AND assignment_item_id = ?`)
          .get(submission.id, item.id) as { id: string; final_score: number | null } | undefined;

        if (!existingAns) {
          const newAnsId = makeId('ans');
          this.db
            .prepare(
              `INSERT INTO submission_answers (
                id, submission_id, assignment_item_id, answer_text, attachments_json,
                auto_score, final_score, is_correct, teacher_feedback, updated_at
              ) VALUES (?, ?, ?, '', '[]', NULL, ?, ?, ?, ?)`,
            )
            .run(newAnsId, submission.id, item.id, clampedScore, isCorrect, (g.teacherFeedback ?? '').trim(), now);
          existingAns = { id: newAnsId, final_score: null };
        } else {
          if (submission.status === 'graded' && existingAns.final_score !== clampedScore) {
            this.db
              .prepare(
                `INSERT INTO grading_revisions (id, submission_answer_id, operator_id, old_score, new_score, reason, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(makeId('grev'), existingAns.id, principal.userId, existingAns.final_score, clampedScore, g.reason ?? '评分更正', now);
          }
          this.db
            .prepare(
              `UPDATE submission_answers SET final_score = ?, is_correct = ?, teacher_feedback = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(clampedScore, isCorrect, (g.teacherFeedback ?? '').trim(), now, existingAns.id);
        }
      }

      const allAnswers = this.listAnswersForSubmission(submission.id);
      const totalScore = allAnswers.reduce((acc, a) => acc + (a.finalScore ?? a.autoScore ?? 0), 0);

      this.db
        .prepare(
          `UPDATE assignment_submissions
           SET status = 'graded', graded_at = ?, graded_by = ?, total_score = ?, teacher_comment = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, principal.userId, totalScore, (input.teacherComment ?? submission.teacherComment).trim(), now, submission.id);

      this.db
        .prepare(
          `UPDATE student_assignments SET status = 'graded', final_score = ?, latest_submission_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(totalScore, submission.id, now, sa.id);

      // Sync automatic mistake collection (A05)
      this.syncMistakesForSubmissionTx(assignment, sa, submission.id, itemMap);
    })();

    return this.getSubmissionById(submission.id)!;
  }

  returnSubmissionForRedo(principal: AuthPrincipal, submissionId: string, comment: string): AssignmentSubmissionRecord {
    const submission = this.getSubmissionById(submissionId);
    if (!submission) throw new TeachingError(404, '提交记录不存在');
    const sa = this.getRawStudentAssignmentById(submission.studentAssignmentId)!;
    const assignment = this.getRawAssignmentById(sa.assignmentId)!;
    if (assignment.teacherId !== principal.userId || assignment.schoolId !== principal.schoolId) {
      throw new TeachingError(403, '仅发布老师可退回重做');
    }
    const now = nowIso();
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE assignment_submissions SET status = 'returned', teacher_comment = ?, updated_at = ? WHERE id = ?`)
        .run(comment.trim(), now, submission.id);
      this.db
        .prepare(`UPDATE student_assignments SET status = 'pending', updated_at = ? WHERE id = ?`)
        .run(now, sa.id);
    })();
    return this.getSubmissionById(submission.id)!;
  }

  /**
   * Automatic mistake collection & re-grade reconciliation (A05):
   * - Unique per `(student_id, submission_answer_id)` so retries/re-grades never duplicate.
   * - If re-graded to full score, deactivates source (`is_active = 0`) while preserving student correction notes.
   * - If student previously hid that mistake card, retry does NOT unhide it.
   */
  private syncMistakesForSubmissionTx(
    assignment: AssignmentRecord,
    sa: StudentAssignmentRecord,
    submissionId: string,
    itemMap: Map<string, AssignmentItemSnapshot>,
  ): void {
    const answers = this.listAnswersForSubmission(submissionId);
    const now = nowIso();

    for (const ans of answers) {
      const item = itemMap.get(ans.assignmentItemId);
      if (!item) continue;
      const score = ans.finalScore ?? ans.autoScore ?? 0;
      const isWrong = score < item.score;

      const existingSource = this.db
        .prepare(`SELECT id, mistake_id FROM mistake_sources WHERE student_id = ? AND submission_answer_id = ?`)
        .get(sa.studentId, ans.id) as { id: string; mistake_id: string } | undefined;

      if (isWrong) {
        if (existingSource) {
          this.db
            .prepare(
              `UPDATE mistake_sources SET score = ?, teacher_feedback = ?, is_active = 1 WHERE id = ?`,
            )
            .run(score, ans.teacherFeedback, existingSource.id);
        } else {
          // Check if student already has an unhidden mistake card for the same sourceQuestionId
          let mistakeRow = this.db
            .prepare(
              `SELECT id FROM student_mistakes
               WHERE school_id = ? AND student_id = ? AND source_question_id = ? AND is_hidden = 0
               LIMIT 1`,
            )
            .get(assignment.schoolId, sa.studentId, item.sourceQuestionId) as { id: string } | undefined;

          if (!mistakeRow) {
            const newMistakeId = makeId('mst');
            this.db
              .prepare(
                `INSERT INTO student_mistakes (
                  id, school_id, student_id, subject_id, origin_type, question_type,
                  stem, options_json, reference_answer, student_answer, explanation,
                  knowledge_points_json, attachments_json, error_reason_type, error_reason_note,
                  correction_content, correction_images_json, mastery_status, is_hidden,
                  source_question_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'assignment_auto', ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', '[]', 'pending_correction', 0, ?, ?, ?)`,
              )
              .run(
                newMistakeId,
                assignment.schoolId,
                sa.studentId,
                assignment.subjectId,
                item.questionType,
                item.stem,
                JSON.stringify(item.options),
                item.answer,
                ans.answerText,
                item.explanation,
                JSON.stringify(item.knowledgePoints),
                JSON.stringify(item.attachments),
                item.sourceQuestionId,
                now,
                now,
              );
            mistakeRow = { id: newMistakeId };
          } else {
            this.db
              .prepare(`UPDATE student_mistakes SET student_answer = ?, mastery_status = 'pending_correction', updated_at = ? WHERE id = ?`)
              .run(ans.answerText, now, mistakeRow.id);
          }

          this.db
            .prepare(
              `INSERT INTO mistake_sources (
                id, mistake_id, student_id, submission_answer_id, assignment_id, assignment_title,
                question_stem, student_answer, teacher_feedback, score, max_score, is_active, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            )
            .run(
              makeId('msrc'),
              mistakeRow.id,
              sa.studentId,
              ans.id,
              assignment.id,
              assignment.title,
              item.stem,
              ans.answerText,
              ans.teacherFeedback,
              score,
              item.score,
              now,
            );
        }
      } else if (existingSource) {
        // Re-graded to correct: deactivate this source, keep student's own correction notes untouched!
        this.db
          .prepare(`UPDATE mistake_sources SET score = ?, teacher_feedback = ?, is_active = 0 WHERE id = ?`)
          .run(score, ans.teacherFeedback, existingSource.id);
      }
    }
  }

  // =========================================================================
  // 3. STUDENT MISTAKE BOOK, CORRECTIONS & SELF-AUTHORED QUESTIONS
  // =========================================================================

  listStudentMistakes(
    principal: AuthPrincipal,
    filter: { subjectId?: string; masteryStatus?: MasteryStatus; originType?: MistakeOriginType; includeHidden?: boolean } = {},
  ): StudentMistakeRecord[] {
    if (!hasScope(principal, 'mistake:manage:own')) {
      throw new TeachingError(403, '仅学生本人可访问个人错题本');
    }
    const clauses = ['school_id = ?', 'student_id = ?'];
    const params: unknown[] = [principal.schoolId, principal.userId];
    if (!filter.includeHidden) clauses.push('is_hidden = 0');
    if (filter.subjectId) {
      clauses.push('subject_id = ?');
      params.push(filter.subjectId);
    }
    if (filter.masteryStatus) {
      clauses.push('mastery_status = ?');
      params.push(filter.masteryStatus);
    }
    if (filter.originType) {
      clauses.push('origin_type = ?');
      params.push(filter.originType);
    }
    const rows = this.db
      .prepare(`SELECT * FROM student_mistakes WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`)
      .all(...params) as Record<string, unknown>[];

    const records = rows.map((r) => this.mapMistakeRow(r));
    // When filtering pending_correction, hide assignment_auto cards whose sources are all deactivated (re-graded correct)
    // unless the student has written their own correction/error notes.
    if (filter.masteryStatus === 'pending_correction') {
      return records.filter((m) => {
        if (m.originType !== 'assignment_auto') return true;
        const hasActiveSource = m.sources.some((s) => s.isActive);
        return hasActiveSource;
      });
    }
    return records;
  }

  createStudentMistake(
    principal: AuthPrincipal,
    input: {
      subjectId: string;
      originType: 'manual_record' | 'student_authored' | 'ai_variant';
      questionType?: QuestionType;
      stem: string;
      options?: readonly string[];
      referenceAnswer?: string;
      studentAnswer?: string;
      explanation?: string;
      knowledgePoints?: readonly string[];
      attachments?: readonly string[];
      errorReasonType?: ErrorReasonType | null;
      errorReasonNote?: string;
      correctionContent?: string;
    },
  ): StudentMistakeRecord {
    const requiredScope = input.originType === 'student_authored' ? 'mistake:author:own' : 'mistake:manage:own';
    if (!hasScope(principal, requiredScope)) {
      throw new TeachingError(403, '缺少录入个人错题或自主编题的权限');
    }
    if (!input.subjectId.trim() || !input.stem.trim()) {
      throw new TeachingError(400, '科目与题干不能为空');
    }
    const id = makeId('mst');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO student_mistakes (
          id, school_id, student_id, subject_id, origin_type, question_type,
          stem, options_json, reference_answer, student_answer, explanation,
          knowledge_points_json, attachments_json, error_reason_type, error_reason_note,
          correction_content, correction_images_json, mastery_status, is_hidden,
          source_question_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'pending_correction', 0, NULL, ?, ?)`,
      )
      .run(
        id,
        principal.schoolId,
        principal.userId,
        input.subjectId.trim(),
        input.originType,
        input.questionType ?? 'subjective',
        input.stem.trim(),
        JSON.stringify(input.options ?? []),
        (input.referenceAnswer ?? '').trim(),
        (input.studentAnswer ?? '').trim(),
        (input.explanation ?? '').trim(),
        JSON.stringify(input.knowledgePoints ?? []),
        JSON.stringify(input.attachments ?? []),
        input.errorReasonType ?? null,
        (input.errorReasonNote ?? '').trim(),
        (input.correctionContent ?? '').trim(),
        now,
        now,
      );
    return this.getRawMistakeById(id)!;
  }

  updateStudentMistake(
    principal: AuthPrincipal,
    mistakeId: string,
    patch: {
      errorReasonType?: ErrorReasonType | null;
      errorReasonNote?: string;
      correctionContent?: string;
      correctionImages?: readonly string[];
      masteryStatus?: MasteryStatus;
      referenceAnswer?: string;
      explanation?: string;
    },
  ): StudentMistakeRecord {
    const existing = this.getRawMistakeById(mistakeId);
    if (!existing || existing.schoolId !== principal.schoolId || existing.studentId !== principal.userId) {
      throw new TeachingError(403, '仅学生本人可修改自己的错题与订正记录');
    }
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE student_mistakes SET
          error_reason_type = ?, error_reason_note = ?, correction_content = ?,
          correction_images_json = ?, mastery_status = ?, reference_answer = ?,
          explanation = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.errorReasonType !== undefined ? patch.errorReasonType : existing.errorReasonType,
        patch.errorReasonNote !== undefined ? patch.errorReasonNote.trim() : existing.errorReasonNote,
        patch.correctionContent !== undefined ? patch.correctionContent.trim() : existing.correctionContent,
        JSON.stringify(patch.correctionImages ?? existing.correctionImages),
        patch.masteryStatus ?? existing.masteryStatus,
        patch.referenceAnswer !== undefined ? patch.referenceAnswer.trim() : existing.referenceAnswer,
        patch.explanation !== undefined ? patch.explanation.trim() : existing.explanation,
        now,
        mistakeId,
      );
    return this.getRawMistakeById(mistakeId)!;
  }

  hideStudentMistake(principal: AuthPrincipal, mistakeId: string): boolean {
    const existing = this.getRawMistakeById(mistakeId);
    if (!existing || existing.schoolId !== principal.schoolId || existing.studentId !== principal.userId) {
      throw new TeachingError(403, '无权操作该错题');
    }
    const info = this.db
      .prepare(`UPDATE student_mistakes SET is_hidden = 1, updated_at = ? WHERE id = ?`)
      .run(nowIso(), mistakeId);
    return info.changes > 0;
  }

  // =========================================================================
  // 4. STUDENT DIRECTED SNAPSHOT SHARES & TEACHER FEEDBACK (A06, A07, A08, A09)
  // =========================================================================

  createStudentShare(
    principal: AuthPrincipal,
    input: {
      teacherId: string;
      subjectId: string;
      mistakeIds?: readonly string[];
      learningRecords?: readonly Record<string, unknown>[];
      note?: string;
    },
  ): StudentShareRecord {
    if (!hasScope(principal, 'mistake:share:teacher')) {
      throw new TeachingError(403, '缺少向老师定向分享的权限');
    }
    const teacherId = input.teacherId?.trim();
    const subjectId = input.subjectId?.trim();
    if (!teacherId || !subjectId) {
      throw new TeachingError(400, '请选择学科和收件老师');
    }

    // Hard privacy boundary (A08): recipient MUST be an active teacher with feedback:read:shared, NEVER a student!
    const targetPrincipal = this.authStore.resolvePrincipal(teacherId);
    if (!targetPrincipal || targetPrincipal.schoolId !== principal.schoolId || targetPrincipal.status !== 'active') {
      throw new TeachingError(404, '目标老师不存在或已停用');
    }
    if (!hasScope(targetPrincipal, 'feedback:read:shared')) {
      throw new TeachingError(403, '禁止向学生或无教学反馈权限的账号分享错题与学习记录');
    }
    if (
      !this.authStore.hasActiveTeachingLink({
        schoolId: principal.schoolId,
        subjectId,
        teacherId,
        studentId: principal.userId,
      })
    ) {
      throw new TeachingError(403, '仅可向该科目下与你存在有效教学关系的指定老师分享');
    }

    const mistakeIds = [...new Set(input.mistakeIds ?? [])];
    const selectedMistakes: Record<string, unknown>[] = [];
    const attachments = new Set<string>();
    for (const mid of mistakeIds) {
      const m = this.getRawMistakeById(mid);
      if (!m || m.studentId !== principal.userId || m.schoolId !== principal.schoolId) {
        throw new TeachingError(403, '只能分享属于本人的错题记录');
      }
      selectedMistakes.push({
        id: m.id,
        subjectId: m.subjectId,
        originType: m.originType,
        stem: m.stem,
        studentAnswer: m.studentAnswer,
        errorReasonType: m.errorReasonType,
        errorReasonNote: m.errorReasonNote,
        correctionContent: m.correctionContent,
        masteryStatus: m.masteryStatus,
        attachments: m.attachments,
        correctionImages: m.correctionImages,
      });
      for (const a of m.attachments) attachments.add(a);
      for (const a of m.correctionImages) attachments.add(a);
    }

    const learningRecords = input.learningRecords ?? [];
    if (selectedMistakes.length === 0 && learningRecords.length === 0) {
      throw new TeachingError(400, '请至少勾选一条错题或学习记录');
    }

    const id = makeId('sshr');
    const now = nowIso();
    const snapshot = { mistakes: selectedMistakes, learningRecords };

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO student_shares (
            id, school_id, student_id, teacher_id, subject_id, note, snapshot_json,
            attachments_json, status, created_at, revoked_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL)`,
        )
        .run(
          id,
          principal.schoolId,
          principal.userId,
          teacherId,
          subjectId,
          (input.note ?? '').trim(),
          JSON.stringify(snapshot),
          JSON.stringify([...attachments]),
          now,
        );
      this.db
        .prepare(
          `INSERT INTO notifications (id, school_id, recipient_id, type, title, ref_type, ref_id, is_read, created_at)
           VALUES (?, ?, ?, 'student_share', ?, 'student_share', ?, 0, ?)`,
        )
        .run(
          makeId('ntf'),
          principal.schoolId,
          teacherId,
          `${principal.displayName} 向你分享了学习反馈`,
          id,
          now,
        );
    })();

    this.authStore.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'student.share.create',
      targetType: 'student_share',
      targetId: id,
      result: 'success',
      detail: { teacherId, subjectId, mistakeCount: selectedMistakes.length, learningRecordCount: learningRecords.length },
    });

    return this.getRawStudentShareById(id)!;
  }

  revokeStudentShare(principal: AuthPrincipal, shareId: string): StudentShareRecord {
    const share = this.getRawStudentShareById(shareId);
    if (!share || share.schoolId !== principal.schoolId || share.studentId !== principal.userId) {
      throw new TeachingError(403, '仅分享发起学生本人可撤回');
    }
    const now = nowIso();
    this.db
      .prepare(`UPDATE student_shares SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'`)
      .run(now, shareId);
    this.authStore.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'student.share.revoke',
      targetType: 'student_share',
      targetId: shareId,
      result: 'success',
    });
    return this.getRawStudentShareById(shareId)!;
  }

  listStudentOwnShares(principal: AuthPrincipal): StudentShareRecord[] {
    if (!hasScope(principal, 'mistake:share:teacher')) {
      throw new TeachingError(403, '无权查看学生分享历史');
    }
    const rows = this.db
      .prepare(`SELECT * FROM student_shares WHERE school_id = ? AND student_id = ? ORDER BY created_at DESC`)
      .all(principal.schoolId, principal.userId) as Record<string, unknown>[];
    return rows.map((r) => this.mapStudentShareRow(r));
  }

  listTeacherReceivedShares(principal: AuthPrincipal): StudentShareRecord[] {
    if (!hasScope(principal, 'feedback:read:shared')) {
      throw new TeachingError(403, '无权查看学生反馈');
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM student_shares
         WHERE school_id = ? AND teacher_id = ? AND status = 'active'
         ORDER BY created_at DESC`,
      )
      .all(principal.schoolId, principal.userId) as Record<string, unknown>[];
    // Real-time check: hide shares whose teaching link has been revoked (A09)
    return rows
      .map((r) => this.mapStudentShareRow(r))
      .filter((s) =>
        this.authStore.hasActiveTeachingLink({
          schoolId: principal.schoolId,
          subjectId: s.subjectId,
          teacherId: principal.userId,
          studentId: s.studentId,
        }),
      );
  }

  getStudentShareDetail(
    principal: AuthPrincipal,
    shareId: string,
  ): { share: StudentShareRecord; comments: ShareCommentRecord[] } {
    const share = this.getRawStudentShareById(shareId);
    if (!share || share.schoolId !== principal.schoolId) {
      throw new TeachingError(404, '分享记录不存在');
    }
    // Student owner can always view own share history even after revoking (A07)
    if (share.studentId === principal.userId) {
      return { share, comments: this.listCommentsForShare(share.id) };
    }
    // Recipient teacher: must be active share AND active teaching link (A06, A07, A09)
    if (share.teacherId === principal.userId && hasScope(principal, 'feedback:read:shared')) {
      if (share.status !== 'active') {
        throw new TeachingError(403, '该分享已被学生撤回，无法继续查看');
      }
      const activeLink = this.authStore.hasActiveTeachingLink({
        schoolId: principal.schoolId,
        subjectId: share.subjectId,
        teacherId: principal.userId,
        studentId: share.studentId,
      });
      if (!activeLink) {
        throw new TeachingError(403, '师生教学关系已解除，无法继续查看该科目的个人分享');
      }
      return { share, comments: this.listCommentsForShare(share.id) };
    }
    // Campus Admin governance: allowed to inspect student-teacher feedback communication with audit trail
    if (hasScope(principal, 'feedback:read:all')) {
      this.authStore.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.feedback.view',
        targetType: 'student_share',
        targetId: share.id,
        result: 'success',
        detail: { studentId: share.studentId, teacherId: share.teacherId, subjectId: share.subjectId },
      });
      return { share, comments: this.listCommentsForShare(share.id) };
    }
    throw new TeachingError(403, '无权查看该定向分享记录');
  }

  addShareComment(principal: AuthPrincipal, shareId: string, content: string): ShareCommentRecord {
    const detail = this.getStudentShareDetail(principal, shareId);
    if (detail.share.status !== 'active') {
      throw new TeachingError(403, '分享已撤回，无法留言');
    }
    if (!content.trim()) throw new TeachingError(400, '留言内容不能为空');
    const id = makeId('scmt');
    const now = nowIso();
    this.db
      .prepare(`INSERT INTO share_comments (id, share_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, shareId, principal.userId, content.trim(), now);
    const recipientId = principal.userId === detail.share.teacherId ? detail.share.studentId : detail.share.teacherId;
    this.db
      .prepare(
        `INSERT INTO notifications (id, school_id, recipient_id, type, title, ref_type, ref_id, is_read, created_at)
         VALUES (?, ?, ?, 'share_comment', ?, 'student_share', ?, 0, ?)`,
      )
      .run(makeId('ntf'), principal.schoolId, recipientId, `${principal.displayName} 回复了学习反馈`, shareId, now);
    return { id, shareId, authorId: principal.userId, content: content.trim(), createdAt: now };
  }

  // =========================================================================
  // 5. NOTIFICATIONS
  // =========================================================================

  listNotifications(principal: AuthPrincipal, limit = 50): NotificationRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM notifications WHERE school_id = ? AND recipient_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(principal.schoolId, principal.userId, Math.max(1, Math.min(200, limit))) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      schoolId: String(r.school_id),
      recipientId: String(r.recipient_id),
      type: String(r.type),
      title: String(r.title),
      refType: String(r.ref_type),
      refId: String(r.ref_id),
      isRead: Number(r.is_read) === 1,
      createdAt: String(r.created_at),
    }));
  }

  markNotificationRead(principal: AuthPrincipal, notificationId: string): boolean {
    const info = this.db
      .prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_id = ?`)
      .run(notificationId, principal.userId);
    return info.changes > 0;
  }

  // =========================================================================
  // 6. MULTI-TENANT RESOURCE OWNERSHIP & LIVE ACL HELPERS
  // =========================================================================

  claimResourceOwnership(schoolId: string, entityId: string, entityType: string, ownerId: string): void {
    const cleanId = entityId.trim();
    if (!cleanId) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO resource_owners (school_id, entity_id, entity_type, owner_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(schoolId, cleanId, entityType || 'resource', ownerId, nowIso());
  }

  getResourceOwner(schoolId: string, entityId: string): { entityId: string; entityType: string; ownerId: string } | null {
    const row = this.db
      .prepare(`SELECT entity_id, entity_type, owner_id FROM resource_owners WHERE school_id = ? AND entity_id = ?`)
      .get(schoolId, entityId) as { entity_id: string; entity_type: string; owner_id: string } | undefined;
    if (!row) return null;
    return { entityId: row.entity_id, entityType: row.entity_type, ownerId: row.owner_id };
  }

  getResourceOwnerMap(schoolId: string, entityIds: readonly string[]): Map<string, string> {
    const map = new Map<string, string>();
    const unique = [...new Set(entityIds.filter(Boolean))];
    if (unique.length === 0) return map;
    const chunkSize = 200;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db
        .prepare(`SELECT entity_id, owner_id FROM resource_owners WHERE school_id = ? AND entity_id IN (${placeholders})`)
        .all(schoolId, ...chunk) as Array<{ entity_id: string; owner_id: string }>;
      for (const r of rows) {
        map.set(r.entity_id, r.owner_id);
      }
    }
    return map;
  }

  hasActiveShareAccessById(principal: AuthPrincipal, entityId: string): boolean {
    if (hasScope(principal, 'resource:share:manage:all')) return true;
    const shared = this.listSharedResourcesForUser(principal);
    if (shared.some((s) => s.resourceId === entityId)) return true;
    return Boolean(this.findInheritedFolderShareForExam(principal, entityId));
  }

  // =========================================================================
  // 7. QBANK FOLDERS, PUBLIC DIRECTORIES & DYNAMIC FOLDER SHARE INHERITANCE
  // =========================================================================

  private canManagePublicQbankFolders(principal: AuthPrincipal): boolean {
    return hasScope(principal, 'resource:share:manage:all') || hasScope(principal, 'admin:org:manage');
  }

  private getFolderAncestorIds(schoolId: string, folderId: string): string[] {
    const chain: string[] = [];
    const visited = new Set<string>();
    let currentId: string | null = folderId;
    while (currentId && !visited.has(currentId) && chain.length < 32) {
      visited.add(currentId);
      const row = this.db
        .prepare(`SELECT id, parent_id FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
        .get(currentId, schoolId) as { id: string; parent_id: string | null } | undefined;
      if (!row) break;
      chain.push(row.id);
      currentId = row.parent_id;
    }
    return chain;
  }

  private findInheritedFolderShareForFolder(
    principal: AuthPrincipal,
    folderId: string,
  ): EnrichedResourceShareRecord | null {
    const ancestors = this.getFolderAncestorIds(principal.schoolId, folderId);
    if (ancestors.length === 0) return null;
    const ancestorSet = new Set(ancestors);
    const sharedFolders = this.listSharedResourcesForUser(principal, { resourceType: 'folder' });
    return sharedFolders.find((s) => ancestorSet.has(s.resourceId)) ?? null;
  }

  private findInheritedFolderShareForExam(
    principal: AuthPrincipal,
    examId: string,
  ): EnrichedResourceShareRecord | null {
    const itemRows = this.db
      .prepare(`SELECT folder_id FROM qbank_folder_items WHERE school_id = ? AND exam_id = ? AND folder_id IS NOT NULL`)
      .all(principal.schoolId, examId) as Array<{ folder_id: string }>;
    if (itemRows.length === 0) return null;
    const sharedFolders = this.listSharedResourcesForUser(principal, { resourceType: 'folder' });
    if (sharedFolders.length === 0) return null;
    const sharedByFolderId = new Map(sharedFolders.map((s) => [s.resourceId, s]));
    for (const item of itemRows) {
      const ancestors = this.getFolderAncestorIds(principal.schoolId, item.folder_id);
      for (const ancId of ancestors) {
        const hit = sharedByFolderId.get(ancId);
        if (hit) return hit;
      }
    }
    return null;
  }

  private mapQbankFolderRows(
    schoolId: string,
    rows: readonly Record<string, unknown>[],
    shareCountByFolderId?: Map<string, number>,
  ): QbankFolderRecord[] {
    if (rows.length === 0) return [];
    const usersById = new Map(this.authStore.listUsers(schoolId).map((u) => [u.id, u.displayName]));
    const subjectsById = new Map(this.authStore.listSubjects(schoolId).map((s) => [s.id, s.name]));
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

  listQbankWorkspace(
    principal: AuthPrincipal,
    opts: { examIds?: readonly string[] } = {},
  ): QbankWorkspaceDirectoryPayload {
    const schoolId = principal.schoolId;
    const personalRows = this.db
      .prepare(
        `SELECT * FROM qbank_folders
         WHERE school_id = ? AND scope = 'personal' AND owner_id = ? AND deleted_at IS NULL
         ORDER BY sort_order ASC, name ASC`,
      )
      .all(schoolId, principal.userId) as Record<string, unknown>[];

    const schoolRows = this.db
      .prepare(
        `SELECT * FROM qbank_folders
         WHERE school_id = ? AND scope = 'school' AND deleted_at IS NULL
         ORDER BY sort_order ASC, name ASC`,
      )
      .all(schoolId) as Record<string, unknown>[];

    const subjectRows = this.db
      .prepare(
        `SELECT * FROM qbank_folders
         WHERE school_id = ? AND scope = 'subject' AND deleted_at IS NULL
         ORDER BY sort_order ASC, name ASC`,
      )
      .all(schoolId) as Record<string, unknown>[];

    const myExamShares = this.listMyResourceShares(principal, { resourceType: 'exam' });
    const myFolderShares = this.listMyResourceShares(principal, { resourceType: 'folder' });
    const myShares = [...myExamShares, ...myFolderShares];

    const shareCountByFolderId = new Map<string, number>();
    for (const s of myFolderShares) {
      shareCountByFolderId.set(s.resourceId, (shareCountByFolderId.get(s.resourceId) ?? 0) + 1);
    }

    const itemRows = this.db
      .prepare(`SELECT exam_id, folder_id FROM qbank_folder_items WHERE school_id = ? AND owner_id = ?`)
      .all(schoolId, principal.userId) as Array<{ exam_id: string; folder_id: string | null }>;
    const itemFolderMap: Record<string, string | null> = {};
    for (const row of itemRows) {
      itemFolderMap[row.exam_id] = row.folder_id;
    }

    const requestedExamIds = [...new Set([...(opts.examIds ?? []), ...itemRows.map((r) => r.exam_id)].filter(Boolean))];
    const ownerMap = this.getResourceOwnerMap(schoolId, requestedExamIds);
    const usersById = new Map(this.authStore.listUsers(schoolId).map((u) => [u.id, u.displayName]));
    const ownerNamesByExamId: Record<string, string> = {};
    for (const examId of requestedExamIds) {
      const ownerId = ownerMap.get(examId);
      ownerNamesByExamId[examId] = ownerId ? (usersById.get(ownerId) ?? principal.displayName) : principal.displayName;
    }

    const receivedExamShares = this.listSharedResourcesForUser(principal, { resourceType: 'exam' });
    const receivedFolderShares = this.listSharedResourcesForUser(principal, { resourceType: 'folder' });

    return {
      personalFolders: this.mapQbankFolderRows(schoolId, personalRows, shareCountByFolderId),
      publicSchoolFolders: this.mapQbankFolderRows(schoolId, schoolRows),
      publicSubjectFolders: this.mapQbankFolderRows(schoolId, subjectRows),
      itemFolderMap,
      ownerNamesByExamId,
      myShares,
      receivedExamShares,
      receivedFolderShares,
      canManagePublicFolders: this.canManagePublicQbankFolders(principal),
    };
  }

  createQbankFolder(
    principal: AuthPrincipal,
    input: {
      scope?: QbankFolderScope;
      name: string;
      parentId?: string | null;
      subjectId?: string | null;
    },
  ): QbankFolderRecord {
    const scope: QbankFolderScope = input.scope ?? 'personal';
    if (scope !== 'personal' && !this.canManagePublicQbankFolders(principal)) {
      throw new TeachingError(403, '仅管理员可创建学校或同科公共目录');
    }
    const name = input.name.trim().slice(0, 80);
    if (!name) {
      throw new TeachingError(400, '文件夹名称不能为空');
    }
    const parentId = input.parentId?.trim() || null;
    if (parentId) {
      const parent = this.db
        .prepare(`SELECT id, scope, owner_id FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
        .get(parentId, principal.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
      if (!parent || parent.scope !== scope || (scope === 'personal' && parent.owner_id !== principal.userId)) {
        throw new TeachingError(404, '父级文件夹不存在或无权访问');
      }
    }
    const id = makeId('qfld');
    const now = nowIso();
    const subjectId = scope === 'subject' ? (input.subjectId?.trim() || null) : null;
    this.db
      .prepare(
        `INSERT INTO qbank_folders (
          id, school_id, scope, owner_id, parent_id, subject_id, name, sort_order, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
      )
      .run(id, principal.schoolId, scope, principal.userId, parentId, subjectId, name, now, now);
    const row = this.db.prepare(`SELECT * FROM qbank_folders WHERE id = ?`).get(id) as Record<string, unknown>;
    return this.mapQbankFolderRows(principal.schoolId, [row])[0]!;
  }

  updateQbankFolder(
    principal: AuthPrincipal,
    folderId: string,
    patch: { name?: string; parentId?: string | null; subjectId?: string | null },
  ): QbankFolderRecord {
    const existing = this.db
      .prepare(`SELECT * FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(folderId, principal.schoolId) as Record<string, unknown> | undefined;
    if (!existing) {
      throw new TeachingError(404, '文件夹不存在');
    }
    const scope = String(existing.scope) as QbankFolderScope;
    if (scope === 'personal' && String(existing.owner_id) !== principal.userId) {
      throw new TeachingError(403, '仅文件夹创建人可修改');
    }
    if (scope !== 'personal' && !this.canManagePublicQbankFolders(principal)) {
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
        const ancestors = this.getFolderAncestorIds(principal.schoolId, candidate);
        if (ancestors.includes(folderId)) {
          throw new TeachingError(400, '不能将文件夹移动到其子文件夹下');
        }
        const parentRow = this.db
          .prepare(`SELECT id, scope, owner_id FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
          .get(candidate, principal.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
        if (!parentRow || parentRow.scope !== scope || (scope === 'personal' && parentRow.owner_id !== principal.userId)) {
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
    this.db
      .prepare(`UPDATE qbank_folders SET name = ?, parent_id = ?, subject_id = ?, updated_at = ? WHERE id = ?`)
      .run(nextName, nextParentId, nextSubjectId, now, folderId);

    // Keep active share title synchronized when folder is renamed
    if (nextName !== String(existing.name)) {
      this.db
        .prepare(
          `UPDATE resource_shares SET resource_title = ?
           WHERE school_id = ? AND resource_type = 'folder' AND resource_id = ? AND revoked_at IS NULL`,
        )
        .run(nextName, principal.schoolId, folderId);
    }

    const row = this.db.prepare(`SELECT * FROM qbank_folders WHERE id = ?`).get(folderId) as Record<string, unknown>;
    return this.mapQbankFolderRows(principal.schoolId, [row])[0]!;
  }

  deleteQbankFolder(principal: AuthPrincipal, folderId: string): void {
    const existing = this.db
      .prepare(`SELECT * FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(folderId, principal.schoolId) as Record<string, unknown> | undefined;
    if (!existing) {
      throw new TeachingError(404, '文件夹不存在');
    }
    const scope = String(existing.scope) as QbankFolderScope;
    if (scope === 'personal' && String(existing.owner_id) !== principal.userId) {
      throw new TeachingError(403, '仅文件夹创建人可删除');
    }
    if (scope !== 'personal' && !this.canManagePublicQbankFolders(principal)) {
      throw new TeachingError(403, '仅管理员可删除公共目录');
    }
    const parentId = existing.parent_id ? String(existing.parent_id) : null;
    const now = nowIso();
    this.db.transaction(() => {
      // Safe non-destructive delete: move child folders & exams up to parent/root, never delete exams
      this.db
        .prepare(`UPDATE qbank_folders SET parent_id = ?, updated_at = ? WHERE school_id = ? AND parent_id = ? AND deleted_at IS NULL`)
        .run(parentId, now, principal.schoolId, folderId);
      this.db
        .prepare(`UPDATE qbank_folder_items SET folder_id = ?, updated_at = ? WHERE school_id = ? AND folder_id = ?`)
        .run(parentId, now, principal.schoolId, folderId);
      this.db
        .prepare(`UPDATE resource_shares SET revoked_at = ? WHERE school_id = ? AND resource_type = 'folder' AND resource_id = ? AND revoked_at IS NULL`)
        .run(now, principal.schoolId, folderId);
      this.db
        .prepare(`UPDATE qbank_folders SET deleted_at = ?, updated_at = ? WHERE id = ?`)
        .run(now, now, folderId);
    })();
  }

  moveExamToQbankFolder(
    principal: AuthPrincipal,
    input: { examId: string; folderId: string | null; examTitle?: string; updatedAt?: string },
  ): { examId: string; folderId: string | null; inheritedShares: EnrichedResourceShareRecord[] } {
    const examId = input.examId.trim();
    if (!examId) throw new TeachingError(400, '缺少题目集标识');
    const folderId = input.folderId?.trim() || null;
    if (folderId) {
      const folder = this.db
        .prepare(`SELECT id, scope, owner_id FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
        .get(folderId, principal.schoolId) as { id: string; scope: string; owner_id: string } | undefined;
      if (!folder || folder.scope !== 'personal' || folder.owner_id !== principal.userId) {
        throw new TeachingError(404, '目标文件夹不存在或无权操作');
      }
    }
    const stamp = input.updatedAt?.trim() || nowIso();
    const title = (input.examTitle ?? '').trim().slice(0, 200);
    this.db
      .prepare(
        `INSERT INTO qbank_folder_items (school_id, owner_id, exam_id, folder_id, exam_title, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(school_id, owner_id, exam_id) DO UPDATE SET
           folder_id = excluded.folder_id,
           exam_title = CASE WHEN excluded.exam_title <> '' THEN excluded.exam_title ELSE qbank_folder_items.exam_title END,
           updated_at = excluded.updated_at`,
      )
      .run(principal.schoolId, principal.userId, examId, folderId, title, stamp);

    const inheritedShares: EnrichedResourceShareRecord[] = [];
    if (folderId) {
      const ancestors = new Set(this.getFolderAncestorIds(principal.schoolId, folderId));
      const myFolderShares = this.listMyResourceShares(principal, { resourceType: 'folder' });
      for (const s of myFolderShares) {
        if (ancestors.has(s.resourceId)) inheritedShares.push(s);
      }
    }
    return { examId, folderId, inheritedShares };
  }

  syncQbankExamDirectoryEntries(
    principal: AuthPrincipal,
    items: readonly { examId: string; examTitle: string; updatedAt?: string }[],
  ): void {
    if (items.length === 0) return;
    const stmt = this.db.prepare(
      `UPDATE qbank_folder_items SET exam_title = ?, updated_at = COALESCE(?, updated_at)
       WHERE school_id = ? AND owner_id = ? AND exam_id = ?`,
    );
    this.db.transaction(() => {
      for (const item of items) {
        if (!item.examId) continue;
        stmt.run(
          item.examTitle.trim().slice(0, 200),
          item.updatedAt?.trim() || null,
          principal.schoolId,
          principal.userId,
          item.examId,
        );
      }
    })();
  }

  listSharedFolderContents(principal: AuthPrincipal, folderId: string): SharedFolderContentsPayload {
    const folderRow = this.db
      .prepare(`SELECT * FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
      .get(folderId, principal.schoolId) as Record<string, unknown> | undefined;
    if (!folderRow) {
      throw new TeachingError(404, '共享文件夹不存在或已被删除');
    }
    const isOwner = String(folderRow.owner_id) === principal.userId;
    const isAdmin = this.canManagePublicQbankFolders(principal);
    const grantShare = this.findInheritedFolderShareForFolder(principal, folderId);
    if (!isOwner && !isAdmin && !grantShare) {
      throw new TeachingError(403, '无权访问该共享文件夹');
    }

    const folder = this.mapQbankFolderRows(principal.schoolId, [folderRow])[0]!;
    const subRows = this.db
      .prepare(
        `SELECT * FROM qbank_folders
         WHERE school_id = ? AND parent_id = ? AND deleted_at IS NULL
         ORDER BY sort_order ASC, name ASC`,
      )
      .all(principal.schoolId, folderId) as Record<string, unknown>[];
    const subfolders = this.mapQbankFolderRows(principal.schoolId, subRows);

    const examRows = this.db
      .prepare(
        `SELECT exam_id, exam_title, folder_id, owner_id, updated_at
         FROM qbank_folder_items
         WHERE school_id = ? AND folder_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(principal.schoolId, folderId) as Array<{
        exam_id: string;
        exam_title: string;
        folder_id: string | null;
        owner_id: string;
        updated_at: string;
      }>;
    const usersById = new Map(this.authStore.listUsers(principal.schoolId).map((u) => [u.id, u.displayName]));
    const exams: QbankFolderExamEntry[] = examRows.map((r) => ({
      examId: r.exam_id,
      examTitle: r.exam_title || r.exam_id,
      folderId: r.folder_id,
      ownerId: r.owner_id,
      ownerName: usersById.get(r.owner_id) ?? r.owner_id,
      updatedAt: r.updated_at,
    }));

    // Build breadcrumbs stopping at the shared root folder (so private parent folders aren't exposed)
    const stopAtId = grantShare?.resourceId ?? null;
    const breadcrumbs: Array<{ id: string; name: string }> = [];
    const visited = new Set<string>();
    let cursor: string | null = folderId;
    while (cursor && !visited.has(cursor) && breadcrumbs.length < 16) {
      visited.add(cursor);
      const row = this.db
        .prepare(`SELECT id, name, parent_id FROM qbank_folders WHERE id = ? AND school_id = ? AND deleted_at IS NULL`)
        .get(cursor, principal.schoolId) as { id: string; name: string; parent_id: string | null } | undefined;
      if (!row) break;
      breadcrumbs.unshift({ id: row.id, name: row.name });
      if (stopAtId && row.id === stopAtId) break;
      cursor = row.parent_id;
    }

    return { folder, breadcrumbs, subfolders, exams, grantShare };
  }

  // =========================================================================
  // INTERNAL HELPERS & ROW MAPPERS
  // =========================================================================

  private getRawQuestionById(id: string): TeacherQuestionRecord | null {
    const row = this.db.prepare(`SELECT * FROM teacher_questions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapQuestionRow(row) : null;
  }

  private getShareById(id: string): ResourceShareRecord | null {
    const row = this.db.prepare(`SELECT * FROM resource_shares WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapShareRow(row) : null;
  }

  private getRawAssignmentById(id: string): AssignmentRecord | null {
    const row = this.db.prepare(`SELECT * FROM assignments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAssignmentRow(row) : null;
  }

  private getRawStudentAssignmentById(id: string): StudentAssignmentRecord | null {
    const row = this.db.prepare(`SELECT * FROM student_assignments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapStudentAssignmentRow(row) : null;
  }

  private getRawMistakeById(id: string): StudentMistakeRecord | null {
    const row = this.db.prepare(`SELECT * FROM student_mistakes WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMistakeRow(row) : null;
  }

  private getRawStudentShareById(id: string): StudentShareRecord | null {
    const row = this.db.prepare(`SELECT * FROM student_shares WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapStudentShareRow(row) : null;
  }

  private listAssignmentItems(assignmentId: string): AssignmentItemSnapshot[] {
    const rows = this.db
      .prepare(`SELECT * FROM assignment_items WHERE assignment_id = ? ORDER BY sort_order ASC`)
      .all(assignmentId) as Record<string, unknown>[];
    return rows.map((r) => {
      const qSnap = JSON.parse(String(r.question_snapshot_json)) as {
        questionType: QuestionType;
        stem: string;
        options: string[];
        knowledgePoints: string[];
        attachments: string[];
      };
      const aSnap = JSON.parse(String(r.answer_snapshot_json)) as { answer: string; explanation: string };
      return {
        id: String(r.id),
        assignmentId: String(r.assignment_id),
        sortOrder: Number(r.sort_order),
        score: Number(r.score),
        sourceQuestionId: String(r.source_question_id),
        sourceQuestionVersion: Number(r.source_question_version),
        questionType: qSnap.questionType,
        stem: qSnap.stem,
        options: qSnap.options ?? [],
        answer: aSnap.answer ?? '',
        explanation: aSnap.explanation ?? '',
        knowledgePoints: qSnap.knowledgePoints ?? [],
        attachments: qSnap.attachments ?? [],
      };
    });
  }

  private listStudentAssignmentsForAssignment(assignmentId: string): StudentAssignmentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM student_assignments WHERE assignment_id = ? ORDER BY published_at ASC`)
      .all(assignmentId) as Record<string, unknown>[];
    return rows.map((r) => this.mapStudentAssignmentRow(r));
  }

  private listAnswersForSubmission(submissionId: string): SubmissionAnswerRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM submission_answers WHERE submission_id = ?`)
      .all(submissionId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      submissionId: String(r.submission_id),
      assignmentItemId: String(r.assignment_item_id),
      answerText: String(r.answer_text ?? ''),
      attachments: parseJsonArray<string>(r.attachments_json as string),
      autoScore: r.auto_score === null ? null : Number(r.auto_score),
      finalScore: r.final_score === null ? null : Number(r.final_score),
      isCorrect: r.is_correct === null ? null : Number(r.is_correct) === 1,
      teacherFeedback: String(r.teacher_feedback ?? ''),
      updatedAt: String(r.updated_at),
    }));
  }

  private getSubmissionById(id: string): AssignmentSubmissionRecord | null {
    const r = this.db.prepare(`SELECT * FROM assignment_submissions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      studentAssignmentId: String(r.student_assignment_id),
      attemptNo: Number(r.attempt_no),
      status: r.status as AssignmentSubmissionRecord['status'],
      submittedAt: (r.submitted_at as string | null) ?? null,
      gradedAt: (r.graded_at as string | null) ?? null,
      gradedBy: (r.graded_by as string | null) ?? null,
      totalScore: r.total_score === null ? null : Number(r.total_score),
      teacherComment: String(r.teacher_comment ?? ''),
      answers: this.listAnswersForSubmission(String(r.id)),
    };
  }

  private listSubmissionsForStudentAssignment(studentAssignmentId: string): AssignmentSubmissionRecord[] {
    const rows = this.db
      .prepare(`SELECT id FROM assignment_submissions WHERE student_assignment_id = ? ORDER BY attempt_no DESC`)
      .all(studentAssignmentId) as Array<{ id: string }>;
    return rows.map((r) => this.getSubmissionById(r.id)!);
  }

  private listCommentsForShare(shareId: string): ShareCommentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at ASC`)
      .all(shareId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      shareId: String(r.share_id),
      authorId: String(r.author_id),
      content: String(r.content),
      createdAt: String(r.created_at),
    }));
  }

  private mapQuestionRow(r: Record<string, unknown>): TeacherQuestionRecord {
    return {
      id: String(r.id),
      schoolId: String(r.school_id),
      ownerId: String(r.owner_id),
      subjectId: String(r.subject_id),
      gradeId: (r.grade_id as string | null) ?? null,
      questionType: r.question_type as QuestionType,
      stem: String(r.stem),
      options: parseJsonArray<string>(r.options_json as string),
      answer: String(r.answer ?? ''),
      explanation: String(r.explanation ?? ''),
      difficulty: r.difficulty as 'easy' | 'medium' | 'hard',
      knowledgePoints: parseJsonArray<string>(r.knowledge_points_json as string),
      tags: parseJsonArray<string>(r.tags_json as string),
      attachments: parseJsonArray<string>(r.attachments_json as string),
      status: r.status as QuestionStatus,
      version: Number(r.version),
      originQuestionId: (r.origin_question_id as string | null) ?? null,
      originOwnerId: (r.origin_owner_id as string | null) ?? null,
      allowReshare: Number(r.allow_reshare) === 1,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapShareRow(r: Record<string, unknown>): ResourceShareRecord {
    let resourceMeta: Record<string, unknown> = {};
    if (typeof r.resource_meta_json === 'string' && r.resource_meta_json) {
      try {
        const parsed = JSON.parse(r.resource_meta_json) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resourceMeta = parsed as Record<string, unknown>;
        }
      } catch {
        resourceMeta = {};
      }
    }
    return {
      id: String(r.id),
      schoolId: String(r.school_id),
      resourceType: r.resource_type as ShareableResourceType,
      resourceId: String(r.resource_id),
      resourceTitle: String(r.resource_title ?? ''),
      resourceMeta,
      granterId: String(r.granter_id),
      shareLevel: r.share_level as ShareLevel,
      targetUserId: (r.target_user_id as string | null) ?? null,
      targetClassId: (r.target_class_id as string | null) ?? null,
      targetSubjectId: (r.target_subject_id as string | null) ?? null,
      targetGradeId: (r.target_grade_id as string | null) ?? null,
      permission: r.permission as SharePermission,
      allowReshare: Number(r.allow_reshare) === 1,
      createdAt: String(r.created_at),
      revokedAt: (r.revoked_at as string | null) ?? null,
    };
  }

  private mapAssignmentRow(r: Record<string, unknown>): AssignmentRecord {
    return {
      id: String(r.id),
      schoolId: String(r.school_id),
      teacherId: String(r.teacher_id),
      subjectId: String(r.subject_id),
      title: String(r.title),
      instructions: String(r.instructions ?? ''),
      status: r.status as AssignmentRecord['status'],
      dueAt: (r.due_at as string | null) ?? null,
      answerReleasePolicy: r.answer_release_policy as AnswerReleasePolicy,
      recallReason: (r.recall_reason as string | null) ?? null,
      draftItems: parseJsonArray<AssignmentItemDraft>(r.draft_items_json as string),
      draftStudentIds: parseJsonArray<string>(r.draft_student_ids_json as string),
      draftClassIds: parseJsonArray<string>(r.draft_class_ids_json as string),
      publishedAt: (r.published_at as string | null) ?? null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapStudentAssignmentRow(r: Record<string, unknown>): StudentAssignmentRecord {
    return {
      id: String(r.id),
      assignmentId: String(r.assignment_id),
      studentId: String(r.student_id),
      status: r.status as StudentAssignmentRecord['status'],
      dueAtOverride: (r.due_at_override as string | null) ?? null,
      latestSubmissionId: (r.latest_submission_id as string | null) ?? null,
      finalScore: r.final_score === null ? null : Number(r.final_score),
      publishedAt: String(r.published_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapMistakeRow(r: Record<string, unknown>): StudentMistakeRecord {
    const id = String(r.id);
    const sourceRows = this.db
      .prepare(`SELECT * FROM mistake_sources WHERE mistake_id = ? ORDER BY created_at DESC`)
      .all(id) as Record<string, unknown>[];
    const sources: MistakeSourceRecord[] = sourceRows.map((s) => ({
      id: String(s.id),
      mistakeId: String(s.mistake_id),
      studentId: String(s.student_id),
      submissionAnswerId: String(s.submission_answer_id),
      assignmentId: String(s.assignment_id),
      assignmentTitle: String(s.assignment_title),
      questionStem: String(s.question_stem),
      studentAnswer: String(s.student_answer),
      teacherFeedback: String(s.teacher_feedback ?? ''),
      score: Number(s.score),
      maxScore: Number(s.max_score),
      isActive: Number(s.is_active) === 1,
      createdAt: String(s.created_at),
    }));
    return {
      id,
      schoolId: String(r.school_id),
      studentId: String(r.student_id),
      subjectId: String(r.subject_id),
      originType: r.origin_type as MistakeOriginType,
      questionType: r.question_type as QuestionType,
      stem: String(r.stem),
      options: parseJsonArray<string>(r.options_json as string),
      referenceAnswer: String(r.reference_answer ?? ''),
      studentAnswer: String(r.student_answer ?? ''),
      explanation: String(r.explanation ?? ''),
      knowledgePoints: parseJsonArray<string>(r.knowledge_points_json as string),
      attachments: parseJsonArray<string>(r.attachments_json as string),
      errorReasonType: (r.error_reason_type as ErrorReasonType | null) ?? null,
      errorReasonNote: String(r.error_reason_note ?? ''),
      correctionContent: String(r.correction_content ?? ''),
      correctionImages: parseJsonArray<string>(r.correction_images_json as string),
      masteryStatus: r.mastery_status as MasteryStatus,
      isHidden: Number(r.is_hidden) === 1,
      sourceQuestionId: (r.source_question_id as string | null) ?? null,
      sources,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapStudentShareRow(r: Record<string, unknown>): StudentShareRecord {
    const snap = JSON.parse(String(r.snapshot_json || '{"mistakes":[],"learningRecords":[]}')) as {
      mistakes: Record<string, unknown>[];
      learningRecords: Record<string, unknown>[];
    };
    return {
      id: String(r.id),
      schoolId: String(r.school_id),
      studentId: String(r.student_id),
      teacherId: String(r.teacher_id),
      subjectId: String(r.subject_id),
      note: String(r.note ?? ''),
      snapshot: snap,
      attachments: parseJsonArray<string>(r.attachments_json as string),
      status: r.status as 'active' | 'revoked',
      createdAt: String(r.created_at),
      revokedAt: (r.revoked_at as string | null) ?? null,
    };
  }

  // ------------------------------------------------------------------ Handout Studio Presets (owner-isolated)

  listHandoutPresets(principal: AuthPrincipal): Array<{
    id: string;
    title: string;
    templateId: string;
    options: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    createdAt: string;
    updatedAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, title, template_id, options_json, items_json, created_at, updated_at
         FROM handout_presets
         WHERE school_id = ? AND owner_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(principal.schoolId, principal.userId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title ?? ''),
      templateId: String(r.template_id ?? 'handout_lecture'),
      options: JSON.parse(String(r.options_json || '{}')) as Record<string, unknown>,
      items: parseJsonArray<Record<string, unknown>>(r.items_json as string),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  saveHandoutPreset(
    principal: AuthPrincipal,
    input: {
      id?: string;
      title: string;
      templateId: string;
      options: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
    },
  ) {
    const title = String(input.title ?? '').trim() || '未命名讲义';
    const templateId = String(input.templateId ?? 'handout_lecture').trim() || 'handout_lecture';
    const optionsJson = JSON.stringify(input.options ?? {});
    const itemsJson = JSON.stringify(Array.isArray(input.items) ? input.items : []);
    const now = nowIso();

    if (input.id) {
      const existing = this.db
        .prepare(`SELECT id, owner_id, school_id, created_at FROM handout_presets WHERE id = ?`)
        .get(input.id) as { id: string; owner_id: string; school_id: string; created_at: string } | undefined;
      if (existing) {
        if (existing.school_id !== principal.schoolId || existing.owner_id !== principal.userId) {
          throw new TeachingError(403, '无权修改他人的讲义方案');
        }
        this.db
          .prepare(
            `UPDATE handout_presets SET title = ?, template_id = ?, options_json = ?, items_json = ?, updated_at = ?
             WHERE id = ? AND school_id = ? AND owner_id = ?`,
          )
          .run(title, templateId, optionsJson, itemsJson, now, input.id, principal.schoolId, principal.userId);
        return {
          id: input.id,
          title,
          templateId,
          options: input.options ?? {},
          items: Array.isArray(input.items) ? input.items : [],
          createdAt: existing.created_at,
          updatedAt: now,
        };
      }
    }

    const id = input.id?.trim() || `handout_${crypto.randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO handout_presets (id, school_id, owner_id, title, template_id, options_json, items_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, principal.schoolId, principal.userId, title, templateId, optionsJson, itemsJson, now, now);
    return {
      id,
      title,
      templateId,
      options: input.options ?? {},
      items: Array.isArray(input.items) ? input.items : [],
      createdAt: now,
      updatedAt: now,
    };
  }

  deleteHandoutPreset(principal: AuthPrincipal, id: string): void {
    const info = this.db
      .prepare(`DELETE FROM handout_presets WHERE id = ? AND school_id = ? AND owner_id = ?`)
      .run(id, principal.schoolId, principal.userId);
    if (info.changes === 0) {
      throw new TeachingError(404, '讲义方案不存在或无权删除');
    }
  }
}
