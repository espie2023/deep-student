/**
 * Pluggable IdentityProvider implementations.
 *
 * - `LocalIdentityProvider`: Phase 1 lightweight local username/password auth
 *   backed by Argon2id (`@node-rs/argon2`) + SQLite `user_sessions`.
 * - `LogtoIdentityProvider`: Reserved OIDC + Management API adapter seam for future integration.
 */
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { DEFAULT_SCHOOL_ID } from './schema.ts';
import type { WorkspaceAuthStore } from './store.ts';
import type { AuthPrincipal, CreateUserInput, IdentityProvider, PublicUserRecord } from './types.ts';

const ARGON2_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export const MIN_PASSWORD_LENGTH = 8;

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `密码长度至少为 ${MIN_PASSWORD_LENGTH} 位`;
  }
  if (password.length > 128) {
    return '密码长度不能超过 128 位';
  }
  return null;
}

export function generateTempPassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export interface LocalIdentityProviderOptions {
  /** Session TTL in milliseconds (default 30 days). */
  sessionTtlMs?: number;
  /** Callback fired whenever a user is suspended or password-reset so active WS sessions can be closed immediately. */
  onSessionsRevoked?: (userId: string, reason: string) => void;
}

export class LocalIdentityProvider implements IdentityProvider {
  readonly kind = 'local' as const;
  private readonly store: WorkspaceAuthStore;
  private readonly sessionTtlMs: number;
  private readonly onSessionsRevoked?: (userId: string, reason: string) => void;

  constructor(store: WorkspaceAuthStore, options: LocalIdentityProviderOptions = {}) {
    this.store = store;
    this.sessionTtlMs = options.sessionTtlMs ?? 30 * 24 * 60 * 60 * 1000;
    this.onSessionsRevoked = options.onSessionsRevoked;
  }

  /**
   * Ensure at least one bootstrap campus_admin exists on a brand-new database.
   * Returns credentials ONLY when a new admin was just created.
   */
  async ensureBootstrapAdmin(options: {
    username?: string;
    password?: string;
    displayName?: string;
  } = {}): Promise<{ username: string; password: string; created: boolean }> {
    const existingCount = this.store.countUsers();
    if (existingCount > 0) {
      return { username: options.username ?? 'admin', password: '', created: false };
    }
    const username = (options.username ?? process.env.DS_ADMIN_USERNAME ?? 'admin').trim();
    const password = (options.password ?? process.env.DS_ADMIN_PASSWORD ?? generateTempPassword(12)).trim();
    const displayName = (options.displayName ?? '校区管理员').trim();
    const passwordHash = await argon2Hash(password, ARGON2_OPTIONS);
    this.store.createUserRecord({
      schoolId: DEFAULT_SCHOOL_ID,
      username,
      displayName,
      passwordHash,
      mustChangePassword: !options.password && !process.env.DS_ADMIN_PASSWORD,
      roleIds: ['role_campus_admin'],
    });
    this.store.appendAuditLog({
      schoolId: DEFAULT_SCHOOL_ID,
      actorId: null,
      action: 'system.bootstrap_admin',
      targetType: 'user',
      targetId: username,
      result: 'success',
      detail: { username },
    });
    return { username, password, created: true };
  }

