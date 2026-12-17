/**
 * HTTP REST API routes for Phase 2 (`/api/teaching/*`).
 * All routes enforce live authentication, `mustChangePassword === false`,
 * Same-Origin CSRF checks on mutations, and live Scope / ReBAC checks in `WorkspaceTeachingStore`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  diagnosisReadPageImage,
  diagnosisRequest,
  diagnosisSwitchTemplate,
  diagnosisUploadPages,
} from './diagnosis.ts';
import {
  createDiagnosisFolder,
  deleteDiagnosisFolder,
  listDiagnosisWorkspace,
  listSharedDiagnosisFolderContents,
  moveDiagnosisToFolder,
  updateDiagnosisFolder,
} from './diagnosis-folders.ts';
import { DiagnosisTaskManager, type RunDiagnosisInput } from './diagnosis-runner.ts';
import { isSameOriginRequest } from '../auth.ts';
import { resolveRequestPrincipal, type WorkspaceAuthHttpContext } from '../workspace-auth/http-routes.ts';
import { hasScope } from '../workspace-auth/scopes.ts';
import { TeachingError, type WorkspaceTeachingStore } from './store.ts';
import type {
  AnswerReleasePolicy,
  AssignmentItemDraft,
  ErrorReasonType,
  MasteryStatus,
  MistakeOriginType,
  QbankFolderScope,
  QuestionStatus,
  QuestionType,
  ShareableResourceType,
  ShareLevel,
  SharePermission,
} from './types.ts';

export interface WorkspaceTeachingHttpContext {
  readonly teachingStore: WorkspaceTeachingStore;
  readonly authCtx: WorkspaceAuthHttpContext;
  readonly diagnosisTasks?: DiagnosisTaskManager;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) throw new TeachingError(413, 'Request body too large');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks, total).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TeachingError(400, 'Expected JSON object');
  }
  return parsed as Record<string, unknown>;
}

export async function handleWorkspaceTeachingHttp(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  pathname: string,
  ctx: WorkspaceTeachingHttpContext,
): Promise<boolean> {
  if (
    !pathname.startsWith('/api/teaching/') &&
    !pathname.startsWith('/api/resources/') &&
    !pathname.startsWith('/api/qbank/')
  ) return false;

  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && !isSameOriginRequest(req, { trustProxy: ctx.authCtx.trustProxy })) {
    sendJson(res, 403, { error: 'Cross-origin request rejected' });
    return true;
  }

  const auth = await resolveRequestPrincipal(req, ctx.authCtx);
  if (!auth) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return true;
  }
  const { principal } = auth;
  if (principal.status !== 'active') {
    sendJson(res, 403, { error: 'Account is suspended' });
    return true;
  }
  if (principal.mustChangePassword) {
    sendJson(res, 403, { error: 'Password change required', code: 'MUST_CHANGE_PASSWORD' });
    return true;
  }

  const { teachingStore } = ctx;
  const authStore = ctx.authCtx.store;

  try {
    if (pathname === '/api/teaching/diagnoses') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      const body = method === 'POST' || method === 'PATCH' ? await readJsonBody(req, 48 * 1024 * 1024) : {};
      sendJson(
        res,
        200,
        diagnosisRequest(teachingStore, principal, method, url, body, (diagId) =>
          ctx.diagnosisTasks?.getJob(diagId) ?? null,
        ),
      );
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/workspace' && method === 'GET') {
      sendJson(res, 200, listDiagnosisWorkspace(teachingStore, principal));
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/folders' && method === 'POST') {
      const body = await readJsonBody(req);
      const scope: QbankFolderScope =
        body.scope === 'school' || body.scope === 'subject' ? body.scope : 'personal';
      const folder = createDiagnosisFolder(teachingStore, principal, {
        scope,
        name: String(body.name ?? ''),
        parentId: typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId : null,
        subjectId: typeof body.subjectId === 'string' && body.subjectId.trim() ? body.subjectId : null,
      });
      sendJson(res, 201, { folder });
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/folders/move-item' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = moveDiagnosisToFolder(teachingStore, principal, {
        diagnosisId: String(body.diagnosisId ?? ''),
        folderId: typeof body.folderId === 'string' && body.folderId.trim() ? body.folderId : null,
      });
      sendJson(res, 200, result);
      return true;
    }
    const sharedDiagFolderMatch = /^\/api\/teaching\/diagnoses\/folders\/([^/]+)\/shared-contents$/.exec(pathname);
    if (sharedDiagFolderMatch && method === 'GET') {
      const folderId = decodeURIComponent(sharedDiagFolderMatch[1]!);
      sendJson(res, 200, listSharedDiagnosisFolderContents(teachingStore, principal, folderId));
      return true;
    }
    const diagFolderMatch = /^\/api\/teaching\/diagnoses\/folders\/([^/]+)$/.exec(pathname);
    if (diagFolderMatch && method === 'PATCH') {
      const body = await readJsonBody(req);
      const folder = updateDiagnosisFolder(teachingStore, principal, decodeURIComponent(diagFolderMatch[1]!), {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(body.parentId !== undefined
          ? { parentId: typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId : null }
          : {}),
        ...(body.subjectId !== undefined
          ? { subjectId: typeof body.subjectId === 'string' && body.subjectId.trim() ? body.subjectId : null }
          : {}),
      });
      sendJson(res, 200, { folder });
      return true;
    }
    if (diagFolderMatch && method === 'DELETE') {
      deleteDiagnosisFolder(teachingStore, principal, decodeURIComponent(diagFolderMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/pages' && method === 'POST') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      const diagId = url.searchParams.get('id') ?? '';
      if (!diagId) throw new TeachingError(400, '缺少诊断记录 ID');
      const body = await readJsonBody(req, 64 * 1024 * 1024);
      const pages = Array.isArray(body.pages) ? body.pages : [];
      sendJson(res, 200, diagnosisUploadPages(teachingStore, principal, diagId, pages as Parameters<typeof diagnosisUploadPages>[3]));
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/page' && method === 'GET') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      const diagId = url.searchParams.get('id') ?? '';
      const pageHash = url.searchParams.get('hash') ?? '';
      if (!diagId || !pageHash) throw new TeachingError(400, '缺少页面标识');
      const img = diagnosisReadPageImage(teachingStore, principal, diagId, pageHash);
      res.writeHead(200, {
        'Content-Type': img.mime,
        'Content-Length': String(img.buffer.byteLength),
        'Cache-Control': 'private, max-age=3600',
      });
      res.end(img.buffer);
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/template' && method === 'POST') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      const diagId = url.searchParams.get('id') ?? '';
      if (!diagId) throw new TeachingError(400, '缺少诊断记录 ID');
      const body = await readJsonBody(req);
      sendJson(
        res,
        200,
        diagnosisSwitchTemplate(teachingStore, principal, diagId, {
          ...(typeof body.student === 'string' ? { student: body.student } : {}),
          ...(typeof body.grade === 'string' ? { grade: body.grade } : {}),
          ...(typeof body.exam === 'string' ? { exam: body.exam } : {}),
          ...(typeof body.target === 'string' ? { target: body.target } : {}),
          ...(typeof body.template === 'string' ? { template: body.template } : {}),
          ...(typeof body.png === 'boolean' ? { png: body.png } : {}),
          ...(typeof body.html === 'boolean' ? { html: body.html } : {}),
          ...(typeof body.versionIndex === 'number' ? { versionIndex: body.versionIndex } : {}),
        }),
      );
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/run' && method === 'POST') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      if (!ctx.diagnosisTasks) throw new TeachingError(503, '后台诊断任务服务未初始化');
      const diagId = url.searchParams.get('id') ?? '';
      if (!diagId) throw new TeachingError(400, '缺少诊断记录 ID');
      const body = await readJsonBody(req, 4 * 1024 * 1024);
      const job = ctx.diagnosisTasks.start(diagId, principal, body as RunDiagnosisInput);
      sendJson(res, 202, { job });
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/job' && method === 'GET') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      const diagId = url.searchParams.get('id') ?? '';
      if (!diagId) throw new TeachingError(400, '缺少诊断记录 ID');
      sendJson(res, 200, { job: ctx.diagnosisTasks?.getJob(diagId) ?? null });
      return true;
    }
    if (pathname === '/api/teaching/diagnoses/cancel' && method === 'POST') {
      if (!hasScope(principal, 'qbank:item:manage:own') && !hasScope(principal, 'admin:org:manage')) throw new TeachingError(403, '仅教师或管理员可使用学情诊断');
      const diagId = url.searchParams.get('id') ?? '';
      if (!diagId) throw new TeachingError(400, '缺少诊断记录 ID');
      const job = ctx.diagnosisTasks?.cancel(diagId, principal) ?? null;
      sendJson(res, 200, { job });
      return true;
    }
    // ------------------------------------------------------------------ Context & Directory
    if (pathname === '/api/teaching/context' && method === 'GET') {
      const subjects = authStore.listSubjects(principal.schoolId);
      const grades = authStore.listGrades(principal.schoolId);
      const classes = authStore.listClasses(principal.schoolId);
      const allUsers = authStore.listUsers(principal.schoolId).filter((u) => u.status === 'active');
      const userSummary = (u: { id: string; username: string; displayName: string }) => ({
        id: u.id,
        username: u.username,
        displayName: u.displayName,
      });

      const isTeacher = hasScope(principal, 'qbank:item:manage:own') || hasScope(principal, 'assignment:manage:own');
      const isStudent = hasScope(principal, 'assignment:take:assigned') || hasScope(principal, 'mistake:manage:own');

      const myTeachingLinks = isTeacher
        ? authStore.listTeacherStudentLinks({ schoolId: principal.schoolId, teacherId: principal.userId })
        : isStudent
          ? authStore.listTeacherStudentLinks({ schoolId: principal.schoolId, studentId: principal.userId })
          : [];

      const linkedStudentIds = new Set(myTeachingLinks.map((l) => l.studentId));
      const linkedTeacherIds = new Set(myTeachingLinks.map((l) => l.teacherId));

      const isAdminGovernance =
        hasScope(principal, 'resource:share:manage:all') ||
        hasScope(principal, 'assignment:manage:all') ||
        hasScope(principal, 'feedback:read:all');

      const sameSchoolTeachers =
        isTeacher || isAdminGovernance
          ? allUsers
              .filter((u) => u.id !== principal.userId && u.roles.some((r) => r.code === 'teacher'))
              .map(userSummary)
          : [];

      const allTeachers = isAdminGovernance
        ? allUsers.filter((u) => u.roles.some((r) => r.code === 'teacher')).map(userSummary)
        : [];
      const allStudents = isAdminGovernance
        ? allUsers.filter((u) => u.roles.some((r) => r.code === 'student')).map(userSummary)
        : [];

      sendJson(res, 200, {
        subjects,
        grades,
        classes,
        teachingLinks: myTeachingLinks,
        linkedStudents: allUsers.filter((u) => linkedStudentIds.has(u.id)).map(userSummary),
        linkedTeachers: allUsers.filter((u) => linkedTeacherIds.has(u.id)).map(userSummary),
        colleagueTeachers: sameSchoolTeachers,
        myTeacherSubjects: isTeacher ? authStore.listTeacherSubjects(principal.schoolId, principal.userId) : [],
        allTeachers,
        allStudents,
      });
      return true;
    }

    // ------------------------------------------------------------------ Unified Multi-Object Resource Shares
    if (pathname === '/api/resources/shares/mine' && method === 'GET') {
      const shares = teachingStore.listMyResourceShares(principal, {
        resourceType: (url.searchParams.get('resourceType') as ShareableResourceType | null) ?? undefined,
        resourceId: url.searchParams.get('resourceId') ?? undefined,
        includeRevoked: url.searchParams.get('includeRevoked') === '1',
      });
      sendJson(res, 200, { shares });
      return true;
    }

    if (pathname === '/api/resources/shares/received' && method === 'GET') {
      const cat = url.searchParams.get('category');
      const shares = teachingStore.listSharedResourcesForUser(principal, {
        resourceType: (url.searchParams.get('resourceType') as ShareableResourceType | null) ?? undefined,
        category: cat === 'class' || cat === 'school' || cat === 'teacher' ? cat : undefined,
        classId: url.searchParams.get('classId') ?? undefined,
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        gradeId: url.searchParams.get('gradeId') ?? undefined,
      });
      sendJson(res, 200, { shares });
      return true;
    }

    if (pathname === '/api/resources/shares' && method === 'POST') {
      const body = await readJsonBody(req);
      const share = teachingStore.createResourceShare(principal, {
        resourceType: (body.resourceType as ShareableResourceType) ?? 'file',
        resourceId: String(body.resourceId ?? ''),
        resourceTitle: typeof body.resourceTitle === 'string' ? body.resourceTitle : '',
        resourceMeta:
          body.resourceMeta && typeof body.resourceMeta === 'object' && !Array.isArray(body.resourceMeta)
            ? (body.resourceMeta as Record<string, unknown>)
            : {},
        shareLevel: (body.shareLevel as ShareLevel) ?? 'class',
        targetUserId: typeof body.targetUserId === 'string' ? body.targetUserId : null,
        targetClassId: typeof body.targetClassId === 'string' ? body.targetClassId : null,
        targetSubjectId: typeof body.targetSubjectId === 'string' ? body.targetSubjectId : null,
        targetGradeId: typeof body.targetGradeId === 'string' ? body.targetGradeId : null,
        permission: (body.permission as SharePermission) ?? 'view',
      });
      sendJson(res, 201, { share });
      return true;
    }

    const resRevokeMatch = /^\/api\/resources\/shares\/([^/]+)\/revoke$/.exec(pathname);
    if (resRevokeMatch && method === 'POST') {
      teachingStore.revokeShare(principal, decodeURIComponent(resRevokeMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }

    // ------------------------------------------------------------------ QBank Folders & Public Directories (Scheme C)
    if (pathname === '/api/qbank/workspace' && method === 'GET') {
      const rawExamIds = url.searchParams.get('examIds') ?? '';
      const examIds = rawExamIds ? rawExamIds.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const payload = teachingStore.listQbankWorkspace(principal, { examIds });
      sendJson(res, 200, payload);
      return true;
    }

    if (pathname === '/api/qbank/folders' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawScope = String(body.scope ?? 'personal');
      const scope: QbankFolderScope =
        rawScope === 'school' || rawScope === 'subject' ? rawScope : 'personal';
      const folder = teachingStore.createQbankFolder(principal, {
        scope,
        name: String(body.name ?? ''),
        parentId: typeof body.parentId === 'string' ? body.parentId : null,
        subjectId: typeof body.subjectId === 'string' ? body.subjectId : null,
      });
      sendJson(res, 201, { folder });
      return true;
    }

    if (pathname === '/api/qbank/folders/move-exam' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = teachingStore.moveExamToQbankFolder(principal, {
        examId: String(body.examId ?? ''),
        folderId: typeof body.folderId === 'string' && body.folderId.trim() ? body.folderId : null,
        examTitle: typeof body.examTitle === 'string' ? body.examTitle : undefined,
        updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : undefined,
      });
      sendJson(res, 200, result);
      return true;
    }

    if (pathname === '/api/qbank/folders/sync-exams' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawItems = Array.isArray(body.items) ? body.items : [];
      const items = rawItems
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => ({
          examId: String(entry.examId ?? ''),
          examTitle: String(entry.examTitle ?? ''),
          updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : undefined,
        }));
      teachingStore.syncQbankExamDirectoryEntries(principal, items);
      sendJson(res, 200, { ok: true });
      return true;
    }

    const sharedFolderContentsMatch = /^\/api\/qbank\/folders\/([^/]+)\/shared-contents$/.exec(pathname);
    if (sharedFolderContentsMatch && method === 'GET') {
      const payload = teachingStore.listSharedFolderContents(
        principal,
        decodeURIComponent(sharedFolderContentsMatch[1]!),
      );
      sendJson(res, 200, payload);
      return true;
    }

    const qbankFolderMatch = /^\/api\/qbank\/folders\/([^/]+)$/.exec(pathname);
    if (qbankFolderMatch && method === 'PATCH') {
      const body = await readJsonBody(req);
      const folder = teachingStore.updateQbankFolder(
        principal,
        decodeURIComponent(qbankFolderMatch[1]!),
        {
          name: typeof body.name === 'string' ? body.name : undefined,
          parentId:
            body.parentId === null
              ? null
              : typeof body.parentId === 'string'
                ? body.parentId
                : undefined,
          subjectId:
            body.subjectId === null
              ? null
              : typeof body.subjectId === 'string'
                ? body.subjectId
                : undefined,
        },
      );
      sendJson(res, 200, { folder });
      return true;
    }

    if (qbankFolderMatch && method === 'DELETE') {
      teachingStore.deleteQbankFolder(principal, decodeURIComponent(qbankFolderMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }

    // ------------------------------------------------------------------ Admin Campus-Wide Teaching Governance
    if (pathname === '/api/teaching/admin/shares' && method === 'GET') {
      const shares = teachingStore.listAllResourceSharesForAdmin(principal, {
        resourceType: (url.searchParams.get('resourceType') as ShareableResourceType | null) ?? undefined,
        shareLevel: (url.searchParams.get('shareLevel') as ShareLevel | null) ?? undefined,
        granterId: url.searchParams.get('granterId') ?? undefined,
        targetClassId: url.searchParams.get('targetClassId') ?? undefined,
        targetSubjectId: url.searchParams.get('targetSubjectId') ?? undefined,
        targetGradeId: url.searchParams.get('targetGradeId') ?? undefined,
        includeRevoked: url.searchParams.get('includeRevoked') === '1',
      });
      sendJson(res, 200, { shares });
      return true;
    }

    if (pathname === '/api/teaching/admin/assignments' && method === 'GET') {
      const assignments = teachingStore.listAllAssignmentsForAdmin(principal, {
        teacherId: url.searchParams.get('teacherId') ?? undefined,
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        status: url.searchParams.get('status') ?? undefined,
      });
      sendJson(res, 200, { assignments });
      return true;
    }

    if (pathname === '/api/teaching/admin/feedbacks' && method === 'GET') {
      const status = url.searchParams.get('status');
      const feedbacks = teachingStore.listAllStudentSharesForAdmin(principal, {
        teacherId: url.searchParams.get('teacherId') ?? undefined,
        studentId: url.searchParams.get('studentId') ?? undefined,
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        status: status === 'active' || status === 'revoked' ? status : undefined,
      });
      sendJson(res, 200, { feedbacks });
      return true;
    }

    // ------------------------------------------------------------------ Notifications
    if (pathname === '/api/teaching/notifications' && method === 'GET') {
      sendJson(res, 200, { notifications: teachingStore.listNotifications(principal) });
      return true;
    }

    const notifReadMatch = /^\/api\/teaching\/notifications\/([^/]+)\/read$/.exec(pathname);
    if (notifReadMatch && method === 'POST') {
      teachingStore.markNotificationRead(principal, decodeURIComponent(notifReadMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }

    // ------------------------------------------------------------------ Teacher Question Bank
    if (pathname === '/api/teaching/questions' && method === 'GET') {
      const questions = teachingStore.listMyQuestions(principal, {
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        gradeId: url.searchParams.get('gradeId') ?? undefined,
        questionType: url.searchParams.get('questionType') ?? undefined,
        difficulty: url.searchParams.get('difficulty') ?? undefined,
        status: url.searchParams.get('status') ?? undefined,
      });
      sendJson(res, 200, { questions });
      return true;
    }

    if (pathname === '/api/teaching/questions' && method === 'POST') {
      const body = await readJsonBody(req);
      const question = teachingStore.createQuestion(principal, {
        subjectId: String(body.subjectId ?? ''),
        gradeId: typeof body.gradeId === 'string' && body.gradeId ? body.gradeId : null,
        questionType: (body.questionType as QuestionType) ?? 'single_choice',
        stem: String(body.stem ?? ''),
        options: Array.isArray(body.options) ? body.options.map(String) : [],
        answer: String(body.answer ?? ''),
        explanation: String(body.explanation ?? ''),
        difficulty: (body.difficulty as 'easy' | 'medium' | 'hard') ?? 'medium',
        knowledgePoints: Array.isArray(body.knowledgePoints) ? body.knowledgePoints.map(String) : [],
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
        attachments: Array.isArray(body.attachments) ? body.attachments.map(String) : [],
        status: (body.status as QuestionStatus) ?? 'published',
      });
      sendJson(res, 201, { question });
      return true;
    }

    if (pathname === '/api/teaching/questions/shared' && method === 'GET') {
      const shareLevel = (url.searchParams.get('shareLevel') as ShareLevel | null) ?? undefined;
      const questions = teachingStore.listSharedQuestionsForTeacher(principal, {
        shareLevel,
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        gradeId: url.searchParams.get('gradeId') ?? undefined,
      });
      sendJson(res, 200, { questions });
      return true;
    }

    const qDetailMatch = /^\/api\/teaching\/questions\/([^/]+)$/.exec(pathname);
    if (qDetailMatch) {
      const qid = decodeURIComponent(qDetailMatch[1]!);
      if (method === 'GET') {
        sendJson(res, 200, { question: teachingStore.getQuestionForTeacher(principal, qid) });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const question = teachingStore.updateQuestion(principal, qid, {
          ...(typeof body.subjectId === 'string' ? { subjectId: body.subjectId } : {}),
          ...(body.gradeId !== undefined ? { gradeId: typeof body.gradeId === 'string' && body.gradeId ? body.gradeId : null } : {}),
          ...(typeof body.questionType === 'string' ? { questionType: body.questionType as QuestionType } : {}),
          ...(typeof body.stem === 'string' ? { stem: body.stem } : {}),
          ...(Array.isArray(body.options) ? { options: body.options.map(String) } : {}),
          ...(typeof body.answer === 'string' ? { answer: body.answer } : {}),
          ...(typeof body.explanation === 'string' ? { explanation: body.explanation } : {}),
          ...(typeof body.difficulty === 'string' ? { difficulty: body.difficulty as 'easy' | 'medium' | 'hard' } : {}),
          ...(Array.isArray(body.knowledgePoints) ? { knowledgePoints: body.knowledgePoints.map(String) } : {}),
          ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
          ...(typeof body.status === 'string' ? { status: body.status as QuestionStatus } : {}),
        });
        sendJson(res, 200, { question });
        return true;
      }
    }

    const qShareMatch = /^\/api\/teaching\/questions\/([^/]+)\/shares$/.exec(pathname);
    if (qShareMatch) {
      const qid = decodeURIComponent(qShareMatch[1]!);
      if (method === 'GET') {
        sendJson(res, 200, { shares: teachingStore.listSharesForQuestion(principal, qid) });
        return true;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const share = teachingStore.shareQuestion(principal, qid, {
          shareLevel: (body.shareLevel as ShareLevel) ?? 'user',
          targetUserId: typeof body.targetUserId === 'string' ? body.targetUserId : null,
          targetClassId: typeof body.targetClassId === 'string' ? body.targetClassId : null,
          targetGradeId: typeof body.targetGradeId === 'string' ? body.targetGradeId : null,
          permission: (body.permission as SharePermission) ?? 'use_in_assignment',
        });
        sendJson(res, 201, { share });
        return true;
      }
    }

    const qCopyMatch = /^\/api\/teaching\/questions\/([^/]+)\/copy$/.exec(pathname);
    if (qCopyMatch && method === 'POST') {
      const qid = decodeURIComponent(qCopyMatch[1]!);
      sendJson(res, 201, { question: teachingStore.copySharedQuestion(principal, qid) });
      return true;
    }

    const revokeShareMatch = /^\/api\/teaching\/shares\/([^/]+)\/revoke$/.exec(pathname);
    if (revokeShareMatch && method === 'POST') {
      teachingStore.revokeShare(principal, decodeURIComponent(revokeShareMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }

    // ------------------------------------------------------------------ Teacher Assignments & Grading
    if (pathname === '/api/teaching/assignments' && method === 'GET') {
      sendJson(res, 200, { assignments: teachingStore.listTeacherAssignments(principal) });
      return true;
    }

    if (pathname === '/api/teaching/assignments' && method === 'POST') {
      const body = await readJsonBody(req);
      const assignment = teachingStore.createAssignmentDraft(principal, {
        subjectId: String(body.subjectId ?? ''),
        title: String(body.title ?? ''),
        instructions: String(body.instructions ?? ''),
        dueAt: typeof body.dueAt === 'string' && body.dueAt ? body.dueAt : null,
        answerReleasePolicy: (body.answerReleasePolicy as AnswerReleasePolicy) ?? 'after_grade',
        items: Array.isArray(body.items) ? (body.items as AssignmentItemDraft[]) : [],
        studentIds: Array.isArray(body.studentIds) ? body.studentIds.map(String) : [],
        classIds: Array.isArray(body.classIds) ? body.classIds.map(String) : [],
      });
      sendJson(res, 201, { assignment });
      return true;
    }

    const asgActionMatch = /^\/api\/teaching\/assignments\/([^/]+)\/(publish|recall|extend|submissions)$/.exec(pathname);
    if (asgActionMatch) {
      const asgId = decodeURIComponent(asgActionMatch[1]!);
      const action = asgActionMatch[2]!;
      if (action === 'publish' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = teachingStore.publishAssignment(principal, asgId, {
          idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
          studentIds: Array.isArray(body.studentIds) ? body.studentIds.map(String) : undefined,
          classIds: Array.isArray(body.classIds) ? body.classIds.map(String) : undefined,
        });
        sendJson(res, 200, result);
        return true;
      }
      if (action === 'recall' && method === 'POST') {
        const body = await readJsonBody(req);
        const assignment = teachingStore.recallAssignment(principal, asgId, String(body.reason ?? ''));
        sendJson(res, 200, { assignment });
        return true;
      }
      if (action === 'extend' && method === 'POST') {
        const body = await readJsonBody(req);
        const assignment = teachingStore.extendAssignmentDeadline(
          principal,
          asgId,
          String(body.dueAt ?? ''),
          typeof body.studentId === 'string' ? body.studentId : undefined,
        );
        sendJson(res, 200, { assignment });
        return true;
      }
      if (action === 'submissions' && method === 'GET') {
        sendJson(res, 200, teachingStore.listAssignmentSubmissionsForTeacher(principal, asgId));
        return true;
      }
    }

    const subActionMatch = /^\/api\/teaching\/submissions\/([^/]+)\/(grade|return)$/.exec(pathname);
    if (subActionMatch && method === 'POST') {
      const subId = decodeURIComponent(subActionMatch[1]!);
      const action = subActionMatch[2]!;
      const body = await readJsonBody(req);
      if (action === 'grade') {
        const submission = teachingStore.gradeSubmission(principal, subId, {
          teacherComment: typeof body.teacherComment === 'string' ? body.teacherComment : undefined,
          grades: Array.isArray(body.grades)
            ? (body.grades as Array<{ assignmentItemId: string; score: number; teacherFeedback?: string; reason?: string }>)
            : [],
        });
        sendJson(res, 200, { submission });
        return true;
      }
      if (action === 'return') {
        const submission = teachingStore.returnSubmissionForRedo(principal, subId, String(body.comment ?? ''));
        sendJson(res, 200, { submission });
        return true;
      }
    }

    // ------------------------------------------------------------------ Student Assignments
    if (pathname === '/api/teaching/student/assignments' && method === 'GET') {
      sendJson(res, 200, { assignments: teachingStore.listStudentAssignments(principal) });
      return true;
    }

    const saDetailMatch = /^\/api\/teaching\/student\/assignments\/([^/]+)$/.exec(pathname);
    if (saDetailMatch && method === 'GET') {
      sendJson(res, 200, teachingStore.getStudentAssignmentDetail(principal, decodeURIComponent(saDetailMatch[1]!)));
      return true;
    }

    const saSubmitMatch = /^\/api\/teaching\/student\/assignments\/([^/]+)\/(draft|submit)$/.exec(pathname);
    if (saSubmitMatch && method === 'POST') {
      const saId = decodeURIComponent(saSubmitMatch[1]!);
      const isSubmit = saSubmitMatch[2] === 'submit';
      const body = await readJsonBody(req);
      const submission = teachingStore.saveOrSubmitStudentAssignment(principal, saId, {
        submit: isSubmit,
        answers: Array.isArray(body.answers)
          ? (body.answers as Array<{ assignmentItemId: string; answerText: string; attachments?: string[] }>)
          : [],
      });
      sendJson(res, 200, { submission });
      return true;
    }

    // ------------------------------------------------------------------ Student Mistakes & Self-Authoring
    if (pathname === '/api/teaching/student/mistakes' && method === 'GET') {
      const mistakes = teachingStore.listStudentMistakes(principal, {
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        masteryStatus: (url.searchParams.get('masteryStatus') as MasteryStatus | null) ?? undefined,
        originType: (url.searchParams.get('originType') as MistakeOriginType | null) ?? undefined,
        includeHidden: url.searchParams.get('includeHidden') === '1',
      });
      sendJson(res, 200, { mistakes });
      return true;
    }

    if (pathname === '/api/teaching/student/mistakes' && method === 'POST') {
      const body = await readJsonBody(req);
      const mistake = teachingStore.createStudentMistake(principal, {
        subjectId: String(body.subjectId ?? ''),
        originType: (body.originType as 'manual_record' | 'student_authored' | 'ai_variant') ?? 'manual_record',
        questionType: (body.questionType as QuestionType) ?? 'subjective',
        stem: String(body.stem ?? ''),
        options: Array.isArray(body.options) ? body.options.map(String) : [],
        referenceAnswer: String(body.referenceAnswer ?? ''),
        studentAnswer: String(body.studentAnswer ?? ''),
        explanation: String(body.explanation ?? ''),
        knowledgePoints: Array.isArray(body.knowledgePoints) ? body.knowledgePoints.map(String) : [],
        attachments: Array.isArray(body.attachments) ? body.attachments.map(String) : [],
        errorReasonType: (body.errorReasonType as ErrorReasonType | null) ?? null,
        errorReasonNote: String(body.errorReasonNote ?? ''),
        correctionContent: String(body.correctionContent ?? ''),
      });
      sendJson(res, 201, { mistake });
      return true;
    }

    const mstUpdateMatch = /^\/api\/teaching\/student\/mistakes\/([^/]+)$/.exec(pathname);
    if (mstUpdateMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      const mistake = teachingStore.updateStudentMistake(principal, decodeURIComponent(mstUpdateMatch[1]!), {
        ...(body.errorReasonType !== undefined ? { errorReasonType: body.errorReasonType as ErrorReasonType | null } : {}),
        ...(typeof body.errorReasonNote === 'string' ? { errorReasonNote: body.errorReasonNote } : {}),
        ...(typeof body.correctionContent === 'string' ? { correctionContent: body.correctionContent } : {}),
        ...(Array.isArray(body.correctionImages) ? { correctionImages: body.correctionImages.map(String) } : {}),
        ...(typeof body.masteryStatus === 'string' ? { masteryStatus: body.masteryStatus as MasteryStatus } : {}),
        ...(typeof body.referenceAnswer === 'string' ? { referenceAnswer: body.referenceAnswer } : {}),
        ...(typeof body.explanation === 'string' ? { explanation: body.explanation } : {}),
      });
      sendJson(res, 200, { mistake });
      return true;
    }

    const mstHideMatch = /^\/api\/teaching\/student\/mistakes\/([^/]+)\/hide$/.exec(pathname);
    if (mstHideMatch && method === 'POST') {
      teachingStore.hideStudentMistake(principal, decodeURIComponent(mstHideMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }

    // ------------------------------------------------------------------ Student Directed Shares & Teacher Feedback
    if (pathname === '/api/teaching/student/shares' && method === 'GET') {
      sendJson(res, 200, { shares: teachingStore.listStudentOwnShares(principal) });
      return true;
    }

    if (pathname === '/api/teaching/student/shares' && method === 'POST') {
      const body = await readJsonBody(req);
      const share = teachingStore.createStudentShare(principal, {
        teacherId: String(body.teacherId ?? ''),
        subjectId: String(body.subjectId ?? ''),
        mistakeIds: Array.isArray(body.mistakeIds) ? body.mistakeIds.map(String) : [],
        learningRecords: Array.isArray(body.learningRecords) ? (body.learningRecords as Record<string, unknown>[]) : [],
        note: String(body.note ?? ''),
      });
      sendJson(res, 201, { share });
      return true;
    }

    const stuRevokeShareMatch = /^\/api\/teaching\/student\/shares\/([^/]+)\/revoke$/.exec(pathname);
    if (stuRevokeShareMatch && method === 'POST') {
      const share = teachingStore.revokeStudentShare(principal, decodeURIComponent(stuRevokeShareMatch[1]!));
      sendJson(res, 200, { share });
      return true;
    }

    if (pathname === '/api/teaching/teacher/shares' && method === 'GET') {
      sendJson(res, 200, { shares: teachingStore.listTeacherReceivedShares(principal) });
      return true;
    }

    const shareDetailMatch = /^\/api\/teaching\/student-shares\/([^/]+)$/.exec(pathname);
    if (shareDetailMatch && method === 'GET') {
      sendJson(res, 200, teachingStore.getStudentShareDetail(principal, decodeURIComponent(shareDetailMatch[1]!)));
      return true;
    }

    const shareCommentMatch = /^\/api\/teaching\/student-shares\/([^/]+)\/comments$/.exec(pathname);
    if (shareCommentMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const comment = teachingStore.addShareComment(
        principal,
        decodeURIComponent(shareCommentMatch[1]!),
        String(body.content ?? ''),
      );
      sendJson(res, 201, { comment });
      return true;
    }

    // ------------------------------------------------------------------ Handout Studio Presets
    if (pathname === '/api/teaching/handouts' && method === 'GET') {
      sendJson(res, 200, { handouts: teachingStore.listHandoutPresets(principal) });
      return true;
    }

    if (pathname === '/api/teaching/handouts' && method === 'POST') {
      const body = await readJsonBody(req);
      const handout = teachingStore.saveHandoutPreset(principal, {
        title: String(body.title ?? ''),
        templateId: String(body.templateId ?? 'handout_lecture'),
        options: (body.options && typeof body.options === 'object' ? body.options : {}) as Record<string, unknown>,
        items: Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [],
      });
      sendJson(res, 201, { handout });
      return true;
    }

    const handoutItemMatch = /^\/api\/teaching\/handouts\/([^/]+)$/.exec(pathname);
    if (handoutItemMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      const handout = teachingStore.saveHandoutPreset(principal, {
        id: decodeURIComponent(handoutItemMatch[1]!),
        title: String(body.title ?? ''),
        templateId: String(body.templateId ?? 'handout_lecture'),
        options: (body.options && typeof body.options === 'object' ? body.options : {}) as Record<string, unknown>,
        items: Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [],
      });
      sendJson(res, 200, { handout });
      return true;
    }

    if (handoutItemMatch && method === 'DELETE') {
      teachingStore.deleteHandoutPreset(principal, decodeURIComponent(handoutItemMatch[1]!));
      sendJson(res, 200, { ok: true });
      return true;
    }

    sendJson(res, 404, { error: 'Unknown teaching API endpoint' });
    return true;
  } catch (error) {
    if (error instanceof TeachingError) {
      sendJson(res, error.status, { error: error.message, ...(error.details ? { details: error.details } : {}) });
      return true;
    }
    sendJson(res, 500, { error: error instanceof Error ? error.message : 'Internal Server Error' });
    return true;
  }
}
