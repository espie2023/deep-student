import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppManagementTab } from '../AppManagementTab';
import {
  appRegistry,
  DEFAULT_DESKTOP_ICON_APP_IDS,
  DEFAULT_HIDDEN_APP_IDS,
  useWorkbenchAppConfigStore,
  WORKBENCH_APP_CONFIG_STORAGE_KEY,
} from '@/features/workbench';
import { isAppAllowedForPrincipal } from '@/features/workbench/core/appScopePolicy';
import { useWorkspaceAuthStore } from '@/features/workspace-auth';
import { createAppManagementSection, APP_MANAGEMENT_SECTION_ID } from '@/app/appManagementSettings';
import { settingsNavigation } from '@/ui-plugins/official/settings/navigation';
import type { SettingsSection } from '@/ui-kernel/contracts/settings';
import type { SlotEntry } from '@/ui-kernel/slots';
import type { TFunction } from 'i18next';

function makeSlotEntry(section: ReturnType<typeof createAppManagementSection>): SlotEntry<SettingsSection> {
  return {
    id: section.id,
    key: section.id,
    owner: 'dstu.ui.settings',
    origin: 'builtin',
    order: section.order ?? 145,
    value: { ...section, order: section.order ?? 145 },
  };
}

const identityT = ((key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key) as unknown as TFunction;

describe('AppManagementTab and default workbench app config', () => {
  beforeEach(() => {
    useWorkspaceAuthStore.setState({
      principal: null,
      initialized: true,
      loading: false,
      error: null,
      activeMode: 'workbench',
    });
    useWorkbenchAppConfigStore.setState({
      hiddenAppIds: [...DEFAULT_HIDDEN_APP_IDS],
      defaultDesktopAppIds: [...DEFAULT_DESKTOP_ICON_APP_IDS],
      serverSynced: false,
      saving: false,
      updatedAt: null,
      error: null,
    });
  });

  it('uses the required default hidden apps and default desktop icon apps', () => {
    expect(DEFAULT_HIDDEN_APP_IDS).toEqual([
      'flashcards',
      'taskDashboard',
      'pluginWorkshop',
      'templates',
      'essay',
      'aiDashboard',
      'todo',
      'student-assignments',
    ]);
    expect(DEFAULT_DESKTOP_ICON_APP_IDS).toEqual([
      'handout-studio',
      'exam',
      'diagnosis',
    ]);

    // Hidden apps are blocked by default; visible apps remain allowed
    for (const id of DEFAULT_HIDDEN_APP_IDS) {
      expect(isAppAllowedForPrincipal(id, null)).toBe(false);
    }
    expect(isAppAllowedForPrincipal('handout-studio', null)).toBe(true);
    expect(isAppAllowedForPrincipal('exam', null)).toBe(true);
    expect(isAppAllowedForPrincipal('diagnosis', null)).toBe(true);
    expect(isAppAllowedForPrincipal('files', null)).toBe(true);
    expect(isAppAllowedForPrincipal('settings', null)).toBe(true);
  });

  it('exposes the App Settings category only to administrators in multi-user mode', () => {
    const entry = makeSlotEntry(createAppManagementSection());

    // Teacher (non-admin) -> hidden
    useWorkspaceAuthStore.setState({
      principal: {
        userId: 'u_teacher',
        externalSub: null,
        schoolId: 'school_default',
        username: 'teacher1',
        displayName: '张老师',
        status: 'active',
        mustChangePassword: false,
        roles: [{ id: 'r1', roleId: 'role_teacher', code: 'teacher', name: '教师', scopeType: 'school', scopeId: null }],
        scopes: ['resource:manage:own', 'qbank:item:manage:own'],
      },
      activeMode: 'workbench',
    });
    const teacherNav = settingsNavigation([entry], identityT, { isMobile: false });
    expect(teacherNav.sidebarCategories.some((c) => c.value === 'apps')).toBe(false);
    expect(teacherNav.sidebarNavItems.some((i) => i.value === APP_MANAGEMENT_SECTION_ID)).toBe(false);

    // Campus admin -> visible
    useWorkspaceAuthStore.setState({
      principal: {
        userId: 'u_admin',
        externalSub: null,
        schoolId: 'school_default',
        username: 'admin',
        displayName: '管理员',
        status: 'active',
        mustChangePassword: false,
        roles: [{ id: 'r2', roleId: 'role_campus_admin', code: 'campus_admin', name: '管理员', scopeType: 'school', scopeId: null }],
        scopes: ['admin:org:manage', 'admin:user:manage'],
      },
      activeMode: 'workbench',
    });
    const adminNav = settingsNavigation([entry], identityT, { isMobile: false });
    expect(adminNav.sidebarCategories.some((c) => c.value === 'apps')).toBe(true);
    expect(adminNav.sidebarNavItems.some((i) => i.value === APP_MANAGEMENT_SECTION_ID)).toBe(true);
  });

  it('allows toggling hide and default desktop icon switches and protects settings from being hidden', async () => {
    appRegistry.register({
      typeId: 'chat',
      nameKey: 'apps.chat.name',
      icon: <span>chat</span>,
      instanceMode: 'single',
      memoryWeight: 1,
      defaultFrame: { w: 800, h: 600 },
      minSize: { w: 400, h: 300 },
      render: () => null,
    });
    appRegistry.register({
      typeId: 'settings',
      nameKey: 'workbench:apps.settings',
      icon: <span>settings</span>,
      instanceMode: 'single',
      memoryWeight: 1,
      defaultFrame: { w: 800, h: 600 },
      minSize: { w: 400, h: 300 },
      render: () => null,
    });

    try {
      render(<AppManagementTab />);

      const chatHideSwitch = screen.getByTestId('app-hide-switch-chat');
      const chatDesktopSwitch = screen.getByTestId('app-desktop-switch-chat');
      const settingsHideSwitch = screen.getByTestId('app-hide-switch-settings');

      expect(settingsHideSwitch).toBeDisabled();
      expect(chatHideSwitch).toHaveAttribute('aria-checked', 'false');
      expect(chatDesktopSwitch).toHaveAttribute('aria-checked', 'false');

      fireEvent.click(chatHideSwitch);
      expect(useWorkbenchAppConfigStore.getState().hiddenAppIds).toContain('chat');
      expect(isAppAllowedForPrincipal('chat', null)).toBe(false);

      fireEvent.click(chatDesktopSwitch);
      expect(useWorkbenchAppConfigStore.getState().defaultDesktopAppIds).toContain('chat');

      fireEvent.click(screen.getByTestId('app-management-reset-btn'));
      expect(useWorkbenchAppConfigStore.getState().hiddenAppIds).toEqual([...DEFAULT_HIDDEN_APP_IDS]);
      expect(useWorkbenchAppConfigStore.getState().defaultDesktopAppIds).toEqual([...DEFAULT_DESKTOP_ICON_APP_IDS]);
    } finally {
      appRegistry.unregister('chat');
      appRegistry.unregister('settings');
    }
  });

  it('migrates un-customized v1 persisted config to new desktop defaults while preserving customized config', async () => {
    localStorage.setItem(
      WORKBENCH_APP_CONFIG_STORAGE_KEY,
      JSON.stringify({
        state: {
          hiddenAppIds: [...DEFAULT_HIDDEN_APP_IDS],
          defaultDesktopAppIds: ['handout-studio', 'exam', 'files'],
          updatedAt: null,
        },
        version: 1,
      }),
    );
    await useWorkbenchAppConfigStore.persist.rehydrate();
    expect(useWorkbenchAppConfigStore.getState().defaultDesktopAppIds).toEqual([
      'handout-studio',
      'exam',
      'diagnosis',
    ]);

    localStorage.setItem(
      WORKBENCH_APP_CONFIG_STORAGE_KEY,
      JSON.stringify({
        state: {
          hiddenAppIds: [...DEFAULT_HIDDEN_APP_IDS],
          defaultDesktopAppIds: ['handout-studio', 'files'],
          updatedAt: '2026-12-11T10:00:00.000Z',
        },
        version: 1,
      }),
    );
    await useWorkbenchAppConfigStore.persist.rehydrate();
    expect(useWorkbenchAppConfigStore.getState().defaultDesktopAppIds).toEqual([
      'handout-studio',
      'files',
    ]);
    localStorage.removeItem(WORKBENCH_APP_CONFIG_STORAGE_KEY);
  });
});
