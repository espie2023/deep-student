import { diagnosisRequest } from '../server/workspace-teaching/diagnosis.ts';
import { authorizeHostCommand, isQuotaMeteredAiCommand } from '../server/workspace-auth/scope-guard.ts';
/**
 * Phase 2 acceptance test suite matching 师生工作台需求文档.md §7 (A02 - A09)
 * plus 3-level sharing (School / Subject+Grade / Class) and Student Self-Authored Questions.
 *
 * Test topology:
 * - 2 same-subject math teachers: teacherMathA, teacherMathB
 * - 1 different-subject physics teacher: teacherPhys
 * - 2 students: studentA (linked to BOTH math teachers), studentB (linked ONLY to teacherMathA)
 */
import { describe, expect, it } from 'vitest';
import { LocalIdentityProvider } from '../server/workspace-auth/provider.ts';
import { DEFAULT_SCHOOL_ID } from '../server/workspace-auth/schema.ts';
import { WorkspaceAuthStore } from '../server/workspace-auth/store.ts';
import { TeachingError, WorkspaceTeachingStore } from '../server/workspace-teaching/store.ts';
import { createTenantIsolationHook } from '../server/workspace-teaching/tenant-isolation.ts';

async function setupCampusFixture() {
  const authStore = new WorkspaceAuthStore(':memory:');
  const teachingStore = new WorkspaceTeachingStore(':memory:', authStore);
  const provider = new LocalIdentityProvider(authStore);

  const grade1 = authStore.createGrade({ name: '高一' });
  const class1 = authStore.createClass({ name: '高一(1)班', gradeId: grade1.id });

  const teacherMathA = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 't_math_a',
    displayName: '数学老师甲',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });
  const teacherMathB = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 't_math_b',
    displayName: '数学老师乙',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });
  const teacherPhys = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 't_phys',
    displayName: '物理老师',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });
  const studentA = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'stu_a',
    displayName: '学生甲',
    tempPassword: 'Password123!',
    roleIds: ['role_student'],
    mustChangePassword: false,
  });
  const studentB = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'stu_b',
    displayName: '学生乙',
    tempPassword: 'Password123!',
    roleIds: ['role_student'],
    mustChangePassword: false,
  });

  // Configure teacher subjects
  authStore.setTeacherSubjects(teacherMathA.id, [{ subjectId: 'subj_math', gradeId: grade1.id }]);
  authStore.setTeacherSubjects(teacherMathB.id, [{ subjectId: 'subj_math', gradeId: grade1.id }]);
  authStore.setTeacherSubjects(teacherPhys.id, [{ subjectId: 'subj_physics', gradeId: grade1.id }]);

  // Class memberships
  authStore.addClassMembership({ classId: class1.id, userId: teacherMathA.id, memberRole: 'subject_teacher', subjectId: 'subj_math' });
  authStore.addClassMembership({ classId: class1.id, userId: teacherMathB.id, memberRole: 'subject_teacher', subjectId: 'subj_math' });
  authStore.addClassMembership({ classId: class1.id, userId: studentA.id, memberRole: 'student' });

  // Teaching links: studentA <-> mathA & mathB; studentB <-> mathA only
  const linkA_StuA = authStore.createTeacherStudentLink({ subjectId: 'subj_math', teacherId: teacherMathA.id, studentId: studentA.id });
  const linkB_StuA = authStore.createTeacherStudentLink({ subjectId: 'subj_math', teacherId: teacherMathB.id, studentId: studentA.id });
  const linkA_StuB = authStore.createTeacherStudentLink({ subjectId: 'subj_math', teacherId: teacherMathA.id, studentId: studentB.id });

  return {
    authStore,
    teachingStore,
    grade1,
    class1,
    pMathA: authStore.resolvePrincipal(teacherMathA.id)!,
    pMathB: authStore.resolvePrincipal(teacherMathB.id)!,
    pPhys: authStore.resolvePrincipal(teacherPhys.id)!,
    pStuA: authStore.resolvePrincipal(studentA.id)!,
    pStuB: authStore.resolvePrincipal(studentB.id)!,
    links: { linkA_StuA, linkB_StuA, linkA_StuB },
  };
}

