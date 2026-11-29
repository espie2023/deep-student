import React, { useEffect, useState } from 'react';
import { Desktop, SignOut } from '@phosphor-icons/react';
import {
  persistWorkbenchModeEnabled,
  readWorkbenchModeEnabled,
} from '@/features/settings/components/workbenchMode';
import { AdminWorkbench } from './AdminWorkbench';
import { useWorkspaceAuthStore } from './authStore';
import { ForcePasswordChangeModal } from './ForcePasswordChangeModal';
import { LoginPage } from './LoginPage';
import { StudentWorkbench, TeacherWorkbench } from '../workspace-teaching';

interface RoleWorkbenchGateProps {
  children: React.ReactNode;
}

export const RoleWorkbenchGate: React.FC<RoleWorkbenchGateProps> = ({ children }) => {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const initialized = useWorkspaceAuthStore((s) => s.initialized);
  const activeMode = useWorkspaceAuthStore((s) => s.activeMode);
  const refreshMe = useWorkspaceAuthStore((s) => s.refreshMe);
  const setActiveMode = useWorkspaceAuthStore((s) => s.setActiveMode);
  const logout = useWorkspaceAuthStore((s) => s.logout);
  const [desktopEnabled, setDesktopEnabled] = useState(true);

  useEffect(() => {
    void refreshMe();
    const onAuthChanged = () => {
      void refreshMe();
    };
    window.addEventListener('ds-workspace-auth-changed', onAuthChanged);
    return () => window.removeEventListener('ds-workspace-auth-changed', onAuthChanged);
  }, [refreshMe]);

  useEffect(() => {
    let cancelled = false;
    void readWorkbenchModeEnabled()
      .then((enabled) => {
        if (!cancelled) setDesktopEnabled(enabled);
      })
      .catch(() => undefined);
    const onModeChanged = (e: Event) => {
      const enabled = (e as CustomEvent<{ enabled?: boolean }>).detail?.enabled;
      if (typeof enabled === 'boolean') setDesktopEnabled(enabled);
    };
    window.addEventListener('workbench:mode-changed', onModeChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('workbench:mode-changed', onModeChanged);
    };
  }, []);

  if (!initialized) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-background text-muted-foreground text-sm">
        正在校验登录状态…
      </div>
    );
  }

  if (!principal) {
    return <LoginPage />;
  }

  if (principal.mustChangePassword) {
    return <ForcePasswordChangeModal />;
  }

  const canAdmin = principal.scopes.some((s) => s.startsWith('admin:'));
  const canTeach =
    principal.scopes.includes('qbank:item:manage:own') || principal.scopes.includes('assignment:manage:own');
  const canStudy =
    principal.scopes.includes('assignment:take:assigned') || principal.scopes.includes('mistake:manage:own');

  // Render the native DeepStudent app at full 100vh without any layout-shifting wrapper bar
  // so neither Desktop Mode Dock nor Classic Mode sidebar ever overflows the bottom viewport edge.
  return (
    <>
      {activeMode === 'admin' && canAdmin ? (
        <div className="h-screen w-screen overflow-hidden">
          <AdminWorkbench />
        </div>
      ) : activeMode === 'teacher' && canTeach ? (
        <div className="h-screen w-screen overflow-hidden">
          <TeacherWorkbench />
        </div>
      ) : activeMode === 'student' && canStudy ? (
        <div className="h-screen w-screen overflow-hidden">
          <StudentWorkbench />
        </div>
      ) : (
        children
      )}

      {/* Floating compact account & desktop-return pill: ONLY shown when Desktop StatusBar is not active */}
      {(!desktopEnabled || activeMode !== 'workbench') && (
        <div className="fixed top-2 right-3 z-[9999] flex items-center gap-1.5 rounded-full border border-border/80 bg-card/90 backdrop-blur-md px-2.5 py-1 text-xs text-foreground shadow-sm">
          {activeMode !== 'workbench' && (
            <button
              type="button"
              onClick={() => setActiveMode('workbench')}
              className="px-2 py-0.5 rounded-full border border-border hover:bg-muted text-foreground"
            >
              返回工作台
            </button>
          )}

          {!desktopEnabled && (
            <button
              type="button"
              onClick={() => {
                setActiveMode('workbench');
                setDesktopEnabled(true);
                void persistWorkbenchModeEnabled(true);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary text-primary-foreground hover:opacity-90 font-medium"
            >
              <Desktop size={13} weight="duotone" />
              <span>切回学习桌面</span>
            </button>
          )}

          <span className="text-muted-foreground max-w-[160px] truncate px-1 leading-none">
            {principal.displayName}（{principal.roles.map((r) => r.name).join('/') || '无角色'}）
          </span>

          <button
            type="button"
            title="退出登录"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground leading-none"
          >
            <SignOut size={13} />
            <span>退出</span>
          </button>
        </div>
      )}
    </>
  );
};
