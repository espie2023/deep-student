/**
 * Central command authorization & ScopeGuard for Host IPC commands.
 *
 * Enforces:
 * 1. Authenticated active principal required (when multi-user auth is active).
 * 2. Users with `mustChangePassword = true` cannot invoke business commands.
 * 3. Prefix/command-level required Scope checks (independent of frontend menu visibility).
 */
import type { AuthPrincipal } from './types.ts';
import { hasAnyScope } from './scopes.ts';

export interface CommandAuthResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

/** Low-level shell/boot commands allowed for any authenticated user (even during initial shell hydration). */
const ALWAYS_ALLOWED_AUTHENTICATED_PREFIXES: readonly string[] = [
  'plugin:event|',
  'plugin:window|',
  'plugin:path|',
  'plugin:app|',
  'plugin:os|',
  'plugin:resources|',
  'plugin:ui|',
  'get_startup_recovery_status',
  'data_governance_get_maintenance_status',
  'get_setting',
  'load_webview_settings',
];

/** Commands restricted strictly to admins (model secrets, system config, server-side ops). */
const ADMIN_ONLY_COMMAND_PREFIXES: readonly string[] = [
  'save_api_configuration',
  'delete_api_configuration',
  'set_vendor_config',
  'delete_vendor_config',
  'set_model_assignment',
  'save_model_assignments',
  'purge_all_database_files',
  'purge_active_data_dir_now',
  'restart_app',
  'resolve_startup_recovery',
  'export_startup_recovery_',
  'backup_',
  'sync_',
];

/** Domain command prefix -> any of these scopes grants access. */
const COMMAND_SCOPE_RULES: ReadonlyArray<{ prefixes: readonly string[]; anyOfScopes: readonly string[] }> = [
  { prefixes: ['qbank_diagnosis'], anyOfScopes: ['qbank:item:manage:own', 'admin:org:manage'] },
  {
    prefixes: ['qbank_', 'exam_sheet_', 'question_'],
    anyOfScopes: [
      'qbank:item:manage:own',
      'qbank:item:read:shared',
      'assignment:manage:own',
      'assignment:take:assigned',
      'mistake:manage:own',
      'mistake:author:own',
      'resource:manage:own',
    ],
  },
  {
    prefixes: ['mistake_', 'review_analysis_', 'review_session_'],
    anyOfScopes: ['mistake:manage:own', 'mistake:author:own'],
  },
  {
    prefixes: ['note_', 'notes_', 'mindmap_', 'translation_', 'vfs_', 'folder_', 'file_'],
    anyOfScopes: ['resource:manage:own', 'qbank:item:manage:own', 'mistake:manage:own'],
  },
  {
    prefixes: ['chat_v2_', 'llm_', 'ai_'],
    anyOfScopes: ['ai:variant:generate', 'ai:quota:manage', 'resource:manage:own'],
  },
];

function matchesAnyPrefix(cmd: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => cmd === prefix || cmd.startsWith(prefix));
}

const QUOTA_METERED_AI_COMMAND_PREFIXES: readonly string[] = [
  'chat_v2_send',
  'chat_v2_stream',
  'chat_v2_regenerate',
  'llm_chat',
  'llm_complete',
  'llm_stream',
  'ai_',
  'essay_grade',
  'translation_translate',
  'exam_generate',
  'qbank_ai_',
  'qbank_diagnosis',
];

export function isQuotaMeteredAiCommand(cmd: string): boolean {
  return matchesAnyPrefix(cmd, QUOTA_METERED_AI_COMMAND_PREFIXES);
}

/**
 * Authorize a Host IPC command against the caller's live `AuthPrincipal`.
 */
export function authorizeHostCommand(cmd: string, principal: AuthPrincipal | null): CommandAuthResult {
  if (!principal) {
    return { allowed: false, reason: 'Unauthorized: authentication required' };
  }
  if (principal.status !== 'active') {
    return { allowed: false, reason: 'Forbidden: account is suspended' };
  }
  if (principal.mustChangePassword) {
    if (matchesAnyPrefix(cmd, ALWAYS_ALLOWED_AUTHENTICATED_PREFIXES)) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Forbidden: password change required before accessing workspace data' };
  }
  if (matchesAnyPrefix(cmd, ALWAYS_ALLOWED_AUTHENTICATED_PREFIXES)) {
    return { allowed: true };
  }
  if (matchesAnyPrefix(cmd, ADMIN_ONLY_COMMAND_PREFIXES)) {
    if (hasAnyScope(principal, ['admin:user:manage', 'ai:quota:manage'])) {
      return { allowed: true };
    }
    return { allowed: false, reason: `Forbidden: command "${cmd}" requires administrator scope` };
  }

  for (const rule of COMMAND_SCOPE_RULES) {
    if (matchesAnyPrefix(cmd, rule.prefixes)) {
      if (hasAnyScope(principal, rule.anyOfScopes)) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: `Forbidden: command "${cmd}" requires one of [${rule.anyOfScopes.join(', ')}]`,
      };
    }
  }

  // Default: any active authenticated user who passed password check
  return { allowed: true };
}