  async authenticatePassword(
    username: string,
    password: string,
    meta?: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<{ principal: AuthPrincipal; sessionToken: string; sessionId: string } | null> {
    const user = this.store.getUserByUsername(username);
    if (!user) return null;
    if (user.status !== 'active') return null;

    let valid = false;
    try {
      valid = await argon2Verify(user.passwordHash, password);
    } catch {
      valid = false;
    }
    if (!valid) return null;

    const principal = this.store.resolvePrincipal(user.id);
    if (!principal || principal.status !== 'active') return null;

    const session = this.store.createSession(user.id, this.sessionTtlMs, meta);
    return {
      principal,
      sessionToken: session.token,
      sessionId: session.sessionId,
    };
  }

  async validateSessionToken(token: string): Promise<{ principal: AuthPrincipal; sessionId: string } | null> {
    if (!token || token.trim() === '') return null;
    const session = this.store.getActiveSessionByToken(token);
    if (!session) return null;
    const principal = this.store.resolvePrincipal(session.userId);
    if (!principal || principal.status !== 'active') return null;
    return { principal, sessionId: session.id };
  }

  async logoutSession(token: string): Promise<void> {
    if (!token) return;
    this.store.revokeSessionByToken(token);
  }

  async createUser(input: CreateUserInput): Promise<PublicUserRecord> {
    const pwErr = validatePasswordStrength(input.tempPassword);
    if (pwErr) throw new Error(pwErr);
    if (!input.username.trim()) throw new Error('用户名不能为空');
    const passwordHash = await argon2Hash(input.tempPassword, ARGON2_OPTIONS);
    return this.store.createUserRecord({
      schoolId: input.schoolId,
      username: input.username,
      displayName: input.displayName,
      passwordHash,
      mustChangePassword: input.mustChangePassword ?? true,
      externalSub: input.externalSub ?? null,
      roleIds: input.roleIds ?? [],
    });
  }

  async suspendUser(userId: string): Promise<void> {
    const updated = this.store.setUserStatus(userId, 'suspended');
    if (!updated) throw new Error('用户不存在');
    this.onSessionsRevoked?.(userId, 'account_suspended');
  }

  async reactivateUser(userId: string): Promise<void> {
    const updated = this.store.setUserStatus(userId, 'active');
    if (!updated) throw new Error('用户不存在');
  }

  async resetPassword(userId: string, tempPassword: string): Promise<void> {
    const pwErr = validatePasswordStrength(tempPassword);
    if (pwErr) throw new Error(pwErr);
    const passwordHash = await argon2Hash(tempPassword, ARGON2_OPTIONS);
    const updated = this.store.updateUserPasswordHash(userId, passwordHash, true);
    if (!updated) throw new Error('用户不存在');
    this.store.revokeAllUserSessions(userId);
    this.onSessionsRevoked?.(userId, 'password_reset');
  }

  async changePassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
    keepSessionId?: string,
  ): Promise<void> {
    const user = this.store.getUserById(userId);
    if (!user || user.status !== 'active') throw new Error('账号不可用');
    const ok = await argon2Verify(user.passwordHash, oldPassword).catch(() => false);
    if (!ok) throw new Error('当前密码不正确');
    if (oldPassword === newPassword) throw new Error('新密码不能与原密码相同');
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) throw new Error(pwErr);

    const newHash = await argon2Hash(newPassword, ARGON2_OPTIONS);
    this.store.updateUserPasswordHash(userId, newHash, false);
    this.store.revokeAllUserSessions(userId, keepSessionId);
  }
}

export interface LogtoProviderConfig {
  endpoint: string;
  appId: string;
  appSecret: string;
  resourceIndicator?: string;
}

/**
 * Reserved Logto adapter stub.
 * Keeps the exact `IdentityProvider` contract ready for OIDC + Logto Management API drop-in.
 */
export class LogtoIdentityProvider implements IdentityProvider {
  readonly kind = 'logto' as const;
  readonly config: LogtoProviderConfig;

  constructor(config: LogtoProviderConfig) {
    this.config = config;
  }

  private notConfigured(): never {
    throw new Error('LogtoIdentityProvider is not yet enabled; configure local provider or complete Logto OIDC wiring');
  }

  async authenticatePassword(): Promise<never> { this.notConfigured(); }
  async validateSessionToken(): Promise<never> { this.notConfigured(); }
  async logoutSession(): Promise<never> { this.notConfigured(); }
  async createUser(): Promise<never> { this.notConfigured(); }
  async suspendUser(): Promise<never> { this.notConfigured(); }
  async reactivateUser(): Promise<never> { this.notConfigured(); }
  async resetPassword(): Promise<never> { this.notConfigured(); }
  async changePassword(): Promise<never> { this.notConfigured(); }
}
