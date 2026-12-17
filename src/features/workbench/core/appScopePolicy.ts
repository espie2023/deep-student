/**
 * Icon-level Scope visibility policy for DeepStudent Workbench Apps (Dock & AppsPanel).
 *
 * Every app icon in the unified workbench is governed by `principal.scopes`,
 * allowing admins to flexibly show/hide feature icons per role via Scope configuration.
 */
import type { AuthPrincipal } from '@/features/workspace-auth/api';
import { PROTECTED_APP_IDS, useWorkbenchAppConfigStore } from './workbenchAppConfigStore';

/**
 * App typeId -> ANY of these scopes grants visibility to the app icon.
 * Empty array means always visible to any authenticated user.
 */
const APP_ICON_SCOPE_RULES: Readonly<Record<string, readonly string[]>> = {
  // Role-specific dedicated modules (icon-level separation)
  diagnosis: ['qbank:item:manage:own', 'admin:org:manage'],
  'teacher-qbank': [
    'qbank:item:manage:own',
    'qbank:item:read:shared',
    'assignment:manage:own',
    'feedback:read:shared',
    'resource:share:manage:all',
    'assignment:manage:all',
    'feedback:read:all',
  ],
  'student-assignments': ['assignment:take:assigned', 'mistake:manage:own', 'mistake:author:own', 'mistake:share:teacher'],
  'campus-admin': ['admin:user:manage', 'admin:role:manage', 'admin:org:manage', 'admin:audit:read', 'ai:quota:manage'],
  'handout-studio': [
    'qbank:item:manage:own',
    'qbank:item:read:shared',
    'assignment:manage:own',
    'mistake:manage:own',
    'resource:manage:own',
  ],
  'ai-questions': ['qbank:item:manage:own', 'resource:manage:own'],

  // Shared learning & AI workbench tools
  chat: ['ai:variant:generate', 'ai:quota:manage', 'resource:manage:own'],
  exam: ['qbank:item:manage:own', 'assignment:take:assigned', 'mistake:manage:own', 'resource:manage:own'],
  notes: ['resource:manage:own', 'qbank:item:manage:own', 'mistake:manage:own'],
  files: ['resource:manage:own', 'qbank:item:manage:own', 'mistake:manage:own', 'admin:org:manage'],
  textbook: ['resource:manage:own', 'qbank:item:manage:own', 'mistake:manage:own'],
  translation: ['resource:manage:own'],
  essay: ['resource:manage:own', 'mistake:manage:own'],
  media: ['resource:manage:own'],
  flashcards: ['resource:manage:own', 'mistake:manage:own'],
  todo: ['resource:manage:own', 'assignment:take:assigned', 'assignment:manage:own'],
  pomodoro: ['resource:manage:own', 'assignment:take:assigned'],
  aiDashboard: ['resource:manage:own', 'mistake:manage:own', 'qbank:item:manage:own'],
  'ai-dashboard': ['resource:manage:own', 'mistake:manage:own', 'qbank:item:manage:own'],
  settings: [],
};

/** Single-user desktop-only apps hidden in multi-user Web server mode. */
const DISABLED_IN_MULTI_USER = new Set<string>([
  'browser',
  'agent-mesh',
]);

export function isAppAllowedForPrincipal(
  typeId: string,
  principal: AuthPrincipal | null,
  hiddenAppIds?: readonly string[],
): boolean {
  const hidden = hiddenAppIds ?? useWorkbenchAppConfigStore.getState().hiddenAppIds;
  if (!PROTECTED_APP_IDS.has(typeId) && hidden.includes(typeId)) return false;
  if (!principal) return true;
  if (DISABLED_IN_MULTI_USER.has(typeId)) return false;

  const requiredAny = APP_ICON_SCOPE_RULES[typeId];
  if (!requiredAny) return true;
  if (requiredAny.length === 0) return true;
  return requiredAny.some((scope) => principal.scopes.includes(scope));
}

/**
 * Role-specific icon IDs that should appear prominently on the Dock for the current principal.
 */
export function getRoleDockIconsForPrincipal(
  principal: AuthPrincipal | null,
  hiddenAppIds?: readonly string[],
): string[] {
  if (!principal) return [];
  const icons: string[] = [];
  if (isAppAllowedForPrincipal('campus-admin', principal, hiddenAppIds)) icons.push('campus-admin');
  if (isAppAllowedForPrincipal('teacher-qbank', principal, hiddenAppIds)) icons.push('teacher-qbank');
  if (isAppAllowedForPrincipal('diagnosis', principal, hiddenAppIds)) icons.push('diagnosis');
  if (isAppAllowedForPrincipal('student-assignments', principal, hiddenAppIds)) icons.push('student-assignments');
  return icons;
}
