/**
 * Shared domain types for Phase 2:
 * - Teacher Question Bank & 3-level + targeted sharing
 * - Assignment authoring, frozen snapshots, submissions & grading
 * - Student Mistake Book, corrections, self-authored questions
 * - Student directed snapshot shares & teacher feedback
 */

export type QuestionType = 'single_choice' | 'multi_choice' | 'fill_blank' | 'true_false' | 'subjective';
export type QuestionStatus = 'draft' | 'published' | 'archived';
export type ShareLevel = 'user' | 'class' | 'subject_grade' | 'school';
export type SharePermission = 'view' | 'copy' | 'use_in_assignment' | 'edit';

export interface TeacherQuestionRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly ownerId: string;
  readonly subjectId: string;
  readonly gradeId: string | null;
  readonly questionType: QuestionType;
  readonly stem: string;
  readonly options: readonly string[];
  readonly answer: string;
  readonly explanation: string;
  readonly difficulty: 'easy' | 'medium' | 'hard';
  readonly knowledgePoints: readonly string[];
  readonly tags: readonly string[];
  readonly attachments: readonly string[];
  readonly status: QuestionStatus;
  readonly version: number;
  readonly originQuestionId: string | null;
  readonly originOwnerId: string | null;
  readonly allowReshare: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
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

export interface ResourceShareRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly resourceType: ShareableResourceType;
  readonly resourceId: string;
  readonly resourceTitle: string;
  readonly resourceMeta: Record<string, unknown>;
  readonly granterId: string;
  readonly shareLevel: ShareLevel;
  readonly targetUserId: string | null;
  readonly targetClassId: string | null;
  readonly targetSubjectId: string | null;
  readonly targetGradeId: string | null;
  readonly permission: SharePermission;
  readonly allowReshare: boolean;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

export interface EnrichedResourceShareRecord extends ResourceShareRecord {
  readonly granterName: string;
  readonly targetUserName: string | null;
  readonly targetClassName: string | null;
  readonly targetSubjectName: string | null;
  readonly targetGradeName: string | null;
  readonly targetFolderId: string | null;
  readonly targetFolderName: string | null;
  /** Unified UI category bucket: 'class' (class + subject_grade), 'school', or 'teacher' (targeted user). */
  readonly category: 'class' | 'school' | 'teacher';
}

export type QbankFolderScope = 'personal' | 'school' | 'subject';

export interface QbankFolderRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly scope: QbankFolderScope;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly parentId: string | null;
  readonly subjectId: string | null;
  readonly subjectName: string | null;
  readonly name: string;
  readonly sortOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly shareCount?: number;
}

export interface QbankFolderExamEntry {
  readonly examId: string;
  readonly examTitle: string;
  readonly folderId: string | null;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly updatedAt: string;
}

export interface QbankWorkspaceDirectoryPayload {
  readonly personalFolders: QbankFolderRecord[];
  readonly publicSchoolFolders: QbankFolderRecord[];
  readonly publicSubjectFolders: QbankFolderRecord[];
  readonly itemFolderMap: Record<string, string | null>;
  readonly ownerNamesByExamId: Record<string, string>;
  readonly myShares: EnrichedResourceShareRecord[];
  readonly receivedExamShares: EnrichedResourceShareRecord[];
  readonly receivedFolderShares: EnrichedResourceShareRecord[];
  readonly canManagePublicFolders: boolean;
}

export interface SharedFolderContentsPayload {
  readonly folder: QbankFolderRecord;
  readonly breadcrumbs: Array<{ id: string; name: string }>;
  readonly subfolders: QbankFolderRecord[];
  readonly exams: QbankFolderExamEntry[];
  readonly grantShare: EnrichedResourceShareRecord | null;
}

export interface DiagnosisFolderItemEntry {
  readonly diagnosisId: string;
  readonly title: string;
  readonly status: string;
  readonly subject: string;
  readonly grade: string;
  readonly student: string;
  readonly exam: string;
  readonly folderId: string | null;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly updatedAt: string;
}

export interface DiagnosisWorkspaceDirectoryPayload {
  readonly personalFolders: QbankFolderRecord[];
  readonly publicSchoolFolders: QbankFolderRecord[];
  readonly publicSubjectFolders: QbankFolderRecord[];
  readonly itemFolderMap: Record<string, string | null>;
  readonly ownerNamesByDiagnosisId: Record<string, string>;
  readonly myShares: EnrichedResourceShareRecord[];
  readonly receivedDiagnosisShares: EnrichedResourceShareRecord[];
  readonly receivedFolderShares: EnrichedResourceShareRecord[];
  readonly canManagePublicFolders: boolean;
}

export interface SharedDiagnosisFolderContentsPayload {
  readonly folder: QbankFolderRecord;
  readonly breadcrumbs: Array<{ id: string; name: string }>;
  readonly subfolders: QbankFolderRecord[];
  readonly diagnoses: DiagnosisFolderItemEntry[];
  readonly grantShare: EnrichedResourceShareRecord | null;
}

export interface AdminAssignmentOverview extends AssignmentRecord {
  readonly teacherName: string;
  readonly subjectName: string;
  readonly totalRecipients: number;
  readonly submittedCount: number;
  readonly gradedCount: number;
}

export interface AdminStudentShareOverview extends StudentShareRecord {
  readonly studentName: string;
  readonly teacherName: string;
  readonly subjectName: string;
  readonly commentCount: number;
}

