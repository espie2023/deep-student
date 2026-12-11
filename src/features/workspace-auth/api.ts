/**
 * Typed HTTP client for multi-user authentication (`/api/auth/*`)
 * and campus administration (`/api/admin/*`).
 */

export interface RoleAssignment {
  id: string;
  roleId: string;
  code: string;
  name: string;
  scopeType: 'platform' | 'school' | 'grade' | 'class';
  scopeId: string | null;
}

export interface AuthPrincipal {
  userId: string;
  externalSub: string | null;
  schoolId: string;
  username: string;
  displayName: string;
  status: 'active' | 'suspended';
  mustChangePassword: boolean;
  roles: RoleAssignment[];
  scopes: string[];
}

export interface ScopeDefinition {
  code: string;
  groupName: string;
  description: string;
}

export interface RoleItem {
  id: string;
  schoolId: string;
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  scopes: string[];
  createdAt: string;
}

export interface AdminUserItem {
  id: string;
  schoolId: string;
  username: string;
  displayName: string;
  status: 'active' | 'suspended';
  mustChangePassword: boolean;
  roles: RoleAssignment[];
  createdAt: string;
  updatedAt: string;
}

export interface GradeItem {
  id: string;
  schoolId: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface ClassItem {
  id: string;
  schoolId: string;
  gradeId: string | null;
  name: string;
  academicYear: string | null;
  status: 'active' | 'archived';
}

export interface ClassMembershipItem {
  id: string;
  schoolId: string;
  classId: string;
  userId: string;
  memberRole: 'student' | 'subject_teacher' | 'homeroom_teacher';
  subjectId: string | null;
  status: 'active' | 'removed';
  createdAt: string;
}

export interface SubjectItem {
  id: string;
  schoolId: string;
  name: string;
  code: string;
  sortOrder: number;
}

export interface TeacherSubjectItem {
  id: string;
  teacherId: string;
  subjectId: string;
  gradeId: string | null;
}

export interface TeacherStudentLinkItem {
  id: string;
  subjectId: string;
  teacherId: string;
  studentId: string;
  status: 'active' | 'revoked';
  createdAt: string;
  revokedAt: string | null;
}

export interface AuditLogItem {
  id: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  result: 'success' | 'denied' | 'failure';
  detailJson: string;
  createdAt: string;
}

export interface WorkspaceAppSettingsItem {
  schoolId: string;
  hiddenAppIds: string[];
  defaultDesktopAppIds: string[];
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface UserLlmQuotaItem {
  userId: string;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  dailyRequestLimit: number | null;
  updatedAt: string;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `请求失败 (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export const workspaceAuthApi = {
  me: () => requestJson<{ ok: true; principal: AuthPrincipal }>('/api/auth/me'),
  login: (username: string, password: string) =>
    requestJson<{ ok: true; principal: AuthPrincipal }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => requestJson<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (oldPassword: string, newPassword: string) =>
    requestJson<{ ok: true; principal: AuthPrincipal }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    }),

  // Admin: Scopes & Roles
  listScopes: () => requestJson<{ scopes: ScopeDefinition[] }>('/api/admin/scopes'),
  listRoles: () => requestJson<{ roles: RoleItem[] }>('/api/admin/roles'),
  createRole: (input: { code: string; name: string; description?: string; scopes: string[] }) =>
    requestJson<{ role: RoleItem }>('/api/admin/roles', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateRole: (roleId: string, input: { name?: string; description?: string; scopes?: string[] }) =>
    requestJson<{ role: RoleItem }>(`/api/admin/roles/${encodeURIComponent(roleId)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  deleteRole: (roleId: string) =>
    requestJson<{ ok: true }>(`/api/admin/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' }),

  // Admin: Users
  listUsers: () => requestJson<{ users: AdminUserItem[] }>('/api/admin/users'),
  createUser: (input: { username: string; displayName: string; tempPassword?: string; roleIds: string[] }) =>
    requestJson<{ user: AdminUserItem; tempPassword: string }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  suspendUser: (userId: string) =>
    requestJson<{ ok: true; user: AdminUserItem }>(`/api/admin/users/${encodeURIComponent(userId)}/suspend`, {
      method: 'POST',
    }),
  reactivateUser: (userId: string) =>
    requestJson<{ ok: true; user: AdminUserItem }>(`/api/admin/users/${encodeURIComponent(userId)}/reactivate`, {
      method: 'POST',
    }),
  resetPassword: (userId: string, tempPassword?: string) =>
    requestJson<{ ok: true; tempPassword: string }>(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify(tempPassword ? { tempPassword } : {}),
    }),
  setUserRoles: (userId: string, roleIds: string[]) =>
    requestJson<{ user: AdminUserItem }>(`/api/admin/users/${encodeURIComponent(userId)}/roles`, {
      method: 'PUT',
      body: JSON.stringify({ roleIds }),
    }),

  // Admin: Org & Subjects
  listGrades: () => requestJson<{ grades: GradeItem[] }>('/api/admin/grades'),
  createGrade: (name: string) =>
    requestJson<{ grade: GradeItem }>('/api/admin/grades', { method: 'POST', body: JSON.stringify({ name }) }),
  listClasses: () => requestJson<{ classes: ClassItem[] }>('/api/admin/classes'),
  createClass: (input: { name: string; gradeId?: string | null; academicYear?: string | null }) =>
    requestJson<{ class: ClassItem }>('/api/admin/classes', { method: 'POST', body: JSON.stringify(input) }),
  listClassMemberships: (classId?: string) =>
    requestJson<{ memberships: ClassMembershipItem[] }>(
      `/api/admin/class-memberships${classId ? `?classId=${encodeURIComponent(classId)}` : ''}`,
    ),
  addClassMembership: (input: {
    classId: string;
    userId: string;
    memberRole: 'student' | 'subject_teacher' | 'homeroom_teacher';
    subjectId?: string | null;
  }) =>
    requestJson<{ membership: ClassMembershipItem }>('/api/admin/class-memberships', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  removeClassMembership: (membershipId: string) =>
    requestJson<{ ok: true }>(`/api/admin/class-memberships/${encodeURIComponent(membershipId)}`, {
      method: 'DELETE',
    }),
  listSubjects: () => requestJson<{ subjects: SubjectItem[] }>('/api/admin/subjects'),
  createSubject: (input: { name: string; code: string }) =>
    requestJson<{ subject: SubjectItem }>('/api/admin/subjects', { method: 'POST', body: JSON.stringify(input) }),
  listTeacherSubjects: () => requestJson<{ teacherSubjects: TeacherSubjectItem[] }>('/api/admin/teacher-subjects'),
  setTeacherSubjects: (teacherId: string, items: Array<{ subjectId: string; gradeId?: string | null }>) =>
    requestJson<{ teacherSubjects: TeacherSubjectItem[] }>('/api/admin/teacher-subjects', {
      method: 'PUT',
      body: JSON.stringify({ teacherId, items }),
    }),

  // Admin: Teacher-Student Links
  listTeachingLinks: (includeRevoked = false) =>
    requestJson<{ links: TeacherStudentLinkItem[] }>(
      `/api/admin/teacher-student-links${includeRevoked ? '?includeRevoked=1' : ''}`,
    ),
  createTeachingLink: (input: { subjectId: string; teacherId: string; studentId: string }) =>
    requestJson<{ link: TeacherStudentLinkItem }>('/api/admin/teacher-student-links', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  revokeTeachingLink: (linkId: string) =>
    requestJson<{ ok: true }>(`/api/admin/teacher-student-links/${encodeURIComponent(linkId)}/revoke`, {
      method: 'POST',
    }),

  // Admin: Audit Logs
  listAuditLogs: (limit = 100) => requestJson<{ logs: AuditLogItem[] }>(`/api/admin/audit-logs?limit=${limit}`),

  // Admin: LLM Quotas
  getUserQuota: (userId: string) =>
    requestJson<{ quota: UserLlmQuotaItem | null }>(`/api/admin/quotas/${encodeURIComponent(userId)}`),
  setUserQuota: (
    userId: string,
    quota: { dailyTokenLimit?: number | null; monthlyTokenLimit?: number | null; dailyRequestLimit?: number | null },
  ) =>
    requestJson<{ quota: UserLlmQuotaItem }>(`/api/admin/quotas/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      body: JSON.stringify(quota),
    }),

  // App Settings (School-wide app visibility & default desktop icons)
  getAppSettings: () =>
    requestJson<{ settings: WorkspaceAppSettingsItem }>('/api/auth/app-settings'),
  updateAppSettings: (input: { hiddenAppIds: string[]; defaultDesktopAppIds: string[] }) =>
    requestJson<{ settings: WorkspaceAppSettingsItem }>('/api/admin/app-settings', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
};
