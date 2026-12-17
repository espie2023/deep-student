/**
 * Typed HTTP client for Phase 2 (`/api/teaching/*`).
 */

export type QuestionType = 'single_choice' | 'multi_choice' | 'fill_blank' | 'true_false' | 'subjective';
export type ShareLevel = 'user' | 'class' | 'subject_grade' | 'school';
export type MasteryStatus = 'pending_correction' | 'corrected' | 'mastered';
export type ErrorReasonType = 'concept' | 'reading' | 'method' | 'calculation' | 'expression' | 'other';
export type MistakeOriginType = 'assignment_auto' | 'manual_record' | 'student_authored' | 'ai_variant';

export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
}

export type ShareableResourceType =
  | 'diagnosis'
  | 'diagnosis_folder'
  | 'question'
  | 'exam'
  | 'exam_sheet'
  | 'note'
  | 'mindmap'
  | 'translation'
  | 'file'
  | 'folder'
  | 'media'
  | 'deck'
  | 'rubric';

export interface TeachingContext {
  subjects: Array<{ id: string; name: string; code: string }>;
  grades: Array<{ id: string; name: string }>;
  classes: Array<{ id: string; name: string; gradeId: string | null }>;
  teachingLinks: Array<{ id: string; subjectId: string; teacherId: string; studentId: string; status: string }>;
  linkedStudents: UserSummary[];
  linkedTeachers: UserSummary[];
  colleagueTeachers: UserSummary[];
  myTeacherSubjects: Array<{ id: string; subjectId: string; gradeId: string | null }>;
  allTeachers?: UserSummary[];
  allStudents?: UserSummary[];
}

export interface TeacherQuestionItem {
  id: string;
  ownerId: string;
  subjectId: string;
  gradeId: string | null;
  questionType: QuestionType;
  stem: string;
  options: string[];
  answer: string;
  explanation: string;
  difficulty: 'easy' | 'medium' | 'hard';
  knowledgePoints: string[];
  tags: string[];
  status: 'draft' | 'published' | 'archived';
  version: number;
  originQuestionId: string | null;
  allowReshare: boolean;
  updatedAt: string;
}

export interface SharedQuestionItem extends TeacherQuestionItem {
  shareId: string;
  shareLevel: ShareLevel;
  sharePermission: string;
  sharedBy: string;
  personalTags: string[];
}

