/**
 * Shared types for DeepStudent multi-user workspace authentication,
 * organization hierarchy, RBAC/Scope permissions, and audit logging.
 */

export type UserStatus = 'active' | 'suspended';
export type RoleScopeType = 'platform' | 'school' | 'grade' | 'class';
export type ClassMemberRole = 'student' | 'homeroom_teacher' | 'subject_teacher';
export type TeachingLinkStatus = 'active' | 'revoked';

export interface RoleAssignmentSummary {
  readonly id: string;
  readonly roleId: string;
  readonly code: string;
  readonly name: string;
  readonly scopeType: RoleScopeType;
  readonly scopeId: string | null;
}

export interface AuthPrincipal {
  readonly userId: string;
  readonly externalSub: string | null;
  readonly schoolId: string;
  readonly username: string;
  readonly displayName: string;
  readonly status: UserStatus;
  readonly mustChangePassword: boolean;
  readonly roles: readonly RoleAssignmentSummary[];
  readonly scopes: readonly string[];
}

export interface SchoolRecord {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GradeRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly createdAt: string;
}

export interface ClassRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly gradeId: string | null;
  readonly name: string;
  readonly academicYear: string | null;
  readonly status: 'active' | 'archived';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubjectRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly name: string;
  readonly code: string;
  readonly sortOrder: number;
}

export interface UserRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly username: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly externalSub: string | null;
  readonly status: UserStatus;
  readonly mustChangePassword: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PublicUserRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly username: string;
  readonly displayName: string;
  readonly externalSub: string | null;
  readonly status: UserStatus;
  readonly mustChangePassword: boolean;
  readonly roles: readonly RoleAssignmentSummary[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UserSessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly createdAt: string;
}

export interface ScopeDefinition {
  readonly code: string;
  readonly groupName: string;
  readonly description: string;
}

export interface RoleRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly isSystem: boolean;
  readonly scopes: readonly string[];
  readonly createdAt: string;
}

export interface TeacherSubjectRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly teacherId: string;
  readonly subjectId: string;
  readonly gradeId: string | null;
  readonly createdAt: string;
}

export interface ClassMembershipRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly classId: string;
  readonly userId: string;
  readonly memberRole: ClassMemberRole;
  readonly subjectId: string | null;
  readonly status: 'active' | 'removed';
  readonly createdAt: string;
}

export interface TeacherStudentLinkRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly subjectId: string;
  readonly teacherId: string;
  readonly studentId: string;
  readonly status: TeachingLinkStatus;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

export interface AuditLogRecord {
  readonly id: string;
  readonly schoolId: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly result: 'success' | 'denied' | 'failure';
  readonly detailJson: string;
  readonly createdAt: string;
}

export interface UserLlmQuotaRecord {
  readonly userId: string;
  readonly dailyTokenLimit: number | null;
  readonly monthlyTokenLimit: number | null;
  readonly dailyRequestLimit: number | null;
  readonly updatedAt: string;
}

export interface SchoolAppSettingsRecord {
  readonly schoolId: string;
  readonly hiddenAppIds: readonly string[];
  readonly defaultDesktopAppIds: readonly string[];
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

export interface CreateUserInput {
  readonly schoolId: string;
  readonly username: string;
  readonly displayName: string;
  readonly tempPassword: string;
  readonly roleIds?: readonly string[];
  readonly mustChangePassword?: boolean;
  readonly externalSub?: string | null;
}

/**
 * Pluggable identity provider abstraction.
 * Phase 1 uses LocalIdentityProvider (Argon2id + SQLite sessions).
 * Future phases can drop in LogtoIdentityProvider (OIDC + Management API)
 * without changing domain tables or authorization checks.
 */
export interface IdentityProvider {
  readonly kind: 'local' | 'logto';
  authenticatePassword(
    username: string,
    password: string,
    meta?: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<{ principal: AuthPrincipal; sessionToken: string; sessionId: string } | null>;
  validateSessionToken(token: string): Promise<{ principal: AuthPrincipal; sessionId: string } | null>;
  logoutSession(token: string): Promise<void>;
  createUser(input: CreateUserInput): Promise<PublicUserRecord>;
  suspendUser(userId: string): Promise<void>;
  reactivateUser(userId: string): Promise<void>;
  resetPassword(userId: string, tempPassword: string): Promise<void>;
  changePassword(userId: string, oldPassword: string, newPassword: string, keepSessionId?: string): Promise<void>;
}
