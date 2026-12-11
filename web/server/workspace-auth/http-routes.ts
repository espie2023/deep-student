/**
 * HTTP route handlers for multi-user authentication (`/api/auth/*`)
 * and campus administration (`/api/admin/*`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AuthRateLimiter,
  clientAddressForRequest,
  isSameOriginRequest,
  parseCookies,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../auth.ts';
import { generateTempPassword, type LocalIdentityProvider } from './provider.ts';
import { DEFAULT_SCHOOL_ID } from './schema.ts';
import { hasScope, SYSTEM_SCOPE_SET } from './scopes.ts';
import type { WorkspaceAuthStore } from './store.ts';
import type { AuthPrincipal, ClassMemberRole, RoleScopeType } from './types.ts';

export interface WorkspaceAuthHttpContext {
  readonly store: WorkspaceAuthStore;
  readonly provider: LocalIdentityProvider;
  readonly rateLimiter: AuthRateLimiter;
  readonly trustProxy: boolean;
  readonly isSecureRequest: (req: IncomingMessage) => boolean;
  /** Optional hook notified when a teacher-student link is revoked (A09). */
  readonly onTeachingLinkRevoked?: (link: {
    schoolId: string;
    teacherId: string;
    studentId: string;
    subjectId: string;
  }) => void;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export function clearSessionCookie(res: ServerResponse, isSecure: boolean): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ];
  if (isSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) throw new Error('Request body too large');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks, total).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object');
  }
  return parsed as Record<string, unknown>;
}

export function extractSessionTokenFromRequest(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) return match[1].trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  return cookieToken && cookieToken.trim() !== '' ? cookieToken.trim() : null;
}

export async function resolveRequestPrincipal(
  req: IncomingMessage,
  ctx: WorkspaceAuthHttpContext,
): Promise<{ principal: AuthPrincipal; sessionId: string; token: string } | null> {
  const token = extractSessionTokenFromRequest(req);
  if (!token) return null;
  const resolved = await ctx.provider.validateSessionToken(token);
  if (!resolved) return null;
  return { ...resolved, token };
}

function requireAdminScope(
  res: ServerResponse,
  principal: AuthPrincipal | null,
  scope: string,
): principal is AuthPrincipal {
  if (!principal) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return false;
  }
  if (principal.status !== 'active') {
    sendJson(res, 403, { error: 'Account is suspended' });
    return false;
  }
  if (principal.mustChangePassword) {
    sendJson(res, 403, { error: 'Password change required', code: 'MUST_CHANGE_PASSWORD' });
    return false;
  }
  if (!hasScope(principal, scope)) {
    sendJson(res, 403, { error: `Missing required scope: ${scope}` });
    return false;
  }
  return true;
}

/**
 * Handle `/api/auth/*` and `/api/admin/*` routes.
 * Returns `true` if handled, `false` if the route belongs elsewhere.
 */