export interface ResourceShareItem {
  id: string;
  resourceType?: ShareableResourceType;
  resourceId: string;
  resourceTitle?: string;
  resourceMeta?: Record<string, unknown>;
  granterId?: string;
  shareLevel: ShareLevel;
  targetUserId: string | null;
  targetClassId: string | null;
  targetSubjectId: string | null;
  targetGradeId: string | null;
  permission: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface EnrichedResourceShareItem extends ResourceShareItem {
  resourceType: ShareableResourceType;
  resourceTitle: string;
  resourceMeta: Record<string, unknown>;
  granterId: string;
  granterName: string;
  targetUserName: string | null;
  targetClassName: string | null;
  targetSubjectName: string | null;
  targetGradeName: string | null;
  targetFolderId?: string | null;
  targetFolderName?: string | null;
  category: 'class' | 'school' | 'teacher';
}

export type QbankFolderScope = 'personal' | 'school' | 'subject';

export interface QbankFolderItem {
  id: string;
  schoolId: string;
  scope: QbankFolderScope;
  ownerId: string;
  ownerName: string;
  parentId: string | null;
  subjectId: string | null;
  subjectName: string | null;
  name: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  shareCount?: number;
}

export interface QbankFolderExamEntry {
  examId: string;
  examTitle: string;
  folderId: string | null;
  ownerId: string;
  ownerName: string;
  updatedAt: string;
}

export interface QbankWorkspaceDirectoryPayload {
  personalFolders: QbankFolderItem[];
  publicSchoolFolders: QbankFolderItem[];
  publicSubjectFolders: QbankFolderItem[];
  itemFolderMap: Record<string, string | null>;
  ownerNamesByExamId: Record<string, string>;
  myShares: EnrichedResourceShareItem[];
  receivedExamShares: EnrichedResourceShareItem[];
  receivedFolderShares: EnrichedResourceShareItem[];
  canManagePublicFolders: boolean;
}

export interface SharedFolderContentsPayload {
  folder: QbankFolderItem;
  breadcrumbs: Array<{ id: string; name: string }>;
  subfolders: QbankFolderItem[];
  exams: QbankFolderExamEntry[];
  grantShare: EnrichedResourceShareItem | null;
}

export interface DiagnosisFolderItemEntry {
  diagnosisId: string;
  title: string;
  status: string;
  subject: string;
  grade: string;
  student: string;
  exam: string;
  folderId: string | null;
  ownerId: string;
  ownerName: string;
  updatedAt: string;
}

export interface DiagnosisWorkspaceDirectoryPayload {
  personalFolders: QbankFolderItem[];
  publicSchoolFolders: QbankFolderItem[];
  publicSubjectFolders: QbankFolderItem[];
  itemFolderMap: Record<string, string | null>;
  ownerNamesByDiagnosisId: Record<string, string>;
  myShares: EnrichedResourceShareItem[];
  receivedDiagnosisShares: EnrichedResourceShareItem[];
  receivedFolderShares: EnrichedResourceShareItem[];
  canManagePublicFolders: boolean;
}

export interface SharedDiagnosisFolderContentsPayload {
  folder: QbankFolderItem;
  breadcrumbs: Array<{ id: string; name: string }>;
  subfolders: QbankFolderItem[];
  diagnoses: DiagnosisFolderItemEntry[];
  grantShare: EnrichedResourceShareItem | null;
}

export interface AdminAssignmentOverviewItem extends AssignmentItem {
  teacherName: string;
  subjectName: string;
  totalRecipients: number;
  submittedCount: number;
  gradedCount: number;
}

export interface AdminStudentShareOverviewItem extends StudentShareItem {
  studentName: string;
  teacherName: string;
  subjectName: string;
  commentCount: number;
}

export interface AssignmentItem {
  id: string;
  teacherId: string;
  subjectId: string;
  title: string;
  instructions: string;
  status: 'draft' | 'published' | 'recalled';
  dueAt: string | null;
  answerReleasePolicy: 'after_grade' | 'after_deadline';
  recallReason: string | null;
  draftItems: Array<{ questionId: string; score: number; sortOrder: number }>;
  draftStudentIds: string[];
  draftClassIds: string[];
  publishedAt: string | null;
}

export interface AssignmentItemSnapshot {
  id: string;
  sortOrder: number;
  score: number;
  questionType: QuestionType;
  stem: string;
  options: string[];
  answer?: string;
  explanation?: string;
}

export interface SubmissionItem {
  id: string;
  studentAssignmentId: string;
  attemptNo: number;
  status: 'draft' | 'submitted' | 'returned' | 'graded';
  submittedAt: string | null;
  gradedAt: string | null;
  totalScore: number | null;
  teacherComment: string;
  answers: Array<{
    id: string;
    assignmentItemId: string;
    answerText: string;
    autoScore: number | null;
    finalScore: number | null;
    isCorrect: boolean | null;
    teacherFeedback: string;
  }>;
}

export interface StudentAssignmentListItem {
  studentAssignment: {
    id: string;
    assignmentId: string;
    status: 'pending' | 'submitted' | 'graded' | 'expired' | 'recalled';
    finalScore: number | null;
    publishedAt: string;
  };
  title: string;
  subjectId: string;
  teacherId: string;
  dueAt: string | null;
  answerReleasePolicy: 'after_grade' | 'after_deadline';
  recallReason: string | null;
}

export interface StudentMistakeItem {
  id: string;
  subjectId: string;
  originType: MistakeOriginType;
  questionType: QuestionType;
  stem: string;
  options: string[];
  referenceAnswer: string;
  studentAnswer: string;
  explanation: string;
  errorReasonType: ErrorReasonType | null;
  errorReasonNote: string;
  correctionContent: string;
  masteryStatus: MasteryStatus;
  sources: Array<{
    id: string;
    assignmentTitle: string;
    score: number;
    maxScore: number;
    teacherFeedback: string;
    isActive: boolean;
  }>;
  updatedAt: string;
}

export interface StudentShareItem {
  id: string;
  studentId: string;
  teacherId: string;
  subjectId: string;
  note: string;
  snapshot: {
    mistakes: Array<Record<string, unknown>>;
    learningRecords: Array<Record<string, unknown>>;
  };
  status: 'active' | 'revoked';
  createdAt: string;
  revokedAt: string | null;
}

export interface ShareCommentItem {
  id: string;
  shareId: string;
  authorId: string;
  content: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  refType: string;
  refId: string;
  isRead: boolean;
  createdAt: string;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `请求失败 (${res.status})`);
  }
  return data as T;
}

