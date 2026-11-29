/**
 * Canonical Scope catalog and built-in role templates.
 *
 * Scopes follow `domain:resource:action[:qualifier]`.
 * Custom roles can freely combine any subset of these scopes.
 */
import type { AuthPrincipal, ScopeDefinition } from './types.ts';

export const SYSTEM_SCOPES: readonly ScopeDefinition[] = [
  // Admin & Org
  { code: 'admin:user:manage', groupName: '管理与审计', description: '创建/停用账号、重置密码、分配角色' },
  { code: 'admin:role:manage', groupName: '管理与审计', description: '创建/编辑自定义角色与配置 Scope' },
  { code: 'admin:org:manage', groupName: '管理与审计', description: '管理年级、班级、学科、教师任课与师生关联' },
  { code: 'admin:audit:read', groupName: '管理与审计', description: '查看操作审计日志' },
  { code: 'resource:share:manage:all', groupName: '管理与审计', description: '查看并统筹管理全校所有教师的资源共享关系' },
  { code: 'assignment:manage:all', groupName: '管理与审计', description: '查看并统筹治理全校所有教师的作业' },
  { code: 'feedback:read:all', groupName: '管理与审计', description: '查看全校师生反馈与沟通过程记录' },

  // Question Bank & 3-level Sharing
  { code: 'qbank:item:manage:own', groupName: '题库与共享', description: '录入、编辑、归档自己的题目' },
  { code: 'qbank:item:read:shared', groupName: '题库与共享', description: '查看全校/同科按年级/班级/定向共享题' },
  { code: 'qbank:item:share:teacher', groupName: '题库与共享', description: '定向共享题目给同科指定老师' },
  { code: 'qbank:item:share:class', groupName: '题库与共享', description: '共享题目到任教班级' },
  { code: 'qbank:item:share:subject_grade', groupName: '题库与共享', description: '发布题目到校区同科（按年级）共享库' },
  { code: 'qbank:item:share:school', groupName: '题库与共享', description: '发布题目到全校共享库' },

  // Assignments & Grading
  { code: 'assignment:manage:own', groupName: '作业与批改', description: '组卷、发布、补发、延长截止与撤回作业' },
  { code: 'assignment:grade:own', groupName: '作业与批改', description: '批改、退回重做、改判自己发布的作业' },
  { code: 'assignment:take:assigned', groupName: '作业与批改', description: '查看并作答发给自己的作业' },

  // Mistakes, Student Authoring & Directed Feedback
  { code: 'mistake:manage:own', groupName: '错题与反馈', description: '管理个人错题本、订正与掌握状态' },
  { code: 'mistake:author:own', groupName: '错题与反馈', description: '学生个人空间自主编题' },
  { code: 'mistake:share:teacher', groupName: '错题与反馈', description: '向关联科目的指定老师发起快照分享与撤回' },
  { code: 'feedback:read:shared', groupName: '错题与反馈', description: '查看发给自己的学生分享快照并留言指导' },

  // Multi-level Learning Resources (Notes, Mindmaps, Translations, Files, Exams, Media, Decks, Rubrics)
  { code: 'resource:manage:own', groupName: '学习资料共享', description: '管理个人笔记、思维导图、文档翻译与教材' },
  { code: 'resource:share:teacher', groupName: '学习资料共享', description: '将学习资料定向共享给同科老师' },
  { code: 'resource:share:class', groupName: '学习资料共享', description: '将学习资料共享给班级' },
  { code: 'resource:share:subject_grade', groupName: '学习资料共享', description: '将学习资料共享给同科（按年级）' },
  { code: 'resource:share:school', groupName: '学习资料共享', description: '将学习资料共享给全校' },

  // AI & Quotas
  { code: 'ai:variant:generate', groupName: 'AI 与配额', description: '使用 AI 变式生成与学习辅助（受配额限制）' },
  { code: 'ai:quota:manage', groupName: 'AI 与配额', description: '管理服务端模型凭据与按账号用量限额' },
] as const;

export const SYSTEM_SCOPE_SET: ReadonlySet<string> = new Set(SYSTEM_SCOPES.map((s) => s.code));

export interface BuiltinRoleTemplate {
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly scopes: readonly string[];
}

export const BUILTIN_ROLE_TEMPLATES: readonly BuiltinRoleTemplate[] = [
  {
    code: 'campus_admin',
    name: '校区管理员',
    description: '账号开通与停用、角色与 Scope 配置、组织/科目/师生关联、全校共享与作业治理、师生反馈查阅、审计日志与 AI 配额管理',
    scopes: [
      'admin:user:manage',
      'admin:role:manage',
      'admin:org:manage',
      'admin:audit:read',
      'resource:share:manage:all',
      'assignment:manage:all',
      'feedback:read:all',
      'qbank:item:share:school',
      'resource:manage:own',
      'resource:share:teacher',
      'resource:share:class',
      'resource:share:subject_grade',
      'resource:share:school',
      'ai:quota:manage',
    ],
  },
  {
    code: 'teacher',
    name: '老师',
    description: '分科题库管理与多级共享、组卷与定向作业推送、批改与学生反馈指导',
    scopes: [
      'qbank:item:manage:own',
      'qbank:item:read:shared',
      'qbank:item:share:teacher',
      'qbank:item:share:class',
      'qbank:item:share:subject_grade',
      'assignment:manage:own',
      'assignment:grade:own',
      'feedback:read:shared',
      'resource:manage:own',
      'resource:share:teacher',
      'resource:share:class',
      'resource:share:subject_grade',
      'ai:variant:generate',
    ],
  },
  {
    code: 'student',
    name: '学生',
    description: '完成作业、个人错题本与自主编题、订正与变式练习、向指定关联老师定向分享',
    scopes: [
      'assignment:take:assigned',
      'mistake:manage:own',
      'mistake:author:own',
      'mistake:share:teacher',
      'resource:manage:own',
      'ai:variant:generate',
    ],
  },
] as const;

export function hasScope(principal: Pick<AuthPrincipal, 'scopes'>, requiredScope: string): boolean {
  return principal.scopes.includes(requiredScope);
}

export function hasAnyScope(principal: Pick<AuthPrincipal, 'scopes'>, requiredScopes: readonly string[]): boolean {
  if (requiredScopes.length === 0) return true;
  return requiredScopes.some((scope) => principal.scopes.includes(scope));
}

export function hasAllScopes(principal: Pick<AuthPrincipal, 'scopes'>, requiredScopes: readonly string[]): boolean {
  if (requiredScopes.length === 0) return true;
  return requiredScopes.every((scope) => principal.scopes.includes(scope));
}
