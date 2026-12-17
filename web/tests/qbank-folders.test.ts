import { describe, expect, it } from 'vitest';
import { LocalIdentityProvider } from '../server/workspace-auth/provider.ts';
import { DEFAULT_SCHOOL_ID } from '../server/workspace-auth/schema.ts';
import { WorkspaceAuthStore } from '../server/workspace-auth/store.ts';
import { TeachingError, WorkspaceTeachingStore } from '../server/workspace-teaching/store.ts';
import { appendImportDateTag, formatLocalDateTag } from '../../host/plugins/qbank/src/classification-tags.ts';

async function setupFolderFixture() {
  const authStore = new WorkspaceAuthStore(':memory:');
  const teachingStore = new WorkspaceTeachingStore(':memory:', authStore);
  const provider = new LocalIdentityProvider(authStore);

  const admin = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'admin_folder',
    displayName: '教务管理员',
    tempPassword: 'Password123!',
    roleIds: ['role_campus_admin'],
    mustChangePassword: false,
  });
  const teacherA = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'teacher_a',
    displayName: '张老师',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });
  const teacherB = await provider.createUser({
    schoolId: DEFAULT_SCHOOL_ID,
    username: 'teacher_b',
    displayName: '李老师',
    tempPassword: 'Password123!',
    roleIds: ['role_teacher'],
    mustChangePassword: false,
  });

  authStore.setTeacherSubjects(teacherA.id, [{ subjectId: 'subj_math', gradeId: null }]);
  authStore.setTeacherSubjects(teacherB.id, [{ subjectId: 'subj_math', gradeId: null }]);

  return {
    authStore,
    teachingStore,
    pAdmin: authStore.resolvePrincipal(admin.id)!,
    pA: authStore.resolvePrincipal(teacherA.id)!,
    pB: authStore.resolvePrincipal(teacherB.id)!,
  };
}