export const teachingApi = {
  getContext: () => reqJson<TeachingContext>('/api/teaching/context'),
  listNotifications: () => reqJson<{ notifications: NotificationItem[] }>('/api/teaching/notifications'),
  markNotificationRead: (id: string) =>
    reqJson<{ ok: true }>(`/api/teaching/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }),

  // Teacher QBank
  listMyQuestions: () => reqJson<{ questions: TeacherQuestionItem[] }>('/api/teaching/questions'),
  createQuestion: (input: {
    subjectId: string;
    gradeId?: string | null;
    questionType: QuestionType;
    stem: string;
    options?: string[];
    answer: string;
    explanation?: string;
    difficulty?: 'easy' | 'medium' | 'hard';
    status?: 'draft' | 'published';
  }) => reqJson<{ question: TeacherQuestionItem }>('/api/teaching/questions', { method: 'POST', body: JSON.stringify(input) }),
  listSharedQuestions: (shareLevel?: ShareLevel) =>
    reqJson<{ questions: SharedQuestionItem[] }>(
      `/api/teaching/questions/shared${shareLevel ? `?shareLevel=${encodeURIComponent(shareLevel)}` : ''}`,
    ),
  shareQuestion: (
    questionId: string,
    input: { shareLevel: ShareLevel; targetUserId?: string | null; targetClassId?: string | null; targetGradeId?: string | null },
  ) =>
    reqJson<{ share: ResourceShareItem }>(`/api/teaching/questions/${encodeURIComponent(questionId)}/shares`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listQuestionShares: (questionId: string) =>
    reqJson<{ shares: ResourceShareItem[] }>(`/api/teaching/questions/${encodeURIComponent(questionId)}/shares`),
  revokeShare: (shareId: string) =>
    reqJson<{ ok: true }>(`/api/teaching/shares/${encodeURIComponent(shareId)}/revoke`, { method: 'POST' }),
  copySharedQuestion: (questionId: string) =>
    reqJson<{ question: TeacherQuestionItem }>(`/api/teaching/questions/${encodeURIComponent(questionId)}/copy`, {
      method: 'POST',
    }),

  // Teacher Assignments & Grading
  listTeacherAssignments: () => reqJson<{ assignments: AssignmentItem[] }>('/api/teaching/assignments'),
  createAssignment: (input: {
    subjectId: string;
    title: string;
    instructions?: string;
    dueAt?: string | null;
    answerReleasePolicy?: 'after_grade' | 'after_deadline';
    items: Array<{ questionId: string; score: number; sortOrder: number }>;
    studentIds: string[];
    classIds?: string[];
  }) => reqJson<{ assignment: AssignmentItem }>('/api/teaching/assignments', { method: 'POST', body: JSON.stringify(input) }),
  publishAssignment: (assignmentId: string) =>
    reqJson<{ assignment: AssignmentItem }>(`/api/teaching/assignments/${encodeURIComponent(assignmentId)}/publish`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  recallAssignment: (assignmentId: string, reason: string) =>
    reqJson<{ assignment: AssignmentItem }>(`/api/teaching/assignments/${encodeURIComponent(assignmentId)}/recall`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  getAssignmentSubmissions: (assignmentId: string) =>
    reqJson<{
      assignment: AssignmentItem;
      items: AssignmentItemSnapshot[];
      records: Array<{
        studentAssignment: { id: string; studentId: string; status: string; finalScore: number | null };
        studentName: string;
        submissions: SubmissionItem[];
      }>;
    }>(`/api/teaching/assignments/${encodeURIComponent(assignmentId)}/submissions`),
  gradeSubmission: (
    submissionId: string,
    input: { teacherComment?: string; grades: Array<{ assignmentItemId: string; score: number; teacherFeedback?: string }> },
  ) =>
    reqJson<{ submission: SubmissionItem }>(`/api/teaching/submissions/${encodeURIComponent(submissionId)}/grade`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  returnSubmission: (submissionId: string, comment: string) =>
    reqJson<{ submission: SubmissionItem }>(`/api/teaching/submissions/${encodeURIComponent(submissionId)}/return`, {
      method: 'POST',
      body: JSON.stringify({ comment }),
    }),

  // Student Assignments
  listStudentAssignments: () => reqJson<{ assignments: StudentAssignmentListItem[] }>('/api/teaching/student/assignments'),
  getStudentAssignmentDetail: (saId: string) =>
    reqJson<{
      studentAssignment: { id: string; status: string; finalScore: number | null };
      assignment: { id: string; title: string; instructions: string; dueAt: string | null; recallReason: string | null };
      answersVisible: boolean;
      items: AssignmentItemSnapshot[];
      submissions: SubmissionItem[];
    }>(`/api/teaching/student/assignments/${encodeURIComponent(saId)}`),
  submitStudentAssignment: (
    saId: string,
    submit: boolean,
    answers: Array<{ assignmentItemId: string; answerText: string }>,
  ) =>
    reqJson<{ submission: SubmissionItem }>(
      `/api/teaching/student/assignments/${encodeURIComponent(saId)}/${submit ? 'submit' : 'draft'}`,
      { method: 'POST', body: JSON.stringify({ answers }) },
    ),

  // Student Mistakes & Self-Authoring
  listStudentMistakes: (originType?: MistakeOriginType) =>
    reqJson<{ mistakes: StudentMistakeItem[] }>(
      `/api/teaching/student/mistakes${originType ? `?originType=${encodeURIComponent(originType)}` : ''}`,
    ),
  createStudentMistake: (input: {
    subjectId: string;
    originType: 'manual_record' | 'student_authored';
    questionType?: QuestionType;
    stem: string;
    referenceAnswer?: string;
    studentAnswer?: string;
    explanation?: string;
    errorReasonNote?: string;
    correctionContent?: string;
  }) =>
    reqJson<{ mistake: StudentMistakeItem }>('/api/teaching/student/mistakes', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateStudentMistake: (
    id: string,
    patch: {
      errorReasonType?: ErrorReasonType | null;
      errorReasonNote?: string;
      correctionContent?: string;
      masteryStatus?: MasteryStatus;
    },
  ) =>
    reqJson<{ mistake: StudentMistakeItem }>(`/api/teaching/student/mistakes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  hideStudentMistake: (id: string) =>
    reqJson<{ ok: true }>(`/api/teaching/student/mistakes/${encodeURIComponent(id)}/hide`, { method: 'POST' }),

  // Student Directed Shares & Teacher Feedback
  listStudentShares: () => reqJson<{ shares: StudentShareItem[] }>('/api/teaching/student/shares'),
  createStudentShare: (input: { teacherId: string; subjectId: string; mistakeIds: string[]; note?: string }) =>
    reqJson<{ share: StudentShareItem }>('/api/teaching/student/shares', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  revokeStudentShare: (shareId: string) =>
    reqJson<{ share: StudentShareItem }>(`/api/teaching/student/shares/${encodeURIComponent(shareId)}/revoke`, {
      method: 'POST',
    }),
  listTeacherShares: () => reqJson<{ shares: StudentShareItem[] }>('/api/teaching/teacher/shares'),
  getShareDetail: (shareId: string) =>
    reqJson<{ share: StudentShareItem; comments: ShareCommentItem[] }>(
      `/api/teaching/student-shares/${encodeURIComponent(shareId)}`,
    ),
  addShareComment: (shareId: string, content: string) =>
    reqJson<{ comment: ShareCommentItem }>(`/api/teaching/student-shares/${encodeURIComponent(shareId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  // Unified Multi-Object Resource Sharing (Class-A Objects)
  listMyResourceShares: (params?: { resourceType?: ShareableResourceType; resourceId?: string; includeRevoked?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.resourceType) qs.set('resourceType', params.resourceType);
    if (params?.resourceId) qs.set('resourceId', params.resourceId);
    if (params?.includeRevoked) qs.set('includeRevoked', '1');
    const q = qs.toString();
    return reqJson<{ shares: EnrichedResourceShareItem[] }>(`/api/resources/shares/mine${q ? `?${q}` : ''}`);
  },
  listReceivedResourceShares: (params?: {
    resourceType?: ShareableResourceType;
    category?: 'class' | 'school' | 'teacher';
    classId?: string;
    subjectId?: string;
    gradeId?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.resourceType) qs.set('resourceType', params.resourceType);
    if (params?.category) qs.set('category', params.category);
    if (params?.classId) qs.set('classId', params.classId);
    if (params?.subjectId) qs.set('subjectId', params.subjectId);
    if (params?.gradeId) qs.set('gradeId', params.gradeId);
    const q = qs.toString();
    return reqJson<{ shares: EnrichedResourceShareItem[] }>(`/api/resources/shares/received${q ? `?${q}` : ''}`);
  },
  createResourceShare: (input: {
    resourceType: ShareableResourceType;
    resourceId: string;
    resourceTitle?: string;
    resourceMeta?: Record<string, unknown>;
    shareLevel: ShareLevel;
    targetUserId?: string | null;
    targetClassId?: string | null;
    targetSubjectId?: string | null;
    targetGradeId?: string | null;
    permission?: 'view' | 'copy' | 'use_in_assignment';
  }) =>
    reqJson<{ share: EnrichedResourceShareItem }>('/api/resources/shares', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  revokeResourceShare: (shareId: string) =>
    reqJson<{ ok: true }>(`/api/resources/shares/${encodeURIComponent(shareId)}/revoke`, { method: 'POST' }),

  // QBank Folders, Public Directories & Dynamic Folder Sharing
  getQbankWorkspaceDirectory: (examIds?: readonly string[]) => {
    const qs = new URLSearchParams();
    if (examIds && examIds.length > 0) qs.set('examIds', examIds.join(','));
    const q = qs.toString();
    return reqJson<QbankWorkspaceDirectoryPayload>(`/api/qbank/workspace${q ? `?${q}` : ''}`);
  },
  createQbankFolder: (input: {
    scope?: QbankFolderScope;
    name: string;
    parentId?: string | null;
    subjectId?: string | null;
  }) =>
    reqJson<{ folder: QbankFolderItem }>('/api/qbank/folders', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateQbankFolder: (
    folderId: string,
    patch: { name?: string; parentId?: string | null; subjectId?: string | null },
  ) =>
    reqJson<{ folder: QbankFolderItem }>(`/api/qbank/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteQbankFolder: (folderId: string) =>
    reqJson<{ ok: true }>(`/api/qbank/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' }),
  moveExamToQbankFolder: (input: {
    examId: string;
    folderId: string | null;
    examTitle?: string;
    updatedAt?: string;
  }) =>
    reqJson<{ examId: string; folderId: string | null; inheritedShares: EnrichedResourceShareItem[] }>(
      '/api/qbank/folders/move-exam',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  syncQbankExamDirectoryEntries: (items: Array<{ examId: string; examTitle: string; updatedAt?: string }>) =>
    reqJson<{ ok: true }>('/api/qbank/folders/sync-exams', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  getSharedFolderContents: (folderId: string) =>
    reqJson<SharedFolderContentsPayload>(
      `/api/qbank/folders/${encodeURIComponent(folderId)}/shared-contents`,
    ),

  // Diagnosis Folders, Public Directories & Dynamic Folder Sharing
  getDiagnosisWorkspaceDirectory: () =>
    reqJson<DiagnosisWorkspaceDirectoryPayload>('/api/teaching/diagnoses/workspace'),
  createDiagnosisFolder: (input: {
    scope?: QbankFolderScope;
    name: string;
    parentId?: string | null;
    subjectId?: string | null;
  }) =>
    reqJson<{ folder: QbankFolderItem }>('/api/teaching/diagnoses/folders', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateDiagnosisFolder: (
    folderId: string,
    patch: { name?: string; parentId?: string | null; subjectId?: string | null },
  ) =>
    reqJson<{ folder: QbankFolderItem }>(`/api/teaching/diagnoses/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteDiagnosisFolder: (folderId: string) =>
    reqJson<{ ok: true }>(`/api/teaching/diagnoses/folders/${encodeURIComponent(folderId)}`, {
      method: 'DELETE',
    }),
  moveDiagnosisToFolder: (input: { diagnosisId: string; folderId: string | null }) =>
    reqJson<{ diagnosisId: string; folderId: string | null; inheritedShares: EnrichedResourceShareItem[] }>(
      '/api/teaching/diagnoses/folders/move-item',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  getSharedDiagnosisFolderContents: (folderId: string) =>
    reqJson<SharedDiagnosisFolderContentsPayload>(
      `/api/teaching/diagnoses/folders/${encodeURIComponent(folderId)}/shared-contents`,
    ),

  // Admin Campus-Wide Teaching Governance
  listAdminShares: (params?: {
    resourceType?: ShareableResourceType;
    shareLevel?: ShareLevel;
    granterId?: string;
    targetClassId?: string;
    targetSubjectId?: string;
    includeRevoked?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.resourceType) qs.set('resourceType', params.resourceType);
    if (params?.shareLevel) qs.set('shareLevel', params.shareLevel);
    if (params?.granterId) qs.set('granterId', params.granterId);
    if (params?.targetClassId) qs.set('targetClassId', params.targetClassId);
    if (params?.targetSubjectId) qs.set('targetSubjectId', params.targetSubjectId);
    if (params?.includeRevoked) qs.set('includeRevoked', '1');
    const q = qs.toString();
    return reqJson<{ shares: EnrichedResourceShareItem[] }>(`/api/teaching/admin/shares${q ? `?${q}` : ''}`);
  },
  listAdminAssignments: (params?: { teacherId?: string; subjectId?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.teacherId) qs.set('teacherId', params.teacherId);
    if (params?.subjectId) qs.set('subjectId', params.subjectId);
    if (params?.status) qs.set('status', params.status);
    const q = qs.toString();
    return reqJson<{ assignments: AdminAssignmentOverviewItem[] }>(`/api/teaching/admin/assignments${q ? `?${q}` : ''}`);
  },
  listAdminFeedbacks: (params?: { teacherId?: string; studentId?: string; subjectId?: string; status?: 'active' | 'revoked' }) => {
    const qs = new URLSearchParams();
    if (params?.teacherId) qs.set('teacherId', params.teacherId);
    if (params?.studentId) qs.set('studentId', params.studentId);
    if (params?.subjectId) qs.set('subjectId', params.subjectId);
    if (params?.status) qs.set('status', params.status);
    const q = qs.toString();
    return reqJson<{ feedbacks: AdminStudentShareOverviewItem[] }>(`/api/teaching/admin/feedbacks${q ? `?${q}` : ''}`);
  },
};