export interface SharedQuestionView extends TeacherQuestionRecord {
  readonly shareId: string;
  readonly shareLevel: ShareLevel;
  readonly sharePermission: SharePermission;
  readonly sharedBy: string;
  readonly personalTags: readonly string[];
}

export type AssignmentStatus = 'draft' | 'published' | 'recalled';
export type AnswerReleasePolicy = 'after_grade' | 'after_deadline';
export type StudentAssignmentStatus = 'pending' | 'submitted' | 'graded' | 'expired' | 'recalled';
export type SubmissionStatus = 'draft' | 'submitted' | 'returned' | 'graded';

export interface AssignmentItemDraft {
  readonly questionId: string;
  readonly score: number;
  readonly sortOrder: number;
}

export interface AssignmentItemSnapshot {
  readonly id: string;
  readonly assignmentId: string;
  readonly sortOrder: number;
  readonly score: number;
  readonly sourceQuestionId: string;
  readonly sourceQuestionVersion: number;
  readonly questionType: QuestionType;
  readonly stem: string;
  readonly options: readonly string[];
  readonly answer: string;
  readonly explanation: string;
  readonly knowledgePoints: readonly string[];
  readonly attachments: readonly string[];
}

export interface AssignmentRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly teacherId: string;
  readonly subjectId: string;
  readonly title: string;
  readonly instructions: string;
  readonly status: AssignmentStatus;
  readonly dueAt: string | null;
  readonly answerReleasePolicy: AnswerReleasePolicy;
  readonly recallReason: string | null;
  readonly draftItems: readonly AssignmentItemDraft[];
  readonly draftStudentIds: readonly string[];
  readonly draftClassIds: readonly string[];
  readonly publishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StudentAssignmentRecord {
  readonly id: string;
  readonly assignmentId: string;
  readonly studentId: string;
  readonly status: StudentAssignmentStatus;
  readonly dueAtOverride: string | null;
  readonly latestSubmissionId: string | null;
  readonly finalScore: number | null;
  readonly publishedAt: string;
  readonly updatedAt: string;
}

export interface SubmissionAnswerRecord {
  readonly id: string;
  readonly submissionId: string;
  readonly assignmentItemId: string;
  readonly answerText: string;
  readonly attachments: readonly string[];
  readonly autoScore: number | null;
  readonly finalScore: number | null;
  readonly isCorrect: boolean | null;
  readonly teacherFeedback: string;
  readonly updatedAt: string;
}

export interface AssignmentSubmissionRecord {
  readonly id: string;
  readonly studentAssignmentId: string;
  readonly attemptNo: number;
  readonly status: SubmissionStatus;
  readonly submittedAt: string | null;
  readonly gradedAt: string | null;
  readonly gradedBy: string | null;
  readonly totalScore: number | null;
  readonly teacherComment: string;
  readonly answers: readonly SubmissionAnswerRecord[];
}

export interface GradingRevisionRecord {
  readonly id: string;
  readonly submissionAnswerId: string;
  readonly operatorId: string;
  readonly oldScore: number | null;
  readonly newScore: number;
  readonly reason: string;
  readonly createdAt: string;
}

export type MistakeOriginType = 'assignment_auto' | 'manual_record' | 'student_authored' | 'ai_variant';
export type MasteryStatus = 'pending_correction' | 'corrected' | 'mastered';
export type ErrorReasonType = 'concept' | 'reading' | 'method' | 'calculation' | 'expression' | 'other';

export interface MistakeSourceRecord {
  readonly id: string;
  readonly mistakeId: string;
  readonly studentId: string;
  readonly submissionAnswerId: string;
  readonly assignmentId: string;
  readonly assignmentTitle: string;
  readonly questionStem: string;
  readonly studentAnswer: string;
  readonly teacherFeedback: string;
  readonly score: number;
  readonly maxScore: number;
  readonly isActive: boolean;
  readonly createdAt: string;
}

export interface StudentMistakeRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly studentId: string;
  readonly subjectId: string;
  readonly originType: MistakeOriginType;
  readonly questionType: QuestionType;
  readonly stem: string;
  readonly options: readonly string[];
  readonly referenceAnswer: string;
  readonly studentAnswer: string;
  readonly explanation: string;
  readonly knowledgePoints: readonly string[];
  readonly attachments: readonly string[];
  readonly errorReasonType: ErrorReasonType | null;
  readonly errorReasonNote: string;
  readonly correctionContent: string;
  readonly correctionImages: readonly string[];
  readonly masteryStatus: MasteryStatus;
  readonly isHidden: boolean;
  readonly sourceQuestionId: string | null;
  readonly sources: readonly MistakeSourceRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StudentShareRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly studentId: string;
  readonly teacherId: string;
  readonly subjectId: string;
  readonly note: string;
  readonly snapshot: {
    readonly mistakes: readonly Record<string, unknown>[];
    readonly learningRecords: readonly Record<string, unknown>[];
  };
  readonly attachments: readonly string[];
  readonly status: 'active' | 'revoked';
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

export interface ShareCommentRecord {
  readonly id: string;
  readonly shareId: string;
  readonly authorId: string;
  readonly content: string;
  readonly createdAt: string;
}

export interface NotificationRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly recipientId: string;
  readonly type: string;
  readonly title: string;
  readonly refType: string;
  readonly refId: string;
  readonly isRead: boolean;
  readonly createdAt: string;
}