export async function handleWorkspaceAuthHttp(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  pathname: string,
  ctx: WorkspaceAuthHttpContext,
): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  const proxyOptions = { trustProxy: ctx.trustProxy };
  const clientAddress = clientAddressForRequest(req, proxyOptions);

  // ---------------- Public Auth Endpoints ----------------

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!isSameOriginRequest(req, proxyOptions)) {
      sendJson(res, 403, { error: 'Cross-origin login request rejected' });
      return true;
    }
    const blocked = ctx.rateLimiter.isBlocked(clientAddress);
    if (blocked.blocked) {
      sendJson(
        res,
        429,
        { error: 'Too many failed login attempts', retryAfterSec: blocked.retryAfterSec },
        { 'Retry-After': String(blocked.retryAfterSec) },
      );
      return true;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : 'Invalid request body' });
      return true;
    }
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) {
      sendJson(res, 400, { error: '请输入用户名和密码' });
      return true;
    }

    const result = await ctx.provider.authenticatePassword(username, password, {
      ipAddress: clientAddress,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    });
    if (!result) {
      ctx.rateLimiter.recordFailure(clientAddress);
      ctx.store.appendAuditLog({
        schoolId: DEFAULT_SCHOOL_ID,
        actorId: null,
        action: 'auth.login',
        targetType: 'user',
        targetId: username,
        result: 'denied',
        detail: { ipAddress: clientAddress },
      });
      sendJson(res, 401, { error: '用户名、密码错误，或账号已停用' });
      return true;
    }

    ctx.rateLimiter.reset(clientAddress);
    setSessionCookie(res, result.sessionToken, ctx.isSecureRequest(req));
    ctx.store.appendAuditLog({
      schoolId: result.principal.schoolId,
      actorId: result.principal.userId,
      action: 'auth.login',
      targetType: 'user',
      targetId: result.principal.userId,
      result: 'success',
      detail: { ipAddress: clientAddress },
    });
    sendJson(res, 200, { ok: true, principal: result.principal });
    return true;
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    if (!isSameOriginRequest(req, proxyOptions)) {
      sendJson(res, 403, { error: 'Cross-origin logout request rejected' });
      return true;
    }
    const auth = await resolveRequestPrincipal(req, ctx);
    if (auth) {
      await ctx.provider.logoutSession(auth.token);
      ctx.store.appendAuditLog({
        schoolId: auth.principal.schoolId,
        actorId: auth.principal.userId,
        action: 'auth.logout',
        targetType: 'user',
        targetId: auth.principal.userId,
        result: 'success',
      });
    }
    clearSessionCookie(res, ctx.isSecureRequest(req));
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === '/api/auth/me' && method === 'GET') {
    const auth = await resolveRequestPrincipal(req, ctx);
    if (!auth) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return true;
    }
    sendJson(res, 200, { ok: true, principal: auth.principal });
    return true;
  }

  if (pathname === '/api/auth/change-password' && method === 'POST') {
    if (!isSameOriginRequest(req, proxyOptions)) {
      sendJson(res, 403, { error: 'Cross-origin request rejected' });
      return true;
    }
    const auth = await resolveRequestPrincipal(req, ctx);
    if (!auth) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return true;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : 'Invalid request body' });
      return true;
    }
    const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    try {
      await ctx.provider.changePassword(auth.principal.userId, oldPassword, newPassword, auth.sessionId);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '修改密码失败' });
      return true;
    }
    const updated = ctx.store.resolvePrincipal(auth.principal.userId);
    ctx.store.appendAuditLog({
      schoolId: auth.principal.schoolId,
      actorId: auth.principal.userId,
      action: 'auth.change_password',
      targetType: 'user',
      targetId: auth.principal.userId,
      result: 'success',
    });
    sendJson(res, 200, { ok: true, principal: updated });
    return true;
  }

  // Authenticated users read school-level app visibility & default desktop icon settings
  if (pathname === '/api/auth/app-settings' && method === 'GET') {
    const auth = await resolveRequestPrincipal(req, ctx);
    if (!auth) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return true;
    }
    const settings = ctx.store.getSchoolAppSettings(auth.principal.schoolId);
    sendJson(res, 200, { settings });
    return true;
  }

  // ---------------- Admin Endpoints (`/api/admin/*`) ----------------

  if (!pathname.startsWith('/api/admin/')) {
    return false;
  }

  if (method !== 'GET' && !isSameOriginRequest(req, proxyOptions)) {
    sendJson(res, 403, { error: 'Cross-origin admin request rejected' });
    return true;
  }

  const auth = await resolveRequestPrincipal(req, ctx);
  const principal = auth?.principal ?? null;

  // --- Scopes ---
  if (pathname === '/api/admin/scopes' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:role:manage')) return true;
    sendJson(res, 200, { scopes: ctx.store.listScopes() });
    return true;
  }

  // --- Roles ---
  if (pathname === '/api/admin/roles' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:role:manage')) return true;
    sendJson(res, 200, { roles: ctx.store.listRoles(principal.schoolId) });
    return true;
  }

  if (pathname === '/api/admin/roles' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:role:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const description = typeof body.description === 'string' ? body.description : '';
      const scopes = Array.isArray(body.scopes)
        ? body.scopes.filter((s): s is string => typeof s === 'string' && SYSTEM_SCOPE_SET.has(s))
        : [];
      if (!/^[a-z][a-z0-9_-]{1,31}$/.test(code)) {
        sendJson(res, 400, { error: '角色标识需为 2-32 位小写字母、数字、下划线或连字符' });
        return true;
      }
      if (!name) {
        sendJson(res, 400, { error: '角色名称不能为空' });
        return true;
      }
      const role = ctx.store.createRole({ schoolId: principal.schoolId, code, name, description, scopes });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.role.create',
        targetType: 'role',
        targetId: role.id,
        result: 'success',
        detail: { code: role.code, scopes: role.scopes },
      });
      sendJson(res, 201, { role });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '创建角色失败' });
    }
    return true;
  }

  const roleMatch = /^\/api\/admin\/roles\/([^/]+)$/.exec(pathname);
  if (roleMatch) {
    if (!requireAdminScope(res, principal, 'admin:role:manage')) return true;
    const roleId = decodeURIComponent(roleMatch[1]!);
    if (method === 'PUT') {
      try {
        const body = await readJsonBody(req);
        const scopes = Array.isArray(body.scopes)
          ? body.scopes.filter((s): s is string => typeof s === 'string' && SYSTEM_SCOPE_SET.has(s))
          : undefined;
        const updated = ctx.store.updateRole(roleId, {
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          ...(typeof body.description === 'string' ? { description: body.description } : {}),
          ...(scopes !== undefined ? { scopes } : {}),
        });
        if (!updated) {
          sendJson(res, 404, { error: '角色不存在' });
          return true;
        }
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.role.update',
          targetType: 'role',
          targetId: roleId,
          result: 'success',
          detail: { scopes: updated.scopes },
        });
        sendJson(res, 200, { role: updated });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '更新角色失败' });
      }
      return true;
    }
    if (method === 'DELETE') {
      try {
        const deleted = ctx.store.deleteRole(roleId);
        if (!deleted) {
          sendJson(res, 404, { error: '角色不存在' });
          return true;
        }
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.role.delete',
          targetType: 'role',
          targetId: roleId,
          result: 'success',
        });
        sendJson(res, 200, { ok: true });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '删除角色失败' });
      }
      return true;
    }
  }

  // --- Users ---
  if (pathname === '/api/admin/users' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:user:manage')) return true;
    sendJson(res, 200, { users: ctx.store.listUsers(principal.schoolId) });
    return true;
  }

  if (pathname === '/api/admin/users' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:user:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : username;
      const tempPassword =
        typeof body.tempPassword === 'string' && body.tempPassword.trim().length > 0
          ? body.tempPassword.trim()
          : generateTempPassword(12);
      const roleIds = Array.isArray(body.roleIds)
        ? body.roleIds.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        : [];
      const user = await ctx.provider.createUser({
        schoolId: principal.schoolId,
        username,
        displayName,
        tempPassword,
        roleIds,
        mustChangePassword: true,
      });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.user.create',
        targetType: 'user',
        targetId: user.id,
        result: 'success',
        detail: { username: user.username, roleIds },
      });
      sendJson(res, 201, { user, tempPassword });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '创建用户失败' });
    }
    return true;
  }

  const userActionMatch = /^\/api\/admin\/users\/([^/]+)\/(suspend|reactivate|reset-password|roles)$/.exec(pathname);
  if (userActionMatch) {
    if (!requireAdminScope(res, principal, 'admin:user:manage')) return true;
    const targetUserId = decodeURIComponent(userActionMatch[1]!);
    const action = userActionMatch[2]!;

    if (action === 'suspend' && method === 'POST') {
      if (targetUserId === principal.userId) {
        sendJson(res, 400, { error: '不能停用当前登录的管理员账号' });
        return true;
      }
      try {
        await ctx.provider.suspendUser(targetUserId);
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.user.suspend',
          targetType: 'user',
          targetId: targetUserId,
          result: 'success',
        });
        sendJson(res, 200, { ok: true, user: ctx.store.getPublicUserById(targetUserId) });
      } catch (error) {
        sendJson(res, 404, { error: error instanceof Error ? error.message : '停用失败' });
      }
      return true;
    }

    if (action === 'reactivate' && method === 'POST') {
      try {
        await ctx.provider.reactivateUser(targetUserId);
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.user.reactivate',
          targetType: 'user',
          targetId: targetUserId,
          result: 'success',
        });
        sendJson(res, 200, { ok: true, user: ctx.store.getPublicUserById(targetUserId) });
      } catch (error) {
        sendJson(res, 404, { error: error instanceof Error ? error.message : '启用失败' });
      }
      return true;
    }

    if (action === 'reset-password' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const tempPassword =
          typeof body.tempPassword === 'string' && body.tempPassword.trim().length > 0
            ? body.tempPassword.trim()
            : generateTempPassword(12);
        await ctx.provider.resetPassword(targetUserId, tempPassword);
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.user.reset_password',
          targetType: 'user',
          targetId: targetUserId,
          result: 'success',
        });
        sendJson(res, 200, { ok: true, tempPassword });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '重置密码失败' });
      }
      return true;
    }

    if (action === 'roles' && method === 'PUT') {
      try {
        const body = await readJsonBody(req);
        const rawList = Array.isArray(body.assignments)
          ? body.assignments
          : Array.isArray(body.roleIds)
            ? body.roleIds.map((roleId) => ({ roleId }))
            : [];
        const assignments = rawList
          .filter((item): item is { roleId: string; scopeType?: RoleScopeType; scopeId?: string | null } =>
            typeof item === 'object' && item !== null && typeof (item as { roleId?: unknown }).roleId === 'string',
          )
          .map((item) => ({
            roleId: item.roleId,
            scopeType: item.scopeType ?? 'school',
            scopeId: item.scopeId ?? principal.schoolId,
          }));
        const updated = ctx.store.setUserRoles(targetUserId, assignments);
        if (!updated) {
          sendJson(res, 404, { error: '用户不存在' });
          return true;
        }
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.user.set_roles',
          targetType: 'user',
          targetId: targetUserId,
          result: 'success',
          detail: { roleIds: assignments.map((a) => a.roleId) },
        });
        sendJson(res, 200, { user: updated });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '配置角色失败' });
      }
      return true;
    }
  }

  // --- Grades, Classes, Subjects ---
  if (pathname === '/api/admin/grades' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    sendJson(res, 200, { grades: ctx.store.listGrades(principal.schoolId) });
    return true;
  }

  if (pathname === '/api/admin/grades' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const sortOrder = typeof body.sortOrder === 'number' ? body.sortOrder : 0;
      if (!name) {
        sendJson(res, 400, { error: '年级名称不能为空' });
        return true;
      }
      const grade = ctx.store.createGrade({ schoolId: principal.schoolId, name, sortOrder });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.grade.create',
        targetType: 'grade',
        targetId: grade.id,
        result: 'success',
        detail: { name },
      });
      sendJson(res, 201, { grade });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '创建年级失败' });
    }
    return true;
  }

  if (pathname === '/api/admin/classes' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    sendJson(res, 200, { classes: ctx.store.listClasses(principal.schoolId) });
    return true;
  }

  if (pathname === '/api/admin/classes' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const gradeId = typeof body.gradeId === 'string' && body.gradeId.trim() ? body.gradeId.trim() : null;
      const academicYear = typeof body.academicYear === 'string' ? body.academicYear.trim() : null;
      if (!name) {
        sendJson(res, 400, { error: '班级名称不能为空' });
        return true;
      }
      const cls = ctx.store.createClass({ schoolId: principal.schoolId, gradeId, name, academicYear });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.class.create',
        targetType: 'class',
        targetId: cls.id,
        result: 'success',
        detail: { name, gradeId },
      });
      sendJson(res, 201, { class: cls });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '创建班级失败' });
    }
    return true;
  }

  if (pathname === '/api/admin/subjects' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    sendJson(res, 200, { subjects: ctx.store.listSubjects(principal.schoolId) });
    return true;
  }

  if (pathname === '/api/admin/subjects' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
      const sortOrder = typeof body.sortOrder === 'number' ? body.sortOrder : 0;
      if (!name || !code) {
        sendJson(res, 400, { error: '学科名称与编码不能为空' });
        return true;
      }
      const subject = ctx.store.createSubject({ schoolId: principal.schoolId, name, code, sortOrder });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.subject.create',
        targetType: 'subject',
        targetId: subject.id,
        result: 'success',
        detail: { name, code },
      });
      sendJson(res, 201, { subject });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '创建学科失败' });
    }
    return true;
  }

  // --- Teacher Subjects ---
  if (pathname === '/api/admin/teacher-subjects' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    const teacherId = url.searchParams.get('teacherId') ?? undefined;
    sendJson(res, 200, { teacherSubjects: ctx.store.listTeacherSubjects(principal.schoolId, teacherId) });
    return true;
  }

  if (pathname === '/api/admin/teacher-subjects' && method === 'PUT') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const teacherId = typeof body.teacherId === 'string' ? body.teacherId.trim() : '';
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (!teacherId) {
        sendJson(res, 400, { error: '缺少 teacherId' });
        return true;
      }
      const items = rawItems
        .filter((i): i is { subjectId: string; gradeId?: string | null } =>
          typeof i === 'object' && i !== null && typeof (i as { subjectId?: unknown }).subjectId === 'string',
        )
        .map((i) => ({ subjectId: i.subjectId, gradeId: i.gradeId ?? null }));
      const updated = ctx.store.setTeacherSubjects(teacherId, items, principal.schoolId);
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.teacher_subjects.set',
        targetType: 'user',
        targetId: teacherId,
        result: 'success',
        detail: { items },
      });
      sendJson(res, 200, { teacherSubjects: updated });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '配置教师学科失败' });
    }
    return true;
  }

  // --- Class Memberships ---
  if (pathname === '/api/admin/class-memberships' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    const classId = url.searchParams.get('classId') ?? undefined;
    sendJson(res, 200, { memberships: ctx.store.listClassMemberships(principal.schoolId, classId) });
    return true;
  }

  if (pathname === '/api/admin/class-memberships' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const classId = typeof body.classId === 'string' ? body.classId.trim() : '';
      const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
      const memberRole = body.memberRole as ClassMemberRole;
      const subjectId = typeof body.subjectId === 'string' && body.subjectId.trim() ? body.subjectId.trim() : null;
      if (!classId || !userId || !['student', 'homeroom_teacher', 'subject_teacher'].includes(memberRole)) {
        sendJson(res, 400, { error: '班级成员参数无效' });
        return true;
      }
      const membership = ctx.store.addClassMembership({
        schoolId: principal.schoolId,
        classId,
        userId,
        memberRole,
        subjectId,
      });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.class_membership.add',
        targetType: 'class',
        targetId: classId,
        result: 'success',
        detail: { userId, memberRole, subjectId },
      });
      sendJson(res, 201, { membership });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '添加班级成员失败' });
    }
    return true;
  }

  const membershipMatch = /^\/api\/admin\/class-memberships\/([^/]+)$/.exec(pathname);
  if (membershipMatch && method === 'DELETE') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    const id = decodeURIComponent(membershipMatch[1]!);
    const removed = ctx.store.removeClassMembership(id);
    if (!removed) {
      sendJson(res, 404, { error: '成员记录不存在' });
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- Teacher-Student Links ---
  if (pathname === '/api/admin/teacher-student-links' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    sendJson(res, 200, {
      links: ctx.store.listTeacherStudentLinks({
        schoolId: principal.schoolId,
        teacherId: url.searchParams.get('teacherId') ?? undefined,
        studentId: url.searchParams.get('studentId') ?? undefined,
        subjectId: url.searchParams.get('subjectId') ?? undefined,
        includeRevoked: url.searchParams.get('includeRevoked') === '1',
      }),
    });
    return true;
  }

  if (pathname === '/api/admin/teacher-student-links' && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    try {
      const body = await readJsonBody(req);
      const subjectId = typeof body.subjectId === 'string' ? body.subjectId.trim() : '';
      const teacherId = typeof body.teacherId === 'string' ? body.teacherId.trim() : '';
      const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
      if (!subjectId || !teacherId || !studentId) {
        sendJson(res, 400, { error: '请选择学科、老师和学生' });
        return true;
      }
      const link = ctx.store.createTeacherStudentLink({
        schoolId: principal.schoolId,
        subjectId,
        teacherId,
        studentId,
      });
      ctx.store.appendAuditLog({
        schoolId: principal.schoolId,
        actorId: principal.userId,
        action: 'admin.teaching_link.create',
        targetType: 'teacher_student_link',
        targetId: link.id,
        result: 'success',
        detail: { subjectId, teacherId, studentId },
      });
      sendJson(res, 201, { link });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : '建立师生关联失败' });
    }
    return true;
  }

  const revokeLinkMatch = /^\/api\/admin\/teacher-student-links\/([^/]+)\/revoke$/.exec(pathname);
  if (revokeLinkMatch && method === 'POST') {
    if (!requireAdminScope(res, principal, 'admin:org:manage')) return true;
    const linkId = decodeURIComponent(revokeLinkMatch[1]!);
    const existingLink = ctx.store
      .listTeacherStudentLinks({ schoolId: principal.schoolId, includeRevoked: false })
      .find((l) => l.id === linkId);
    const ok = ctx.store.revokeTeacherStudentLink(linkId);
    if (!ok) {
      sendJson(res, 404, { error: '师生关联不存在或已解除' });
      return true;
    }
    if (existingLink) {
      ctx.onTeachingLinkRevoked?.({
        schoolId: existingLink.schoolId,
        teacherId: existingLink.teacherId,
        studentId: existingLink.studentId,
        subjectId: existingLink.subjectId,
      });
    }
    ctx.store.appendAuditLog({
      schoolId: principal.schoolId,
      actorId: principal.userId,
      action: 'admin.teaching_link.revoke',
      targetType: 'teacher_student_link',
      targetId: linkId,
      result: 'success',
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- Audit Logs ---
  if (pathname === '/api/admin/audit-logs' && method === 'GET') {
    if (!requireAdminScope(res, principal, 'admin:audit:read')) return true;
    const action = url.searchParams.get('action') ?? undefined;
    const limit = Number(url.searchParams.get('limit') ?? 100);
    sendJson(res, 200, {
      logs: ctx.store.listAuditLogs({
        schoolId: principal.schoolId,
        action,
        limit: Number.isFinite(limit) ? limit : 100,
      }),
    });
    return true;
  }

  // --- Quotas ---
  const quotaMatch = /^\/api\/admin\/quotas\/([^/]+)$/.exec(pathname);
  if (quotaMatch) {
    if (!requireAdminScope(res, principal, 'ai:quota:manage')) return true;
    const targetUserId = decodeURIComponent(quotaMatch[1]!);
    if (method === 'GET') {
      sendJson(res, 200, { quota: ctx.store.getUserQuota(targetUserId) });
      return true;
    }
    if (method === 'PUT') {
      try {
        const body = await readJsonBody(req);
        const quota = ctx.store.setUserQuota(targetUserId, {
          dailyTokenLimit: typeof body.dailyTokenLimit === 'number' ? body.dailyTokenLimit : null,
          monthlyTokenLimit: typeof body.monthlyTokenLimit === 'number' ? body.monthlyTokenLimit : null,
          dailyRequestLimit: typeof body.dailyRequestLimit === 'number' ? body.dailyRequestLimit : null,
        });
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.quota.set',
          targetType: 'user',
          targetId: targetUserId,
          result: 'success',
          detail: { quota },
        });
        sendJson(res, 200, { quota });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '设置配额失败' });
      }
      return true;
    }
  }

  // --- School App Settings (Admin) ---
  if (pathname === '/api/admin/app-settings') {
    if (!principal) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return true;
    }
    if (principal.status !== 'active') {
      sendJson(res, 403, { error: 'Account is suspended' });
      return true;
    }
    if (principal.mustChangePassword) {
      sendJson(res, 403, { error: 'Password change required', code: 'MUST_CHANGE_PASSWORD' });
      return true;
    }
    const isAdmin =
      hasScope(principal, 'admin:org:manage') ||
      hasScope(principal, 'admin:user:manage') ||
      hasScope(principal, 'ai:quota:manage');
    if (!isAdmin) {
      sendJson(res, 403, { error: 'Missing required admin scope' });
      return true;
    }
    if (method === 'GET') {
      sendJson(res, 200, { settings: ctx.store.getSchoolAppSettings(principal.schoolId) });
      return true;
    }
    if (method === 'PUT') {
      try {
        const body = await readJsonBody(req);
        const hiddenAppIds = Array.isArray(body.hiddenAppIds)
          ? body.hiddenAppIds.filter((x): x is string => typeof x === 'string')
          : [];
        const defaultDesktopAppIds = Array.isArray(body.defaultDesktopAppIds)
          ? body.defaultDesktopAppIds.filter((x): x is string => typeof x === 'string')
          : [];
        const settings = ctx.store.setSchoolAppSettings(
          principal.schoolId,
          { hiddenAppIds, defaultDesktopAppIds },
          principal.userId,
        );
        ctx.store.appendAuditLog({
          schoolId: principal.schoolId,
          actorId: principal.userId,
          action: 'admin.app_settings.update',
          targetType: 'school',
          targetId: principal.schoolId,
          result: 'success',
          detail: {
            hiddenAppIds: settings.hiddenAppIds,
            defaultDesktopAppIds: settings.defaultDesktopAppIds,
          },
        });
        sendJson(res, 200, { settings });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '保存应用设置失败' });
      }
      return true;
    }
  }

  sendJson(res, 404, { error: 'Unknown admin API endpoint' });
  return true;
}
