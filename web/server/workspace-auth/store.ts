/**
 * SQLite repository for `workspace_auth.db`.
 * Handles users, sessions, roles/scopes, org hierarchy, teaching links, quotas, and audit logs.
 */
import Database from 'better-sqlite3';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_SCHOOL_ID, initializeWorkspaceAuthSchema } from './schema.ts';
import type {
  AuditLogRecord,
  AuthPrincipal,
  ClassMemberRole,
  ClassMembershipRecord,
  ClassRecord,
  GradeRecord,
  PublicUserRecord,
  RoleAssignmentSummary,
  RoleRecord,
  RoleScopeType,
  SchoolAppSettingsRecord,
  SchoolRecord,
  ScopeDefinition,
  SubjectRecord,
  TeacherStudentLinkRecord,
  TeacherSubjectRecord,
  UserLlmQuotaRecord,
  UserRecord,
  UserSessionRecord,
  UserStatus,
} from './types.ts';

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export const DEFAULT_SCHOOL_HIDDEN_APP_IDS: readonly string[] = [
  'flashcards',
  'taskDashboard',
  'pluginWorkshop',
  'templates',
  'essay',
  'aiDashboard',
  'todo',
  'student-assignments',
];

export const DEFAULT_SCHOOL_DESKTOP_ICON_APP_IDS: readonly string[] = [
  'handout-studio',
  'exam',
  'diagnosis',
];

const PROTECTED_APP_IDS = new Set(['settings']);