describe('Scheme C: QBank Folders, Public Directories & Dynamic Folder Share Inheritance', () => {
  it('supports personal folder trees, folder-level dynamic share inheritance, and safe non-destructive delete', async () => {
    const { authStore, teachingStore, pA, pB } = await setupFolderFixture();
    try {
      const rootFolder = teachingStore.createQbankFolder(pA, { name: '九年级一轮复习' });
      const subFolder = teachingStore.createQbankFolder(pA, { name: '函数专题', parentId: rootFolder.id });

      // Share rootFolder with teacherB
      teachingStore.createResourceShare(pA, {
        resourceType: 'folder',
        resourceId: rootFolder.id,
        resourceTitle: rootFolder.name,
        shareLevel: 'user',
        targetUserId: pB.userId,
        permission: 'copy',
      });

      // Initially exam_1 is private
      teachingStore.claimResourceOwnership(DEFAULT_SCHOOL_ID, 'exam_1', 'exam', pA.userId);
      expect(teachingStore.canUserAccessResource(pB, 'exam', 'exam_1').allowed).toBe(false);
      expect(teachingStore.hasActiveShareAccessById(pB, 'exam_1')).toBe(false);

      // Moving exam_1 into subFolder (descendant of shared rootFolder) dynamically grants read access & reports inheritedShares
      const moveRes = teachingStore.moveExamToQbankFolder(pA, {
        examId: 'exam_1',
        folderId: subFolder.id,
        examTitle: '二次函数压轴卷',
        updatedAt: '2026-12-17T10:00:00.000Z',
      });
      expect(moveRes.inheritedShares).toHaveLength(1);
      expect(teachingStore.canUserAccessResource(pB, 'exam', 'exam_1').allowed).toBe(true);
      expect(teachingStore.hasActiveShareAccessById(pB, 'exam_1')).toBe(true);

      // Teacher B can browse both rootFolder and subFolder via listSharedFolderContents
      const rootContents = teachingStore.listSharedFolderContents(pB, rootFolder.id);
      expect(rootContents.subfolders.map((f) => f.id)).toEqual([subFolder.id]);
      const subContents = teachingStore.listSharedFolderContents(pB, subFolder.id);
      expect(subContents.breadcrumbs.map((b) => b.name)).toEqual(['九年级一轮复习', '函数专题']);
      expect(subContents.exams).toHaveLength(1);
      expect(subContents.exams[0]?.examTitle).toBe('二次函数压轴卷');
      expect(subContents.exams[0]?.ownerName).toBe('张老师');

      // Moving exam_1 back to root revokes inherited access immediately
      teachingStore.moveExamToQbankFolder(pA, { examId: 'exam_1', folderId: null });
      expect(teachingStore.canUserAccessResource(pB, 'exam', 'exam_1').allowed).toBe(false);
      expect(teachingStore.hasActiveShareAccessById(pB, 'exam_1')).toBe(false);

      // Safe non-destructive delete: deleting rootFolder moves subFolder up to root and revokes folder share
      teachingStore.moveExamToQbankFolder(pA, { examId: 'exam_1', folderId: rootFolder.id });
      teachingStore.deleteQbankFolder(pA, rootFolder.id);
      const workspaceA = teachingStore.listQbankWorkspace(pA, { examIds: ['exam_1'] });
      expect(workspaceA.personalFolders.map((f) => f.id)).toEqual([subFolder.id]);
      expect(workspaceA.personalFolders[0]?.parentId).toBeNull();
      expect(workspaceA.itemFolderMap['exam_1']).toBeNull();
      expect(workspaceA.ownerNamesByExamId['exam_1']).toBe('张老师');
      expect(teachingStore.canUserAccessResource(pB, 'exam', 'exam_1').allowed).toBe(false);
    } finally {
      teachingStore.close();
      authStore.close();
    }
  });

  it('enforces admin-only public school/subject directories and enriches mounted share targetFolderName', async () => {
    const { authStore, teachingStore, pAdmin, pA, pB } = await setupFolderFixture();
    try {
      expect(() =>
        teachingStore.createQbankFolder(pA, { scope: 'school', name: '全校数学库' }),
      ).toThrow(TeachingError);

      const schoolDir = teachingStore.createQbankFolder(pAdmin, {
        scope: 'school',
        name: '2026期中联考库',
      });
      const subjectDir = teachingStore.createQbankFolder(pAdmin, {
        scope: 'subject',
        name: '数学教研组专题',
        subjectId: 'subj_math',
      });

      // Admin shares an exam mounted into the school public directory, and teacher A mounts a targeted share into subjectDir
      const share = teachingStore.createResourceShare(pAdmin, {
        resourceType: 'exam',
        resourceId: 'exam_pub_1',
        resourceTitle: '高一数学期中卷',
        resourceMeta: { targetFolderId: schoolDir.id, updatedAt: '2026-12-17T08:30:00.000Z' },
        shareLevel: 'school',
        permission: 'copy',
      });
      expect(share.targetFolderId).toBe(schoolDir.id);
      expect(share.targetFolderName).toBe('2026期中联考库');

      const subjShare = teachingStore.createResourceShare(pA, {
        resourceType: 'exam',
        resourceId: 'exam_subj_1',
        resourceTitle: '函数压轴题汇编',
        resourceMeta: { targetFolderId: subjectDir.id, updatedAt: '2026-12-17T09:00:00.000Z' },
        shareLevel: 'user',
        targetUserId: pB.userId,
        permission: 'copy',
      });
      expect(subjShare.targetFolderId).toBe(subjectDir.id);
      expect(subjShare.targetFolderName).toBe('数学教研组专题');

      const workspaceB = teachingStore.listQbankWorkspace(pB);
      expect(workspaceB.canManagePublicFolders).toBe(false);
      expect(workspaceB.publicSchoolFolders.map((f) => f.id)).toContain(schoolDir.id);
      expect(workspaceB.publicSubjectFolders.map((f) => f.id)).toContain(subjectDir.id);
      expect(workspaceB.receivedExamShares.map((s) => s.targetFolderName)).toEqual(
        expect.arrayContaining(['2026期中联考库', '数学教研组专题']),
      );

      const workspaceAdmin = teachingStore.listQbankWorkspace(pAdmin);
      expect(workspaceAdmin.canManagePublicFolders).toBe(true);
    } finally {
      teachingStore.close();
      authStore.close();
    }
  });
});

describe('Default YYYY-MM-DD import/create date tagging', () => {
  it('appends YYYY-MM-DD tag once and preserves existing tags without duplicating dates', () => {
    const formatted = formatLocalDateTag(new Date(2026, 11, 17));
    expect(formatted).toBe('2026-12-17');
    expect(appendImportDateTag(null, '2026-12-17')).toEqual(['2026-12-17']);
    expect(appendImportDateTag(['学科：数学', '二次函数'], '2026-12-17')).toEqual([
      '学科：数学',
      '二次函数',
      '2026-12-17',
    ]);
    // Existing date tag is not duplicated
    expect(appendImportDateTag(['2026-11-01', '代数'], '2026-12-17')).toEqual([
      '2026-11-01',
      '代数',
    ]);
  });
});
