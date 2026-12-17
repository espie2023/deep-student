/**
 * Native Workbench App registration for multi-user role modules (icon-level):
 * - `teacher-qbank`: 题目集（教师端）— 分科题库、AI出题/试卷导入桥接、三级共享、作业与批改、学生反馈
 * - `student-assignments`: 我的作业与反馈 — 我的作业、错题本与自主编题、定向分享
 * - `campus-admin`: 校区管理 — 账号、多角色 Scope、组织/班级/学科、师生关联、LLM 配额、操作审计
 */
import React from 'react';
import { ChalkboardTeacher, Exam, ShieldCheck, Sparkle } from '@phosphor-icons/react';
import { contributeWorkbenchApp } from '../../core/appContributions';
import type { AppDefinition } from '../../core/types';

export const TEACHER_QBANK_TYPE_ID = 'teacher-qbank';
export const STUDENT_ASSIGNMENTS_TYPE_ID = 'student-assignments';
export const CAMPUS_ADMIN_TYPE_ID = 'campus-admin';

const teacherQbankAppDefinition: AppDefinition = {
  typeId: TEACHER_QBANK_TYPE_ID,
  nameKey: 'workbench:apps.teacherQbank',
  icon: <ChalkboardTeacher className="h-7 w-7 text-primary" weight="duotone" />,
  instanceMode: 'single',
  memoryWeight: 1,
  defaultFrame: { w: 980, h: 680 },
  minSize: { w: 540, h: 420 },
  render: React.lazy(() => import('./TeacherQbankAppWindow')),
};

const studentAssignmentsAppDefinition: AppDefinition = {
  typeId: STUDENT_ASSIGNMENTS_TYPE_ID,
  nameKey: 'workbench:apps.studentAssignments',
  icon: <Exam className="h-7 w-7 text-primary" weight="duotone" />,
  instanceMode: 'single',
  memoryWeight: 1,
  defaultFrame: { w: 940, h: 660 },
  minSize: { w: 520, h: 420 },
  render: React.lazy(() => import('./StudentAssignmentsAppWindow')),
};

const campusAdminAppDefinition: AppDefinition = {
  typeId: CAMPUS_ADMIN_TYPE_ID,
  nameKey: 'workbench:apps.campusAdmin',
  icon: <ShieldCheck className="h-7 w-7 text-primary" weight="duotone" />,
  instanceMode: 'single',
  memoryWeight: 1,
  defaultFrame: { w: 1020, h: 700 },
  minSize: { w: 600, h: 460 },
  render: React.lazy(() => import('./CampusAdminAppWindow')),
};

let registered = false;

const aiQuestionsAppDefinition: AppDefinition = {
  typeId: 'ai-questions',
  nameKey: 'workbench:apps.aiQuestions',
  icon: <Sparkle className="h-7 w-7 text-primary" weight="duotone" />,
  instanceMode: 'single',
  showInLauncher: false,
  memoryWeight: 1,
  defaultFrame: { w: 720, h: 550 },
  minSize: { w: 420, h: 320 },
  render: React.lazy(() => import('./AiQuestionsAppWindow')),
};

export function registerTeachingWorkbenchApps(): void {
  if (registered) return;
  registered = true;
  contributeWorkbenchApp(teacherQbankAppDefinition);
  contributeWorkbenchApp({
    typeId: 'diagnosis',
    nameKey: 'workbench:apps.diagnosis',
    icon: <Exam weight="duotone" className="h-7 w-7 text-teal-600" />,
    instanceMode: 'single',
    memoryWeight: 2,
    defaultFrame: { w: 1080, h: 740 },
    minSize: { w: 560, h: 460 },
    render: React.lazy(() => import('@/features/diagnosis/DiagnosisApp')),
  });
  contributeWorkbenchApp(studentAssignmentsAppDefinition);
  contributeWorkbenchApp(campusAdminAppDefinition);
  contributeWorkbenchApp(aiQuestionsAppDefinition);
}

registerTeachingWorkbenchApps();