function sanitizeAppIdList(values: readonly unknown[], excludeProtected = false): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    if (excludeProtected && PROTECTED_APP_IDS.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

export class WorkspaceAuthStore {
  readonly db: Database.Database;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    initializeWorkspaceAuthSchema(this.db);
  }

  close(): void {
    this.db.close();
  }

  // ------------------------------------------------------------------ Schools

  getSchool(schoolId = DEFAULT_SCHOOL_ID): SchoolRecord | null {
    const row = this.db
      .prepare(`SELECT id, name, code, created_at, updated_at FROM schools WHERE id = ?`)
      .get(schoolId) as
      | { id: string; name: string; code: string; created_at: string; updated_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      code: row.code,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ------------------------------------------------------------------ Scopes & Roles

  listScopes(): ScopeDefinition[] {
    const rows = this.db
      .prepare(`SELECT code, group_name, description FROM scopes ORDER BY group_name, code`)
      .all() as Array<{ code: string; group_name: string; description: string }>;
    return rows.map((r) => ({ code: r.code, groupName: r.group_name, description: r.description }));
  }

  listRoles(schoolId = DEFAULT_SCHOOL_ID): RoleRecord[] {
    const rows = this.db
      .prepare(`SELECT id, school_id, code, name, description, is_system, created_at FROM roles WHERE school_id = ? ORDER BY is_system DESC, created_at ASC`)
      .all(schoolId) as Array<{
        id: string;
        school_id: string;
        code: string;
        name: string;
        description: string;
        is_system: number;
        created_at: string;
      }>;
    const scopeStmt = this.db.prepare(`SELECT scope_code FROM role_scopes WHERE role_id = ? ORDER BY scope_code`);
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      code: r.code,
      name: r.name,
      description: r.description,
      isSystem: r.is_system === 1,
      scopes: (scopeStmt.all(r.id) as Array<{ scope_code: string }>).map((s) => s.scope_code),
      createdAt: r.created_at,
    }));
  }

  getRoleById(roleId: string): RoleRecord | null {
    const row = this.db
      .prepare(`SELECT id, school_id, code, name, description, is_system, created_at FROM roles WHERE id = ?`)
      .get(roleId) as
      | {
          id: string;
          school_id: string;
          code: string;
          name: string;
          description: string;
          is_system: number;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    const scopes = (
      this.db.prepare(`SELECT scope_code FROM role_scopes WHERE role_id = ? ORDER BY scope_code`).all(row.id) as Array<{
        scope_code: string;
      }>
    ).map((s) => s.scope_code);
    return {
      id: row.id,
      schoolId: row.school_id,
      code: row.code,
      name: row.name,
      description: row.description,
      isSystem: row.is_system === 1,
      scopes,
      createdAt: row.created_at,
    };
  }

  createRole(input: {
    schoolId?: string;
    code: string;
    name: string;
    description?: string;
    scopes?: readonly string[];
  }): RoleRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('role');
    const now = nowIso();
    const code = input.code.trim().toLowerCase();
    const name = input.name.trim();
    const description = (input.description ?? '').trim();
    const scopes = [...new Set(input.scopes ?? [])];

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO roles (id, school_id, code, name, description, is_system, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(id, schoolId, code, name, description, now);
      const insertScope = this.db.prepare(`INSERT OR IGNORE INTO role_scopes (role_id, scope_code) VALUES (?, ?)`);
      for (const s of scopes) {
        insertScope.run(id, s);
      }
    })();

    return this.getRoleById(id)!;
  }

  updateRole(
    roleId: string,
    patch: { name?: string; description?: string; scopes?: readonly string[] },
  ): RoleRecord | null {
    const existing = this.getRoleById(roleId);
    if (!existing) return null;

    this.db.transaction(() => {
      if (patch.name !== undefined || patch.description !== undefined) {
        this.db
          .prepare(`UPDATE roles SET name = ?, description = ? WHERE id = ?`)
          .run(patch.name?.trim() ?? existing.name, patch.description?.trim() ?? existing.description, roleId);
      }
      if (patch.scopes !== undefined) {
        this.db.prepare(`DELETE FROM role_scopes WHERE role_id = ?`).run(roleId);
        const insertScope = this.db.prepare(`INSERT OR IGNORE INTO role_scopes (role_id, scope_code) VALUES (?, ?)`);
        for (const s of new Set(patch.scopes)) {
          insertScope.run(roleId, s);
        }
      }
    })();

    return this.getRoleById(roleId);
  }

  deleteRole(roleId: string): boolean {
    const existing = this.getRoleById(roleId);
    if (!existing) return false;
    if (existing.isSystem) {
      throw new Error('Cannot delete built-in system role');
    }
    const info = this.db.prepare(`DELETE FROM roles WHERE id = ? AND is_system = 0`).run(roleId);
    return info.changes > 0;
  }

  // ------------------------------------------------------------------ Users & Role Assignments

  countUsers(schoolId?: string): number {
    if (schoolId) {
      return (this.db.prepare(`SELECT COUNT(*) AS cnt FROM users WHERE school_id = ?`).get(schoolId) as { cnt: number })
        .cnt;
    }
    return (this.db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
  }

  createUserRecord(input: {
    schoolId?: string;
    username: string;
    displayName: string;
    passwordHash: string;
    mustChangePassword?: boolean;
    externalSub?: string | null;
    roleIds?: readonly string[];
  }): PublicUserRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('usr');
    const now = nowIso();
    const username = input.username.trim();
    const displayName = input.displayName.trim() || username;
    const mustChange = input.mustChangePassword === false ? 0 : 1;

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO users (id, school_id, username, display_name, password_hash, external_sub, status, must_change_password, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .run(id, schoolId, username, displayName, input.passwordHash, input.externalSub ?? null, mustChange, now, now);

      if (input.roleIds && input.roleIds.length > 0) {
        const assign = this.db.prepare(
          `INSERT OR IGNORE INTO user_roles (id, user_id, role_id, scope_type, scope_id, created_at)
           VALUES (?, ?, ?, 'school', ?, ?)`,
        );
        for (const roleId of new Set(input.roleIds)) {
          assign.run(makeId('ur'), id, roleId, schoolId, now);
        }
      }
    })();

    return this.getPublicUserById(id)!;
  }

  getUserById(userId: string): UserRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, school_id, username, display_name, password_hash, external_sub, status, must_change_password, created_at, updated_at
         FROM users WHERE id = ?`,
      )
      .get(userId) as
      | {
          id: string;
          school_id: string;
          username: string;
          display_name: string;
          password_hash: string;
          external_sub: string | null;
          status: UserStatus;
          must_change_password: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return this.mapUserRow(row);
  }

  getUserByUsername(username: string): UserRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, school_id, username, display_name, password_hash, external_sub, status, must_change_password, created_at, updated_at
         FROM users WHERE username = ?`,
      )
      .get(username.trim()) as
      | {
          id: string;
          school_id: string;
          username: string;
          display_name: string;
          password_hash: string;
          external_sub: string | null;
          status: UserStatus;
          must_change_password: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return this.mapUserRow(row);
  }

  getUserRoles(userId: string): RoleAssignmentSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ur.id, ur.role_id, r.code, r.name, ur.scope_type, ur.scope_id
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
         WHERE ur.user_id = ?
         ORDER BY r.is_system DESC, r.code ASC`,
      )
      .all(userId) as Array<{
        id: string;
        role_id: string;
        code: string;
        name: string;
        scope_type: RoleScopeType;
        scope_id: string | null;
      }>;
    return rows.map((r) => ({
      id: r.id,
      roleId: r.role_id,
      code: r.code,
      name: r.name,
      scopeType: r.scope_type,
      scopeId: r.scope_id,
    }));
  }

  getPublicUserById(userId: string): PublicUserRecord | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    return {
      id: user.id,
      schoolId: user.schoolId,
      username: user.username,
      displayName: user.displayName,
      externalSub: user.externalSub,
      status: user.status,
      mustChangePassword: user.mustChangePassword,
      roles: this.getUserRoles(user.id),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  listUsers(schoolId = DEFAULT_SCHOOL_ID): PublicUserRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, school_id, username, display_name, password_hash, external_sub, status, must_change_password, created_at, updated_at
         FROM users WHERE school_id = ? ORDER BY created_at ASC`,
      )
      .all(schoolId) as Array<{
        id: string;
        school_id: string;
        username: string;
        display_name: string;
        password_hash: string;
        external_sub: string | null;
        status: UserStatus;
        must_change_password: number;
        created_at: string;
        updated_at: string;
      }>;
    return rows.map((row) => ({
      id: row.id,
      schoolId: row.school_id,
      username: row.username,
      displayName: row.display_name,
      externalSub: row.external_sub,
      status: row.status,
      mustChangePassword: row.must_change_password === 1,
      roles: this.getUserRoles(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  setUserRoles(
    userId: string,
    assignments: ReadonlyArray<{ roleId: string; scopeType?: RoleScopeType; scopeId?: string | null }>,
  ): PublicUserRecord | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    const now = nowIso();
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM user_roles WHERE user_id = ?`).run(userId);
      const insert = this.db.prepare(
        `INSERT OR IGNORE INTO user_roles (id, user_id, role_id, scope_type, scope_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const item of assignments) {
        insert.run(makeId('ur'), userId, item.roleId, item.scopeType ?? 'school', item.scopeId ?? user.schoolId, now);
      }
      this.db.prepare(`UPDATE users SET updated_at = ? WHERE id = ?`).run(now, userId);
    })();
    return this.getPublicUserById(userId);
  }

  setUserStatus(userId: string, status: UserStatus): boolean {
    const now = nowIso();
    const info = this.db
      .prepare(`UPDATE users SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, now, userId);
    if (info.changes > 0 && status === 'suspended') {
      this.revokeAllUserSessions(userId);
    }
    return info.changes > 0;
  }

  updateUserPasswordHash(userId: string, passwordHash: string, mustChangePassword: boolean): boolean {
    const now = nowIso();
    const info = this.db
      .prepare(`UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?`)
      .run(passwordHash, mustChangePassword ? 1 : 0, now, userId);
    return info.changes > 0;
  }

  resolvePrincipal(userId: string): AuthPrincipal | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    const roles = this.getUserRoles(user.id);
    const scopeRows = this.db
      .prepare(
        `SELECT DISTINCT rs.scope_code
         FROM user_roles ur
         JOIN role_scopes rs ON rs.role_id = ur.role_id
         WHERE ur.user_id = ?
         ORDER BY rs.scope_code ASC`,
      )
      .all(user.id) as Array<{ scope_code: string }>;
    return {
      userId: user.id,
      externalSub: user.externalSub,
      schoolId: user.schoolId,
      username: user.username,
      displayName: user.displayName,
      status: user.status,
      mustChangePassword: user.mustChangePassword,
      roles,
      scopes: scopeRows.map((r) => r.scope_code),
    };
  }

  // ------------------------------------------------------------------ Sessions

  createSession(
    userId: string,
    ttlMs = 30 * 24 * 60 * 60 * 1000,
    meta?: { ipAddress?: string | null; userAgent?: string | null },
  ): { sessionId: string; token: string; expiresAt: string } {
    const sessionId = makeId('sess');
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const now = nowIso();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    this.db
      .prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, revoked_at, ip_address, user_agent, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(sessionId, userId, tokenHash, expiresAt, meta?.ipAddress ?? null, meta?.userAgent ?? null, now);
    return { sessionId, token, expiresAt };
  }

  getActiveSessionByToken(token: string): UserSessionRecord | null {
    const tokenHash = hashSessionToken(token);
    const row = this.db
      .prepare(
        `SELECT id, user_id, token_hash, expires_at, revoked_at, ip_address, user_agent, created_at
         FROM user_sessions
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .get(tokenHash, nowIso()) as
      | {
          id: string;
          user_id: string;
          token_hash: string;
          expires_at: string;
          revoked_at: string | null;
          ip_address: string | null;
          user_agent: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      ipAddress: row.ip_address,
      userAgent: row.user_agent,
      createdAt: row.created_at,
    };
  }

  revokeSessionByToken(token: string): boolean {
    const info = this.db
      .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`)
      .run(nowIso(), hashSessionToken(token));
    return info.changes > 0;
  }

  revokeAllUserSessions(userId: string, exceptSessionId?: string): number {
    const now = nowIso();
    if (exceptSessionId) {
      return this.db
        .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL`)
        .run(now, userId, exceptSessionId).changes;
    }
    return this.db
      .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`)
      .run(now, userId).changes;
  }

  // ------------------------------------------------------------------ Org: Grades, Classes, Subjects

  listGrades(schoolId = DEFAULT_SCHOOL_ID): GradeRecord[] {
    const rows = this.db
      .prepare(`SELECT id, school_id, name, sort_order, created_at FROM grades WHERE school_id = ? ORDER BY sort_order ASC, created_at ASC`)
      .all(schoolId) as Array<{ id: string; school_id: string; name: string; sort_order: number; created_at: string }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      name: r.name,
      sortOrder: r.sort_order,
      createdAt: r.created_at,
    }));
  }

  createGrade(input: { schoolId?: string; name: string; sortOrder?: number }): GradeRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('grd');
    const now = nowIso();
    const sortOrder = input.sortOrder ?? 0;
    this.db
      .prepare(`INSERT INTO grades (id, school_id, name, sort_order, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, schoolId, input.name.trim(), sortOrder, now);
    return { id, schoolId, name: input.name.trim(), sortOrder, createdAt: now };
  }

  listClasses(schoolId = DEFAULT_SCHOOL_ID): ClassRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, school_id, grade_id, name, academic_year, status, created_at, updated_at
         FROM classes WHERE school_id = ? ORDER BY created_at ASC`,
      )
      .all(schoolId) as Array<{
        id: string;
        school_id: string;
        grade_id: string | null;
        name: string;
        academic_year: string | null;
        status: 'active' | 'archived';
        created_at: string;
        updated_at: string;
      }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      gradeId: r.grade_id,
      name: r.name,
      academicYear: r.academic_year,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  createClass(input: { schoolId?: string; gradeId?: string | null; name: string; academicYear?: string | null }): ClassRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('cls');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO classes (id, school_id, grade_id, name, academic_year, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, schoolId, input.gradeId ?? null, input.name.trim(), input.academicYear?.trim() ?? null, now, now);
    return {
      id,
      schoolId,
      gradeId: input.gradeId ?? null,
      name: input.name.trim(),
      academicYear: input.academicYear?.trim() ?? null,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
  }

  listSubjects(schoolId = DEFAULT_SCHOOL_ID): SubjectRecord[] {
    const rows = this.db
      .prepare(`SELECT id, school_id, name, code, sort_order FROM subjects WHERE school_id = ? ORDER BY sort_order ASC, name ASC`)
      .all(schoolId) as Array<{ id: string; school_id: string; name: string; code: string; sort_order: number }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      name: r.name,
      code: r.code,
      sortOrder: r.sort_order,
    }));
  }

  createSubject(input: { schoolId?: string; name: string; code: string; sortOrder?: number }): SubjectRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('subj');
    const sortOrder = input.sortOrder ?? 0;
    const name = input.name.trim();
    const code = input.code.trim().toLowerCase();
    this.db
      .prepare(`INSERT INTO subjects (id, school_id, name, code, sort_order) VALUES (?, ?, ?, ?, ?)`)
      .run(id, schoolId, name, code, sortOrder);
    return { id, schoolId, name, code, sortOrder };
  }

  // ------------------------------------------------------------------ Teacher Subjects & Class Memberships

  listTeacherSubjects(schoolId = DEFAULT_SCHOOL_ID, teacherId?: string): TeacherSubjectRecord[] {
    const rows = (
      teacherId
        ? this.db
            .prepare(
              `SELECT id, school_id, teacher_id, subject_id, grade_id, created_at
               FROM teacher_subjects WHERE school_id = ? AND teacher_id = ? ORDER BY created_at ASC`,
            )
            .all(schoolId, teacherId)
        : this.db
            .prepare(
              `SELECT id, school_id, teacher_id, subject_id, grade_id, created_at
               FROM teacher_subjects WHERE school_id = ? ORDER BY created_at ASC`,
            )
            .all(schoolId)
    ) as Array<{
      id: string;
      school_id: string;
      teacher_id: string;
      subject_id: string;
      grade_id: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      teacherId: r.teacher_id,
      subjectId: r.subject_id,
      gradeId: r.grade_id,
      createdAt: r.created_at,
    }));
  }

  setTeacherSubjects(
    teacherId: string,
    items: ReadonlyArray<{ subjectId: string; gradeId?: string | null }>,
    schoolId = DEFAULT_SCHOOL_ID,
  ): TeacherSubjectRecord[] {
    const now = nowIso();
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM teacher_subjects WHERE school_id = ? AND teacher_id = ?`).run(schoolId, teacherId);
      const insert = this.db.prepare(
        `INSERT INTO teacher_subjects (id, school_id, teacher_id, subject_id, grade_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const item of items) {
        insert.run(makeId('tsub'), schoolId, teacherId, item.subjectId, item.gradeId ?? null, now);
      }
    })();
    return this.listTeacherSubjects(schoolId, teacherId);
  }

  teacherHasSubject(teacherId: string, subjectId: string, schoolId = DEFAULT_SCHOOL_ID): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM teacher_subjects WHERE school_id = ? AND teacher_id = ? AND subject_id = ? LIMIT 1`)
      .get(schoolId, teacherId, subjectId);
    return row !== undefined;
  }

  listClassMemberships(schoolId = DEFAULT_SCHOOL_ID, classId?: string): ClassMembershipRecord[] {
    const rows = (
      classId
        ? this.db
            .prepare(
              `SELECT id, school_id, class_id, user_id, member_role, subject_id, status, created_at
               FROM class_memberships WHERE school_id = ? AND class_id = ? AND status = 'active' ORDER BY created_at ASC`,
            )
            .all(schoolId, classId)
        : this.db
            .prepare(
              `SELECT id, school_id, class_id, user_id, member_role, subject_id, status, created_at
               FROM class_memberships WHERE school_id = ? AND status = 'active' ORDER BY created_at ASC`,
            )
            .all(schoolId)
    ) as Array<{
      id: string;
      school_id: string;
      class_id: string;
      user_id: string;
      member_role: ClassMemberRole;
      subject_id: string | null;
      status: 'active' | 'removed';
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      classId: r.class_id,
      userId: r.user_id,
      memberRole: r.member_role,
      subjectId: r.subject_id,
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  addClassMembership(input: {
    schoolId?: string;
    classId: string;
    userId: string;
    memberRole: ClassMemberRole;
    subjectId?: string | null;
  }): ClassMembershipRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('cm');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO class_memberships (id, school_id, class_id, user_id, member_role, subject_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      )
      .run(id, schoolId, input.classId, input.userId, input.memberRole, input.subjectId ?? null, now);
    return {
      id,
      schoolId,
      classId: input.classId,
      userId: input.userId,
      memberRole: input.memberRole,
      subjectId: input.subjectId ?? null,
      status: 'active',
      createdAt: now,
    };
  }

  removeClassMembership(membershipId: string): boolean {
    const info = this.db
      .prepare(`UPDATE class_memberships SET status = 'removed' WHERE id = ? AND status = 'active'`)
      .run(membershipId);
    return info.changes > 0;
  }

  // ------------------------------------------------------------------ Teacher-Student Links

  listTeacherStudentLinks(filter: {
    schoolId?: string;
    teacherId?: string;
    studentId?: string;
    subjectId?: string;
    includeRevoked?: boolean;
  } = {}): TeacherStudentLinkRecord[] {
    const clauses: string[] = ['school_id = ?'];
    const params: unknown[] = [filter.schoolId ?? DEFAULT_SCHOOL_ID];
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
    if (!filter.includeRevoked) {
      clauses.push(`status = 'active'`);
    }
    const rows = this.db
      .prepare(
        `SELECT id, school_id, subject_id, teacher_id, student_id, status, created_at, revoked_at
         FROM teacher_student_links
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC`,
      )
      .all(...params) as Array<{
        id: string;
        school_id: string;
        subject_id: string;
        teacher_id: string;
        student_id: string;
        status: 'active' | 'revoked';
        created_at: string;
        revoked_at: string | null;
      }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      subjectId: r.subject_id,
      teacherId: r.teacher_id,
      studentId: r.student_id,
      status: r.status,
      createdAt: r.created_at,
      revokedAt: r.revoked_at,
    }));
  }

  createTeacherStudentLink(input: {
    schoolId?: string;
    subjectId: string;
    teacherId: string;
    studentId: string;
  }): TeacherStudentLinkRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const existing = this.db
      .prepare(
        `SELECT id, school_id, subject_id, teacher_id, student_id, status, created_at, revoked_at
         FROM teacher_student_links
         WHERE school_id = ? AND subject_id = ? AND teacher_id = ? AND student_id = ? AND status = 'active'
         LIMIT 1`,
      )
      .get(schoolId, input.subjectId, input.teacherId, input.studentId) as
      | {
          id: string;
          school_id: string;
          subject_id: string;
          teacher_id: string;
          student_id: string;
          status: 'active' | 'revoked';
          created_at: string;
          revoked_at: string | null;
        }
      | undefined;
    if (existing) {
      return {
        id: existing.id,
        schoolId: existing.school_id,
        subjectId: existing.subject_id,
        teacherId: existing.teacher_id,
        studentId: existing.student_id,
        status: existing.status,
        createdAt: existing.created_at,
        revokedAt: existing.revoked_at,
      };
    }

    const id = makeId('tsl');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO teacher_student_links (id, school_id, subject_id, teacher_id, student_id, status, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, NULL)`,
      )
      .run(id, schoolId, input.subjectId, input.teacherId, input.studentId, now);
    return {
      id,
      schoolId,
      subjectId: input.subjectId,
      teacherId: input.teacherId,
      studentId: input.studentId,
      status: 'active',
      createdAt: now,
      revokedAt: null,
    };
  }

  revokeTeacherStudentLink(linkId: string): boolean {
    const info = this.db
      .prepare(`UPDATE teacher_student_links SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'`)
      .run(nowIso(), linkId);
    return info.changes > 0;
  }

  hasActiveTeachingLink(input: {
    schoolId?: string;
    subjectId: string;
    teacherId: string;
    studentId: string;
  }): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM teacher_student_links
         WHERE school_id = ? AND subject_id = ? AND teacher_id = ? AND student_id = ? AND status = 'active'
         LIMIT 1`,
      )
      .get(input.schoolId ?? DEFAULT_SCHOOL_ID, input.subjectId, input.teacherId, input.studentId);
    return row !== undefined;
  }

  // ------------------------------------------------------------------ Audit Logs

  appendAuditLog(input: {
    schoolId?: string;
    actorId: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    result: 'success' | 'denied' | 'failure';
    detail?: Record<string, unknown>;
  }): AuditLogRecord {
    const schoolId = input.schoolId ?? DEFAULT_SCHOOL_ID;
    const id = makeId('aud');
    const now = nowIso();
    const detailJson = JSON.stringify(input.detail ?? {});
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, school_id, actor_id, action, target_type, target_id, result, detail_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, schoolId, input.actorId, input.action, input.targetType, input.targetId ?? null, input.result, detailJson, now);
    return {
      id,
      schoolId,
      actorId: input.actorId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      result: input.result,
      detailJson,
      createdAt: now,
    };
  }

  listAuditLogs(options: { schoolId?: string; action?: string; limit?: number } = {}): AuditLogRecord[] {
    const schoolId = options.schoolId ?? DEFAULT_SCHOOL_ID;
    const limit = Math.max(1, Math.min(500, options.limit ?? 100));
    const rows = (
      options.action
        ? this.db
            .prepare(
              `SELECT id, school_id, actor_id, action, target_type, target_id, result, detail_json, created_at
               FROM audit_logs WHERE school_id = ? AND action = ? ORDER BY created_at DESC LIMIT ?`,
            )
            .all(schoolId, options.action, limit)
        : this.db
            .prepare(
              `SELECT id, school_id, actor_id, action, target_type, target_id, result, detail_json, created_at
               FROM audit_logs WHERE school_id = ? ORDER BY created_at DESC LIMIT ?`,
            )
            .all(schoolId, limit)
    ) as Array<{
      id: string;
      school_id: string;
      actor_id: string | null;
      action: string;
      target_type: string;
      target_id: string | null;
      result: 'success' | 'denied' | 'failure';
      detail_json: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      schoolId: r.school_id,
      actorId: r.actor_id,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      result: r.result,
      detailJson: r.detail_json,
      createdAt: r.created_at,
    }));
  }

  // ------------------------------------------------------------------ LLM Quotas

  getUserQuota(userId: string): UserLlmQuotaRecord | null {
    const row = this.db
      .prepare(
        `SELECT user_id, daily_token_limit, monthly_token_limit, daily_request_limit, updated_at
         FROM user_llm_quotas WHERE user_id = ?`,
      )
      .get(userId) as
      | {
          user_id: string;
          daily_token_limit: number | null;
          monthly_token_limit: number | null;
          daily_request_limit: number | null;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      userId: row.user_id,
      dailyTokenLimit: row.daily_token_limit,
      monthlyTokenLimit: row.monthly_token_limit,
      dailyRequestLimit: row.daily_request_limit,
      updatedAt: row.updated_at,
    };
  }

  setUserQuota(
    userId: string,
    quota: { dailyTokenLimit?: number | null; monthlyTokenLimit?: number | null; dailyRequestLimit?: number | null },
  ): UserLlmQuotaRecord {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO user_llm_quotas (user_id, daily_token_limit, monthly_token_limit, daily_request_limit, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           daily_token_limit = excluded.daily_token_limit,
           monthly_token_limit = excluded.monthly_token_limit,
           daily_request_limit = excluded.daily_request_limit,
           updated_at = excluded.updated_at`,
      )
      .run(
        userId,
        quota.dailyTokenLimit ?? null,
        quota.monthlyTokenLimit ?? null,
        quota.dailyRequestLimit ?? null,
        now,
      );
    return this.getUserQuota(userId)!;
  }

  recordLlmUsage(input: {
    schoolId: string;
    userId: string;
    feature: string;
    model?: string;
    promptTokens?: number;
    completionTokens?: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO llm_usage (id, school_id, user_id, feature, model, prompt_tokens, completion_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        makeId('llmu'),
        input.schoolId,
        input.userId,
        input.feature,
        input.model ?? '',
        Math.max(0, Math.floor(input.promptTokens ?? 0)),
        Math.max(0, Math.floor(input.completionTokens ?? 0)),
        nowIso(),
      );
  }

  getUserLlmUsageSummary(userId: string): {
    dailyRequests: number;
    dailyTokens: number;
    monthlyTokens: number;
  } {
    const now = new Date();
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const dayRow = this.db
      .prepare(
        `SELECT COUNT(*) AS reqs, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS toks
         FROM llm_usage WHERE user_id = ? AND created_at >= ?`,
      )
      .get(userId, startOfDay) as { reqs: number; toks: number };
    const monthRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS toks
         FROM llm_usage WHERE user_id = ? AND created_at >= ?`,
      )
      .get(userId, startOfMonth) as { toks: number };
    return {
      dailyRequests: Number(dayRow?.reqs ?? 0),
      dailyTokens: Number(dayRow?.toks ?? 0),
      monthlyTokens: Number(monthRow?.toks ?? 0),
    };
  }

  /**
   * Enforce per-user AI quota (A10).
   * Returns `{ allowed: false, reason }` gracefully when daily/monthly quota is exceeded
   * without disrupting non-AI workspace features.
   */
  checkAndConsumeLlmQuota(
    principal: AuthPrincipal,
    feature: string,
    estimatedTokens = 0,
  ): { allowed: boolean; reason?: string; usage: { dailyRequests: number; dailyTokens: number; monthlyTokens: number } } {
    const quota = this.getUserQuota(principal.userId);
    const usage = this.getUserLlmUsageSummary(principal.userId);
    if (quota) {
      if (quota.dailyRequestLimit !== null && usage.dailyRequests >= quota.dailyRequestLimit) {
        return {
          allowed: false,
          reason: `今日 AI 调用次数已达上限（${usage.dailyRequests}/${quota.dailyRequestLimit}），请明日再试或联系管理员调整配额；其余学习功能可继续正常使用。`,
          usage,
        };
      }
      if (quota.dailyTokenLimit !== null && usage.dailyTokens + estimatedTokens > quota.dailyTokenLimit) {
        return {
          allowed: false,
          reason: `今日 AI Token 配额已用尽（${usage.dailyTokens}/${quota.dailyTokenLimit}），请联系管理员调整限额；其余学习功能可继续正常使用。`,
          usage,
        };
      }
      if (quota.monthlyTokenLimit !== null && usage.monthlyTokens + estimatedTokens > quota.monthlyTokenLimit) {
        return {
          allowed: false,
          reason: `本月 AI Token 配额已用尽（${usage.monthlyTokens}/${quota.monthlyTokenLimit}），请联系管理员调整限额；其余学习功能可继续正常使用。`,
          usage,
        };
      }
    }
    this.recordLlmUsage({
      schoolId: principal.schoolId,
      userId: principal.userId,
      feature,
      promptTokens: estimatedTokens,
    });
    return {
      allowed: true,
      usage: {
        dailyRequests: usage.dailyRequests + 1,
        dailyTokens: usage.dailyTokens + estimatedTokens,
        monthlyTokens: usage.monthlyTokens + estimatedTokens,
      },
    };
  }

  // ------------------------------------------------------------------ School App Settings

  getSchoolAppSettings(schoolId = DEFAULT_SCHOOL_ID): SchoolAppSettingsRecord {
    const row = this.db
      .prepare(
        `SELECT school_id, hidden_app_ids_json, default_desktop_app_ids_json, updated_by, updated_at
         FROM school_app_settings WHERE school_id = ?`,
      )
      .get(schoolId) as
      | {
          school_id: string;
          hidden_app_ids_json: string;
          default_desktop_app_ids_json: string;
          updated_by: string | null;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return {
        schoolId,
        hiddenAppIds: [...DEFAULT_SCHOOL_HIDDEN_APP_IDS],
        defaultDesktopAppIds: [...DEFAULT_SCHOOL_DESKTOP_ICON_APP_IDS],
        updatedBy: null,
        updatedAt: null,
      };
    }

    let hiddenAppIds: string[] = [...DEFAULT_SCHOOL_HIDDEN_APP_IDS];
    let defaultDesktopAppIds: string[] = [...DEFAULT_SCHOOL_DESKTOP_ICON_APP_IDS];
    try {
      const parsed = JSON.parse(row.hidden_app_ids_json) as unknown;
      if (Array.isArray(parsed)) hiddenAppIds = sanitizeAppIdList(parsed, true);
    } catch {
      // keep defaults
    }
    try {
      const parsed = JSON.parse(row.default_desktop_app_ids_json) as unknown;
      if (Array.isArray(parsed)) defaultDesktopAppIds = sanitizeAppIdList(parsed, false);
    } catch {
      // keep defaults
    }

    return {
      schoolId: row.school_id,
      hiddenAppIds,
      defaultDesktopAppIds,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
    };
  }

  setSchoolAppSettings(
    schoolId: string,
    input: { hiddenAppIds: readonly string[]; defaultDesktopAppIds: readonly string[] },
    actorId: string | null = null,
  ): SchoolAppSettingsRecord {
    const hiddenAppIds = sanitizeAppIdList(input.hiddenAppIds, true);
    const defaultDesktopAppIds = sanitizeAppIdList(input.defaultDesktopAppIds, false);
    const updatedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO school_app_settings (school_id, hidden_app_ids_json, default_desktop_app_ids_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(school_id) DO UPDATE SET
           hidden_app_ids_json = excluded.hidden_app_ids_json,
           default_desktop_app_ids_json = excluded.default_desktop_app_ids_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        schoolId,
        JSON.stringify(hiddenAppIds),
        JSON.stringify(defaultDesktopAppIds),
        actorId,
        updatedAt,
      );
    return {
      schoolId,
      hiddenAppIds,
      defaultDesktopAppIds,
      updatedBy: actorId,
      updatedAt,
    };
  }

  private mapUserRow(row: {
    id: string;
    school_id: string;
    username: string;
    display_name: string;
    password_hash: string;
    external_sub: string | null;
    status: UserStatus;
    must_change_password: number;
    created_at: string;
    updated_at: string;
  }): UserRecord {
    return {
      id: row.id,
      schoolId: row.school_id,
      username: row.username,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      externalSub: row.external_sub,
      status: row.status,
      mustChangePassword: row.must_change_password === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
