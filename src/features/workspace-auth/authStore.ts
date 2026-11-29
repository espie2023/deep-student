import { create } from 'zustand';
import { workspaceAuthApi, type AuthPrincipal } from './api';

export type WorkbenchMode = 'admin' | 'teacher' | 'student' | 'workbench';

interface WorkspaceAuthState {
  principal: AuthPrincipal | null;
  initialized: boolean;
  loading: boolean;
  error: string | null;
  activeMode: WorkbenchMode;
  refreshMe: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  setActiveMode: (mode: WorkbenchMode) => void;
  hasScope: (scope: string) => boolean;
}

function defaultModeFor(_principal: AuthPrincipal | null): WorkbenchMode {
  // All roles enter the unified DeepStudent Workbench; role-specific icons
  // (`campus-admin`, `teacher-qbank`, `student-assignments`) appear on the Dock & AppsPanel per Scope.
  return 'workbench';
}

export const useWorkspaceAuthStore = create<WorkspaceAuthState>((set, get) => ({
  principal: null,
  initialized: false,
  loading: false,
  error: null,
  activeMode: 'workbench',

  async refreshMe() {
    set({ loading: true, error: null });
    try {
      const { principal } = await workspaceAuthApi.me();
      set({
        principal,
        initialized: true,
        loading: false,
        activeMode: defaultModeFor(principal),
      });
    } catch {
      set({ principal: null, initialized: true, loading: false });
    }
  },

  async login(username: string, password: string) {
    set({ loading: true, error: null });
    try {
      const { principal } = await workspaceAuthApi.login(username, password);
      set({
        principal,
        initialized: true,
        loading: false,
        activeMode: defaultModeFor(principal),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '登录失败';
      set({ loading: false, error: message });
      throw error;
    }
  },

  async logout() {
    set({ loading: true });
    try {
      await workspaceAuthApi.logout();
    } finally {
      set({ principal: null, loading: false, error: null, activeMode: 'workbench' });
    }
  },

  async changePassword(oldPassword: string, newPassword: string) {
    set({ loading: true, error: null });
    try {
      const { principal } = await workspaceAuthApi.changePassword(oldPassword, newPassword);
      set({ principal, loading: false, activeMode: defaultModeFor(principal) });
    } catch (error) {
      const message = error instanceof Error ? error.message : '修改密码失败';
      set({ loading: false, error: message });
      throw error;
    }
  },

  setActiveMode(mode: WorkbenchMode) {
    set({ activeMode: mode });
  },

  hasScope(scope: string) {
    const p = get().principal;
    return p ? p.scopes.includes(scope) : false;
  },
}));
