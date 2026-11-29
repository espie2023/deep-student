/**
 * Phase 1 verification tests:
 * - Multi-user local authentication (Argon2id + HttpOnly session)
 * - Mandatory first-login password change gate
 * - Custom roles & flexible Scope configuration
 * - Instant suspension & session revocation (A01)
 * - Teaching link creation & revocation (A09)
 * - Command-level ScopeGuard & privacy boundaries (A08)
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AuthRateLimiter } from '../server/auth.ts';
import { handleWorkspaceAuthHttp, type WorkspaceAuthHttpContext } from '../server/workspace-auth/http-routes.ts';
import { LocalIdentityProvider } from '../server/workspace-auth/provider.ts';
import { DEFAULT_SCHOOL_ID } from '../server/workspace-auth/schema.ts';
import { authorizeHostCommand } from '../server/workspace-auth/scope-guard.ts';
import { WorkspaceAuthStore } from '../server/workspace-auth/store.ts';

describe('Phase 1: Workspace Auth, Scope RBAC & Isolation', () => {
  it('bootstraps admin, enforces first-login password change, and blocks business commands until changed', async () => {
    const store = new WorkspaceAuthStore(':memory:');
    const provider = new LocalIdentityProvider(store);

    const boot = await provider.ensureBootstrapAdmin({ username: 'admin' });
    expect(boot.created).toBe(true);
    expect(boot.password.length).toBeGreaterThanOrEqual(8);

    const login = await provider.authenticatePassword('admin', boot.password);
    expect(login).not.toBeNull();
    expect(login!.principal.mustChangePassword).toBe(true);
    expect(login!.principal.scopes).toContain('admin:user:manage');
    // Admin does NOT have personal student mistake access by default
    expect(login!.principal.scopes).not.toContain('mistake:manage:own');

    // Before changing password, business commands are denied
    expect(authorizeHostCommand('save_api_configuration', login!.principal).allowed).toBe(false);
    // Low-level boot commands remain allowed
    expect(authorizeHostCommand('plugin:event|listen', login!.principal).allowed).toBe(true);

    await provider.changePassword(login!.principal.userId, boot.password, 'NewStrongPass123!', login!.sessionId);
    const refreshed = await provider.validateSessionToken(login!.sessionToken);
    expect(refreshed).not.toBeNull();
    expect(refreshed!.principal.mustChangePassword).toBe(false);
    expect(authorizeHostCommand('save_api_configuration', refreshed!.principal).allowed).toBe(true);
    // Still blocked from student mistake domain
    expect(authorizeHostCommand('mistake_list_all', refreshed!.principal).allowed).toBe(false);

    store.close();
  });

  it('A01: suspending a user immediately revokes sessions, fires WS disconnect callback, and blocks re-login', async () => {
    const revokedEvents: Array<{ userId: string; reason: string }> = [];
    const store = new WorkspaceAuthStore(':memory:');
    const provider = new LocalIdentityProvider(store, {
      onSessionsRevoked: (userId, reason) => revokedEvents.push({ userId, reason }),
    });

    const teacher = await provider.createUser({
      schoolId: DEFAULT_SCHOOL_ID,
      username: 'teacher_math_1',
      displayName: '数学老师甲',
      tempPassword: 'TempPassword123',
      roleIds: ['role_teacher'],
      mustChangePassword: false,
    });

    const session = await provider.authenticatePassword('teacher_math_1', 'TempPassword123');
    expect(session).not.toBeNull();
    expect(await provider.validateSessionToken(session!.sessionToken)).not.toBeNull();

    // Suspend user
    await provider.suspendUser(teacher.id);

    // WS disconnect callback fired immediately
    expect(revokedEvents).toEqual([{ userId: teacher.id, reason: 'account_suspended' }]);
    // Existing session token is immediately invalid
    expect(await provider.validateSessionToken(session!.sessionToken)).toBeNull();
    // New login is rejected
    expect(await provider.authenticatePassword('teacher_math_1', 'TempPassword123')).toBeNull();

    store.close();
  });

  it('supports multi-role users, custom extensible roles, and dynamic Scope enforcement', async () => {
    const store = new WorkspaceAuthStore(':memory:');
    const provider = new LocalIdentityProvider(store);

    // Create custom role: grade_director with school-wide qbank sharing + audit read
    const customRole = store.createRole({
      schoolId: DEFAULT_SCHOOL_ID,
      code: 'grade_director',
      name: '年级主任',
      description: '可查看审计日志并发布全校题库',
      scopes: ['admin:audit:read', 'qbank:item:share:school'],
    });
    expect(customRole.isSystem).toBe(false);
    expect(customRole.scopes).toEqual(['admin:audit:read', 'qbank:item:share:school']);

    // Assign both teacher + grade_director to one user (multi-role)
    const user = await provider.createUser({
      schoolId: DEFAULT_SCHOOL_ID,
      username: 'director_li',
      displayName: '李主任',
      tempPassword: 'Password123!',
      roleIds: ['role_teacher', customRole.id],
      mustChangePassword: false,
    });

    const principal = store.resolvePrincipal(user.id)!;
    expect(principal.roles.map((r) => r.code).sort()).toEqual(['grade_director', 'teacher']);
    expect(principal.scopes).toContain('qbank:item:manage:own');
    expect(principal.scopes).toContain('qbank:item:share:school');
    expect(principal.scopes).toContain('admin:audit:read');

    // Dynamically revoke a scope from the custom role
    store.updateRole(customRole.id, { scopes: ['qbank:item:share:school'] });
    const updatedPrincipal = store.resolvePrincipal(user.id)!;
    expect(updatedPrincipal.scopes).not.toContain('admin:audit:read');
    expect(updatedPrincipal.scopes).toContain('qbank:item:share:school');

    store.close();
  });

  it('A08 & A09: enforces student/teacher command boundaries and teaching link lifecycle', async () => {
    const store = new WorkspaceAuthStore(':memory:');
    const provider = new LocalIdentityProvider(store);

    const teacher = await provider.createUser({
      schoolId: DEFAULT_SCHOOL_ID,
      username: 't_math',
      displayName: '数学老师',
      tempPassword: 'Password123!',
      roleIds: ['role_teacher'],
      mustChangePassword: false,
    });
    const student = await provider.createUser({
      schoolId: DEFAULT_SCHOOL_ID,
      username: 'stu_a',
      displayName: '学生甲',
      tempPassword: 'Password123!',
      roleIds: ['role_student'],
      mustChangePassword: false,
    });

    const teacherPrincipal = store.resolvePrincipal(teacher.id)!;
    const studentPrincipal = store.resolvePrincipal(student.id)!;

    // Student retains native personal qbank/exam self-study commands, while admin commands are strictly blocked
    expect(authorizeHostCommand('qbank_list_questions', studentPrincipal).allowed).toBe(true);
    expect(authorizeHostCommand('save_api_configuration', studentPrincipal).allowed).toBe(false);
    expect(authorizeHostCommand('purge_all_database_files', studentPrincipal).allowed).toBe(false);
    // Student can manage own mistakes
    expect(authorizeHostCommand('mistake_create', studentPrincipal).allowed).toBe(true);

    // Teacher can access qbank, cannot access student mistake management
    expect(authorizeHostCommand('qbank_create_question', teacherPrincipal).allowed).toBe(true);
    expect(authorizeHostCommand('mistake_create', teacherPrincipal).allowed).toBe(false);

    // Teaching link lifecycle (A09)
    expect(
      store.hasActiveTeachingLink({ subjectId: 'subj_math', teacherId: teacher.id, studentId: student.id }),
    ).toBe(false);

    const link = store.createTeacherStudentLink({
      subjectId: 'subj_math',
      teacherId: teacher.id,
      studentId: student.id,
    });
    expect(
      store.hasActiveTeachingLink({ subjectId: 'subj_math', teacherId: teacher.id, studentId: student.id }),
    ).toBe(true);

    expect(store.revokeTeacherStudentLink(link.id)).toBe(true);
    expect(
      store.hasActiveTeachingLink({ subjectId: 'subj_math', teacherId: teacher.id, studentId: student.id }),
    ).toBe(false);

    store.close();
  });

  it('HTTP routes enforce login, mustChangePassword, admin scopes, and audit logging end-to-end', async () => {
    const store = new WorkspaceAuthStore(':memory:');
    const provider = new LocalIdentityProvider(store);
    const boot = await provider.ensureBootstrapAdmin({ username: 'admin' });
    const ctx: WorkspaceAuthHttpContext = {
      store,
      provider,
      rateLimiter: new AuthRateLimiter(),
      trustProxy: false,
      isSecureRequest: () => false,
    };

    const callHttp = async (
      method: string,
      path: string,
      options: { cookie?: string; body?: unknown } = {},
    ): Promise<{ status: number; headers: Record<string, string>; json: Record<string, unknown> }> => {
      const payload = options.body !== undefined ? JSON.stringify(options.body) : '';
      const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage;
      req.method = method;
      req.url = path;
      req.headers = {
        host: '127.0.0.1:1428',
        ...(payload ? { 'content-type': 'application/json' } : {}),
        ...(options.cookie ? { cookie: options.cookie } : {}),
      };
      (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: '127.0.0.1' };

      let status = 200;
      const headers: Record<string, string> = {};
      let rawBody = '';
      const res = {
        setHeader(k: string, v: string | string[]) {
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : String(v);
        },
        writeHead(code: number, h?: Record<string, string>) {
          status = code;
          if (h) {
            for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
          }
          return this;
        },
        end(chunk?: string | Buffer) {
          if (chunk) rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk;
        },
      } as unknown as ServerResponse;

      const url = new URL(path, 'http://127.0.0.1:1428');
      const handled = await handleWorkspaceAuthHttp(req, res, url, url.pathname, ctx);
      expect(handled).toBe(true);
      return { status, headers, json: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {} };
    };

    try {
      // 1. Unauthenticated /api/auth/me -> 401
      const meUnauth = await callHttp('GET', '/api/auth/me');
      expect(meUnauth.status).toBe(401);

      // 2. Admin login -> receives HttpOnly session cookie
      const loginRes = await callHttp('POST', '/api/auth/login', {
        body: { username: 'admin', password: boot.password },
      });
      expect(loginRes.status).toBe(200);
      const adminCookie = (loginRes.headers['set-cookie'] ?? '').split(';')[0]!;
      expect(adminCookie).toContain('ds_web_session=');

      // 3. Before changing temp password, /api/admin/users is blocked with 403
      const blockedAdmin = await callHttp('GET', '/api/admin/users', { cookie: adminCookie });
      expect(blockedAdmin.status).toBe(403);

      // 4. Change password -> now /api/admin/users works
      const chgRes = await callHttp('POST', '/api/auth/change-password', {
        cookie: adminCookie,
        body: { oldPassword: boot.password, newPassword: 'AdminStrongPass1!' },
      });
      expect(chgRes.status).toBe(200);

      // 5. Create a student via admin API
      const createStuRes = await callHttp('POST', '/api/admin/users', {
        cookie: adminCookie,
        body: { username: 'stu_http', displayName: '学生Http', roleIds: ['role_student'] },
      });
      expect(createStuRes.status).toBe(201);
      const stuTempPassword = String(createStuRes.json.tempPassword);

      // 6. Student logs in, changes password, and tries to call /api/admin/users -> 403
      const stuLoginRes = await callHttp('POST', '/api/auth/login', {
        body: { username: 'stu_http', password: stuTempPassword },
      });
      expect(stuLoginRes.status).toBe(200);
      const stuCookie = (stuLoginRes.headers['set-cookie'] ?? '').split(';')[0]!;
      await callHttp('POST', '/api/auth/change-password', {
        cookie: stuCookie,
        body: { oldPassword: stuTempPassword, newPassword: 'StudentPass123!' },
      });
      const stuAdminAttempt = await callHttp('GET', '/api/admin/users', { cookie: stuCookie });
      expect(stuAdminAttempt.status).toBe(403);

      // 7. Audit logs recorded the operations
      const auditRes = await callHttp('GET', '/api/admin/audit-logs', { cookie: adminCookie });
      expect(auditRes.status).toBe(200);
      const logs = auditRes.json.logs as Array<{ action: string }>;
      expect(logs.some((l) => l.action === 'admin.user.create')).toBe(true);
    } finally {
      store.close();
    }
  });
});