describe('Phase 2: Teaching Loop Acceptance Suite (A02 - A09)', () => {
  it('A02 & 3-level sharing: targeted same-subject share, no original edit, different-subject & student blocked, copied cannot reshare', async () => {
    const f = await setupCampusFixture();
    try {
      const q = f.teachingStore.createQuestion(f.pMathA, {
        subjectId: 'subj_math',
        gradeId: f.grade1.id,
        questionType: 'single_choice',
        stem: '已知 f(x)=x^2，求 f(3)',
        options: ['A. 3', 'B. 6', 'C. 9', 'D. 12'],
        answer: 'C',
        status: 'published',
      });

      // Cannot share math question to physics teacher
      expect(() =>
        f.teachingStore.shareQuestion(f.pMathA, q.id, { shareLevel: 'user', targetUserId: f.pPhys.userId }),
      ).toThrow(TeachingError);

      // Share to same-subject teacher B
      f.teachingStore.shareQuestion(f.pMathA, q.id, { shareLevel: 'user', targetUserId: f.pMathB.userId });

      // Teacher B can read, cannot edit original
      expect(f.teachingStore.getQuestionForTeacher(f.pMathB, q.id).id).toBe(q.id);
      expect(() => f.teachingStore.updateQuestion(f.pMathB, q.id, { stem: 'hacked' })).toThrow(TeachingError);

      // Physics teacher & student A cannot access original question
      expect(() => f.teachingStore.getQuestionForTeacher(f.pPhys, q.id)).toThrow(TeachingError);
      expect(() => f.teachingStore.getQuestionForTeacher(f.pStuA, q.id)).toThrow(TeachingError);

      // Teacher B copies shared question -> editable copy, but cannot reshare
      const copy = f.teachingStore.copySharedQuestion(f.pMathB, q.id);
      expect(copy.originQuestionId).toBe(q.id);
      expect(copy.allowReshare).toBe(false);
      expect(() =>
        f.teachingStore.shareQuestion(f.pMathB, copy.id, { shareLevel: 'subject_grade' }),
      ).toThrow(TeachingError);

      // 3-level sharing: subject_grade share visible to same-subject grade teacher, hidden from physics teacher
      const qGrade = f.teachingStore.createQuestion(f.pMathA, {
        subjectId: 'subj_math',
        gradeId: f.grade1.id,
        questionType: 'fill_blank',
        stem: '高一数学共享题：2+2=?',
        answer: '4',
        status: 'published',
      });
      f.teachingStore.shareQuestion(f.pMathA, qGrade.id, { shareLevel: 'subject_grade', targetGradeId: f.grade1.id });
      expect(f.teachingStore.listSharedQuestionsForTeacher(f.pMathB, { shareLevel: 'subject_grade' }).some((x) => x.id === qGrade.id)).toBe(true);
      expect(f.teachingStore.listSharedQuestionsForTeacher(f.pPhys, { shareLevel: 'subject_grade' }).some((x) => x.id === qGrade.id)).toBe(false);
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });

  it('A03: revoking share blocks draft publish with invalidQuestionIds while preserving already-published assignment snapshots', async () => {
    const f = await setupCampusFixture();
    try {
      const q = f.teachingStore.createQuestion(f.pMathA, {
        subjectId: 'subj_math',
        questionType: 'single_choice',
        stem: '原始题干 v1',
        answer: 'A',
        status: 'published',
      });
      const share = f.teachingStore.shareQuestion(f.pMathA, q.id, { shareLevel: 'user', targetUserId: f.pMathB.userId });

      // Assignment 1 published BEFORE revoke
      const draft1 = f.teachingStore.createAssignmentDraft(f.pMathB, {
        subjectId: 'subj_math',
        title: '已发布作业',
        items: [{ questionId: q.id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuA.userId],
      });
      const pub1 = f.teachingStore.publishAssignment(f.pMathB, draft1.id);

      // Assignment 2 still draft
      const draft2 = f.teachingStore.createAssignmentDraft(f.pMathB, {
        subjectId: 'subj_math',
        title: '未发布草稿',
        items: [{ questionId: q.id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuA.userId],
      });

      // Owner edits original question & revokes share
      f.teachingStore.updateQuestion(f.pMathA, q.id, { stem: '修改后题干 v2', answer: 'B' });
      f.teachingStore.revokeShare(f.pMathA, share.id);

      // Draft 2 publish MUST be blocked and identify invalid question
      let caught: TeachingError | null = null;
      try {
        f.teachingStore.publishAssignment(f.pMathB, draft2.id);
      } catch (err) {
        caught = err as TeachingError;
      }
      expect(caught).toBeInstanceOf(TeachingError);
      expect(caught?.status).toBe(403);
      expect(caught?.details?.invalidQuestionIds).toEqual([q.id]);

      // Already-published Assignment 1 still keeps frozen v1 snapshot!
      const saId = pub1.studentAssignments[0]!.id;
      const stuDetail = f.teachingStore.getStudentAssignmentDetail(f.pStuA, saId);
      expect(stuDetail.items[0]!.stem).toBe('原始题干 v1');
      // Answers hidden before grading (default after_grade policy)
      expect(stuDetail.answersVisible).toBe(false);
      expect(stuDetail.items[0]!.answer).toBeUndefined();
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });

  it('A04: publishing to studentA twice creates only 1 record; studentB cannot view it in list or by direct ID', async () => {
    const f = await setupCampusFixture();
    try {
      const q = f.teachingStore.createQuestion(f.pMathA, {
        subjectId: 'subj_math',
        questionType: 'true_false',
        stem: '1+1=2',
        answer: 'T',
        status: 'published',
      });
      const draft = f.teachingStore.createAssignmentDraft(f.pMathA, {
        subjectId: 'subj_math',
        title: '定向作业给甲',
        items: [{ questionId: q.id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuA.userId],
      });

      const first = f.teachingStore.publishAssignment(f.pMathA, draft.id, { idempotencyKey: 'idem-1' });
      const second = f.teachingStore.publishAssignment(f.pMathA, draft.id, { idempotencyKey: 'idem-1' });
      expect(first.studentAssignments).toHaveLength(1);
      expect(second.studentAssignments).toHaveLength(1);
      expect(second.studentAssignments[0]!.id).toBe(first.studentAssignments[0]!.id);

      // Student B sees 0 assignments and gets 403 on direct ID
      expect(f.teachingStore.listStudentAssignments(f.pStuB)).toHaveLength(0);
      expect(() => f.teachingStore.getStudentAssignmentDetail(f.pStuB, first.studentAssignments[0]!.id)).toThrow(TeachingError);
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });

  it('A05 & self-authored: auto mistake dedup, re-grade to full score keeps correction notes, self-authored isolated from teacher qbank', async () => {
    const f = await setupCampusFixture();
    try {
      const q = f.teachingStore.createQuestion(f.pMathA, {
        subjectId: 'subj_math',
        questionType: 'subjective',
        stem: '证明勾股定理',
        answer: '面积法证明',
        status: 'published',
      });
      const draft = f.teachingStore.createAssignmentDraft(f.pMathA, {
        subjectId: 'subj_math',
        title: '证明题练习',
        items: [{ questionId: q.id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuA.userId],
      });
      const pub = f.teachingStore.publishAssignment(f.pMathA, draft.id);
      const saId = pub.studentAssignments[0]!.id;
      const itemId = pub.items[0]!.id;

      // Student submits
      const sub = f.teachingStore.saveOrSubmitStudentAssignment(f.pStuA, saId, {
        submit: true,
        answers: [{ assignmentItemId: itemId, answerText: '我的证明步骤' }],
      });

      // Teacher grades partial score (6/10) -> auto mistake created with 1 source
      f.teachingStore.gradeSubmission(f.pMathA, sub.id, {
        grades: [{ assignmentItemId: itemId, score: 6, teacherFeedback: '缺少关键步骤' }],
      });
      // Re-grade retry still 6/10 -> still only 1 source (no duplication!)
      f.teachingStore.gradeSubmission(f.pMathA, sub.id, {
        grades: [{ assignmentItemId: itemId, score: 6, teacherFeedback: '补充批注' }],
      });
      const mistakes1 = f.teachingStore.listStudentMistakes(f.pStuA);
      expect(mistakes1).toHaveLength(1);
      expect(mistakes1[0]!.sources).toHaveLength(1);

      // Student adds personal correction note
      f.teachingStore.updateStudentMistake(f.pStuA, mistakes1[0]!.id, {
        errorReasonType: 'expression',
        correctionContent: '补全了辅助线说明',
      });

      // Teacher re-grades to full score (10/10) -> removed from pending_correction, but correction note preserved!
      f.teachingStore.gradeSubmission(f.pMathA, sub.id, {
        grades: [{ assignmentItemId: itemId, score: 10, teacherFeedback: '复核无误' }],
      });
      expect(f.teachingStore.listStudentMistakes(f.pStuA, { masteryStatus: 'pending_correction' })).toHaveLength(0);
      const allMistakes = f.teachingStore.listStudentMistakes(f.pStuA);
      expect(allMistakes[0]!.correctionContent).toBe('补全了辅助线说明');
      expect(allMistakes[0]!.sources[0]!.isActive).toBe(false);

      // Student self-authored question stays strictly in personal space, never enters teacher_questions
      const authored = f.teachingStore.createStudentMistake(f.pStuA, {
        subjectId: 'subj_math',
        originType: 'student_authored',
        stem: '学生自编题：求 x^3-1=0 的实数根',
        referenceAnswer: '1',
      });
      expect(authored.originType).toBe('student_authored');
      expect(f.teachingStore.listMyQuestions(f.pMathA).some((tq) => tq.stem.includes('学生自编题'))).toBe(false);
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });

  it('A06, A07, A08, A09: directed snapshot shares, revocation, unlinked rejection, and teaching link termination', async () => {
    const f = await setupCampusFixture();
    try {
      const m = f.teachingStore.createStudentMistake(f.pStuA, {
        subjectId: 'subj_math',
        originType: 'manual_record',
        stem: '学生甲的私有错题',
        correctionContent: '初版订正',
      });

      // A08: Student cannot share mistake to another student
      expect(() =>
        f.teachingStore.createStudentShare(f.pStuA, {
          teacherId: f.pStuB.userId,
          subjectId: 'subj_math',
          mistakeIds: [m.id],
        }),
      ).toThrow(TeachingError);

      // A08: Teacher B cannot publish assignment to unlinked student B
      const q = f.teachingStore.createQuestion(f.pMathB, {
        subjectId: 'subj_math',
        questionType: 'fill_blank',
        stem: '3*3=?',
        answer: '9',
        status: 'published',
      });
      const unlinkedDraft = f.teachingStore.createAssignmentDraft(f.pMathB, {
        subjectId: 'subj_math',
        title: '越权作业',
        items: [{ questionId: q.id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuB.userId],
      });
      expect(() => f.teachingStore.publishAssignment(f.pMathB, unlinkedDraft.id)).toThrow(TeachingError);

      // A06: Student A shares mistake snapshot to teacherMathA
      const share = f.teachingStore.createStudentShare(f.pStuA, {
        teacherId: f.pMathA.userId,
        subjectId: 'subj_math',
        mistakeIds: [m.id],
        note: '请老师帮我看看思路',
      });
      // Snapshot is immutable: later private edits do NOT leak into snapshot
      f.teachingStore.updateStudentMistake(f.pStuA, m.id, { correctionContent: '后续私有修改' });
      const detailForA = f.teachingStore.getStudentShareDetail(f.pMathA, share.id);
      expect(detailForA.share.snapshot.mistakes[0]!.correctionContent).toBe('初版订正');

      // Teacher B & Student B CANNOT open share
      expect(() => f.teachingStore.getStudentShareDetail(f.pMathB, share.id)).toThrow(TeachingError);
      expect(() => f.teachingStore.getStudentShareDetail(f.pStuB, share.id)).toThrow(TeachingError);

      // A07: Student A revokes share -> Teacher A immediately gets 403, Student A still views own record
      f.teachingStore.revokeStudentShare(f.pStuA, share.id);
      expect(() => f.teachingStore.getStudentShareDetail(f.pMathA, share.id)).toThrow(TeachingError);
      expect(f.teachingStore.getStudentShareDetail(f.pStuA, share.id).share.status).toBe('revoked');

      // A09: Revoke teaching link (teacherMathA, studentA, subj_math)
      const share2 = f.teachingStore.createStudentShare(f.pStuA, {
        teacherId: f.pMathA.userId,
        subjectId: 'subj_math',
        mistakeIds: [m.id],
      });
      const pendingDraft = f.teachingStore.createAssignmentDraft(f.pMathA, {
        subjectId: 'subj_math',
        title: '解除前未交作业',
        items: [{ questionId: f.teachingStore.createQuestion(f.pMathA, { subjectId: 'subj_math', questionType: 'fill_blank', stem: '5+5', answer: '10', status: 'published' }).id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuA.userId],
      });
      const pendingPub = f.teachingStore.publishAssignment(f.pMathA, pendingDraft.id);

      // Admin revokes link + triggers hook
      f.authStore.revokeTeacherStudentLink(f.links.linkA_StuA.id);
      f.teachingStore.handleTeachingLinkRevoked(DEFAULT_SCHOOL_ID, f.pMathA.userId, f.pStuA.userId, 'subj_math');

      // Teacher A can no longer open active share2 after link revocation
      expect(() => f.teachingStore.getStudentShareDetail(f.pMathA, share2.id)).toThrow(TeachingError);
      // Unsubmitted assignment turned recalled
      expect(f.teachingStore.getStudentAssignmentDetail(f.pStuA, pendingPub.studentAssignments[0]!.id).studentAssignment.status).toBe('recalled');
      // Student A can no longer create new share to teacherMathA
      expect(() =>
        f.teachingStore.createStudentShare(f.pStuA, {
          teacherId: f.pMathA.userId,
          subjectId: 'subj_math',
          mistakeIds: [m.id],
        }),
      ).toThrow(TeachingError);
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });

  it('Unified Multi-Object Resource Sharing + Admin Campus-Wide Governance (All Shares, Assignments, Feedbacks)', async () => {
    const f = await setupCampusFixture();
    try {
      const provider = new LocalIdentityProvider(f.authStore);
      const admin = await provider.createUser({
        schoolId: DEFAULT_SCHOOL_ID,
        username: 'campus_gov_admin',
        displayName: '治理管理员',
        tempPassword: 'Password123!',
        roleIds: ['role_campus_admin'],
        mustChangePassword: false,
      });
      const pAdmin = f.authStore.resolvePrincipal(admin.id)!;
      expect(authorizeHostCommand('qbank_diagnosis', pAdmin).allowed).toBe(true);
      const diagnosisData = { title: '管理员诊断', subjectId: 'subj_math', pages: [], history: [] };
      const diagnosisUrl = new URL('http://localhost/api/teaching/diagnoses');
      const created = diagnosisRequest(f.teachingStore, pAdmin, 'POST', diagnosisUrl, diagnosisData) as {id:string};
      expect(diagnosisRequest(f.teachingStore, pAdmin, 'GET', new URL('?id=' + created.id, diagnosisUrl), {})).toMatchObject({mine:true});
      expect(() => diagnosisRequest(f.teachingStore, f.pMathA, 'GET', new URL('?id=' + created.id, diagnosisUrl), {})).toThrow();

      // 1. Teacher A shares a note to class1, a mindmap to subject_grade, and a media file to colleague Teacher B
      const noteShare = f.teachingStore.createResourceShare(f.pMathA, {
        resourceType: 'note',
        resourceId: 'note_001',
        resourceTitle: '高一数学三角函数讲义',
        shareLevel: 'class',
        targetClassId: f.class1.id,
        targetSubjectId: 'subj_math',
        permission: 'copy',
      });
      const mindmapShare = f.teachingStore.createResourceShare(f.pMathA, {
        resourceType: 'mindmap',
        resourceId: 'mm_001',
        resourceTitle: '函数知识导图',
        shareLevel: 'subject_grade',
        targetSubjectId: 'subj_math',
        targetGradeId: f.grade1.id,
        permission: 'view',
      });
      const mediaShare = f.teachingStore.createResourceShare(f.pMathA, {
        resourceType: 'media',
        resourceId: 'media_001',
        resourceTitle: '教研组示范课录播',
        shareLevel: 'user',
        targetUserId: f.pMathB.userId,
        permission: 'view',
      });

      // Student A in class1 sees both class share and subject_grade share under 'class' category, NOT teacher targeted share
      const stuClassShares = f.teachingStore.listSharedResourcesForUser(f.pStuA, { category: 'class' });
      expect(stuClassShares.map((s) => s.resourceId)).toEqual(expect.arrayContaining(['note_001', 'mm_001']));
      expect(stuClassShares.map((s) => s.resourceId)).not.toContain('media_001');

      // Teacher B sees targeted media share under 'teacher' category
      const teacherBShares = f.teachingStore.listSharedResourcesForUser(f.pMathB, { category: 'teacher' });
      expect(teacherBShares.map((s) => s.resourceId)).toContain('media_001');

      // 2. Admin sees ALL campus shares & can force-revoke any teacher's share with audit trail
      const adminShares = f.teachingStore.listAllResourceSharesForAdmin(pAdmin);
      expect(adminShares.length).toBeGreaterThanOrEqual(3);
      expect(() => f.teachingStore.listAllResourceSharesForAdmin(f.pMathA)).toThrow(TeachingError);

      f.teachingStore.revokeShare(pAdmin, noteShare.id);
      const stuAfterRevoke = f.teachingStore.listSharedResourcesForUser(f.pStuA, { category: 'class' });
      expect(stuAfterRevoke.map((s) => s.resourceId)).not.toContain('note_001');
      expect(mindmapShare.id).toBeTruthy();
      expect(mediaShare.id).toBeTruthy();

      // 3. Admin sees ALL campus assignments & can force-recall
      const q = f.teachingStore.createQuestion(f.pMathA, {
        subjectId: 'subj_math',
        questionType: 'single_choice',
        stem: '1+2=?',
        options: ['A. 2', 'B. 3'],
        answer: 'B',
        status: 'published',
      });
      const draft = f.teachingStore.createAssignmentDraft(f.pMathA, {
        subjectId: 'subj_math',
        title: '全校治理测试作业',
        items: [{ questionId: q.id, score: 10, sortOrder: 0 }],
        studentIds: [f.pStuA.userId],
      });
      f.teachingStore.publishAssignment(f.pMathA, draft.id);
      const adminAsgs = f.teachingStore.listAllAssignmentsForAdmin(pAdmin);
      expect(adminAsgs.some((a) => a.id === draft.id && a.totalRecipients === 1)).toBe(true);
      const recalled = f.teachingStore.recallAssignment(pAdmin, draft.id, '管理员合规治理撤回');
      expect(recalled.status).toBe('recalled');

      // 4. Admin sees ALL student-teacher feedback communication threads, while personal student mistakes stay private
      const m = f.teachingStore.createStudentMistake(f.pStuA, {
        subjectId: 'subj_math',
        originType: 'manual_record',
        stem: '反馈测试错题',
        studentAnswer: '错误答案',
      });
      const fb = f.teachingStore.createStudentShare(f.pStuA, {
        teacherId: f.pMathA.userId,
        subjectId: 'subj_math',
        mistakeIds: [m.id],
        note: '老师请指导',
      });
      f.teachingStore.addShareComment(f.pMathA, fb.id, '建议先画图分析');

      const adminFbs = f.teachingStore.listAllStudentSharesForAdmin(pAdmin);
      expect(adminFbs.some((x) => x.id === fb.id && x.commentCount === 1)).toBe(true);
      const fbDetail = f.teachingStore.getStudentShareDetail(pAdmin, fb.id);
      expect(fbDetail.comments).toHaveLength(1);
      expect(fbDetail.comments[0]!.content).toBe('建议先画图分析');
      // Personal student mistake book remains forbidden for admin
      expect(() => f.teachingStore.listStudentMistakes(pAdmin)).toThrow(TeachingError);

      // 5. A10: AI Quota enforcement gracefully blocks when daily request limit is reached
      f.authStore.setUserQuota(f.pStuA.userId, { dailyRequestLimit: 2 });
      expect(f.authStore.checkAndConsumeLlmQuota(f.pStuA, 'chat_v2_send').allowed).toBe(true);
      expect(f.authStore.checkAndConsumeLlmQuota(f.pStuA, 'chat_v2_send').allowed).toBe(true);
      const blocked = f.authStore.checkAndConsumeLlmQuota(f.pStuA, 'chat_v2_send');
      expect(blocked.allowed).toBe(false);
      expect(blocked.reason).toContain('配额');

      // 6. Multi-tenant Host IPC Isolation (translations, exams, notes, chat, essays)
      const hook = createTenantIsolationHook(f.teachingStore);
      const asCallPrincipal = (p: typeof f.pMathA) => p as unknown as Parameters<NonNullable<typeof hook.afterInvoke>>[2];

      // Teacher creates tr_tch_1, Student creates tr_stu_1
      hook.afterInvoke!('vfs_create_translation', {}, asCallPrincipal(f.pMathA), { id: 'tr_tch_1', title: '老师翻译' });
      hook.afterInvoke!('vfs_create_translation', {}, asCallPrincipal(f.pStuA), { id: 'tr_stu_1', title: '学生翻译' });
      hook.afterInvoke!('chat_v2_create_session', {}, asCallPrincipal(f.pStuA), { id: 'sess_stu_1', title: '学生私密对话' });

      const rawList = [
        { id: 'tr_tch_1', title: '老师翻译' },
        { id: 'tr_stu_1', title: '学生翻译' },
      ];
      // Teacher "我的" ONLY sees tr_tch_1; Student "我的" ONLY sees tr_stu_1
      const teacherList = hook.afterInvoke!('vfs_list_translations', {}, asCallPrincipal(f.pMathA), rawList) as Array<{ id: string }>;
      expect(teacherList.map((x) => x.id)).toEqual(['tr_tch_1']);
      const studentList = hook.afterInvoke!('vfs_list_translations', {}, asCallPrincipal(f.pStuA), rawList) as Array<{ id: string }>;
      expect(studentList.map((x) => x.id)).toEqual(['tr_stu_1']);

      // Before share: Student CANNOT read tr_tch_1
      expect(hook.beforeInvoke!('vfs_get_translation', { id: 'tr_tch_1' }, asCallPrincipal(f.pStuA)).allowed).toBe(false);
      // Teacher shares tr_tch_1 to class1 -> Student CAN read tr_tch_1, STILL NOT in Student "我的", STILL CANNOT edit/delete
      const trShare = f.teachingStore.createResourceShare(f.pMathA, {
        resourceType: 'translation',
        resourceId: 'tr_tch_1',
        resourceTitle: '老师翻译',
        shareLevel: 'class',
        targetClassId: f.class1.id,
        permission: 'view',
      });
      expect(hook.beforeInvoke!('vfs_get_translation', { id: 'tr_tch_1' }, asCallPrincipal(f.pStuA)).allowed).toBe(true);
      expect(hook.beforeInvoke!('vfs_delete_translation', { id: 'tr_tch_1' }, asCallPrincipal(f.pStuA)).allowed).toBe(false);
      const studentListAfterShare = hook.afterInvoke!('vfs_list_translations', {}, asCallPrincipal(f.pStuA), rawList) as Array<{ id: string }>;
      expect(studentListAfterShare.map((x) => x.id)).toEqual(['tr_stu_1']);

      // After revoking share -> Student immediately loses read access
      f.teachingStore.revokeShare(f.pMathA, trShare.id);
      expect(hook.beforeInvoke!('vfs_get_translation', { id: 'tr_tch_1' }, asCallPrincipal(f.pStuA)).allowed).toBe(false);

      // Private chat session is strictly blocked cross-user even for Admin
      expect(hook.beforeInvoke!('chat_v2_get_session', { sessionId: 'sess_stu_1' }, asCallPrincipal(pAdmin)).allowed).toBe(false);

      // P1-1: Copy/duplicate on shared resource is allowed when shared, blocked when not shared, and copy belongs to copier
      expect(hook.beforeInvoke!('dstu_copy', { resourceId: 'tr_tch_1' }, asCallPrincipal(f.pStuA)).allowed).toBe(false);
      const trShare2 = f.teachingStore.createResourceShare(f.pMathA, {
        resourceType: 'translation',
        resourceId: 'tr_tch_1',
        resourceTitle: '老师翻译',
        shareLevel: 'class',
        targetClassId: f.class1.id,
        permission: 'copy',
      });
      expect(hook.beforeInvoke!('dstu_copy', { resourceId: 'tr_tch_1' }, asCallPrincipal(f.pStuA)).allowed).toBe(true);
      hook.afterInvoke!('dstu_copy', { resourceId: 'tr_tch_1' }, asCallPrincipal(f.pStuA), { id: 'tr_stu_copy_1' });
      expect(f.teachingStore.getResourceOwner(DEFAULT_SCHOOL_ID, 'tr_stu_copy_1')?.ownerId).toBe(f.pStuA.userId);
      f.teachingStore.revokeShare(f.pMathA, trShare2.id);

      // P2-1: Vector / semantic search results (`vfs_search`) strip hits referencing other users' documents
      const rawSearchHits = [
        { docId: 'tr_tch_1', score: 0.95, snippet: '老师私有译文' },
        { docId: 'tr_stu_1', score: 0.88, snippet: '学生自己译文' },
      ];
      const filteredSearchHits = hook.afterInvoke!('vfs_search', {}, asCallPrincipal(f.pStuA), rawSearchHits) as Array<{ docId: string }>;
      expect(filteredSearchHits.map((h) => h.docId)).toEqual(['tr_stu_1']);
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });

  it('Handout Studio presets CRUD and strict owner isolation', async () => {
    const f = await setupCampusFixture();
    try {
      const saved = f.teachingStore.saveHandoutPreset(f.pMathA, {
        title: '高二立体几何专题讲义',
        templateId: 'handout_lecture',
        options: { answerOutputMode: 'last_page', showToc: true },
        items: [{ questionId: 'q1', examId: 'e1', examName: '数学题集' }],
      });
      expect(saved.id).toBeTruthy();
      expect(f.teachingStore.listHandoutPresets(f.pMathA)).toHaveLength(1);
      // Teacher B & Student A cannot see Teacher A's handout preset
      expect(f.teachingStore.listHandoutPresets(f.pMathB)).toHaveLength(0);
      expect(f.teachingStore.listHandoutPresets(f.pStuA)).toHaveLength(0);

      // Teacher B cannot overwrite or delete Teacher A's handout preset
      expect(() =>
        f.teachingStore.saveHandoutPreset(f.pMathB, {
          id: saved.id,
          title: '越权篡改',
          templateId: 'exam_standard',
          options: {},
          items: [],
        }),
      ).toThrow(TeachingError);
      expect(() => f.teachingStore.deleteHandoutPreset(f.pMathB, saved.id)).toThrow(TeachingError);

      // Owner can update and delete
      const updated = f.teachingStore.saveHandoutPreset(f.pMathA, {
        id: saved.id,
        title: '高二立体几何专题讲义（定稿）',
        templateId: 'teacher_annotated',
        options: { answerOutputMode: 'inline_in_blank' },
        items: [{ questionId: 'q1', examId: 'e1', examName: '数学题集' }],
      });
      expect(updated.title).toBe('高二立体几何专题讲义（定稿）');
      f.teachingStore.deleteHandoutPreset(f.pMathA, saved.id);
      expect(f.teachingStore.listHandoutPresets(f.pMathA)).toHaveLength(0);
    } finally {
      f.teachingStore.close();
      f.authStore.close();
    }
  });
});


it('diagnosis: decoupled pages, read-only shared originals, revocation and deletion', async () => {
  const { teachingStore: store, authStore, pMathA, pMathB, pPhys, pStuA } = await setupCampusFixture();
  try {
    expect(authorizeHostCommand('qbank_diagnosis', pStuA).allowed).toBe(false);
    expect(authorizeHostCommand('qbank_diagnosis', pMathA).allowed).toBe(true);
    expect(isQuotaMeteredAiCommand('qbank_diagnosis')).toBe(true);
    const base = new URL('http://localhost/api/teaching/diagnoses');
    const data = {
      title: '期中',
      subjectId: 'subj_math',
      pages: [{ hash: 'h1', name: '第 1 页', role: '试卷', rotation: 0 }],
      history: ['analysis'],
    };
    const { id } = diagnosisRequest(store, pMathA, 'POST', base, data) as { id: string };
    const url = new URL('?id=' + id, base);
    const read = (principal: typeof pMathA) => diagnosisRequest(store, principal, 'GET', url, {});
    expect(read(pMathA)).toMatchObject({
      mine: true,
      body: { title: '期中', subjectId: 'subj_math', history: ['analysis'] },
    });
    expect(() => read(pMathB)).toThrow();
    const share = { resourceType: 'diagnosis', resourceId: id, shareLevel: 'user', targetUserId: pMathB.userId } as const;
    expect(() => store.createResourceShare(pMathB, { ...share, targetUserId: pMathA.userId })).toThrow();
    expect(() => store.createResourceShare(pMathA, { ...share, targetUserId: pPhys.userId })).toThrow();
    const grant = store.createResourceShare(pMathA, share);
    // V0.7 Section 7: shared teacher gets read-only access to page refs & analysis, cannot mutate/delete
    const sharedRead = read(pMathB) as { mine: boolean; body: { pages: Array<{ hash: string; imageUrl?: string }>; history: unknown[] } };
    expect(sharedRead.mine).toBe(false);
    expect(sharedRead.body.history).toEqual(['analysis']);
    expect(sharedRead.body.pages).toHaveLength(1);
    expect(sharedRead.body.pages[0]!.hash).toBe('h1');
    expect(() => diagnosisRequest(store, pMathB, 'DELETE', url, {})).toThrow();
    expect(() => diagnosisRequest(store, pMathB, 'POST', url, data)).toThrow();
    expect(() => diagnosisRequest(store, pMathA, 'POST', url, data)).toThrow();
    store.revokeShare(pMathA, grant.id);
    expect(() => read(pMathB)).toThrow();
    expect(() => store.createResourceShare(pMathA, { ...share, shareLevel: 'school' })).toThrow();
    const authorized = { ...pMathA, scopes: [...pMathA.scopes, 'resource:share:school'] };
    store.createResourceShare(authorized, { ...share, shareLevel: 'school' });
    expect(() => read(pStuA)).toThrow();
    expect(read(pPhys)).toMatchObject({ mine: false });
    diagnosisRequest(store, pMathA, 'DELETE', url, {});
    expect(() => read(pPhys)).toThrow();
  } finally {
    store.close();
    authStore.close();
  }
});
